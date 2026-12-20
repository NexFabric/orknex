import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  computeAgentDiff,
  createContext,
  initOrknexHome,
  languageFromAcceptLanguage,
  startPanelServer,
  usagePanelView,
  type OrknexConfig,
  type PanelServerHandle,
  type UsageReport,
} from '../src/core/index.js';
import { renderPanelHtml } from '../src/core/panel-html.js';
import { approvalTarget, OFFICE_LABELS, officeAriaLabel } from '../src/core/panel-view.js';

const TURKISH_LETTERS = /[çğıöşüÇĞİÖŞÜ]/;

describe('panel language', () => {
  it('targets the selected waiter, falling back to the oldest pending approval', () => {
    const older = { id: 'one' };
    const newer = { id: 'two' };
    expect(approvalTarget([older, newer], newer.id)).toBe(newer);
    expect(approvalTarget([older], newer.id)).toBe(older);
    expect(approvalTarget([older, newer], null)).toBe(older);
    expect(approvalTarget([], newer.id)).toBeUndefined();
  });

  it('renders the Turkish page by default', () => {
    const html = renderPanelHtml('N0NCE');
    expect(html).toContain('<html lang="tr">');
    expect(html).toContain('Orknex Stage');
    expect(html).toContain('Onay bekleyen yok');
    expect(html).toContain("' sn önce'");
    expect(html).toContain('toLocaleTimeString(\'tr-TR\'');
    expect(renderPanelHtml('N0NCE', 'tr')).toBe(html);
  });

  it('renders the English page with English labels and no Turkish letters', () => {
    const html = renderPanelHtml('N0NCE', 'en');
    expect(html).toContain('<html lang="en">');
    for (const label of [
      'Orknex Stage',
      'No approvals waiting',
      'Show stopped agents',
      'Copy approve command',
      'Search agent, CLI or branch',
      "' s ago'",
      "' min '",
      'No agents. No meetings.',
      'No delegated tasks are open.',
      'Session running longer than expected',
      'WAITING FOR APPROVAL',
    ]) {
      expect(html).toContain(label);
    }
    expect(html).not.toContain('Canlı');
    expect(html).not.toContain('Onay');
    expect(html).toContain("toLocaleTimeString('en-GB'");
    expect(TURKISH_LETTERS.test(html)).toBe(false);
  });

  it('keeps page scripts valid and the nonce in place for both languages', () => {
    for (const lang of ['tr', 'en'] as const) {
      const html = renderPanelHtml('abc123', lang);
      const script = /<script nonce="abc123">([\s\S]*?)<\/script>/.exec(html);
      expect(script).not.toBeNull();
      expect(() => new Function(script?.[1] ?? '')).not.toThrow();
    }
  });

  it('describes the office in the chosen language', () => {
    const seats = [{ deskNo: 1, name: 'worker', status: 'waiting_approval' }];
    expect(officeAriaLabel(seats, ['worker'], 2, OFFICE_LABELS.en)).toBe(
      'Desk 1 worker waiting for approval; 2 more agent(s) in the list; waiting for approval: worker',
    );
    expect(officeAriaLabel(seats, [], 0)).toBe('Masa 1 worker onay bekliyor; onay bekleyen yok');
    expect(TURKISH_LETTERS.test(JSON.stringify(OFFICE_LABELS.en))).toBe(false);
  });
});

describe('Accept-Language parsing', () => {
  it('picks the first supported language by q-order', () => {
    expect(languageFromAcceptLanguage('en-US,en;q=0.9')).toBe('en');
    expect(languageFromAcceptLanguage('tr-TR')).toBe('tr');
    expect(languageFromAcceptLanguage('de,en;q=0.5,tr;q=0.8')).toBe('tr');
    expect(languageFromAcceptLanguage('en;q=0.3, tr;q=0.7')).toBe('tr');
    expect(languageFromAcceptLanguage('tr;q=0, en;q=0.1')).toBe('en');
  });

  it('ignores garbage, unsupported languages and oversized headers', () => {
    expect(languageFromAcceptLanguage(undefined)).toBeNull();
    expect(languageFromAcceptLanguage('')).toBeNull();
    expect(languageFromAcceptLanguage('de,fr;q=0.8,*;q=0.1')).toBeNull();
    expect(languageFromAcceptLanguage(';;;,,,q=;;en-;;q=abc')).toBeNull();
    expect(languageFromAcceptLanguage('x'.repeat(5000) + ',en')).toBeNull();
    expect(languageFromAcceptLanguage(`${'a,'.repeat(300)}en`)).toBeNull();
  });
});

