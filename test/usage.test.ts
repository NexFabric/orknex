import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  createContext,
  formatTokens,
  formatUsageHuman,
  generateRequestId,
  initOrknexHome,
  setUiLanguage,
  startAgent,
  startPanelServer,
  UsageReader,
  usagePanelView,
  type OrknexContext,
  type PanelServerHandle,
  type PanelSnapshot,
  type TmuxClient,
  type UsageAgentRow,
} from '../src/core/index.js';

const NOW = new Date(2026, 11, 10, 15, 0, 0);
const at = (daysAgo: number, hour = 12): string => new Date(2026, 11, 10 - daysAgo, hour).toISOString();

function line(id: string, timestamp: string, input: number, output: number, cacheRead = 0, cacheWrite = 0): string {
  return `${JSON.stringify({
    type: 'assistant',
    timestamp,
    message: {
      id,
      model: 'claude-test',
      content: [{ type: 'text', text: 'PRIVATE CONVERSATION TEXT' }],
      usage: {
        input_tokens: input,
        output_tokens: output,
        cache_read_input_tokens: cacheRead,
        cache_creation_input_tokens: cacheWrite,
      },
    },
  })}\n`;
}

const row = (name: string, session: string | null, extra: Partial<UsageAgentRow> = {}): UsageAgentRow => ({
  id: `agt_${name}_${crypto.randomBytes(3).toString('hex')}`,
  name,
  cli: 'claude',
  cli_session_id: session,
  status: 'idle',
  ...extra,
});

let tempHome: string;
let projects: string;
const saved = { HOME: process.env.HOME, CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR };

function transcript(session: string, content: string, folder = '-work-project'): string {
  const dir = path.join(projects, folder);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${session}.jsonl`);
  fs.writeFileSync(file, content);
  fs.utimesSync(file, NOW, NOW);
  return file;
}

beforeEach(() => {
  tempHome = fs.mkdtempSync(path.join(os.tmpdir(), 'orknex-usage-'));
  process.env.HOME = tempHome;
  delete process.env.CLAUDE_CONFIG_DIR;
  projects = path.join(tempHome, '.claude', 'projects');
  fs.mkdirSync(projects, { recursive: true });
});

afterEach(() => {
  setUiLanguage('tr');
  process.env.HOME = saved.HOME;
  if (saved.CLAUDE_CONFIG_DIR !== undefined) {
    process.env.CLAUDE_CONFIG_DIR = saved.CLAUDE_CONFIG_DIR;
  }
  fs.rmSync(tempHome, { recursive: true, force: true });
});

describe('usage from Claude transcripts', () => {
  it('counts each message once, splits today from the last 7 days and keeps cache re-reads apart', async () => {
    const a = crypto.randomUUID();
    const b = crypto.randomUUID();
    transcript(
      a,
      [
        line('m1', at(0), 100, 10, 5000, 1000),
        // The same message again (one line per content block), with the final output count.
        line('m1', at(0), 100, 50, 5000, 1000),
        line('m2', at(3), 200, 0),
        line('m3', at(6, 0), 7, 0),
        line('old', at(7, 23), 999_999, 0),
        'not json "usage"\n',
        `${JSON.stringify({ type: 'user', timestamp: at(0), message: { id: 'u', usage: { input_tokens: 5 } } })}\n`,
      ].join(''),
    );
    transcript(b, line('n1', at(1), 10, 5));
    const report = await new UsageReader().read(
      [row('tester', a), row('main', b), row('gem', null, { cli: 'gemini' }), row('early', null)],
      NOW,
    );
    expect(report.agents.map((x) => [x.name, x.today, x.week])).toEqual([
      ['tester', { tokens: 1150, reread: 5000 }, { tokens: 1357, reread: 5000 }],
      ['main', { tokens: 0, reread: 0 }, { tokens: 15, reread: 0 }],
    ]);
    expect(report.total.week.tokens).toBe(1372);
    expect(report.unknown.map((u) => [u.name, u.reason])).toEqual([
      ['gem', 'not_measurable'],
      ['early', 'no_record'],
    ]);
    expect(report.incomplete).toBe(false);
    expect(JSON.stringify(report)).not.toContain('PRIVATE');

    const text = formatUsageHuman(report);
    expect(text).toContain('Bugün: toplam 1 bin');
    expect(text).toContain('1 eski ajanın kaydı bulunamadığı için sayılmadı.');
    expect(text).toContain('gem: ölçülemiyor (araç yerelde sayı tutmuyor)');
    expect(text.split('\n').every((line) => line.length <= 100)).toBe(true);
    expect(text).toMatch(/tester\s+█{20}\s+1 bin/);
    setUiLanguage('en');
    expect(formatUsageHuman(report)).toContain('gem: not measurable (the tool keeps no local counts)');
    const view = usagePanelView(report);
    expect(Object.values(view.agents).map((v) => v.share)).toEqual([1, 15 / 1357, null, null]);
  });

  it('counts a resumed agent once and reads only what was appended', async () => {
    const session = crypto.randomUUID();
    const file = transcript(session, line('m1', at(0), 10, 0));
    const reader = new UsageReader();
    const rows = [row('main', session), row('main', session, { status: 'stopped' })];
    expect((await reader.read(rows, NOW)).total.week.tokens).toBe(10);

    const next = line('m2', at(0), 20, 0);
    fs.appendFileSync(file, next.slice(0, 30));
    expect((await reader.read(rows, NOW)).total.week.tokens).toBe(10);
    fs.appendFileSync(file, next.slice(30));
    const report = await reader.read(rows, NOW);
    expect(report.total.week.tokens).toBe(30);
    expect(report.agents).toHaveLength(1);
    expect(report.agents[0]?.agentIds).toHaveLength(2);
  });

  it('handles lines across read chunks, and says so when a huge file is only partly read', async () => {
    const session = crypto.randomUUID();
    const padding = `${JSON.stringify({ type: 'user', text: 'x'.repeat(1_500_000) })}\n`;
    transcript(session, line('m1', at(0), 1, 0) + padding + line('m2', at(0), 2, 0));
    expect((await new UsageReader().read([row('a', session)], NOW)).total.week.tokens).toBe(3);

    const capped = await new UsageReader({ maxFileBytes: 1000 }).read([row('a', session)], NOW);
    expect(capped.total.week.tokens).toBe(2);
    expect(capped.incomplete).toBe(true);
  });

  it('never follows a symlink and never turns a bad session id into a path', async () => {
    const linked = crypto.randomUUID();
    const viaFolder = crypto.randomUUID();
    const outside = path.join(tempHome, 'outside');
    fs.mkdirSync(outside);
    fs.writeFileSync(path.join(outside, `${linked}.jsonl`), line('s1', at(0), 500, 0));
    fs.writeFileSync(path.join(outside, `${viaFolder}.jsonl`), line('s2', at(0), 500, 0));
    fs.mkdirSync(path.join(projects, '-real'));
    fs.symlinkSync(path.join(outside, `${linked}.jsonl`), path.join(projects, '-real', `${linked}.jsonl`));
    fs.symlinkSync(outside, path.join(projects, '-linked'));
    fs.writeFileSync(path.join(projects, 'secret.jsonl'), line('s3', at(0), 500, 0));

    const report = await new UsageReader().read(
      [row('a', linked), row('b', viaFolder), row('c', '../secret')],
      NOW,
    );
    expect(report.total.week.tokens).toBe(0);
    expect(report.unknown.map((u) => u.name)).toEqual(['c']);
  });

  it('says plainly that gemini cannot be measured and muse/evren are not measured', async () => {
    const report = await new UsageReader().read(
      [row('g', null, { cli: 'gemini' }), row('m', null, { cli: 'muse' }), row('e', null, { cli: 'evren' })],
      NOW,
    );
    expect(report.unknown.map((u) => [u.name, u.reason])).toEqual([
      ['g', 'not_measurable'], ['m', 'not_measured'], ['e', 'not_measured'],
    ]);
    const text = formatUsageHuman(report);
    expect(text).toContain('g: ölçülemiyor (araç yerelde sayı tutmuyor)');
    expect(text).toContain('m, e: ölçülmüyor');
    setUiLanguage('en');
    expect(formatUsageHuman(report)).toContain('m, e: not measured');
    expect(Object.values(usagePanelView(report).agents).map((v) => v.line)).toEqual([
      'Usage: not measurable (the tool keeps no local counts)', 'Usage: not measured', 'Usage: not measured',
    ]);
  });

  it('writes numbers in plain units', () => {
    expect([0, 850, 12_400, 999_600, 1_200_000, 3_000_000_000].map(formatTokens)).toEqual([
      '0', '850', '12 bin', '1 milyon', '1,2 milyon', '3 milyar',
    ]);
    setUiLanguage('en');
    expect(formatTokens(1_200_000)).toBe('1.2 million');
  });
});

function codexEvent(timestamp: string, total: [number, number, number], last: [number, number, number]): string {
  const part = ([input, cached, output]: [number, number, number]) => ({
    input_tokens: input, cached_input_tokens: cached, output_tokens: output, total_tokens: input + output,
  });
  return `${JSON.stringify({
    timestamp,
    type: 'event_msg',
    payload: {
      type: 'token_count',
      info: { total_token_usage: part(total), last_token_usage: part(last) },
      rate_limits: { primary: { used_percent: 12.5, resets_at: 1 } },
    },
  })}\n`;
}

function codexRollout(id: string, content: string, day = '2026/12/10'): string {
  const dir = path.join(tempHome, '.codex', 'sessions', ...day.split('/'));
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `rollout-2026-12-10T10-00-00-${id}.jsonl`);
  fs.writeFileSync(file, content);
  fs.utimesSync(file, NOW, NOW);
  return file;
}

function grokUsage(id: string, turns: Array<{ endedAt: string; input: number; cached: number; output: number }>): string {
  const dir = path.join(tempHome, '.grok', 'sessions', '%2Fwork%2Fproject', id);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'usage.json');
  fs.writeFileSync(
    file,
    JSON.stringify({
      sessionId: id,
      turns: turns.map((t, i) => ({
        turnNumber: i + 1, endedAt: t.endedAt, inputTokens: t.input, cachedReadTokens: t.cached,
        outputTokens: t.output, cacheCreationTokens: 0, totalTokens: t.input + t.output,
      })),
    }),
  );
  return file;
}

describe('usage from Codex rollouts and Grok usage files', () => {
  it('codex: differences the cumulative totals, ignores repeats, junk lines and the 7-day edge', async () => {
    const id = crypto.randomUUID();
    codexRollout(
      id,
      [
        codexEvent(at(8), [1000, 0, 100], [1000, 0, 100]), // before the window: only seeds the running total
        codexEvent(at(6, 0), [1600, 500, 150], [600, 500, 50]), // delta: 600 in (500 cached), 50 out
        codexEvent(at(6, 0), [1600, 500, 150], [600, 500, 50]), // exact repeat: nothing
        'not json token_count\n',
        `${JSON.stringify({ type: 'event_msg', payload: { type: 'agent_message', message: 'PRIVATE TEXT token_count' } })}\n`,
        codexEvent(at(0), [2600, 1000, 400], [1000, 500, 250]), // delta: 1000 in (500 cached), 250 out
      ].join(''),
    );
    const report = await new UsageReader().read([row('cx', id, { cli: 'codex' })], NOW);
    expect(report.agents.map((x) => [x.name, x.today, x.week])).toEqual([
      ['cx', { tokens: 750, reread: 500 }, { tokens: 900, reread: 1000 }],
    ]);
    expect(JSON.stringify(report)).not.toContain('PRIVATE');
    expect(report.incomplete).toBe(false);
  });

  it('codex: a thread id with no recorded id is no_record; a file of another id is never read; a symlink is refused', async () => {
    const mine = crypto.randomUUID();
    const other = crypto.randomUUID();
    const linked = crypto.randomUUID();
    codexRollout(other, codexEvent(at(0), [50, 0, 5], [50, 0, 5]));
    const outside = path.join(tempHome, 'outside.jsonl');
    fs.writeFileSync(outside, codexEvent(at(0), [900, 0, 9], [900, 0, 9]));
    const dir = path.join(tempHome, '.codex', 'sessions', '2026', '12', '09');
    fs.mkdirSync(dir, { recursive: true });
    fs.symlinkSync(outside, path.join(dir, `rollout-2026-12-09T10-00-00-${linked}.jsonl`));
    // A linked year directory is not walked.
    fs.symlinkSync(path.join(tempHome, 'elsewhere'), path.join(tempHome, '.codex', 'sessions', '2025'));
    const report = await new UsageReader().read(
      [row('a', mine, { cli: 'codex' }), row('b', null, { cli: 'codex' }), row('c', linked, { cli: 'codex' }), row('d', '../x', { cli: 'codex' })],
      NOW,
    );
    expect(report.total.week.tokens).toBe(0);
    expect(report.unknown.map((u) => [u.name, u.reason])).toEqual([['b', 'no_record'], ['d', 'no_record']]);
  });

  it('codex: reads only what was appended and keeps working across a partial line', async () => {
    const id = crypto.randomUUID();
    const file = codexRollout(id, codexEvent(at(0), [100, 0, 10], [100, 0, 10]));
    const reader = new UsageReader();
    const rows = [row('cx', id, { cli: 'codex' })];
    expect((await reader.read(rows, NOW)).total.week.tokens).toBe(110);
    const next = codexEvent(at(0), [300, 0, 30], [200, 0, 20]);
    fs.appendFileSync(file, next.slice(0, 40));
    expect((await reader.read(rows, NOW)).total.week.tokens).toBe(110);
    fs.appendFileSync(file, next.slice(40));
    expect((await reader.read(rows, NOW)).total.week.tokens).toBe(330);
  });

  it('grok: sums turns inside the window by the exact session id and keeps cached input apart', async () => {
    const id = crypto.randomUUID();
    const other = crypto.randomUUID();
    grokUsage(id, [
      { endedAt: at(9), input: 999_999, cached: 0, output: 1 }, // outside the window
      { endedAt: at(6, 0), input: 1000, cached: 800, output: 40 },
      { endedAt: at(0), input: 500, cached: 100, output: 10 },
      { endedAt: 'garbage', input: 77, cached: 0, output: 7 },
    ]);
    grokUsage(other, [{ endedAt: at(0), input: 123_456, cached: 0, output: 0 }]);
    const report = await new UsageReader().read(
      [row('gk', id, { cli: 'grok' }), row('none', null, { cli: 'grok' }), row('bad', '../' + id, { cli: 'grok' })],
      NOW,
    );
    expect(report.agents.map((x) => [x.name, x.today, x.week])).toEqual([
      ['gk', { tokens: 410, reread: 100 }, { tokens: 650, reread: 900 }],
    ]);
    expect(report.unknown.map((u) => [u.name, u.reason])).toEqual([['none', 'no_record'], ['bad', 'no_record']]);
  });

  it('grok: refuses a symlinked usage.json and a symlinked session folder, and survives malformed JSON', async () => {
    const linkedFile = crypto.randomUUID();
    const linkedDir = crypto.randomUUID();
    const broken = crypto.randomUUID();
    const outside = path.join(tempHome, 'outside');
    fs.mkdirSync(path.join(outside, linkedDir), { recursive: true });
    const real = path.join(outside, 'usage.json');
    fs.writeFileSync(real, JSON.stringify({ turns: [{ endedAt: at(0), inputTokens: 500, outputTokens: 5 }] }));
    fs.writeFileSync(path.join(outside, linkedDir, 'usage.json'), fs.readFileSync(real));
    const folder = path.join(tempHome, '.grok', 'sessions', '%2Fwork');
    fs.mkdirSync(path.join(folder, linkedFile), { recursive: true });
    fs.symlinkSync(real, path.join(folder, linkedFile, 'usage.json'));
    fs.symlinkSync(path.join(outside, linkedDir), path.join(folder, linkedDir));
    fs.mkdirSync(path.join(folder, broken));
    fs.writeFileSync(path.join(folder, broken, 'usage.json'), '{"turns": [');
    const report = await new UsageReader().read(
      [row('a', linkedFile, { cli: 'grok' }), row('b', linkedDir, { cli: 'grok' }), row('c', broken, { cli: 'grok' })],
      NOW,
    );
    expect(report.total.week.tokens).toBe(0);
    expect(report.incomplete).toBe(true); // the symlinked file and the malformed one could not be read
  });

  it('grok: the window starts at local midnight six days back, to the millisecond', async () => {
    const id = crypto.randomUUID();
    const edge = new Date(2026, 11, 4).getTime();
    grokUsage(id, [
      { endedAt: new Date(edge - 1).toISOString(), input: 1000, cached: 0, output: 0 },
      { endedAt: new Date(edge).toISOString(), input: 10, cached: 0, output: 0 },
    ]);
    const report = await new UsageReader().read([row('gk', id, { cli: 'grok' })], NOW);
    expect(report.total.week.tokens).toBe(10);
  });
});

const IDLE_SCREEN = [
  '──────────────────────────────────────────────────',
  '❯ Try "fix lint errors"',
  '──────────────────────────────────────────────────',
  '  ⏸ manual mode on · ? for shortcuts',
].join('\n');

const tmux: TmuxClient = {
  newSession: () => {},
  hasSession: () => true,
  capturePane: () => IDLE_SCREEN,
  sendWakeNudge: () => {},
  sendApprovalChoice: () => {},
  killSession: () => {},
  attachSession: () => 0,
};

function getJson(port: number, reqPath: string, cookie: string): Promise<PanelSnapshot> {
  return new Promise((resolve, reject) => {
    http
      .get({ host: '127.0.0.1', port, path: reqPath, headers: { Cookie: cookie } }, (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')) as PanelSnapshot));
      })
      .on('error', reject);
  });
}

describe('usage in the CLI and the panel', () => {
  let panel: PanelServerHandle | undefined;

  afterEach(async () => {
    await panel?.close();
    panel = undefined;
  });

  it('shows a started agent in `orknex usage` and in the panel snapshot', async () => {
    const home = path.join(tempHome, 'orknex');
    const work = path.join(tempHome, 'work');
    fs.mkdirSync(work);
    initOrknexHome(home, work);
    const open = (): OrknexContext => createContext({ home, tmux, notifier: { notify: () => {} } });
    const ctx = open();
    let agentId: string;
    let session: string;
    try {
      agentId = startAgent(
        ctx,
        { kind: 'operator', id: 'operator', label: 'operator', depth: -1 },
        { cwd: work, name: 'main' },
        generateRequestId(),
      ).agentId;
      session = (ctx.db.prepare('SELECT cli_session_id AS s FROM agents WHERE id = ?').get(agentId) as { s: string }).s;
    } finally {
      ctx.close();
    }
    const file = transcript(session, line('m1', new Date().toISOString(), 1_200_000, 0));
    fs.utimesSync(file, new Date(), new Date());

    const env = { ...process.env, HOME: tempHome, ORKNEX_HOME: home };
    const cli = spawnSync(process.execPath, [path.resolve('dist/cli.js'), 'usage'], { env, encoding: 'utf8' });
    expect(cli.status, cli.stderr).toBe(0);
    expect(cli.stdout).toContain('main');
    expect(cli.stdout).toContain('1,2 milyon');
    expect(cli.stdout).not.toContain('PRIVATE');

    panel = await startPanelServer({ home, port: 0, pollMs: 500, ctxFactory: open });
    let snapshot = await getJson(panel.port, '/api/snapshot', panel.cookie);
    for (let i = 0; i < 50 && snapshot.usage === undefined; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      snapshot = await getJson(panel.port, '/api/snapshot', panel.cookie);
    }
    expect(snapshot.usage?.summary).toContain('1,2 milyon');
    expect(snapshot.usage?.agents[agentId]).toEqual({ line: 'Bugün 1,2 milyon · 7 günde 1,2 milyon token', share: 1 });
  });
});
