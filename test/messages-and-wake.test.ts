import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  claimSurveySkip,
  OrknexError,
  createContext,
  generateRequestId,
  inboxAck,
  inboxRead,
  initOrknexHome,
  listAgents,
  reconcileAndWake,
  sendMessage,
  startAgent,
  stopAgent,
  stopAllAgents,
  type CallerContext,
  type Notifier,
  type OrknexConfig,
  type OrknexContext,
  type TmuxClient,
} from '../src/core/index.js';

const IDLE_SCREEN = [
  '──────────────────────────────────────────────────',
  '❯ Try "fix lint errors"',
  '──────────────────────────────────────────────────',
  '  ⏸ manual mode on · ? for shortcuts',
].join('\n');

const BUSY_SCREEN = [
  '  ✻ Thinking…',
  '──────────────────────────────────────────────────',
  '  esc to interrupt · ctrl+c to exit',
].join('\n');

const APPROVAL_SCREEN = [
  '  Do you want to proceed?',
  '  ❯ 1. Yes',
  '    2. No',
  '  Enter to confirm · Esc to cancel',
].join('\n');

class MockTmuxClient implements TmuxClient {
  public readonly sessions = new Map<string, string>();
  public readonly newSessionCalls: string[] = [];
  public readonly wakeNudges: Array<{
    session: string;
    text: string;
    requestId: string;
    submitDelayMs: number;
  }> = [];

  constructor(private defaultPaneText = IDLE_SCREEN) {}

  setDefaultPaneText(paneText: string): void {
    this.defaultPaneText = paneText;
  }

  setSessionScreen(session: string, paneText: string): void {
    if (!this.sessions.has(session)) {
      throw new Error(`No mock session ${session}`);
    }
    this.sessions.set(session, paneText);
  }

  newSession(opts: {
    session: string;
    cwd: string;
    cols: number;
    rows: number;
    command: string;
    args: string[];
  }): void {
    this.newSessionCalls.push(opts.session);
    this.sessions.set(opts.session, this.defaultPaneText);
  }

  hasSession(session: string): boolean {
    return this.sessions.has(session);
  }

  capturePane(session: string): string {
    return this.sessions.get(session) ?? '';
  }

  sendWakeNudge(opts: {
    session: string;
    text: string;
    requestId: string;
    submitDelayMs: number;
  }): void {
    this.wakeNudges.push(opts);
  }

  sendApprovalChoice(_session: string, _choice: 'approve' | 'deny'): void {
    throw new Error('sendApprovalChoice must not be called in this test');
  }

  killSession(session: string): void {
    this.sessions.delete(session);
  }

  attachSession(_session: string): number {
    return 0;
  }
}

class MockNotifier implements Notifier {
  public readonly notifications: Array<{ title: string; message: string }> = [];

  notify(title: string, message: string): void {
    this.notifications.push({ title, message });
  }
}

const OPERATOR: CallerContext = {
  kind: 'operator',
  id: 'operator',
  label: 'operator',
  depth: -1,
};

function getSessionAndMcpPath(
  ctx: OrknexContext,
  agentId: string,
): { tmuxSession: string; mcpConfigPath: string } {
  const row = ctx.db
    .prepare('SELECT tmux_session, mcp_config_path FROM agents WHERE id = ?')
    .get(agentId) as { tmux_session: string; mcp_config_path: string };
  return {
    tmuxSession: row.tmux_session,
    mcpConfigPath: row.mcp_config_path,
  };
}

