import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  sseSender,
  buildPanelSnapshot,
  createContext,
  generateRequestId,
  initOrknexHome,
  listPendingApprovals,
  sendMessage,
  startAgent,
  startPanelServer,
  type CallerContext,
  type Notifier,
  type OrknexContext,
  type PaneActivityMap,
  type PanelServerHandle,
  type PanelSnapshot,
  type TmuxClient,
} from '../src/core/index.js';
import { fitPlateLabel, groupPanelTasks, officeAriaLabel, taskHeading, workerSlot } from '../src/core/panel-view.js';

const IDLE_SCREEN = [
  '──────────────────────────────────────────────────',
  '❯ Try "fix lint errors"',
  '──────────────────────────────────────────────────',
  '  ⏸ manual mode on · ? for shortcuts',
].join('\n');

const APPROVAL_WITH_SECRET_SCREEN = [
  '  Token leak check: sk-ant-secretvalue1234567890abcdef',
  '  Do you want to proceed?',
  '  ❯ 1. Yes',
  '    2. No',
  '  Enter to confirm · Esc to cancel',
].join('\n');

class MockTmuxClient implements TmuxClient {
  public readonly sessions = new Map<string, string>();

  constructor(private defaultPaneText = IDLE_SCREEN) {}

  setSessionScreen(session: string, paneText: string): void {
    this.sessions.set(session, paneText);
  }

  newSession(opts: { session: string }): void {
    this.sessions.set(opts.session, this.defaultPaneText);
  }

  hasSession(session: string): boolean {
    return this.sessions.has(session);
  }

  capturePane(session: string): string {
    return this.sessions.get(session) ?? '';
  }

  sendWakeNudge(): void {}

  sendApprovalChoice(_session: string, _choice: 'approve' | 'deny'): void {
    throw new Error('sendApprovalChoice must not be called in this test');
  }

  killSession(session: string): void {
    this.sessions.delete(session);
  }

  attachSession(): number {
    return 0;
  }
}

class NoopNotifier implements Notifier {
  notify(): void {}
}

const OPERATOR: CallerContext = {
  kind: 'operator',
  id: 'operator',
  label: 'operator',
  depth: -1,
};

// Cookie of the panel started last: the panel refuses every request without its per-start token.
let authCookie = '';

function httpGetRaw(
  port: number,
  reqPath: string,
  options: { method?: string; headers?: Record<string, string>; anonymous?: boolean } = {},
): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        path: reqPath,
        method: options.method ?? 'GET',
        headers: options.anonymous === true ? options.headers : { Cookie: authCookie, ...options.headers },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf8'),
          });
        });
      },
    );
    req.on('error', reject);
    req.end();
  });
}

describe('panel view helpers (embedded in the page script)', () => {
  type T = { id: string; open: boolean };
  const isOpen = (t: T): boolean => t.open;

  it('lists open tasks first, keeps newest-first order and folds answered tasks beyond the cap', () => {
    const tasks: T[] = [
      { id: 'a1', open: false },
      { id: 'o1', open: true },
      { id: 'a2', open: false },
      { id: 'a3', open: false },
      { id: 'o2', open: true },
      { id: 'a4', open: false },
      { id: 'a5', open: false },
      { id: 'a6', open: false },
      { id: 'a7', open: false },
    ];
    const g = groupPanelTasks(tasks, isOpen, 5, false);
    expect(g.open.map((t) => t.id)).toEqual(['o1', 'o2']);
    expect(g.done.map((t) => t.id)).toEqual(['a1', 'a2', 'a3', 'a4', 'a5']);
    expect(g.hiddenCount).toBe(2);

    const all = groupPanelTasks(tasks, isOpen, 5, true);
    expect(all.done).toHaveLength(7);
    expect(all.hiddenCount).toBe(0);
    // Open tasks are never folded, however many there are.
    const manyOpen = Array.from({ length: 9 }, (_, i) => ({ id: 'o' + String(i), open: true }));
    expect(groupPanelTasks(manyOpen, isOpen, 5, false).open).toHaveLength(9);
    expect(groupPanelTasks([], isOpen, 5, false)).toEqual({ open: [], done: [], hiddenCount: 0 });
    // A bad cap never shows a negative or fractional slice.
    expect(groupPanelTasks(tasks, isOpen, -3, false).done).toHaveLength(0);
  });

  it('shortens execution notes without removing meaningful parentheses or splitting characters', () => {
    expect(taskHeading('Final check (read-only, do not edit the repo)')).toBe('Final check');
    expect(taskHeading('Docs drift audit (read-only; write your report)')).toBe('Docs drift audit');
    expect(taskHeading('Fix search (mobile)\nUse the test suite')).toBe('Fix search (mobile)');
    expect(taskHeading('Read and follow /work/project/.out/brief.md')).toBe('Read and follow brief.md');
    expect(taskHeading('🟢'.repeat(60))).toBe('🟢'.repeat(51) + '…');
  });

  it('balances occupied desks and keeps each nameplate within the stage', () => {
    expect(workerSlot(0, 1, false)).toEqual({ x: 192, y: 111 });
    for (const hub of [false, true]) {
      for (let count = 1; count <= 6; count++) {
        const slots = Array.from({ length: count }, (_, i) => workerSlot(i, count, hub));
        for (const { x, y } of slots) {
          expect(Math.min(x, 384 - x)).toBeGreaterThanOrEqual(61);
          expect(Math.min(y, 224 - y)).toBeGreaterThanOrEqual(37);
          if (hub) expect(Math.abs(x - 192)).toBeGreaterThanOrEqual(123);
          const column = slots.filter((slot) => slot.x === x);
          expect(column.reduce((sum, slot) => sum + slot.y, 0)).toBe(111 * column.length);
          expect(column.filter((slot) => Math.abs(slot.y - y) < 70)).toHaveLength(1);
        }
      }
    }
  });

  it('keeps a plate name whole when it fits and cuts it with an ellipsis only when it does not', () => {
    const measure = (text: string): number => Array.from(text).length * 5;
    expect(fitPlateLabel('orchestrator', 60, measure)).toBe('orchestrator');
    expect(fitPlateLabel('talep-arastirma-codex', 60, measure)).toBe('talep-arast…');
    expect(measure(fitPlateLabel('talep-arastirma-codex', 60, measure))).toBeLessThanOrEqual(60);
    // Multi-byte names are cut on characters, not code units.
    expect(fitPlateLabel('çğüşıöçğüşıö-ajan', 30, measure)).toBe('çğüşı…');
    expect(fitPlateLabel('abc', 2, measure)).toBe('…');
  });

  it('builds the canvas aria-label from desks, statuses and pending approvals', () => {
    expect(officeAriaLabel([{ deskNo: 0, name: 'orchestrator', status: 'busy' }], [], 0)).toBe(
      'Masa 0 orchestrator çalışıyor; onay bekleyen yok',
    );
    expect(
      officeAriaLabel(
        [
          { deskNo: 0, name: 'orchestrator', status: 'idle' },
          { deskNo: 1, name: 'agy', status: 'waiting_approval' },
          { deskNo: 2, name: 'codex', status: 'busy', limited: true },
        ],
        ['agy'],
        3,
      ),
    ).toBe(
      'Masa 0 orchestrator boşta, Masa 1 agy onay bekliyor, Masa 2 codex kota doldu; 3 ajan daha listede; onay bekleyen: agy',
    );
    expect(officeAriaLabel([], [], 0)).toBe('Sahnede ajan yok; onay bekleyen yok');
  });
});