describe('API texts follow an explicit language', () => {
  it('renders usage text in the requested language, whatever the global one', () => {
    const amount = { tokens: 2_500_000 };
    const report = {
      generatedAt: new Date().toISOString(),
      agents: [],
      unknown: [],
      total: { today: amount, week: amount },
      incomplete: false,
    } as unknown as UsageReport;
    expect(usagePanelView(report, 'en').summary).toBe('Total use: today 2.5 million · last 7 days 2.5 million tokens');
    expect(usagePanelView(report, 'tr').summary).toBe('Toplam kullanım: bugün 2,5 milyon · son 7 günde 2,5 milyon token');
  });

  it('gives the diff reason in the requested language', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'orknex-lang-diff-'));
    try {
      const home = path.join(root, 'home');
      fs.mkdirSync(path.join(root, 'ws'), { recursive: true });
      initOrknexHome(home, path.join(root, 'ws'));
      const ctx = createContext({ home });
      let config: OrknexConfig;
      try {
        config = ctx.config;
      } finally {
        ctx.close();
      }
      const target = { agentId: 'a1', cwd: path.join(root, 'gone'), worktreePath: null, baseSha: null };
      expect((await computeAgentDiff(target, config, 'en')).reason).toContain('no longer exists');
      expect((await computeAgentDiff(target, config, 'tr')).reason).toContain('artık yok');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('panel language per request', () => {
  let root: string;
  let home: string;
  let handle: PanelServerHandle | undefined;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'orknex-lang-panel-'));
    home = path.join(root, 'home');
    fs.mkdirSync(path.join(root, 'ws'), { recursive: true });
    initOrknexHome(home, path.join(root, 'ws'));
  });

  afterEach(async () => {
    await handle?.close();
    handle = undefined;
    fs.rmSync(root, { recursive: true, force: true });
  });

  const get = (reqPath: string, extra: Record<string, string>, cookie = ''): Promise<{ status: number; body: string }> =>
    new Promise((resolve, reject) => {
      const h = handle;
      if (!h) {
        reject(new Error('no server'));
        return;
      }
      const jar = [h.cookie, cookie].filter((c) => c !== '').join('; ');
      const req = http.get({ host: '127.0.0.1', port: h.port, path: reqPath, headers: { Cookie: jar, ...extra } }, (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }));
      });
      req.on('error', reject);
    });
  const langOf = async (extra: Record<string, string>, cookie = ''): Promise<string | undefined> =>
    /<html lang="(\w+)">/.exec((await get('/', extra, cookie)).body)?.[1];

  it('resolves cookie, then Accept-Language, then the Orknex UI language', async () => {
    handle = await startPanelServer({ home, port: 0, pollMs: 500, language: 'tr', ctxFactory: () => createContext({ home }) });
    expect(await langOf({})).toBe('tr');
    expect(await langOf({ 'Accept-Language': 'en-US,en;q=0.9' })).toBe('en');
    expect(await langOf({ 'Accept-Language': 'tr-TR' })).toBe('tr');
    expect(await langOf({ 'Accept-Language': 'tr-TR' }, 'orknex_lang=en')).toBe('en');
    expect(await langOf({ 'Accept-Language': 'en' }, 'orknex_lang=tr')).toBe('tr');
    // Invalid cookie values are ignored; garbage and oversized headers fall back.
    expect(await langOf({ 'Accept-Language': 'en' }, 'orknex_lang=de')).toBe('en');
    expect(await langOf({ 'Accept-Language': 'en' }, 'orknex_lang=EN')).toBe('en');
    expect(await langOf({ 'Accept-Language': ';;;,q=,xx' })).toBe('tr');
    expect(await langOf({ 'Accept-Language': `${'x'.repeat(5000)},en` })).toBe('tr');
    const page = (await get('/', { 'Accept-Language': 'en' })).body;
    expect(page).toContain('data-lang="en" aria-pressed="true"');
    expect(page).toContain('data-lang="tr" aria-pressed="false"');
    expect(page).toContain("document.cookie = 'orknex_lang=' + btn.dataset.lang");
  });

  it('uses the Orknex UI language when it is English and the browser says nothing', async () => {
    handle = await startPanelServer({ home, port: 0, pollMs: 500, language: 'en', ctxFactory: () => createContext({ home }) });
    expect(await langOf({})).toBe('en');
    expect(await langOf({}, 'orknex_lang=tr')).toBe('tr');
  });

  it('gives API text in the cookie language and never writes the config', async () => {
    handle = await startPanelServer({ home, port: 0, pollMs: 100, language: 'tr', ctxFactory: () => createContext({ home }) });
    const configPath = path.join(home, 'config.json');
    const files = fs.readdirSync(home).filter((f) => f.startsWith('config'));
    const before = files.map((f) => [f, fs.readFileSync(path.join(home, f), 'utf8'), fs.statSync(path.join(home, f)).mtimeMs]);

    const summary = async (cookie: string): Promise<string | undefined> => {
      for (let i = 0; i < 60; i += 1) {
        const body = JSON.parse((await get('/api/snapshot', {}, cookie)).body) as { usage?: { summary: string } };
        if (body.usage) {
          return body.usage.summary;
        }
        await new Promise((r) => setTimeout(r, 100));
      }
      return undefined;
    };
    expect(await summary('orknex_lang=en')).toMatch(/^Total use:/);
    expect(await summary('orknex_lang=tr')).toMatch(/^Toplam kullanım:/);
    expect(await summary('')).toMatch(/^Toplam kullanım:/);

    const after = files.map((f) => [f, fs.readFileSync(path.join(home, f), 'utf8'), fs.statSync(path.join(home, f)).mtimeMs]);
    expect(after).toEqual(before);
    expect(fs.existsSync(configPath) || files.length > 0).toBe(true);
  });
});

describe('panel text fixes (round 4)', () => {
  it('shows the open-tasks empty text only on the Tasks tab', () => {
    const html = renderPanelHtml('N0NCE', 'en');
    expect(html.split('working ? noOpenTasks').length - 1).toBe(1);
  });

  it('uses the glossary words and labels the newer audit actions', () => {
    const tr = renderPanelHtml('N0NCE', 'tr');
    expect(tr).toContain("'DURDU'");
    expect(tr).not.toContain('DURDURULDU');
    expect(tr).toContain('operator_approve:');
    const en = renderPanelHtml('N0NCE', 'en');
    expect(en).toContain("'DISCONNECTED'");
    expect(en).not.toContain("'LOST'");
  });

  it('disables the per-agent copy buttons until an agent is selected', () => {
    expect(renderPanelHtml('N0NCE', 'en')).toMatch(/id="copy-send-btn" disabled/);
  });
});