describe('messages, idempotency, approval safety, dead sessions, and wake debounce (§11.1 #6, #7, #8, #12)', () => {
  let tempRoot: string;
  let home: string;
  let workDir: string;
  let tmux: MockTmuxClient;
  let notifier: MockNotifier;
  let currentTime: Date;
  let ctx: OrknexContext;

  beforeEach(() => {
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'orknex-msg-wake-'));
    home = path.join(tempRoot, 'home');
    workDir = path.join(tempRoot, 'workspace');
    fs.mkdirSync(workDir, { recursive: true });
    initOrknexHome(home, workDir);

    const configPath = path.join(home, 'config.json');
    const current = JSON.parse(fs.readFileSync(configPath, 'utf8')) as OrknexConfig;
    fs.writeFileSync(
      configPath,
      `${JSON.stringify({ ...current, notifications: { macos: true, debounceSec: 60 } }, null, 2)}\n`,
      'utf8',
    );

    tmux = new MockTmuxClient(IDLE_SCREEN);
    notifier = new MockNotifier();
    currentTime = new Date('2026-11-24T10:00:00.000Z');
    ctx = createContext({
      home,
      tmux,
      notifier,
      now: () => currentTime,
    });
  });

  afterEach(() => {
    ctx.close();
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  it('[#6] deduplicates startAgent and sendMessage by idempotencyKey without extra spawns or wakes', () => {
    const firstStart = startAgent(
      ctx,
      OPERATOR,
      { cwd: workDir, name: 'worker', idempotencyKey: 'start-worker-1' },
      generateRequestId(),
    );
    const secondStart = startAgent(
      ctx,
      OPERATOR,
      { cwd: workDir, name: 'worker', idempotencyKey: 'start-worker-1' },
      generateRequestId(),
    );

    expect(firstStart.deduplicated).toBe(false);
    expect(secondStart.deduplicated).toBe(true);
    expect(secondStart.agentId).toBe(firstStart.agentId);
    expect(tmux.newSessionCalls).toHaveLength(1);

    const firstSend = sendMessage(
      ctx,
      OPERATOR,
      { to: 'worker', body: 'run unit tests', idempotencyKey: 'send-1' },
      generateRequestId(),
    );
    const secondSend = sendMessage(
      ctx,
      OPERATOR,
      { to: 'worker', body: 'run unit tests', idempotencyKey: 'send-1' },
      generateRequestId(),
    );

    expect(firstSend.deduplicated).toBe(false);
    expect(firstSend.wakeStatus).toBe('sent');
    expect(secondSend.deduplicated).toBe(true);
    expect(secondSend.messageId).toBe(firstSend.messageId);
    expect(tmux.wakeNudges).toHaveLength(1);

    const msgCount = ctx.db.prepare('SELECT COUNT(*) AS cnt FROM messages').get() as { cnt: number };
    expect(msgCount.cnt).toBe(1);
  });

  it('retries a deferred wake on same-key send without inserting another message', () => {
    const worker = startAgent(ctx, OPERATOR, { cwd: workDir }, generateRequestId());
    const { tmuxSession } = getSessionAndMcpPath(ctx, worker.agentId);
    tmux.setSessionScreen(tmuxSession, APPROVAL_SCREEN);
    const input = { to: worker.agentId, body: 'pending', idempotencyKey: 'wake-retry' };
    const first = sendMessage(ctx, OPERATOR, input, generateRequestId());
    expect(first.wakeStatus).toBe('blocked_approval');
    expect(sendMessage(ctx, OPERATOR, input, generateRequestId()).wakeStatus).toBe('blocked_approval');
    expect(tmux.wakeNudges).toHaveLength(0);

    tmux.setSessionScreen(tmuxSession, IDLE_SCREEN);
    expect(sendMessage(ctx, OPERATOR, input, generateRequestId())).toMatchObject({
      messageId: first.messageId, deduplicated: true, wakeStatus: 'sent',
    });
    expect(tmux.wakeNudges).toHaveLength(1);
    expect(ctx.db.prepare('SELECT id FROM messages WHERE to_agent_id = ?').all(worker.agentId))
      .toEqual([{ id: first.messageId }]);
  });

  it('[#7] blocks wake nudges with zero keystrokes when target is waiting_approval and debounces notifications', () => {
    tmux.setDefaultPaneText(APPROVAL_SCREEN);
    const worker = startAgent(ctx, OPERATOR, { cwd: workDir, name: 'worker' }, generateRequestId());

    const send1 = sendMessage(
      ctx,
      OPERATOR,
      { to: worker.agentId, body: 'please check status', idempotencyKey: 'approval-msg-1' },
      generateRequestId(),
    );
    expect(send1.wakeStatus).toBe('blocked_approval');
    expect(tmux.wakeNudges).toHaveLength(0);
    expect(notifier.notifications).toHaveLength(1);
    expect(notifier.notifications[0]?.message).toContain('worker');

    // Second send inside 60s notification debounce window still sends 0 keystrokes and 0 extra notifications
    currentTime = new Date(currentTime.getTime() + 10_000);
    const send2 = sendMessage(
      ctx,
      OPERATOR,
      { to: worker.agentId, body: 'follow up', idempotencyKey: 'approval-msg-2' },
      generateRequestId(),
    );
    expect(send2.wakeStatus).toBe('blocked_approval');
    expect(tmux.wakeNudges).toHaveLength(0);
    expect(notifier.notifications).toHaveLength(1);

    // Confirm DB rows recorded wake_status = 'blocked_approval'
    const dbRows = ctx.db
      .prepare('SELECT wake_status FROM messages WHERE to_agent_id = ?')
      .all(worker.agentId) as Array<{ wake_status: string }>;
    expect(dbRows.map((r) => r.wake_status)).toEqual(['blocked_approval', 'blocked_approval']);
  });

  it.each(['stopped', 'dead', 'limited'])('returns a committed message when its recipient is now %s', (state) => {
    const worker = startAgent(ctx, OPERATOR, { cwd: workDir }, generateRequestId());
    const info = getSessionAndMcpPath(ctx, worker.agentId);
    const input = { to: worker.agentId, body: 'committed work', idempotencyKey: 'committed' };
    const sent = sendMessage(ctx, OPERATOR, input, generateRequestId());
    if (state === 'stopped') {
      stopAgent(ctx, OPERATOR, { agent: worker.agentId }, generateRequestId());
    } else if (state === 'dead') {
      tmux.killSession(info.tmuxSession);
      reconcileAndWake(ctx, generateRequestId());
    } else {
      tmux.setSessionScreen(info.tmuxSession, '5-hour limit reached ∙ resets 3pm');
      reconcileAndWake(ctx, generateRequestId());
      currentTime = new Date(currentTime.getTime() + 6_000);
      reconcileAndWake(ctx, generateRequestId());
      expect(ctx.db.prepare('SELECT limit_notice FROM agents WHERE id = ?').get(worker.agentId))
        .toEqual({ limit_notice: 'usage limit (resets 3pm)' });
    }
    expect(sendMessage(ctx, OPERATOR, input, generateRequestId())).toEqual({ ...sent, deduplicated: true });
    expect(tmux.wakeNudges).toHaveLength(1);
  });

  it.each([
    ['stopped', null, 'AGENT_NOT_ACTIVE'],
    ['dead', null, 'AGENT_NOT_ACTIVE'],
    ['idle', 'usage limit', 'AGENT_LIMIT_REACHED'],
  ])('refuses a new message when recipient eligibility changes during the pane probe (%s, %s)', (status, limit, code) => {
    const worker = startAgent(ctx, OPERATOR, { cwd: workDir }, generateRequestId());
    const capture = tmux.capturePane.bind(tmux);
    let captures = 0;
    tmux.capturePane = (session) => {
      const pane = capture(session);
      if (++captures === 2) {
        ctx.db.prepare('UPDATE agents SET status = ?, limit_notice = ? WHERE id = ?').run(status, limit, worker.agentId);
      }
      return pane;
    };
    const input = { to: worker.agentId, body: 'new work', idempotencyKey: 'new' };
    expect(() => sendMessage(ctx, OPERATOR, input, generateRequestId())).toThrow(expect.objectContaining({ code }));
    expect(ctx.db.prepare('SELECT id FROM messages WHERE to_agent_id = ?').all(worker.agentId)).toEqual([]);
    expect(tmux.wakeNudges).toEqual([]);
  });

  it('[#8] detects killed tmux sessions in listAgents, sendMessage, and cleans up gracefully in stopAgent', () => {
    const a = startAgent(ctx, OPERATOR, { cwd: workDir, name: 'killed-a' }, generateRequestId());
    const b = startAgent(ctx, OPERATOR, { cwd: workDir, name: 'killed-b' }, generateRequestId());

    const infoA = getSessionAndMcpPath(ctx, a.agentId);
    const infoB = getSessionAndMcpPath(ctx, b.agentId);
    expect(fs.existsSync(infoA.mcpConfigPath)).toBe(true);
    expect(fs.existsSync(infoB.mcpConfigPath)).toBe(true);

    // Kill underlying tmux sessions directly
    tmux.killSession(infoA.tmuxSession);
    tmux.killSession(infoB.tmuxSession);

    // 1. sendMessage detects dead session directly, marks dead, unlinks mcp.json, and rejects AGENT_NOT_ACTIVE
    try {
      sendMessage(
        ctx,
        OPERATOR,
        { to: a.agentId, body: 'hello?', idempotencyKey: 'dead-send-1' },
        generateRequestId(),
      );
      expect.fail('Expected AGENT_NOT_ACTIVE');
    } catch (err) {
      expect(err).toBeInstanceOf(OrknexError);
      expect((err as OrknexError).code).toBe('AGENT_NOT_ACTIVE');
    }
    expect(fs.existsSync(infoA.mcpConfigPath)).toBe(false);
    const orphanMsgs = ctx.db
      .prepare('SELECT COUNT(*) AS cnt FROM messages WHERE to_agent_id = ?')
      .get(a.agentId) as { cnt: number };
    expect(orphanMsgs.cnt).toBe(0);

    // 2. listAgents reconciles remaining dead session b, marks dead, and unlinks its mcp.json
    const activeList = listAgents(ctx, OPERATOR, { includeStopped: false }, generateRequestId());
    expect(activeList.agents).toHaveLength(0);
    expect(fs.existsSync(infoB.mcpConfigPath)).toBe(false);

    const allList = listAgents(ctx, OPERATOR, { includeStopped: true }, generateRequestId());
    expect(allList.agents.find((x) => x.id === a.agentId)?.status).toBe('dead');
    expect(allList.agents.find((x) => x.id === b.agentId)?.status).toBe('dead');

    // 3. stopAgent on dead agent cleans up gracefully with alreadyStopped: true
    const stopRes = stopAgent(ctx, OPERATOR, { agent: b.agentId }, generateRequestId());
    expect(stopRes).toEqual({
      agentId: b.agentId,
      name: 'killed-b',
      status: 'stopped',
      alreadyStopped: true,
      stoppedDescendants: [],
    });
  });

  it.each(['present', 'unknown', 'absent'])('finalizes a failed kill only if tmux confirms absence (%s)', (afterKill) => {
    const worker = startAgent(ctx, OPERATOR, { cwd: workDir }, generateRequestId());
    const info = getSessionAndMcpPath(ctx, worker.agentId);
    const task = sendMessage(ctx, OPERATOR, { to: worker.agentId, body: 'pending', idempotencyKey: 'pending' }, generateRequestId());
    const kill = tmux.killSession.bind(tmux);
    tmux.killSession = (session) => {
      if (afterKill === 'absent') {
        kill(session);
      } else if (afterKill === 'unknown') {
        tmux.hasSession = () => { throw new OrknexError('TMUX_ERROR', 'probe failed'); };
      }
      throw new Error('kill failed');
    };

    const stop = () => stopAgent(ctx, OPERATOR, { agent: worker.agentId }, generateRequestId());
    if (afterKill === 'absent') {
      expect(stop().status).toBe('stopped');
    } else {
      expect(stop).toThrow(expect.objectContaining({ code: 'TMUX_ERROR' }));
    }
    expect(ctx.db.prepare('SELECT status FROM agents WHERE id = ?').get(worker.agentId))
      .toEqual({ status: afterKill === 'absent' ? 'stopped' : 'idle' });
    expect(ctx.db.prepare('SELECT status FROM messages WHERE id = ?').get(task.messageId))
      .toEqual({ status: afterKill === 'absent' ? 'acked' : 'pending' });
    expect(fs.existsSync(info.mcpConfigPath)).toBe(afterKill !== 'absent');
  });

  it.each(['single', 'all', 'runtime', 'close'])('continues after a kill failure and bounds retries (%s)', (mode) => {
    ctx.config.limits.maxAgents = 5;
    const root = startAgent(ctx, OPERATOR, { cwd: workDir, name: 'root' }, generateRequestId());
    const parent: CallerContext = { kind: 'agent', id: root.agentId, label: 'root', depth: 0 };
    const healthy = startAgent(ctx, parent, { cwd: workDir, name: 'healthy' }, generateRequestId());
    const failed = startAgent(ctx, parent, { cwd: workDir, name: 'failed' }, generateRequestId());
    const other = startAgent(ctx, OPERATOR, { cwd: workDir, name: 'other' }, generateRequestId());
    const failedRoot = mode === 'all'
      ? startAgent(ctx, OPERATOR, { cwd: workDir, name: 'failed-root' }, generateRequestId())
      : null;
    const session = (id: string) => getSessionAndMcpPath(ctx, id).tmuxSession;
    const status = (id: string) => (ctx.db.prepare('SELECT status FROM agents WHERE id = ?').get(id) as { status: string }).status;
    const kills: string[] = [];
    const kill = tmux.killSession.bind(tmux);
    let fail = true;
    tmux.killSession = (target) => {
      kills.push(target);
      if (fail && (target === session(failed.agentId) || (failedRoot && target === session(failedRoot.agentId)))) {
        throw new OrknexError('TMUX_ERROR', 'kill failed');
      }
      kill(target);
    };

    if (mode === 'runtime') {
      ctx.config.limits.onRuntimeExceeded = 'stop';
      ctx.db.prepare('UPDATE agents SET max_runtime_sec = 1 WHERE id IN (?, ?)').run(root.agentId, other.agentId);
      currentTime = new Date(currentTime.getTime() + 2000);
      expect(() => reconcileAndWake(ctx, generateRequestId())).not.toThrow();
    } else {
      const stop = mode === 'all'
        ? () => stopAllAgents(ctx, OPERATOR, generateRequestId())
        : () => stopAgent(ctx, OPERATOR, {
          agent: root.agentId, ...(mode === 'close' ? { reason: 'terminal_closed' } : {}),
        }, generateRequestId());
      expect(stop).toThrow(expect.objectContaining({
        code: 'TMUX_ERROR',
        message: mode === 'all'
          ? expect.stringMatching(/^(?=.*failed: kill failed)(?=.*failed-root: kill failed)Cannot stop /)
          : expect.stringContaining('failed: kill failed'),
      }));
    }
    expect(status(failed.agentId)).not.toBe('stopped');
    expect(status(healthy.agentId)).toBe('stopped');
    expect(status(root.agentId)).toBe('stopped');
    expect(status(other.agentId) === 'stopped').toBe(mode === 'all' || mode === 'runtime');
    expect(kills.filter((target) => target === session(failed.agentId))).toHaveLength(1);

    if (mode === 'runtime' || mode === 'close') {
      const reason = mode === 'runtime' ? 'runtime_exceeded' : 'terminal_closed';
      expect(ctx.db.prepare(
        "SELECT json_extract(meta_json, '$.reason') AS reason FROM audit_log WHERE target_id = ? AND error_code = 'TMUX_ERROR'",
      ).all(failed.agentId)).toEqual([{ reason }]);
      const reopened = createContext({ home, tmux, notifier, now: () => currentTime });
      try {
        reconcileAndWake(reopened, generateRequestId());
      } finally {
        reopened.close();
      }
      expect(kills.filter((target) => target === session(failed.agentId))).toHaveLength(2);
      fail = false;
      reconcileAndWake(ctx, generateRequestId());
      expect(status(failed.agentId)).toBe('stopped');
      expect(kills.filter((target) => target === session(failed.agentId))).toHaveLength(3);
    }
  });

  it.each(['stopped', 'dead'])('rolls back the %s transition when a cancellation notice fails', (status) => {
    const worker = startAgent(ctx, OPERATOR, { cwd: workDir }, generateRequestId());
    const info = getSessionAndMcpPath(ctx, worker.agentId);
    const task = sendMessage(ctx, OPERATOR, { to: worker.agentId, body: 'pending', idempotencyKey: 'pending' }, generateRequestId());
    ctx.db.exec(`CREATE TEMP TRIGGER fail_cancellation_notice BEFORE INSERT ON operator_messages
                 BEGIN SELECT RAISE(ABORT, 'cancellation notice failed'); END`);
    if (status === 'dead') {
      tmux.killSession(info.tmuxSession);
    }
    const finalize = () => status === 'dead'
      ? reconcileAndWake(ctx, generateRequestId())
      : stopAgent(ctx, OPERATOR, { agent: worker.agentId }, generateRequestId());

    expect(finalize).toThrow('cancellation notice failed');
    expect(ctx.db.prepare('SELECT status FROM agents WHERE id = ?').get(worker.agentId)).toEqual({ status: 'idle' });
    expect(ctx.db.prepare('SELECT status FROM messages WHERE id = ?').get(task.messageId)).toEqual({ status: 'pending' });
    expect(fs.existsSync(info.mcpConfigPath)).toBe(true);

    ctx.db.exec('DROP TRIGGER fail_cancellation_notice');
    finalize();
    expect(ctx.db.prepare('SELECT status FROM agents WHERE id = ?').get(worker.agentId)).toEqual({ status });
    expect(ctx.db.prepare('SELECT status FROM messages WHERE id = ?').get(task.messageId)).toEqual({ status: 'acked' });
    expect(fs.existsSync(info.mcpConfigPath)).toBe(false);
  });

  it('refuses a child start whose parent stops before reservation', () => {
    const parent = startAgent(ctx, OPERATOR, { cwd: workDir, name: 'parent' }, generateRequestId());
    const caller: CallerContext = { kind: 'agent', id: parent.agentId, label: 'parent', depth: 0 };
    const spawn = tmux.newSession.bind(tmux);
    tmux.newSession = (opts) => {
      spawn(opts);
      stopAgent(ctx, OPERATOR, { agent: parent.agentId }, generateRequestId());
    };
    expect(() => startAgent(ctx, caller, { cwd: workDir, name: 'late-child' }, generateRequestId()))
      .toThrow(expect.objectContaining({ code: 'AGENT_NOT_ACTIVE' }));
    expect(ctx.db.prepare('SELECT id FROM agents WHERE parent_id = ?').all(parent.agentId)).toEqual([]);
    expect(tmux.sessions.size).toBe(0);
  });

  it.each([false, true])('drains children added after the cascade snapshot (retry: %s)', (failLateKill) => {
    const parent = startAgent(ctx, OPERATOR, { cwd: workDir, name: 'parent' }, generateRequestId());
    const caller: CallerContext = { kind: 'agent', id: parent.agentId, label: 'parent', depth: 0 };
    const parentSession = getSessionAndMcpPath(ctx, parent.agentId).tmuxSession;
    const kill = tmux.killSession.bind(tmux);
    tmux.killSession = (session) => {
      if (session === parentSession) {
        startAgent(ctx, caller, { cwd: workDir, name: 'late-child' }, generateRequestId());
      } else if (failLateKill) {
        throw new Error('late child kill failed');
      }
      kill(session);
    };
    const stop = () => stopAgent(ctx, OPERATOR, { agent: parent.agentId }, generateRequestId());
    if (failLateKill) {
      expect(stop).toThrow(expect.objectContaining({ code: 'TMUX_ERROR' }));
      tmux.killSession = kill;
    }
    expect(stop().stoppedDescendants).toEqual(['late-child']);
    expect(ctx.db.prepare('SELECT status FROM agents WHERE parent_id = ?').all(parent.agentId))
      .toEqual([{ status: 'stopped' }]);
    expect(tmux.sessions.size).toBe(0);
  });

  it('[#12] supports stopped idempotencyKey reuse, from_key isolation across reused names, wake debounce, and deferred_busy wakeup', () => {
    // 1. Stopped agent's idempotencyKey can be reused to start a new active agent
    const worker1 = startAgent(
      ctx,
      OPERATOR,
      { cwd: workDir, name: 'worker', idempotencyKey: 'reusable-start-key' },
      generateRequestId(),
    );
    const target = startAgent(ctx, OPERATOR, { cwd: workDir, name: 'target' }, generateRequestId());

    const worker1Caller: CallerContext = {
      kind: 'agent',
      id: worker1.agentId,
      label: 'worker',
      depth: 0,
    };

    const msgFrom1 = sendMessage(
      ctx,
      worker1Caller,
      { to: 'target', body: 'from worker v1', idempotencyKey: 'same-msg-idem-key' },
      generateRequestId(),
    );
    expect(msgFrom1.deduplicated).toBe(false);
    expect(msgFrom1.wakeStatus).toBe('sent');
    expect(tmux.wakeNudges).toHaveLength(1);

    stopAgent(ctx, OPERATOR, { agent: worker1.agentId }, generateRequestId());

    // Advance past wakeDebounceSec (2s) so later idle wake behavior is clear
    currentTime = new Date(currentTime.getTime() + 5_000);

    const worker2 = startAgent(
      ctx,
      OPERATOR,
      { cwd: workDir, name: 'worker', idempotencyKey: 'reusable-start-key' },
      generateRequestId(),
    );
    expect(worker2.deduplicated).toBe(false);
    expect(worker2.agentId).not.toBe(worker1.agentId);

    // 2. Reused agent name 'worker' does NOT collide on messages.from_key with same idempotencyKey
    const worker2Caller: CallerContext = {
      kind: 'agent',
      id: worker2.agentId,
      label: 'worker',
      depth: 0,
    };
    const msgFrom2 = sendMessage(
      ctx,
      worker2Caller,
      { to: 'target', body: 'from worker v2', idempotencyKey: 'same-msg-idem-key' },
      generateRequestId(),
    );
    expect(msgFrom2.deduplicated).toBe(false);
    expect(msgFrom2.messageId).not.toBe(msgFrom1.messageId);
    expect(tmux.wakeNudges).toHaveLength(2);

    // 3. Two rapid sendMessage calls to idle target within wakeDebounceSec (2s) emit only 1 wake nudge
    currentTime = new Date(currentTime.getTime() + 5_000);
    const rapid1 = sendMessage(
      ctx,
      OPERATOR,
      { to: 'target', body: 'rapid 1', idempotencyKey: 'rapid-k1' },
      generateRequestId(),
    );
    currentTime = new Date(currentTime.getTime() + 500);
    const rapid2 = sendMessage(
      ctx,
      OPERATOR,
      { to: 'target', body: 'rapid 2', idempotencyKey: 'rapid-k2' },
      generateRequestId(),
    );
    expect(rapid1.wakeStatus).toBe('sent');
    // Debounced: no nudge was sent, so it stays deferred for the next reconcile (never 'sent' without a nudge).
    expect(rapid2.wakeStatus).toBe('deferred_busy');
    expect(tmux.wakeNudges).toHaveLength(3); // +1 for rapid1, +0 for rapid2

    // 4. Message sent while target is busy (deferred_busy) wakes once when target becomes idle
    const targetInfo = getSessionAndMcpPath(ctx, target.agentId);
    tmux.setSessionScreen(targetInfo.tmuxSession, BUSY_SCREEN);

    currentTime = new Date(currentTime.getTime() + 5_000);
    const deferred = sendMessage(
      ctx,
      OPERATOR,
      { to: 'target', body: 'while busy', idempotencyKey: 'busy-k1' },
      generateRequestId(),
    );
    expect(deferred.wakeStatus).toBe('deferred_busy');
    expect(tmux.wakeNudges).toHaveLength(3);

    // Target becomes idle -> reconcileAndWake advances deferred_busy to sent and emits 1 wake nudge
    tmux.setSessionScreen(targetInfo.tmuxSession, IDLE_SCREEN);
    const rec = reconcileAndWake(ctx, generateRequestId());
    expect(rec.woken).toEqual([target.agentId]);
    expect(tmux.wakeNudges).toHaveLength(4);

    const deferredRow = ctx.db
      .prepare('SELECT wake_status FROM messages WHERE id = ?')
      .get(deferred.messageId) as { wake_status: string };
    expect(deferredRow.wake_status).toBe('sent');

    // Verify all 5 messages are readable in target's inbox
    const targetCaller: CallerContext = {
      kind: 'agent',
      id: target.agentId,
      label: 'target',
      depth: 0,
    };
    const inbox = inboxRead(ctx, targetCaller, { limit: 20 }, generateRequestId());
    expect(inbox.messages).toHaveLength(5);
  });

  it('keeps the message as blocked_approval (no error) when the wake re-check sees an approval prompt', () => {
    const target = startAgent(ctx, OPERATOR, { cwd: workDir, name: 'wake-guard' }, generateRequestId());
    const origSendWake = tmux.sendWakeNudge.bind(tmux);
    let sawBlockIf = false;
    tmux.sendWakeNudge = (opts: { blockIf?: (paneText: string, stage: 'before_paste' | 'before_enter') => boolean }) => {
      sawBlockIf = typeof opts.blockIf === 'function' &&
        opts.blockIf('Do you want to proceed?\n❯ 1. Yes\n  2. No\nEnter to confirm · Esc to cancel', 'before_enter') &&
        !opts.blockIf(`${'─'.repeat(20)}\n❯ \n${'─'.repeat(20)}\n  ? for shortcuts`, 'before_paste') &&
        // Unknown modal: blocked before the paste (fail-safe), not before Enter.
        opts.blockIf('Unexpected modal prompt\nPress a key', 'before_paste') &&
        !opts.blockIf('Unexpected modal prompt\nPress a key', 'before_enter');
      throw new OrknexError('WAKE_BLOCKED', 'simulated approval prompt');
    };
    try {
      const res = sendMessage(
        ctx,
        OPERATOR,
        { to: target.agentId, body: 'guarded wake', idempotencyKey: 'wake-guard-1' },
        generateRequestId(),
      );
      expect(sawBlockIf).toBe(true);
      expect(res.wakeStatus).toBe('blocked_approval');
      const row = ctx.db
        .prepare('SELECT wake_status, status FROM messages WHERE id = ?')
        .get(res.messageId) as { wake_status: string; status: string };
      expect(row).toEqual({ wake_status: 'blocked_approval', status: 'pending' });
    } finally {
      tmux.sendWakeNudge = origSendWake;
    }
  });

  it('reserves the agy survey Skip across processes: one skip per agent per 30 s', () => {
    const other = createContext({ home, tmux, notifier: { notify: () => {} } });
    try {
      expect(claimSurveySkip(ctx, generateRequestId(), 'system', 'ag_survey1', 'gemini')).toBe(true);
      // A second process (its own connection, its own module state) sees the reservation.
      expect(claimSurveySkip(other, generateRequestId(), 'system', 'ag_survey1', 'gemini')).toBe(false);
      expect(claimSurveySkip(other, generateRequestId(), 'system', 'ag_survey2', 'gemini')).toBe(true);
      ctx.db
        .prepare("UPDATE audit_log SET timestamp = ? WHERE action = 'survey_skip'")
        .run(new Date(Date.now() - 31_000).toISOString());
      expect(claimSurveySkip(other, generateRequestId(), 'system', 'ag_survey1', 'gemini')).toBe(true);
    } finally {
      other.close();
    }
  });

  it('rejects multi-byte bodies exceeding maxMessageBytes and reverts wake_status if sendWakeNudge fails', () => {
    const target = startAgent(ctx, OPERATOR, { cwd: workDir, name: 'wake-fail' }, generateRequestId());

    // Multi-byte UTF-8 test: 6000 emoji/Turkish chars -> >16384 bytes even though string.length < 16384
    const multiByteBody = 'ş'.repeat(9000); // 18000 UTF-8 bytes > 16384
    expect(() =>
      sendMessage(
        ctx,
        OPERATOR,
        { to: target.agentId, body: multiByteBody, idempotencyKey: 'utf8-too-big' },
        generateRequestId(),
      ),
    ).toThrowError(OrknexError);

    // Simulate TMUX_ERROR inside sendWakeNudge while tmux session stays alive
    const origSendWake = tmux.sendWakeNudge.bind(tmux);
    tmux.sendWakeNudge = () => {
      throw new OrknexError('TMUX_ERROR', 'simulated paste failure');
    };

    // The message is committed before the wake: the send reports it stored, wake deferred, and the
    // wake failure separately (never as a failed send of a message that exists).
    const stored = sendMessage(
      ctx,
      OPERATOR,
      { to: target.agentId, body: 'wake should fail cleanly', idempotencyKey: 'wake-err-1' },
      generateRequestId(),
    );
    expect(stored).toMatchObject({ wakeStatus: 'deferred_busy', wakeError: 'TMUX_ERROR', deduplicated: false });
    expect(stored.messageId).toMatch(/^msg_/);
    const wakeAudit = ctx.db
      .prepare("SELECT outcome, error_code FROM audit_log WHERE action = 'agent_wake' ORDER BY id DESC LIMIT 1")
      .get() as { outcome: string; error_code: string };
    expect(wakeAudit).toEqual({ outcome: 'error', error_code: 'TMUX_ERROR' });

    const row = ctx.db
      .prepare('SELECT wake_status FROM messages WHERE to_agent_id = ? AND idempotency_key = ?')
      .get(target.agentId, 'wake-err-1') as { wake_status: string };
    expect(row.wake_status).toBe('deferred_busy');

    // Restore sendWakeNudge -> reconcileAndWake delivers deferred message cleanly
    tmux.sendWakeNudge = origSendWake;
    const rec = reconcileAndWake(ctx, generateRequestId());
    expect(rec.woken).toEqual([target.agentId]);

    const upgraded = ctx.db
      .prepare('SELECT wake_status FROM messages WHERE to_agent_id = ? AND idempotency_key = ?')
      .get(target.agentId, 'wake-err-1') as { wake_status: string };
    expect(upgraded.wake_status).toBe('sent');
  });

  it('routes to:"operator" into operator_messages with redaction, dedup, and strict agent isolation', () => {
    const sender = startAgent(ctx, OPERATOR, { cwd: workDir, name: 'reporter' }, generateRequestId());
    const other = startAgent(ctx, OPERATOR, { cwd: workDir, name: 'bystander' }, generateRequestId());

    const senderCaller: CallerContext = {
      kind: 'agent',
      id: sender.agentId,
      label: 'reporter',
      depth: 0,
    };
    const otherCaller: CallerContext = {
      kind: 'agent',
      id: other.agentId,
      label: 'bystander',
      depth: 0,
    };

    const secret = 'sk-ant-operatorsecret1234567890abcdef';
    const res1 = sendMessage(
      ctx,
      senderCaller,
      {
        to: 'operator',
        body: `Summary done. Key=${secret}`,
        idempotencyKey: 'op-reply-1',
      },
      generateRequestId(),
    );
    expect(res1.toAgentId).toBe('operator');
    expect(res1.toName).toBe('operator');
    expect(res1.redacted).toBe(true);
    expect(res1.wakeStatus).toBe('not_attempted');
    expect(res1.deduplicated).toBe(false);

    const res2 = sendMessage(
      ctx,
      senderCaller,
      {
        to: 'operator',
        body: `Summary done. Key=${secret}`,
        idempotencyKey: 'op-reply-1',
      },
      generateRequestId(),
    );
    expect(res2.deduplicated).toBe(true);
    expect(res2.messageId).toBe(res1.messageId);

    // Other agent cannot read or ack operator_messages
    const otherInbox = inboxRead(ctx, otherCaller, {}, generateRequestId());
    expect(otherInbox.messages).toHaveLength(0);
    expect(() =>
      inboxAck(ctx, otherCaller, { messageId: res1.messageId }, generateRequestId()),
    ).toThrowError(OrknexError);

    // Operator reads and acks cleanly
    const opInbox1 = inboxRead(ctx, OPERATOR, {}, generateRequestId());
    expect(opInbox1.agentId).toBe('operator');
    expect(opInbox1.messages).toHaveLength(1);
    expect(opInbox1.messages[0]?.body).toContain('[REDACTED:anthropic_key]');
    expect(opInbox1.messages[0]?.body).not.toContain(secret);

    const opAck1 = inboxAck(ctx, OPERATOR, { messageId: res1.messageId }, generateRequestId());
    expect(opAck1.alreadyAcked).toBe(false);
    const opAck2 = inboxAck(ctx, OPERATOR, { messageId: res1.messageId }, generateRequestId());
    expect(opAck2.alreadyAcked).toBe(true);

    const opInbox2 = inboxRead(ctx, OPERATOR, {}, generateRequestId());
    expect(opInbox2.messages).toHaveLength(0);
  });

  it('sends the runtime-exceeded notification at most once per agent across repeated reconciles', () => {
    const worker = startAgent(ctx, OPERATOR, { cwd: workDir, name: 'long-runner' }, generateRequestId());
    expect(ctx.config.limits.maxRuntimeSec).toBe(28800);

    // Advance past 8h maxRuntimeSec + multiple 60s debounce windows
    currentTime = new Date(currentTime.getTime() + 29000 * 1000);
    reconcileAndWake(ctx, generateRequestId());
    expect(notifier.notifications).toHaveLength(1);
    expect(notifier.notifications[0]?.title).toBe('Orknex: süre aşıldı');
    expect(notifier.notifications[0]?.message).toContain(worker.name);

    currentTime = new Date(currentTime.getTime() + 120 * 1000);
    reconcileAndWake(ctx, generateRequestId());
    currentTime = new Date(currentTime.getTime() + 300 * 1000);
    reconcileAndWake(ctx, generateRequestId());
    expect(notifier.notifications).toHaveLength(1);
  });
});