describe('Orknex read-only local UI panel', () => {
  let tempRoot: string;
  let home: string;
  let workDir: string;
  let tmux: MockTmuxClient;
  let handle: PanelServerHandle | undefined;

  beforeEach(() => {
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'orknex-panel-'));
    home = path.join(tempRoot, 'home');
    workDir = path.join(tempRoot, 'workspace');
    fs.mkdirSync(workDir, { recursive: true });
    initOrknexHome(home, workDir);
    tmux = new MockTmuxClient(IDLE_SCREEN);
  });

  afterEach(async () => {
    if (handle) {
      await handle.close();
      handle = undefined;
    }
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  function makeContext(): OrknexContext {
    return createContext({
      home,
      tmux,
      notifier: new NoopNotifier(),
    });
  }

  it('binds strictly to 127.0.0.1, serves hardened HTML/CSP, rejects non-GET and invalid Host, and streams redacted snapshots without flooding audit_log', async () => {
    const setupCtx = makeContext();
    let mainId: string;
    try {
      const main = startAgent(setupCtx, OPERATOR, { cwd: workDir, name: 'main' }, generateRequestId());
      mainId = main.agentId;
      const row = setupCtx.db
        .prepare('SELECT tmux_session FROM agents WHERE id = ?')
        .get(mainId) as { tmux_session: string };
      tmux.setSessionScreen(row.tmux_session, APPROVAL_WITH_SECRET_SCREEN);

      sendMessage(
        setupCtx,
        OPERATOR,
        {
          to: mainId,
          body: 'Handle secret sk-ant-secretvalue1234567890abcdef safely',
          idempotencyKey: 'ui-msg-1',
        },
        generateRequestId(),
      );
    } finally {
      setupCtx.close();
    }

    handle = await startPanelServer({
      home,
      port: 0,
      pollMs: 500,
      ctxFactory: makeContext,
    });
    authCookie = handle.cookie;

    expect(handle.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);

    // 1. /health endpoint
    const healthRes = await httpGetRaw(handle.port, '/health');
    expect(healthRes.status).toBe(200);
    const healthJson = JSON.parse(healthRes.body) as { status: string; checks: { db: string } };
    expect(healthJson.status).toBe('ok');
    expect(healthJson.checks.db).toBe('ok');

    // 2. HTML document + unique CSP nonces + security headers + zero unsafe DOM sinks
    const html1 = await httpGetRaw(handle.port, '/');
    const html2 = await httpGetRaw(handle.port, '/');
    expect(html1.status).toBe(200);
    expect(html1.headers['content-type']).toContain('text/html');
    // The panel stays read-only: stopping everything is a copy-the-command button, not a mutating endpoint.
    expect(html1.body).toContain('id="copy-stop-all-btn"');
    expect(html1.body).toContain("copyText('orknex stop --all'");
    expect(html1.headers['x-frame-options']).toBe('DENY');
    expect(html1.headers['x-content-type-options']).toBe('nosniff');

    const csp1 = String(html1.headers['content-security-policy'] ?? '');
    const csp2 = String(html2.headers['content-security-policy'] ?? '');
    expect(csp1).toContain("object-src 'none'");
    expect(csp1).toContain("frame-ancestors 'none'");
    expect(csp1).not.toBe(csp2);

    expect(html1.body).toContain('[hidden]');
    expect(html1.body).toContain('Animasyonu duraklat');
    expect(html1.body).toContain('<meta name="color-scheme" content="dark">');
    expect(html1.body).not.toContain('innerHTML');
    expect(html1.body).not.toContain('outerHTML');
    expect(html1.body).not.toContain('document.write');
    expect(html1.body).toContain('ork claude orchestrator --model opus');
    expect(html1.body).toContain('Pencereyi kapatma; arka plana almak için Ctrl+b sonra d.');
    expect(html1.body).toContain('Yükleniyor…');
    expect(html1.body).toContain('<h1>Orknex Stage</h1>');
    expect(html1.body).toContain('Canlı sahne');
    expect(html1.body).not.toContain('now-approve-btn');
    expect(html1.body).toContain('aria-label="Terminal satır sayısı"');
    expect(html1.body).toContain('aria-label="30 satır"');
    expect(html1.body).toContain('aria-label="60 satır"');
    expect(html1.body).toContain('aria-label="100 satır"');
    expect(html1.body).toContain("return 'orknex approvals'");
    expect(html1.body).toContain("'orknex approve ' + agent.name + ' --code ' + pending.code");
    expect(html1.body).toContain('uyandırılmadı — orknex setup-grok');
    expect(html1.body).toContain('uyandırılmadı — orknex setup-agy');
    expect(html1.body).toContain('operatör kutusunda');
    expect(html1.body).toContain("return 'uyandırılmadı'");
    expect(html1.body).not.toContain('teslim edildi');
    expect(html1.body).toContain('Ekran okunamadı. orknex attach ');
    expect(html1.body).toContain('Çok fazla sekme açık olabilir (en fazla 8)');
    expect(html1.body).toContain("textContent = 'listede'");
    // UI/UX review: a calm "nobody waits" pill, open tasks first, plain labels, shared pure helpers.
    expect(html1.body).toContain('id="approval-pill">Onay bekleyen yok</span>');
    expect(html1.body).toContain("'Oturum beklenenden uzun sürüyor'");
    expect(html1.body).toContain('Ajan çalışmaya devam ediyor.');
    expect(html1.body).not.toContain('süre aşıldı');
    expect(html1.body).not.toContain('BOŞ MASA');
    expect(html1.body).toContain("'Cevaplananlar'");
    expect(html1.body).toContain("'eskileri göster ('");
    expect(html1.body).toContain("'Dağıtılan görevler arasında açık iş yok.'");
    expect(html1.body).toContain('Ajan yok. Toplantı da yok.');
    expect(html1.body).toContain('function groupPanelTasks(');
    expect(html1.body).toContain('function fitPlateLabel(');
    expect(html1.body).toContain('function officeAriaLabel(');
    expect(html1.body).not.toContain('max-width: 1840px');

    const scriptMatch = html1.body.match(/<script[^>]*>([\s\S]*?)<\/script>/);
    expect(scriptMatch?.[1]).toBeTruthy();
    expect(() => new Function(scriptMatch![1]!)).not.toThrow();

    // 3. Reject non-GET methods (read-only) and invalid Host headers (DNS rebinding guard)
    const postRes = await httpGetRaw(handle.port, '/api/snapshot', { method: 'POST' });
    expect(postRes.status).toBe(405);

    const badHostRes = await httpGetRaw(handle.port, '/api/snapshot', {
      headers: { Host: 'evil.example.com' },
    });
    expect(badHostRes.status).toBe(403);

    // Cross-site browser requests are refused; same-origin and plain GETs still work.
    const crossSite = await httpGetRaw(handle.port, '/api/snapshot', {
      headers: { 'Sec-Fetch-Site': 'cross-site' },
    });
    expect(crossSite.status).toBe(403);
    const evilOrigin = await httpGetRaw(handle.port, '/api/snapshot', {
      headers: { Origin: 'http://evil.example.com' },
    });
    expect(evilOrigin.status).toBe(403);
    const sameOrigin = await httpGetRaw(handle.port, '/api/snapshot', {
      headers: { Origin: `http://127.0.0.1:${handle.port}`, 'Sec-Fetch-Site': 'same-origin' },
    });
    expect(sameOrigin.status).toBe(200);
    const plainGet = await httpGetRaw(handle.port, '/api/snapshot');
    expect(plainGet.status).toBe(200);
    // A healthy background tracker reports no stall.
    expect((JSON.parse(plainGet.body) as { trackerStalledSince?: string | null }).trackerStalledSince).toBeNull();
    // Another localhost port is "same-site" for browsers (an <img> there sends no Origin): refused.
    const sameSite = await httpGetRaw(handle.port, '/api/snapshot', { headers: { 'Sec-Fetch-Site': 'same-site' } });
    expect(sameSite.status).toBe(403);
    // HEAD on the event stream answers and closes instead of holding a stream open.
    const headEvents = await httpGetRaw(handle.port, '/api/events', { method: 'HEAD' });
    expect(headEvents.status).toBe(200);
    // A link click into the static page from another site is allowed; the same navigation to /api is not.
    const navHeaders = {
      'Sec-Fetch-Site': 'cross-site',
      'Sec-Fetch-Mode': 'navigate',
      'Sec-Fetch-Dest': 'document',
    };
    expect((await httpGetRaw(handle.port, '/', { headers: navHeaders })).status).toBe(200);
    expect((await httpGetRaw(handle.port, '/api/snapshot', { headers: navHeaders })).status).toBe(
      403,
    );

    // 4. Snapshot returns waiting_approval + redacted screen & messages, without adding passive audit rows
    const beforeAuditCtx = makeContext();
    const auditBefore = (
      beforeAuditCtx.db.prepare('SELECT COUNT(*) AS cnt FROM audit_log').get() as { cnt: number }
    ).cnt;
    beforeAuditCtx.close();

    const snapRes = await httpGetRaw(handle.port, '/api/snapshot?lines=20');
    expect(snapRes.status).toBe(200);
    const snap = JSON.parse(snapRes.body) as PanelSnapshot;
    expect(snap.agents).toHaveLength(1);
    expect(snap.agents[0]?.name).toBe('main');
    expect(snap.agents[0]?.status).toBe('waiting_approval');
    expect(snap.tmuxSocket).toBeTruthy();
    expect(snap.selectedScreen?.lines).toBeLessThanOrEqual(20);
    expect(snap.selectedScreen?.redacted).toBe(true);
    expect(snap.selectedScreen?.text).toContain('[REDACTED:anthropic_key]');
    expect(snap.selectedScreen?.text).not.toContain('sk-ant-secretvalue1234567890abcdef');
    expect(snap.messages[0]?.body).toContain('[REDACTED:anthropic_key]');
    expect(snap.messages[0]?.body).not.toContain('sk-ant-secretvalue1234567890abcdef');
    expect(snap.pendingApprovals).toHaveLength(1);
    expect(snap.pendingApprovals[0]?.name).toBe('main');
    expect(snap.pendingApprovals[0]?.question).toBe('Do you want to proceed?');
    expect(snap.pendingApprovals[0]?.explanation.risk).toMatch(/^Risk: /);
    // A masked prompt cannot be answered from outside the agent window.
    expect(snap.pendingApprovals[0]?.code).toBeNull();
    expect(snap.pendingApprovals[0]?.prompt).toContain('[REDACTED:anthropic_key]');
    expect(snap.pendingApprovals[0]?.prompt).not.toContain('sk-ant-secretvalue1234567890abcdef');
    const approvalCtx = makeContext();
    try {
      const listed = listPendingApprovals(approvalCtx);
      expect(listed[0]?.code).toBe(snap.pendingApprovals[0]?.code);
    } finally {
      approvalCtx.close();
    }

    const afterAuditCtx = makeContext();
    const auditAfter = (
      afterAuditCtx.db.prepare('SELECT COUNT(*) AS cnt FROM audit_log').get() as { cnt: number }
    ).cnt;
    afterAuditCtx.close();
    expect(auditAfter).toBe(auditBefore);

    // 5. SSE /api/events emits initial snapshot event cleanly
    const ssePayload = await new Promise<string>((resolve, reject) => {
      const req = http.get(
        {
          host: '127.0.0.1',
          port: handle!.port,
          path: '/api/events',
          headers: { Cookie: authCookie },
        },
        (res) => {
          expect(res.statusCode).toBe(200);
          expect(res.headers['content-type']).toContain('text/event-stream');
          let buf = '';
          res.on('data', (chunk: Buffer) => {
            buf += chunk.toString('utf8');
            if (buf.includes('\n\n')) {
              req.destroy();
              resolve(buf);
            }
          });
        },
      );
      req.on('error', reject);
    });

    expect(ssePayload).toContain('event: snapshot\n');
    expect(ssePayload).toContain('"name":"main"');
  });

  it('tracks live pane activity to show busy during streaming output without overriding waiting_approval', () => {
    let nowMs = Date.parse('2026-11-24T12:00:00Z');
    const setupCtx = createContext({
      home,
      tmux,
      notifier: new NoopNotifier(),
      now: () => new Date(nowMs),
    });

    const paneActivity: PaneActivityMap = new Map();
    try {
      const streamingAgent = startAgent(
        setupCtx,
        OPERATOR,
        { cwd: workDir, name: 'streamer' },
        generateRequestId(),
      );
      const approvalAgent = startAgent(
        setupCtx,
        OPERATOR,
        { cwd: workDir, name: 'approver' },
        generateRequestId(),
      );

      const sessions = setupCtx.db
        .prepare('SELECT id, tmux_session FROM agents')
        .all() as Array<{ id: string; tmux_session: string }>;
      const streamSession = sessions.find((s) => s.id === streamingAgent.agentId)!.tmux_session;
      const approvalSession = sessions.find((s) => s.id === approvalAgent.agentId)!.tmux_session;

      tmux.setSessionScreen(approvalSession, APPROVAL_WITH_SECRET_SCREEN);

      // 1. First snapshot seeds hashes -> steady-state idle stays idle
      const s1 = buildPanelSnapshot(setupCtx, { paneActivity, activityWindowMs: 3500 });
      expect(s1.agents.find((a) => a.id === streamingAgent.agentId)?.status).toBe('idle');
      expect(s1.agents.find((a) => a.id === approvalAgent.agentId)?.status).toBe('waiting_approval');

      // 2. Pane text streams new tokens while bottom chrome remains idle -> promoted to busy
      nowMs += 1000;
      tmux.setSessionScreen(streamSession, `Streaming line 1...\n${IDLE_SCREEN}`);
      tmux.setSessionScreen(approvalSession, `More text...\n${APPROVAL_WITH_SECRET_SCREEN}`);
      const s2 = buildPanelSnapshot(setupCtx, { paneActivity, activityWindowMs: 3500 });
      expect(s2.agents.find((a) => a.id === streamingAgent.agentId)?.status).toBe('busy');
      expect(s2.agents.find((a) => a.id === approvalAgent.agentId)?.status).toBe('waiting_approval');

      // 3. After activityWindowMs elapses with no new output -> returns to idle
      nowMs += 4000;
      const s3 = buildPanelSnapshot(setupCtx, { paneActivity, activityWindowMs: 3500 });
      expect(s3.agents.find((a) => a.id === streamingAgent.agentId)?.status).toBe('idle');
    } finally {
      setupCtx.close();
    }
  });

  it('run preview prefers the pending inbox message over the wake nudge', () => {
    let nowMs = Date.parse('2026-11-24T13:10:00Z');
    const setupCtx = createContext({ home, tmux, notifier: new NoopNotifier(), now: () => new Date(nowMs) });
    const paneActivity: PaneActivityMap = new Map();
    try {
      const worker = startAgent(setupCtx, OPERATOR, { cwd: workDir, name: 'woken' }, generateRequestId());
      const row = setupCtx.db
        .prepare('SELECT tmux_session FROM agents WHERE id = ?')
        .get(worker.agentId) as { tmux_session: string };
      setupCtx.db
        .prepare(
          "INSERT INTO messages (id, from_key, from_label, to_agent_id, body, status, idempotency_key, wake_status, created_at) VALUES ('msg_pv1', 'operator', 'operator', ?, 'Summarize README key sk-ant-secretvalue1234567890abcdef', 'pending', 'k1', 'sent', ?)",
        )
        .run(worker.agentId, new Date(nowMs).toISOString());
      buildPanelSnapshot(setupCtx, { paneActivity, activityWindowMs: 3500 });
      nowMs += 2000;
      tmux.setSessionScreen(row.tmux_session, '› You have unread orknex messages. Call the inbox_read MCP tool, handle the request, reply via agent_send (set replyTo to the messageId you answer), and mark processed messages with inbox_ack.\nRunning task · esc to interrupt');
      buildPanelSnapshot(setupCtx, { paneActivity, activityWindowMs: 3500 });
      nowMs += 2500;
      const snap = buildPanelSnapshot(setupCtx, { paneActivity, activityWindowMs: 3500 });
      const preview = snap.runs[0]?.promptPreview ?? '';
      expect(preview).toContain('operator: Summarize README');
      expect(preview).not.toContain('sk-ant-secretvalue1234567890abcdef');
    } finally {
      setupCtx.close();
    }
  });

  it('records agent_runs lifecycle (start, waiting_approval, finish, duration, redacted prompt) with zero passive audit rows', () => {
    let nowMs = Date.parse('2026-11-24T12:10:00Z');
    const setupCtx = createContext({
      home,
      tmux,
      notifier: new NoopNotifier(),
      now: () => new Date(nowMs),
    });

    const paneActivity: PaneActivityMap = new Map();
    try {
      const worker = startAgent(
        setupCtx,
        OPERATOR,
        { cwd: workDir, name: 'runner' },
        generateRequestId(),
      );
      const row = setupCtx.db
        .prepare('SELECT tmux_session FROM agents WHERE id = ?')
        .get(worker.agentId) as { tmux_session: string };

      const auditBefore = (
        setupCtx.db.prepare('SELECT COUNT(*) AS cnt FROM audit_log').get() as { cnt: number }
      ).cnt;

      // Seed idle snapshot
      buildPanelSnapshot(setupCtx, { paneActivity, activityWindowMs: 3500 });

      // Transition to busy with prompt containing a secret
      nowMs += 2000;
      tmux.setSessionScreen(
        row.tmux_session,
        '› Analyze API key sk-ant-secretvalue1234567890abcdef carefully\nRunning task · esc to interrupt',
      );
      // A single busy poll (e.g. typing in an attached session) must not open a run.
      const firstBusySnap = buildPanelSnapshot(setupCtx, { paneActivity, activityWindowMs: 3500 });
      expect(firstBusySnap.runs).toHaveLength(0);

      // Busy persisting for 2.5 s of wall clock opens the run.
      nowMs += 2500;
      const runStartSnap = buildPanelSnapshot(setupCtx, { paneActivity, activityWindowMs: 3500 });
      expect(runStartSnap.runs).toHaveLength(1);
      expect(runStartSnap.runs[0]?.status).toBe('running');
      expect(runStartSnap.runs[0]?.endedAt).toBeNull();
      expect(runStartSnap.runs[0]?.promptPreview).toContain('[REDACTED:anthropic_key]');
      expect(runStartSnap.runs[0]?.promptPreview).not.toContain('sk-ant-secretvalue1234567890abcdef');

      // Pause on approval keeps the same run open with waiting_approval status
      nowMs += 5000;
      tmux.setSessionScreen(row.tmux_session, APPROVAL_WITH_SECRET_SCREEN);
      const waitSnap = buildPanelSnapshot(setupCtx, { paneActivity, activityWindowMs: 3500 });
      expect(waitSnap.runs).toHaveLength(1);
      expect(waitSnap.runs[0]?.id).toBe(runStartSnap.runs[0]?.id);
      expect(waitSnap.runs[0]?.status).toBe('waiting_approval');

      // Resume busy then finish to idle -> single completed run with durationSec >= 10
      nowMs += 5000;
      tmux.setSessionScreen(row.tmux_session, 'Running...\nesc to interrupt');
      buildPanelSnapshot(setupCtx, { paneActivity, activityWindowMs: 3500 });

      nowMs += 10000;
      const idleFromMs = nowMs;
      tmux.setSessionScreen(row.tmux_session, `Done answer\n${IDLE_SCREEN}`);
      // The first idle poll after busy is the baseline (no fake activity), but the run stays open
      // through the idle grace period so a slow model's pause does not split one task in two.
      const stillBusySnap = buildPanelSnapshot(setupCtx, { paneActivity, activityWindowMs: 3500 });
      expect(stillBusySnap.runs[0]?.status).toBe('running');

      nowMs += 4000;
      expect(
        buildPanelSnapshot(setupCtx, { paneActivity, activityWindowMs: 3500 }).runs[0]?.status,
      ).toBe('running');

      nowMs += 1000;
      const doneSnap = buildPanelSnapshot(setupCtx, { paneActivity, activityWindowMs: 3500 });
      expect(doneSnap.runs).toHaveLength(1);
      expect(doneSnap.runs[0]?.status).toBe('completed');
      // Start = first busy observation, end = first idle observation (grace never inflates it).
      expect(doneSnap.runs[0]?.startedAt).toBe(new Date(Date.parse('2026-11-24T12:10:02Z')).toISOString());
      expect(doneSnap.runs[0]?.endedAt).toBe(new Date(idleFromMs).toISOString());
      expect(doneSnap.runs[0]?.durationSec).toBe(Math.round((idleFromMs - Date.parse('2026-11-24T12:10:02Z')) / 1000));

      const auditAfter = (
        setupCtx.db.prepare('SELECT COUNT(*) AS cnt FROM audit_log').get() as { cnt: number }
      ).cnt;
      expect(auditAfter).toBe(auditBefore);
    } finally {
      setupCtx.close();
    }
  });
  it('caps live panel connections and serves extra tabs a 503', async () => {
    handle = await startPanelServer({ home, port: 0, pollMs: 500, ctxFactory: makeContext });
    authCookie = handle.cookie;
    const open: http.ClientRequest[] = [];
    const statuses: number[] = [];
    try {
      const bodies: string[] = [];
      for (let i = 0; i < 9; i += 1) {
        const result = await new Promise<{ status: number; body: string }>((resolve, reject) => {
          const req = http.get({ host: '127.0.0.1', port: handle!.port, path: '/api/events', headers: { Cookie: authCookie } }, (res) => {
            const status = res.statusCode ?? 0;
            if (status === 200) {
              resolve({ status, body: '' });
              return;
            }
            const chunks: Buffer[] = [];
            res.on('data', (chunk: Buffer) => chunks.push(chunk));
            res.on('end', () => {
              resolve({ status, body: Buffer.concat(chunks).toString('utf8') });
            });
          });
          req.on('error', reject);
          open.push(req);
        });
        statuses.push(result.status);
        bodies.push(result.body);
      }
      const check = await httpGetRaw(handle.port, '/api/events?check=1');
      expect(check.status).toBe(503);
      expect(bodies[8]).toContain('Çok fazla sekme açık olabilir (en fazla 8)');
    } finally {
      for (const req of open) req.destroy();
    }
    expect(statuses.slice(0, 8).every((code) => code === 200)).toBe(true);
    expect(statuses[8]).toBe(503);
  });

  it('marks an unanswerable prompt with no code and keeps not_attempted wakes distinguishable', () => {
    const setupCtx = makeContext();
    try {
      const grok = startAgent(setupCtx, OPERATOR, { cwd: workDir, name: 'g1', cli: 'grok' }, generateRequestId());
      const row = setupCtx.db.prepare('SELECT tmux_session FROM agents WHERE id = ?').get(grok.agentId) as {
        tmux_session: string;
      };
      setupCtx.db
        .prepare("UPDATE agents SET created_at = ? WHERE id = ?")
        .run('2020-01-01T00:00:00.000Z', grok.agentId);
      tmux.setSessionScreen(row.tmux_session, 'press any key to continue\n(not a numbered menu)');
      sendMessage(
        setupCtx,
        OPERATOR,
        { to: 'g1', body: 'hello grok', idempotencyKey: 'wake-grok-1' },
        generateRequestId(),
      );
      sendMessage(
        setupCtx,
        { kind: 'agent', id: grok.agentId, label: 'g1', depth: 0 },
        { to: 'operator', body: 'note for the operator', idempotencyKey: 'op-1' },
        generateRequestId(),
      );
      const snap = buildPanelSnapshot(setupCtx);
      expect(snap.pendingApprovals).toEqual([
        expect.objectContaining({ name: 'g1', code: null, question: null }),
      ]);
      const toGrok = snap.messages.find((m) => m.toName === 'g1');
      const toOp = snap.messages.find((m) => m.toAgentId === 'operator');
      expect(toGrok?.wakeStatus).toBe('not_attempted');
      expect(snap.agents.find((a) => a.id === grok.agentId)?.cli).toBe('grok');
      expect(toOp?.wakeStatus).toBe('not_attempted');
      expect(toOp?.toAgentId).toBe('operator');
    } finally {
      setupCtx.close();
    }
  });

  it('keeps one run for a slow model whose screen looks idle between turns while its task is unacked', () => {
    let nowMs = Date.parse('2026-11-25T09:07:50Z');
    const setupCtx = createContext({ home, tmux, notifier: new NoopNotifier(), now: () => new Date(nowMs) });
    const paneActivity: PaneActivityMap = new Map();
    try {
      const worker = startAgent(setupCtx, OPERATOR, { cwd: workDir, name: 'slow' }, generateRequestId());
      const row = setupCtx.db
        .prepare('SELECT tmux_session FROM agents WHERE id = ?')
        .get(worker.agentId) as { tmux_session: string };
      const poll = () => buildPanelSnapshot(setupCtx, { paneActivity, activityWindowMs: 3500 });
      poll();
      sendMessage(setupCtx, OPERATOR, { to: 'slow', body: 'count rules/', idempotencyKey: 'slow-1' }, generateRequestId());

      tmux.setSessionScreen(row.tmux_session, 'Working (1s • esc to interrupt)');
      poll();
      nowMs += 3000;
      expect(poll().runs).toHaveLength(1);

      // 30 s of idle-looking chrome while the gateway thinks: the task is still unacked.
      tmux.setSessionScreen(row.tmux_session, `thinking...\n${IDLE_SCREEN}`);
      for (let i = 0; i < 20; i += 1) {
        nowMs += 1500;
        expect(poll().runs[0]?.status).toBe('running');
      }
      tmux.setSessionScreen(row.tmux_session, 'Working (2s • esc to interrupt)');
      nowMs += 1500;
      poll();

      // Worker acks its task and goes idle: the same single run completes after the grace period.
      setupCtx.db.prepare("UPDATE messages SET status = 'acked' WHERE to_agent_id = ?").run(worker.agentId);
      nowMs += 1500;
      tmux.setSessionScreen(row.tmux_session, `done\n${IDLE_SCREEN}`);
      const idleFromMs = nowMs;
      poll();
      nowMs += 6000;
      const done = poll();
      expect(done.runs).toHaveLength(1);
      expect(done.runs[0]?.status).toBe('completed');
      expect(done.runs[0]?.endedAt).toBe(new Date(idleFromMs).toISOString());
    } finally {
      setupCtx.close();
    }
  });

  it('gives a new task that arrives during the idle grace its own run', () => {
    let nowMs = Date.parse('2026-11-25T11:00:00Z');
    const setupCtx = createContext({ home, tmux, notifier: new NoopNotifier(), now: () => new Date(nowMs) });
    const paneActivity: PaneActivityMap = new Map();
    try {
      const worker = startAgent(setupCtx, OPERATOR, { cwd: workDir, name: 'quick' }, generateRequestId());
      const row = setupCtx.db
        .prepare('SELECT tmux_session FROM agents WHERE id = ?')
        .get(worker.agentId) as { tmux_session: string };
      const poll = () => buildPanelSnapshot(setupCtx, { paneActivity, activityWindowMs: 3500 });
      poll();
      tmux.setSessionScreen(row.tmux_session, 'Working (1s • esc to interrupt)');
      poll();
      nowMs += 3000;
      expect(poll().runs).toHaveLength(1);
      // Task A done: idle starts.
      tmux.setSessionScreen(row.tmux_session, `a done\n${IDLE_SCREEN}`);
      nowMs += 1000;
      const idleFromMs = nowMs;
      poll();
      // Task B arrives 1 s later and the agent is busy again inside the 5 s grace.
      nowMs += 1000;
      sendMessage(setupCtx, OPERATOR, { to: 'quick', body: 'task B', idempotencyKey: 'qb' }, generateRequestId());
      nowMs += 1000;
      tmux.setSessionScreen(row.tmux_session, 'Working (1s • esc to interrupt)');
      const snap = poll();
      expect(snap.runs).toHaveLength(2);
      const [newer, older] = snap.runs;
      expect(older?.status).toBe('completed');
      expect(older?.endedAt).toBe(new Date(idleFromMs).toISOString());
      expect(newer?.status).toBe('running');
      expect(newer?.promptPreview).toContain('task B');
    } finally {
      setupCtx.close();
    }
  });

  it('closes a run of an agent that never acks after the 90 s cap, ending at the first idle observation', () => {
    let nowMs = Date.parse('2026-11-25T13:00:00Z');
    const setupCtx = createContext({ home, tmux, notifier: new NoopNotifier(), now: () => new Date(nowMs) });
    const paneActivity: PaneActivityMap = new Map();
    try {
      const worker = startAgent(setupCtx, OPERATOR, { cwd: workDir, name: 'noack' }, generateRequestId());
      const row = setupCtx.db
        .prepare('SELECT tmux_session FROM agents WHERE id = ?')
        .get(worker.agentId) as { tmux_session: string };
      const poll = () => buildPanelSnapshot(setupCtx, { paneActivity, activityWindowMs: 3500 });
      poll();
      sendMessage(setupCtx, OPERATOR, { to: 'noack', body: 'never acked', idempotencyKey: 'na' }, generateRequestId());
      tmux.setSessionScreen(row.tmux_session, 'Working (1s • esc to interrupt)');
      poll();
      nowMs += 3000;
      poll();
      tmux.setSessionScreen(row.tmux_session, `done\n${IDLE_SCREEN}`);
      nowMs += 1000;
      const idleFromMs = nowMs;
      poll();
      nowMs += 60_000;
      expect(poll().runs[0]?.status).toBe('running');
      nowMs += 30_000;
      const snap = poll();
      expect(snap.runs[0]?.status).toBe('completed');
      expect(snap.runs[0]?.endedAt).toBe(new Date(idleFromMs).toISOString());
    } finally {
      setupCtx.close();
    }
  });

  it('pairs an operator task with the worker reply sent to the operator inbox', () => {
    let nowMs = Date.parse('2026-11-25T14:00:00Z');
    const setupCtx = createContext({ home, tmux, notifier: new NoopNotifier(), now: () => new Date(nowMs) });
    try {
      const worker = startAgent(setupCtx, OPERATOR, { cwd: workDir, name: 'opw' }, generateRequestId());
      const workerCaller: CallerContext = { kind: 'agent', id: worker.agentId, label: 'opw', depth: 0 };
      sendMessage(setupCtx, OPERATOR, { to: 'opw', body: 'operator asks', idempotencyKey: 'oa' }, generateRequestId());
      nowMs += 9_000;
      sendMessage(setupCtx, workerCaller, { to: 'operator', body: 'operator answer', idempotencyKey: 'oan' }, generateRequestId());
      const task = buildPanelSnapshot(setupCtx).tasks.find((t) => t.body === 'operator asks');
      expect(task?.fromAgentId).toBeNull();
      expect(task?.reply?.body).toBe('operator answer');
      expect(task?.answeredInSec).toBe(9);
    } finally {
      setupCtx.close();
    }
  });

  it('credits a late answer to the task it names (replyTo) and flags timing guesses as uncertain', () => {
    let nowMs = Date.parse('2026-11-25T15:00:00Z');
    const setupCtx = createContext({ home, tmux, notifier: new NoopNotifier(), now: () => new Date(nowMs) });
    try {
      const boss = startAgent(setupCtx, OPERATOR, { cwd: workDir, name: 'boss3' }, generateRequestId());
      const helper = startAgent(setupCtx, OPERATOR, { cwd: workDir, name: 'helper3' }, generateRequestId());
      const bossCaller: CallerContext = { kind: 'agent', id: boss.agentId, label: 'boss3', depth: 0 };
      const helperCaller: CallerContext = { kind: 'agent', id: helper.agentId, label: 'helper3', depth: 1 };

      const a = sendMessage(setupCtx, bossCaller, { to: 'helper3', body: 'task A', idempotencyKey: 'a' }, generateRequestId());
      nowMs += 1000;
      sendMessage(setupCtx, bossCaller, { to: 'helper3', body: 'task B', idempotencyKey: 'b' }, generateRequestId());
      nowMs += 1000;
      // The answer to A arrives after B was sent: replyTo pins it to A.
      sendMessage(setupCtx, helperCaller, { to: 'boss3', body: 'answer A', idempotencyKey: 'ra', replyTo: a.messageId }, generateRequestId());
      nowMs += 1000;
      // An answer without replyTo is a timing guess; with A... answered, B is the only open task.
      sendMessage(setupCtx, helperCaller, { to: 'boss3', body: 'answer B', idempotencyKey: 'rb' }, generateRequestId());

      let tasks = buildPanelSnapshot(setupCtx).tasks.filter((t) => t.toName === 'helper3');
      const taskA = tasks.find((t) => t.body === 'task A');
      const taskB = tasks.find((t) => t.body === 'task B');
      expect(taskA?.reply?.body).toBe('answer A');
      expect(taskA?.replyMatch).toBe('explicit');
      expect(taskB?.reply?.body).toBe('answer B');
      expect(taskB?.replyMatch).toBe('guess');
      expect(taskB?.replyUncertain).toBe(false);
      expect(tasks.some((t) => t.body.startsWith('answer'))).toBe(false);

      // Two open tasks, one unlinked answer: the guess goes to the OLDEST open task and is flagged.
      nowMs += 1000;
      sendMessage(setupCtx, bossCaller, { to: 'helper3', body: 'task C', idempotencyKey: 'c' }, generateRequestId());
      nowMs += 1000;
      sendMessage(setupCtx, bossCaller, { to: 'helper3', body: 'task D', idempotencyKey: 'd' }, generateRequestId());
      nowMs += 1000;
      sendMessage(setupCtx, helperCaller, { to: 'boss3', body: 'answer ?', idempotencyKey: 'rq' }, generateRequestId());
      tasks = buildPanelSnapshot(setupCtx).tasks;
      const taskC = tasks.find((t) => t.body === 'task C');
      expect(taskC?.reply?.body).toBe('answer ?');
      expect(taskC?.replyUncertain).toBe(true);
      expect(tasks.find((t) => t.body === 'task D')?.reply).toBeNull();

      // Reusing a key for a different answer is an error, not a silent no-op.
      expect(() =>
        sendMessage(setupCtx, helperCaller, { to: 'boss3', body: 'answer A again', idempotencyKey: 'rb', replyTo: a.messageId }, generateRequestId()),
      ).toThrowError(/already used for a different message/);

      // replyTo must name a message this recipient sent the caller.
      expect(() =>
        sendMessage(setupCtx, helperCaller, { to: 'operator', body: 'x', idempotencyKey: 'bad', replyTo: a.messageId }, generateRequestId()),
      ).toThrowError(/replyTo must be/);
    } finally {
      setupCtx.close();
    }
  });

  it('pairs correctly around explicit answers, self-note chains and same-millisecond messages', () => {
    let nowMs = Date.parse('2026-11-25T16:00:00Z');
    const setupCtx = createContext({ home, tmux, notifier: new NoopNotifier(), now: () => new Date(nowMs) });
    try {
      const a = startAgent(setupCtx, OPERATOR, { cwd: workDir, name: 'pa' }, generateRequestId());
      const b = startAgent(setupCtx, OPERATOR, { cwd: workDir, name: 'pb' }, generateRequestId());
      const ac: CallerContext = { kind: 'agent', id: a.agentId, label: 'pa', depth: 0 };
      const bc: CallerContext = { kind: 'agent', id: b.agentId, label: 'pb', depth: 0 };

      // A (the opener) gives a task; B asks a question, A answers it explicitly; B's "done" answers the task.
      sendMessage(setupCtx, ac, { to: 'pb', body: 'do this', idempotencyKey: 'do' }, generateRequestId());
      nowMs += 1000;
      const q = sendMessage(setupCtx, bc, { to: 'pa', body: 'question?', idempotencyKey: 'q' }, generateRequestId());
      nowMs += 1000;
      sendMessage(setupCtx, ac, { to: 'pb', body: 'answer to question', idempotencyKey: 'ans', replyTo: q.messageId }, generateRequestId());
      nowMs += 1000;
      sendMessage(setupCtx, bc, { to: 'pa', body: 'done', idempotencyKey: 'done' }, generateRequestId());

      // A self-note chain: the second note names the first.
      nowMs += 1000;
      const n1 = sendMessage(setupCtx, ac, { to: 'pa', body: 'note 1', idempotencyKey: 'n1' }, generateRequestId());
      nowMs += 1000;
      sendMessage(setupCtx, ac, { to: 'pa', body: 'note 2', idempotencyKey: 'n2', replyTo: n1.messageId }, generateRequestId());

      // Same millisecond both ways must not loop or throw.
      nowMs += 1000;
      sendMessage(setupCtx, ac, { to: 'pb', body: 'tie A', idempotencyKey: 't1' }, generateRequestId());
      sendMessage(setupCtx, bc, { to: 'pa', body: 'tie B', idempotencyKey: 't2' }, generateRequestId());

      const tasks = buildPanelSnapshot(setupCtx).tasks;
      const bodies = tasks.map((t) => t.body);
      expect(tasks.find((t) => t.body === 'do this')?.reply?.body).toBe('done');
      expect(tasks.find((t) => t.body === 'question?')?.reply?.body).toBe('answer to question');
      expect(bodies).not.toContain('done');
      expect(bodies).not.toContain('answer to question');
      expect(bodies).toEqual(expect.arrayContaining(['note 1', 'note 2']));
      // Same-millisecond order is decided by id: either message may be the task, the other its answer.
      const tieTask = tasks.find((t) => t.body === 'tie A' || t.body === 'tie B');
      expect(tieTask).toBeDefined();
      // Id order decides: "tie A" first -> it is a task answered by "tie B"; "tie B" first -> both are
      // tasks (pa opened the conversation, so its messages are always tasks). Nothing else is valid.
      const tieRows = tasks.filter((t) => t.body === 'tie A' || t.body === 'tie B');
      if (tieRows.length === 1) {
        expect(tieRows[0]?.body).toBe('tie A');
        expect(tieRows[0]?.reply?.body).toBe('tie B');
      } else {
        expect(tieRows.map((t) => t.body).sort()).toEqual(['tie A', 'tie B']);
        expect(tieRows.every((t) => t.reply === null || t.reply === undefined)).toBe(true);
      }
    } finally {
      setupCtx.close();
    }
  });

  it('treats a parent message as a task, answers FIFO, and skips tasks acked without an answer', () => {
    let nowMs = Date.parse('2026-11-25T17:00:00Z');
    const setupCtx = createContext({ home, tmux, notifier: new NoopNotifier(), now: () => new Date(nowMs) });
    try {
      const orch = startAgent(setupCtx, OPERATOR, { cwd: workDir, name: 'orch9' }, generateRequestId());
      const oc: CallerContext = { kind: 'agent', id: orch.agentId, label: 'orch9', depth: 0 };
      const worker = startAgent(setupCtx, oc, { cwd: workDir, name: 'work9' }, generateRequestId());
      const wc: CallerContext = { kind: 'agent', id: worker.agentId, label: 'work9', depth: 1 };
      const step = (): void => {
        nowMs += 1000;
      };
      sendMessage(setupCtx, oc, { to: 'work9', body: 'round 1', idempotencyKey: 'r1' }, generateRequestId()); step();
      sendMessage(setupCtx, oc, { to: 'work9', body: 'hint: use Read', idempotencyKey: 'hint' }, generateRequestId()); step();
      sendMessage(setupCtx, wc, { to: 'orch9', body: 'round 1 findings', idempotencyKey: 'f1' }, generateRequestId()); step();
      sendMessage(setupCtx, wc, { to: 'orch9', body: 'noted the hint', idempotencyKey: 'noted' }, generateRequestId()); step();
      // A parent's next task is never mistaken for an answer to the worker's message.
      sendMessage(setupCtx, oc, { to: 'work9', body: 'round 2', idempotencyKey: 'r2' }, generateRequestId()); step();
      // FYI note acked without an answer must not swallow the next answer.
      const fyi = sendMessage(setupCtx, oc, { to: 'work9', body: 'fyi thanks', idempotencyKey: 'fyi' }, generateRequestId()); step();
      setupCtx.db
        .prepare("UPDATE messages SET status = 'acked', acked_at = ? WHERE id IN (?, (SELECT id FROM messages WHERE idempotency_key = 'r2'))")
        .run(new Date(nowMs).toISOString(), fyi.messageId);
      // r2 acked before its answer -> treated as handled; make r2 still open instead:
      setupCtx.db.prepare("UPDATE messages SET status = 'pending', acked_at = NULL WHERE idempotency_key = 'r2'").run();
      step();
      sendMessage(setupCtx, wc, { to: 'orch9', body: 'round 2 findings', idempotencyKey: 'f2' }, generateRequestId());

      const tasks = buildPanelSnapshot(setupCtx).tasks;
      const by = (body: string) => tasks.find((t) => t.body === body);
      expect(by('round 1')?.reply?.body).toBe('round 1 findings');
      expect(by('hint: use Read')?.reply?.body).toBe('noted the hint');
      expect(by('round 2')?.reply?.body).toBe('round 2 findings');
      expect(by('fyi thanks')?.reply).toBeNull();
      expect(tasks.map((t) => t.body)).not.toEqual(expect.arrayContaining(['noted the hint']));
      expect(tasks.some((t) => t.body.endsWith('findings'))).toBe(false);
    } finally {
      setupCtx.close();
    }
  });

  it('pairs the answer of a worker that acks its task before answering', () => {
    let nowMs = Date.parse('2026-11-25T18:00:00Z');
    const setupCtx = createContext({ home, tmux, notifier: new NoopNotifier(), now: () => new Date(nowMs) });
    try {
      const orch = startAgent(setupCtx, OPERATOR, { cwd: workDir, name: 'orch8' }, generateRequestId());
      const oc: CallerContext = { kind: 'agent', id: orch.agentId, label: 'orch8', depth: 0 };
      const worker = startAgent(setupCtx, oc, { cwd: workDir, name: 'work8' }, generateRequestId());
      const wc: CallerContext = { kind: 'agent', id: worker.agentId, label: 'work8', depth: 1 };
      const task = sendMessage(setupCtx, oc, { to: 'work8', body: 'ack-first task', idempotencyKey: 'af' }, generateRequestId());
      nowMs += 1000;
      setupCtx.db.prepare("UPDATE messages SET status = 'acked', acked_at = ? WHERE id = ?").run(new Date(nowMs).toISOString(), task.messageId);
      nowMs += 5000;
      sendMessage(setupCtx, wc, { to: 'orch8', body: 'ack-first answer', idempotencyKey: 'afa' }, generateRequestId());
      const tasks = buildPanelSnapshot(setupCtx).tasks;
      const t = tasks.find((x) => x.body === 'ack-first task');
      expect(t?.reply?.body).toBe('ack-first answer');
      expect(t?.replyUncertain).toBe(false);
      expect(tasks.some((x) => x.body === 'ack-first answer')).toBe(false);
    } finally {
      setupCtx.close();
    }
  });

  it('handles peers (opener delegates), answered questions, and a burst of answers beyond the window', () => {
    let nowMs = Date.parse('2026-11-25T19:00:00Z');
    const setupCtx = createContext({ home, tmux, notifier: new NoopNotifier(), now: () => new Date(nowMs) });
    // The burst below (70 tasks, 70 answers, one per second) is above the default per-agent rate limit.
    setupCtx.config.limits.maxMessagesPerMinute = 1000;
    try {
      const o = startAgent(setupCtx, OPERATOR, { cwd: workDir, name: 'peer-o' }, generateRequestId());
      const w = startAgent(setupCtx, OPERATOR, { cwd: workDir, name: 'peer-w' }, generateRequestId());
      const oc: CallerContext = { kind: 'agent', id: o.agentId, label: 'peer-o', depth: 0 };
      const wc: CallerContext = { kind: 'agent', id: w.agentId, label: 'peer-w', depth: 0 };
      const step = (): void => {
        nowMs += 1000;
      };
      // Peers: o opens the conversation, so o's messages are tasks.
      sendMessage(setupCtx, oc, { to: 'peer-w', body: 'T1', idempotencyKey: 't1' }, generateRequestId()); step();
      sendMessage(setupCtx, wc, { to: 'peer-o', body: 'T1 result', idempotencyKey: 'r1' }, generateRequestId()); step();
      sendMessage(setupCtx, wc, { to: 'peer-o', body: 'status: idle', idempotencyKey: 's1' }, generateRequestId()); step();
      sendMessage(setupCtx, oc, { to: 'peer-w', body: 'T2', idempotencyKey: 't2' }, generateRequestId()); step();
      // Clarifying question answered explicitly; the result then belongs to T2.
      const q = sendMessage(setupCtx, wc, { to: 'peer-o', body: 'which file?', idempotencyKey: 'q' }, generateRequestId()); step();
      sendMessage(setupCtx, oc, { to: 'peer-w', body: 'src/x.ts', idempotencyKey: 'qa', replyTo: q.messageId }, generateRequestId()); step();
      sendMessage(setupCtx, wc, { to: 'peer-o', body: 'T2 result', idempotencyKey: 'r2' }, generateRequestId()); step();

      let tasks = buildPanelSnapshot(setupCtx).tasks;
      const by = (body: string) => tasks.find((t) => t.body === body);
      expect(by('T1')?.reply?.body).toBe('T1 result');
      expect(by('T2')?.reply?.body).toBe('T2 result');
      expect(by('which file?')?.reply?.body).toBe('src/x.ts');
      expect(by('T2 result')).toBeUndefined();

      // 70 tasks, then 70 explicit answers: the newest 70 rows are all answers, the list is still full.
      const ids: string[] = [];
      for (let i = 0; i < 70; i += 1) {
        ids.push(sendMessage(setupCtx, oc, { to: 'peer-w', body: `bulk ${i}`, idempotencyKey: `b${i}` }, generateRequestId()).messageId);
        step();
      }
      ids.forEach((id, i) => {
        sendMessage(setupCtx, wc, { to: 'peer-o', body: `bulk answer ${i}`, idempotencyKey: `ba${i}`, replyTo: id }, generateRequestId());
        step();
      });
      tasks = buildPanelSnapshot(setupCtx).tasks;
      expect(tasks).toHaveLength(30);
      expect(tasks.every((t) => t.body.startsWith('bulk ') && t.reply !== null)).toBe(true);
    } finally {
      setupCtx.close();
    }
  });

  it('shows no reply for a self-addressed note and never lists a reply whose task left the window', () => {
    let nowMs = Date.parse('2026-11-25T12:00:00Z');
    const setupCtx = createContext({ home, tmux, notifier: new NoopNotifier(), now: () => new Date(nowMs) });
    try {
      const boss = startAgent(setupCtx, OPERATOR, { cwd: workDir, name: 'boss2' }, generateRequestId());
      const helper = startAgent(setupCtx, OPERATOR, { cwd: workDir, name: 'helper2' }, generateRequestId());
      const bossCaller: CallerContext = { kind: 'agent', id: boss.agentId, label: 'boss2', depth: 0 };
      const helperCaller: CallerContext = { kind: 'agent', id: helper.agentId, label: 'helper2', depth: 1 };

      sendMessage(setupCtx, bossCaller, { to: 'helper2', body: 'old task', idempotencyKey: 'old' }, generateRequestId());
      for (let i = 0; i < 70; i += 1) {
        nowMs += 1000;
        sendMessage(setupCtx, OPERATOR, { to: 'boss2', body: `noise ${i}`, idempotencyKey: `n${i}` }, generateRequestId());
      }
      nowMs += 1000;
      sendMessage(setupCtx, helperCaller, { to: 'boss2', body: 'late answer', idempotencyKey: 'late' }, generateRequestId());
      nowMs += 1000;
      sendMessage(setupCtx, bossCaller, { to: 'boss2', body: 'note to self', idempotencyKey: 'self' }, generateRequestId());

      const tasks = buildPanelSnapshot(setupCtx).tasks;
      expect(tasks.some((t) => t.body === 'late answer')).toBe(false);
      const selfNote = tasks.find((t) => t.body === 'note to self');
      expect(selfNote?.reply).toBeNull();
    } finally {
      setupCtx.close();
    }
  });

  it('pairs each delegated task with the worker reply and does not list the reply as a task', () => {
    let nowMs = Date.parse('2026-11-25T10:00:00Z');
    const setupCtx = createContext({ home, tmux, notifier: new NoopNotifier(), now: () => new Date(nowMs) });
    try {
      const boss = startAgent(setupCtx, OPERATOR, { cwd: workDir, name: 'boss' }, generateRequestId());
      startAgent(setupCtx, OPERATOR, { cwd: workDir, name: 'helper' }, generateRequestId());
      const helperId = (
        setupCtx.db.prepare("SELECT id FROM agents WHERE name = 'helper'").get() as { id: string }
      ).id;
      const bossCaller: CallerContext = { kind: 'agent', id: boss.agentId, label: 'boss', depth: 0 };
      const helperCaller: CallerContext = { kind: 'agent', id: helperId, label: 'helper', depth: 1 };

      sendMessage(setupCtx, bossCaller, { to: 'helper', body: 'task one: count test/ (key sk-ant-secretvalue1234567890abcdef)', idempotencyKey: 't1' }, generateRequestId());
      nowMs += 21_000;
      sendMessage(setupCtx, helperCaller, { to: 'boss', body: 'test/ files: 22', idempotencyKey: 'r1' }, generateRequestId());
      nowMs += 3_000;
      sendMessage(setupCtx, bossCaller, { to: 'helper', body: 'task two: version', idempotencyKey: 't2' }, generateRequestId());
      nowMs += 2_000;
      sendMessage(setupCtx, OPERATOR, { to: 'helper', body: 'operator task', idempotencyKey: 'op1' }, generateRequestId());

      const snap = buildPanelSnapshot(setupCtx);
      expect(snap.tasks.map((t) => t.body)).toEqual(['operator task', 'task two: version', expect.stringContaining('task one')]);
      const [opTask, second, first] = snap.tasks;
      expect(first?.from).toBe('boss');
      expect(first?.toName).toBe('helper');
      expect(first?.body).not.toContain('sk-ant-secretvalue1234567890abcdef');
      expect(first?.reply?.body).toBe('test/ files: 22');
      expect(first?.answeredInSec).toBe(21);
      // The reply window closes at the next task, so task two is still unanswered.
      expect(second?.reply).toBeNull();
      expect(second?.answeredInSec).toBeNull();
      expect(opTask?.fromAgentId).toBeNull();
      expect(opTask?.reply).toBeNull();
    } finally {
      setupCtx.close();
    }
  });

  it('does not open a run for a short pane redraw (startup banner / attach) but does for sustained streaming', () => {
    let nowMs = Date.parse('2026-11-24T15:00:00Z');
    const setupCtx = createContext({ home, tmux, notifier: new NoopNotifier(), now: () => new Date(nowMs) });
    const paneActivity: PaneActivityMap = new Map();
    try {
      const agent = startAgent(setupCtx, OPERATOR, { cwd: workDir, name: 'redraw' }, generateRequestId());
      const row = setupCtx.db
        .prepare('SELECT tmux_session FROM agents WHERE id = ?')
        .get(agent.agentId) as { tmux_session: string };
      const poll = () => buildPanelSnapshot(setupCtx, { paneActivity, activityWindowMs: 3500 });

      poll(); // seed idle
      // A 3 s redraw burst (no busy marker), then silence: must stay run-free.
      for (let i = 0; i < 3; i += 1) {
        nowMs += 1000;
        tmux.setSessionScreen(row.tmux_session, `banner frame ${i}\n${IDLE_SCREEN}`);
        expect(poll().runs).toHaveLength(0);
      }
      for (let i = 0; i < 6; i += 1) {
        nowMs += 1500;
        expect(poll().runs).toHaveLength(0);
      }

      // Continuous output for many polls is real streaming work and opens a run.
      let last = poll();
      for (let i = 0; i < 10; i += 1) {
        nowMs += 1000;
        tmux.setSessionScreen(row.tmux_session, `streaming chunk ${i}\n${IDLE_SCREEN}`);
        last = poll();
      }
      expect(last.runs).toHaveLength(1);
      expect(last.runs[0]?.status).toBe('running');
    } finally {
      setupCtx.close();
    }
  });

  it('opens a run directly in waiting_approval', () => {
    let nowMs = Date.parse('2026-11-24T13:00:00Z');
    const setupCtx = createContext({ home, tmux, notifier: new NoopNotifier(), now: () => new Date(nowMs) });
    const paneActivity: PaneActivityMap = new Map();
    try {
      const agent = startAgent(setupCtx, OPERATOR, { cwd: workDir, name: 'gate' }, generateRequestId());
      const row = setupCtx.db
        .prepare('SELECT tmux_session FROM agents WHERE id = ?')
        .get(agent.agentId) as { tmux_session: string };
      tmux.setSessionScreen(row.tmux_session, APPROVAL_WITH_SECRET_SCREEN);
      // An unrecognised screen classifies as waiting_approval; it must persist before a run opens.
      expect(buildPanelSnapshot(setupCtx, { paneActivity }).runs).toHaveLength(0);
      nowMs += 3000;
      const snap = buildPanelSnapshot(setupCtx, { paneActivity });
      expect(snap.runs).toHaveLength(1);
      expect(snap.runs[0]?.status).toBe('waiting_approval');
    } finally {
      setupCtx.close();
    }
  });

  it('counts time, not polls: many tabs polling in a short window do not open a run for a redraw, but sustained busy does', () => {
    let nowMs = Date.parse('2026-11-24T16:00:00Z');
    const setupCtx = createContext({ home, tmux, notifier: new NoopNotifier(), now: () => new Date(nowMs) });
    const paneActivity: PaneActivityMap = new Map();
    try {
      const agent = startAgent(setupCtx, OPERATOR, { cwd: workDir, name: 'tabs' }, generateRequestId());
      const row = setupCtx.db
        .prepare('SELECT tmux_session FROM agents WHERE id = ?')
        .get(agent.agentId) as { tmux_session: string };
      const poll = () => buildPanelSnapshot(setupCtx, { paneActivity, activityWindowMs: 3500 });
      poll();
      nowMs += 1000;
      tmux.setSessionScreen(row.tmux_session, `redraw\n${IDLE_SCREEN}`);
      for (let i = 0; i < 20; i += 1) {
        nowMs += 100;
        expect(poll().runs).toHaveLength(0);
      }
      nowMs += 10000;
      expect(poll().runs).toHaveLength(0);

      tmux.setSessionScreen(row.tmux_session, 'Working...\nesc to interrupt');
      expect(poll().runs).toHaveLength(0);
      nowMs += 2000;
      expect(poll().runs).toHaveLength(0);
      nowMs += 600;
      expect(poll().runs).toHaveLength(1);
    } finally {
      setupCtx.close();
    }
  });

  it('reconciles tmux once per snapshot when includeStopped is true', () => {
    const setupCtx = createContext({ home, tmux, notifier: new NoopNotifier() });
    try {
      startAgent(setupCtx, OPERATOR, { cwd: workDir, name: 'once' }, generateRequestId());
      let calls = 0;
      const orig = tmux.hasSession.bind(tmux);
      tmux.hasSession = (...a: Parameters<typeof orig>) => {
        calls += 1;
        return orig(...a);
      };
      buildPanelSnapshot(setupCtx, { includeStopped: false });
      const single = calls;
      calls = 0;
      buildPanelSnapshot(setupCtx, { includeStopped: true });
      expect(single).toBeGreaterThan(0);
      expect(calls).toBe(single);
    } finally {
      setupCtx.close();
    }
  });

  it('keeps tracking an active agent when more than 50 stopped agents fill the display list', () => {
    let nowMs = Date.parse('2026-11-24T14:00:00Z');
    const setupCtx = createContext({ home, tmux, notifier: new NoopNotifier(), now: () => new Date(nowMs) });
    const paneActivity: PaneActivityMap = new Map();
    try {
      const agent = startAgent(setupCtx, OPERATOR, { cwd: workDir, name: 'live' }, generateRequestId());
      const row = setupCtx.db
        .prepare('SELECT tmux_session FROM agents WHERE id = ?')
        .get(agent.agentId) as { tmux_session: string };
      const insert = setupCtx.db.prepare(
        `INSERT INTO agents (id, name, depth, cli, cwd, tmux_session, token_hash, status,
           max_runtime_sec, last_state_at, created_at, stopped_at)
         VALUES (?, ?, 0, 'claude', ?, ?, 'x', 'stopped', 3600, ?, ?, ?)`,
      );
      for (let i = 0; i < 55; i += 1) {
        insert.run(`ag_old${i}`, `old${i}`, workDir, `orknex-old-${i}`, '2000-01-01T00:00:00Z', '2000-01-01T00:00:00Z', '2000-01-01T00:00:00Z');
      }

      const opts = { paneActivity, includeStopped: true, activityWindowMs: 3500 } as const;
      buildPanelSnapshot(setupCtx, opts);
      nowMs += 1000;
      tmux.setSessionScreen(row.tmux_session, 'Working...\nesc to interrupt');
      buildPanelSnapshot(setupCtx, opts);
      nowMs += 1500;
      buildPanelSnapshot(setupCtx, opts);
      nowMs += 1000;
      const snap = buildPanelSnapshot(setupCtx, opts);
      expect(snap.agents.length).toBeLessThanOrEqual(50);
      expect(snap.runs.filter((r) => r.agentId === agent.agentId && r.endedAt === null)).toHaveLength(1);
      expect(snap.runs.some((r) => r.status === 'stopped')).toBe(false);
    } finally {
      setupCtx.close();
    }
  });

  it('reports a screen read failure instead of pretending the session is closed, and clamps lines', () => {
    const setupCtx = makeContext();
    try {
      const agent = startAgent(setupCtx, OPERATOR, { cwd: workDir, name: 'flaky' }, generateRequestId());
      const ok = buildPanelSnapshot(setupCtx, { selectedAgent: agent.agentId, lines: 120 });
      expect(ok.selectedScreenError).toBeNull();
      expect(ok.selectedScreen).not.toBeNull();

      const row = setupCtx.db
        .prepare('SELECT tmux_session FROM agents WHERE id = ?')
        .get(agent.agentId) as { tmux_session: string };
      const original = tmux.capturePane.bind(tmux);
      let calls = 0;
      tmux.capturePane = (session: string): string => {
        calls += 1;
        // Let reconcile's own capture succeed; fail only the screen read that follows.
        if (session === row.tmux_session && calls > 1) {
          throw new Error('tmux exploded');
        }
        return original(session);
      };
      const bad = buildPanelSnapshot(setupCtx, { selectedAgent: agent.agentId });
      expect(bad.selectedScreen).toBeNull();
      expect(bad.selectedScreenError).toBe('Screen read failed');
      expect(JSON.stringify(bad)).not.toContain('tmux exploded');
    } finally {
      setupCtx.close();
    }
  });
  it('refuses every page and API request without the per-start access token', async () => {
    handle = await startPanelServer({ home, port: 0, pollMs: 500, ctxFactory: makeContext });
    const port = handle.port;
    const token = handle.accessUrl.split('?k=')[1] ?? '';
    expect(token).toMatch(/^[0-9a-f]{64}$/);
    const anon = { anonymous: true };

    expect((await httpGetRaw(port, '/api/snapshot', anon)).status).toBe(401);
    expect((await httpGetRaw(port, '/api/diff?agent=x', anon)).status).toBe(401);
    expect((await httpGetRaw(port, '/api/events', anon)).status).toBe(401);
    const noCookiePage = await httpGetRaw(port, '/', anon);
    expect(noCookiePage.status).toBe(401);
    expect(noCookiePage.body).toContain('ork ui');
    expect(noCookiePage.body).not.toContain(token);
    expect((await httpGetRaw(port, `/?k=${'0'.repeat(64)}`, anon)).status).toBe(401);
    expect((await httpGetRaw(port, '/?k=short', anon)).status).toBe(401);
    expect((await httpGetRaw(port, '/api/snapshot', { anonymous: true, headers: { Cookie: 'orknex_panel=wrong' } })).status).toBe(401);
    // The health probe stays open: it carries no data.
    expect((await httpGetRaw(port, '/health', anon)).status).toBe(200);

    const login = await httpGetRaw(port, `/?k=${token}`, anon);
    expect(login.status).toBe(303);
    // Served from a secret folder: a cookie with Path=/ would reach every other server on 127.0.0.1.
      expect(login.headers.location).toMatch(/^\/p\/[0-9a-f]{32}\/$/);
      expect(String(login.headers['set-cookie']?.[0])).toContain(`Path=${login.headers.location}`);
    const setCookie = String(login.headers['set-cookie']?.[0] ?? '');
    expect(setCookie).toContain(`orknex_panel=${token}`);
    expect(setCookie).toContain('HttpOnly');
    expect(setCookie).toContain('SameSite=Strict');
    expect(setCookie).toContain('Path=/');

    const cookie = setCookie.split(';')[0] ?? '';
    const withCookie = { anonymous: true, headers: { Cookie: cookie } };
    expect((await httpGetRaw(port, '/api/snapshot', withCookie)).status).toBe(200);
    expect((await httpGetRaw(port, '/', withCookie)).status).toBe(200);
    // Cross-site and Host guards still win over a valid cookie.
    const crossSite = await httpGetRaw(port, '/api/snapshot', {
      anonymous: true,
      headers: { Cookie: cookie, 'Sec-Fetch-Site': 'cross-site' },
    });
    expect(crossSite.status).toBe(403);
    expect((await httpGetRaw(port, '/api/snapshot', { anonymous: true, headers: { Cookie: cookie, Host: 'evil.example.com' } })).status).toBe(403);

    // The token is never written to the log files of this home.
    const logDir = path.join(home, 'logs');
    if (fs.existsSync(logDir)) {
      for (const f of fs.readdirSync(logDir)) {
        expect(fs.readFileSync(path.join(logDir, f), 'utf8')).not.toContain(token);
      }
    }
  });
  it('a snapshot with skipReconcile never marks a vanished pane dead or writes status (request path is side-effect free)', () => {
    const setupCtx = makeContext();
    try {
      const agent = startAgent(setupCtx, OPERATOR, { cwd: workDir, name: 'gone' }, generateRequestId());
      const row = setupCtx.db
        .prepare('SELECT tmux_session FROM agents WHERE id = ?')
        .get(agent.agentId) as { tmux_session: string };
      tmux.sessions.delete(row.tmux_session);
      const before = setupCtx.db.prepare('SELECT status, last_state_at FROM agents WHERE id = ?').get(agent.agentId);
      const snap = buildPanelSnapshot(setupCtx, { selectedAgent: agent.agentId, skipReconcile: true });
      expect(snap.selectedScreen).toBeNull();
      expect(snap.selectedScreenError).toBe('Screen read failed');
      const after = setupCtx.db.prepare('SELECT status, last_state_at FROM agents WHERE id = ?').get(agent.agentId);
      expect(after).toEqual(before);
      expect((after as { status: string }).status).not.toBe('dead');
    } finally {
      setupCtx.close();
    }
  });

  it('a request target that fails URL parsing answers 400 and the server keeps serving', async () => {
    handle = await startPanelServer({ home, port: 0, pollMs: 500, ctxFactory: makeContext });
    authCookie = handle.cookie;
    const port = handle.port;
    const bad = await new Promise<{ status: number | undefined }>((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port, path: '/', method: 'GET', headers: { Host: `127.0.0.1:${port}` } });
      // Raw request line with a target the WHATWG URL parser rejects.
      req.path = '//[';
      req.on('response', (r) => {
        r.resume();
        resolve({ status: r.statusCode });
      });
      req.on('error', reject);
      req.end();
    });
    expect(bad.status).toBe(400);
    const health = await httpGetRaw(port, '/health');
    expect(health.status).toBe(200);
  });
});

describe('panel SSE backpressure', () => {
  class FakeStream {
    readonly written: string[] = [];
    accept = true;
    destroyed = false;
    private drain: (() => void) | undefined;
    write(chunk: string): boolean {
      this.written.push(chunk);
      return this.accept;
    }
    on(event: string, fn: () => void): this {
      if (event === 'drain') this.drain = fn;
      return this;
    }
    destroy(): this {
      this.destroyed = true;
      return this;
    }
    emitDrain(): void {
      this.drain?.();
    }
  }

  it('skips snapshots while the reader is not draining, resumes after drain, and drops a stalled stream', () => {
    const stream = new FakeStream();
    let clock = 0;
    let stalls = 0;
    const sender = sseSender(stream as unknown as Parameters<typeof sseSender>[0], 30_000, () => { stalls += 1; }, () => clock);
    expect(sender.backpressured()).toBe(false);
    sender.send('a');
    stream.accept = false;
    sender.send('b'); // buffer now full
    clock = 1000;
    expect(sender.backpressured()).toBe(true); // the tick is skipped, nothing queued
    stream.emitDrain();
    expect(sender.backpressured()).toBe(false);
    sender.send('c');
    clock = 31_000 + 1000;
    expect(sender.backpressured()).toBe(true);
    expect(stream.destroyed).toBe(true);
    expect(stalls).toBe(1);
    expect(stream.written).toEqual(['a', 'b', 'c']);
  });
});
