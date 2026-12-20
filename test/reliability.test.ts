import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  OrknexError,
  RealTmuxClient,
  createContext,
  generateRequestId,
  initOrknexHome,
  listAgents,
  markAgentDead,
  openDatabase,
  pruneDeadAgents,
  reconcileAndWake,
  sendMessage,
  startAgent,
  stopAgent,
  type AgentRow,
  type CallerContext,
  type Notifier,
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
  public readonly wakeNudges: Array<{ session: string; text: string }> = [];
  /** Sessions whose has-session probe fails with a non-"missing" tmux error. */
  public readonly brokenProbe = new Set<string>();
  /** Sessions whose capture-pane fails. */
  public readonly brokenCapture = new Set<string>();
  public onHasSession: ((session: string) => boolean | undefined) | null = null;

  constructor(private defaultPaneText = IDLE_SCREEN) {}

  setDefaultPaneText(paneText: string): void {
    this.defaultPaneText = paneText;
  }

  setSessionScreen(session: string, paneText: string): void {
    this.sessions.set(session, paneText);
  }

  newSession(opts: { session: string }): void {
    this.sessions.set(opts.session, this.defaultPaneText);
  }

  hasSession(session: string): boolean {
    const override = this.onHasSession?.(session);
    if (override !== undefined) {
      return override;
    }
    if (this.brokenProbe.has(session)) {
      throw new OrknexError('TMUX_ERROR', 'tmux command failed (has-session): permission denied');
    }
    return this.sessions.has(session);
  }

  capturePane(session: string): string {
    if (this.brokenCapture.has(session)) {
      throw new OrknexError('TMUX_ERROR', 'tmux command failed (capture-pane): simulated');
    }
    return this.sessions.get(session) ?? '';
  }

  sendWakeNudge(opts: { session: string; text: string }): void {
    this.wakeNudges.push({ session: opts.session, text: opts.text });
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
  notify(_title: string, _message: string): void {}
}

const OPERATOR: CallerContext = { kind: 'operator', id: 'operator', label: 'operator', depth: -1 };

function sessionOf(ctx: OrknexContext, agentId: string): string {
  return (
    ctx.db.prepare('SELECT tmux_session FROM agents WHERE id = ?').get(agentId) as {
      tmux_session: string;
    }
  ).tmux_session;
}

function statusOf(ctx: OrknexContext, agentId: string): string {
  return (ctx.db.prepare('SELECT status FROM agents WHERE id = ?').get(agentId) as { status: string })
    .status;
}

function wakeStatusOf(ctx: OrknexContext, messageId: string): string {
  return (
    ctx.db.prepare('SELECT wake_status FROM messages WHERE id = ?').get(messageId) as {
      wake_status: string;
    }
  ).wake_status;
}

function deadAuditCount(ctx: OrknexContext, agentId: string): number {
  return (
    ctx.db
      .prepare("SELECT COUNT(*) AS cnt FROM audit_log WHERE action = 'agent_dead' AND target_id = ?")
      .get(agentId) as { cnt: number }
  ).cnt;
}

describe('reliability hardening (wake delivery, stop races, tmux probes, idempotency scope, listing)', () => {
  let tempRoot: string;
  let home: string;
  let workDir: string;
  let tmux: MockTmuxClient;
  let currentTime: Date;
  let ctx: OrknexContext;

  const advance = (ms: number): void => {
    currentTime = new Date(currentTime.getTime() + ms);
  };

  beforeEach(() => {
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'orknex-reliability-'));
    home = path.join(tempRoot, 'home');
    workDir = path.join(tempRoot, 'workspace');
    fs.mkdirSync(workDir, { recursive: true });
    initOrknexHome(home, workDir);
    tmux = new MockTmuxClient(IDLE_SCREEN);
    currentTime = new Date('2026-11-24T10:00:00.000Z');
    ctx = createContext({ home, tmux, notifier: new MockNotifier(), now: () => currentTime });
  });

  afterEach(() => {
    ctx.close();
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  it('C1: a message blocked by approval is woken once the agent returns to idle', () => {
    tmux.setDefaultPaneText(APPROVAL_SCREEN);
    const worker = startAgent(ctx, OPERATOR, { cwd: workDir, name: 'worker' }, generateRequestId());
    const sent = sendMessage(
      ctx,
      OPERATOR,
      { to: 'worker', body: 'after approval', idempotencyKey: 'c1' },
      generateRequestId(),
    );
    expect(sent.wakeStatus).toBe('blocked_approval');
    expect(tmux.wakeNudges).toHaveLength(0);

    tmux.setSessionScreen(sessionOf(ctx, worker.agentId), IDLE_SCREEN);
    advance(1000);
    const rec = reconcileAndWake(ctx, generateRequestId());
    expect(rec.woken).toEqual([worker.agentId]);
    expect(tmux.wakeNudges).toHaveLength(1);
    expect(wakeStatusOf(ctx, sent.messageId)).toBe('sent');
  });

  it('I1: a debounced wake keeps the message deferred until a later reconcile actually nudges', () => {
    startAgent(ctx, OPERATOR, { cwd: workDir, name: 'target' }, generateRequestId());
    advance(20_000);
    const first = sendMessage(
      ctx,
      OPERATOR,
      { to: 'target', body: 'one', idempotencyKey: 'i1-a' },
      generateRequestId(),
    );
    expect(first.wakeStatus).toBe('sent');
    expect(tmux.wakeNudges).toHaveLength(1);

    advance(500);
    const second = sendMessage(
      ctx,
      OPERATOR,
      { to: 'target', body: 'two', idempotencyKey: 'i1-b' },
      generateRequestId(),
    );
    expect(second.wakeStatus).toBe('deferred_busy');
    expect(tmux.wakeNudges).toHaveLength(1);

    // Still inside the debounce window: no nudge and no silent flip to 'sent'.
    advance(500);
    expect(reconcileAndWake(ctx, generateRequestId()).woken).toEqual([]);
    expect(wakeStatusOf(ctx, second.messageId)).toBe('deferred_busy');

    advance(3000);
    const rec = reconcileAndWake(ctx, generateRequestId());
    expect(rec.woken).toHaveLength(1);
    expect(tmux.wakeNudges).toHaveLength(2);
    expect(wakeStatusOf(ctx, second.messageId)).toBe('sent');
  });

  it('I5: an agent stopped mid-reconcile stays stopped and gets no agent_dead audit', () => {
    const a = startAgent(ctx, OPERATOR, { cwd: workDir, name: 'race-a' }, generateRequestId());
    const sessionA = sessionOf(ctx, a.agentId);

    // Simulate `orknex stop` landing between reconcile's snapshot and its dead marking.
    tmux.onHasSession = (session) => {
      if (session !== sessionA) {
        return undefined;
      }
      ctx.db
        .prepare("UPDATE agents SET status = 'stopped', stopped_at = ? WHERE id = ?")
        .run(currentTime.toISOString(), a.agentId);
      tmux.sessions.delete(sessionA);
      return false;
    };
    const rec = reconcileAndWake(ctx, generateRequestId());
    tmux.onHasSession = null;

    expect(rec.markedDead).toEqual([]);
    expect(statusOf(ctx, a.agentId)).toBe('stopped');
    expect(deadAuditCount(ctx, a.agentId)).toBe(0);

    const row = ctx.db.prepare('SELECT * FROM agents WHERE id = ?').get(a.agentId) as AgentRow;
    expect(markAgentDead(ctx, row, generateRequestId(), currentTime.toISOString())).toBe(false);
    expect(statusOf(ctx, a.agentId)).toBe('stopped');
  });

  it('I5: a status update never resurrects an agent stopped concurrently', () => {
    const a = startAgent(ctx, OPERATOR, { cwd: workDir, name: 'race-b' }, generateRequestId());
    const sessionA = sessionOf(ctx, a.agentId);
    advance(20_000);
    tmux.onHasSession = (session) => {
      if (session === sessionA) {
        ctx.db.prepare("UPDATE agents SET status = 'stopped' WHERE id = ?").run(a.agentId);
      }
      return undefined;
    };
    reconcileAndWake(ctx, generateRequestId());
    tmux.onHasSession = null;
    expect(statusOf(ctx, a.agentId)).toBe('stopped');
  });

  it('I6: a tmux probe error is not treated as a dead session by reconcile or prune', () => {
    const a = startAgent(ctx, OPERATOR, { cwd: workDir, name: 'probe-a' }, generateRequestId());
    const sessionA = sessionOf(ctx, a.agentId);
    tmux.brokenProbe.add(sessionA);

    const rec = reconcileAndWake(ctx, generateRequestId());
    expect(rec.markedDead).toEqual([]);
    expect(pruneDeadAgents(ctx, generateRequestId())).toEqual([]);
    // startAgent prunes first; it must not kill the unreadable agent either.
    startAgent(ctx, OPERATOR, { cwd: workDir, name: 'probe-b' }, generateRequestId());
    expect(statusOf(ctx, a.agentId)).not.toBe('dead');
    expect(deadAuditCount(ctx, a.agentId)).toBe(0);

    tmux.brokenProbe.delete(sessionA);
    tmux.sessions.delete(sessionA);
    expect(pruneDeadAgents(ctx, generateRequestId())).toEqual([a.agentId]);
  });

  it('I8: agent_start idempotencyKey is scoped per caller', () => {
    const fromOperator = startAgent(
      ctx,
      OPERATOR,
      { cwd: workDir, name: 'parent', idempotencyKey: 'shared-key' },
      generateRequestId(),
    );
    const parentCaller: CallerContext = {
      kind: 'agent',
      id: fromOperator.agentId,
      label: 'parent',
      depth: 0,
    };
    const fromAgent = startAgent(
      ctx,
      parentCaller,
      { cwd: workDir, name: 'child', idempotencyKey: 'shared-key' },
      generateRequestId(),
    );
    expect(fromAgent.deduplicated).toBe(false);
    expect(fromAgent.agentId).not.toBe(fromOperator.agentId);
    expect(fromAgent.parentId).toBe(fromOperator.agentId);

    const again = startAgent(
      ctx,
      parentCaller,
      { cwd: workDir, name: 'child', idempotencyKey: 'shared-key' },
      generateRequestId(),
    );
    expect(again.deduplicated).toBe(true);
    expect(again.agentId).toBe(fromAgent.agentId);

    const opAgain = startAgent(
      ctx,
      OPERATOR,
      { cwd: workDir, name: 'parent', idempotencyKey: 'shared-key' },
      generateRequestId(),
    );
    expect(opAgain.deduplicated).toBe(true);
    expect(opAgain.agentId).toBe(fromOperator.agentId);
  });

  it('start reserves slot, name and idempotency key before spawning tmux (concurrent starts)', () => {
    const reserve = (agentId: string, pid: number, extra: { key?: string; name?: string } = {}): void => {
      ctx.db
        .prepare(
          'INSERT INTO agent_start_reservations (agent_id, parent_key, idempotency_key, name, pid, created_at) VALUES (?, ?, ?, ?, ?, ?)',
        )
        .run(agentId, '', extra.key ?? null, extra.name ?? null, pid, currentTime.toISOString());
    };
    const expectCode = (fn: () => unknown, code: string): void => {
      try {
        fn();
      } catch (err) {
        expect((err as OrknexError).code).toBe(code);
        return;
      }
      expect.fail(`expected ${code}`);
    };
    const reservations = (): number =>
      (ctx.db.prepare('SELECT COUNT(*) AS n FROM agent_start_reservations').get() as { n: number }).n;

    // Another live process is starting with the same key / name: refused before any session exists.
    reserve('ag_other1', process.ppid, { key: 'dup-key', name: 'busy-name' });
    expectCode(() => startAgent(ctx, OPERATOR, { cwd: workDir, idempotencyKey: 'dup-key' }, generateRequestId()), 'NAME_CONFLICT');
    expectCode(() => startAgent(ctx, OPERATOR, { cwd: workDir, name: 'busy-name' }, generateRequestId()), 'NAME_CONFLICT');
    expect(tmux.sessions.size).toBe(0);

    // The in-flight start holds a slot: with maxAgents 2 and one live agent, the last slot is taken.
    ctx.config.limits.maxAgents = 2;
    startAgent(ctx, OPERATOR, { cwd: workDir, name: 'first' }, generateRequestId());
    expect(tmux.sessions.size).toBe(1);
    expectCode(() => startAgent(ctx, OPERATOR, { cwd: workDir, name: 'second' }, generateRequestId()), 'LIMIT_EXCEEDED');
    expect(tmux.sessions.size).toBe(1);

    // A reservation whose process is gone is dropped; a successful start leaves no reservation.
    ctx.db.prepare('DELETE FROM agent_start_reservations').run();
    reserve('ag_crashed', 2147483646);
    startAgent(ctx, OPERATOR, { cwd: workDir, name: 'second' }, generateRequestId());
    expect(reservations()).toBe(0);

    // A failed spawn frees its reservation too.
    ctx.config.limits.maxAgents = 10;
    const original = tmux.newSession.bind(tmux);
    tmux.newSession = () => {
      throw new OrknexError('TMUX_ERROR', 'spawn failed');
    };
    expectCode(() => startAgent(ctx, OPERATOR, { cwd: workDir, name: 'third' }, generateRequestId()), 'TMUX_ERROR');
    tmux.newSession = original;
    expect(reservations()).toBe(0);
  });

  it('I8: migration v5 swaps the global idempotency index for a per-caller one on an existing DB', () => {
    const dbHome = path.join(tempRoot, 'mig-home');
    openDatabase(dbHome).close();
    // Roll the DB back to its v4 shape.
    const raw = new Database(path.join(dbHome, 'orknex.db'));
    raw.exec(`
      DROP INDEX IF EXISTS idx_agents_active_idem_scoped;
      CREATE UNIQUE INDEX idx_agents_active_idem ON agents(idempotency_key)
        WHERE idempotency_key IS NOT NULL AND status NOT IN ('stopped', 'dead');
    `);
    raw.prepare('DELETE FROM schema_migrations WHERE version = ?').run(5);
    raw.close();

    const db = openDatabase(dbHome);
    try {
      const names = (
        db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'agents'").all() as Array<{
          name: string;
        }>
      ).map((r) => r.name);
      expect(names).toContain('idx_agents_active_idem_scoped');
      expect(names).not.toContain('idx_agents_active_idem');
      expect(db.prepare('SELECT version FROM schema_migrations WHERE version = ?').get(5)).toBeDefined();
    } finally {
      db.close();
    }
  });

  it('closes the database when setup fails after opening it', () => {
    const dbHome = path.join(tempRoot, 'setup-failure');
    const failure = new Error('cannot set database permissions');
    const chmodSync = fs.chmodSync;
    const close = vi.spyOn(Database.prototype, 'close');
    const chmod = vi.spyOn(fs, 'chmodSync').mockImplementation((file, mode) => {
      if (file === path.join(dbHome, 'orknex.db')) {
        throw failure;
      }
      chmodSync(file, mode);
    });
    try {
      expect(() => openDatabase(dbHome)).toThrow(failure);
      expect(close).toHaveBeenCalledTimes(1);
    } finally {
      close.mockRestore();
      chmod.mockRestore();
    }
  });

  it('I9: includeStopped listing keeps active agents and the newest history within the limit', () => {
    const stoppedIds: string[] = [];
    for (let i = 0; i < 4; i += 1) {
      advance(1000);
      const s = startAgent(ctx, OPERATOR, { cwd: workDir, name: `old-${i}` }, generateRequestId());
      stopAgent(ctx, OPERATOR, { agent: s.agentId }, generateRequestId());
      stoppedIds.push(s.agentId);
    }
    advance(1000);
    const active1 = startAgent(ctx, OPERATOR, { cwd: workDir, name: 'live-1' }, generateRequestId());
    advance(1000);
    const active2 = startAgent(ctx, OPERATOR, { cwd: workDir, name: 'live-2' }, generateRequestId());

    const res = listAgents(ctx, OPERATOR, { includeStopped: true, limit: 3 }, generateRequestId());
    const ids = res.agents.map((a) => a.id);
    expect(ids).toHaveLength(3);
    // Newest stopped row plus both active agents, displayed oldest-first.
    expect(ids).toEqual([stoppedIds[3], active1.agentId, active2.agentId]);

    const one = listAgents(ctx, OPERATOR, { includeStopped: true, limit: 1 }, generateRequestId());
    expect(one.agents.map((a) => a.status)).not.toContain('stopped');
  });

  it('N1: reserved agent names are rejected', () => {
    for (const name of ['operator', 'system']) {
      expect(() => startAgent(ctx, OPERATOR, { cwd: workDir, name }, generateRequestId())).toThrowError(
        /reserved/,
      );
    }
  });

  it('N3: one unreadable pane does not abort reconcile or sending', () => {
    const a = startAgent(ctx, OPERATOR, { cwd: workDir, name: 'cap-a' }, generateRequestId());
    const b = startAgent(ctx, OPERATOR, { cwd: workDir, name: 'cap-b' }, generateRequestId());
    const sessionA = sessionOf(ctx, a.agentId);
    const sessionB = sessionOf(ctx, b.agentId);
    advance(20_000);

    tmux.setSessionScreen(sessionB, BUSY_SCREEN);
    const toB = sendMessage(
      ctx,
      OPERATOR,
      { to: 'cap-b', body: 'later', idempotencyKey: 'n3-b' },
      generateRequestId(),
    );
    expect(toB.wakeStatus).toBe('deferred_busy');

    tmux.brokenCapture.add(sessionA);
    tmux.setSessionScreen(sessionB, IDLE_SCREEN);
    advance(3000);
    const rec = reconcileAndWake(ctx, generateRequestId());
    expect(rec.woken).toEqual([b.agentId]);
    expect(rec.markedDead).toEqual([]);
    expect(statusOf(ctx, a.agentId)).not.toBe('dead');

    // Sending to the unreadable agent stores the message without any keystrokes.
    const nudgesBefore = tmux.wakeNudges.length;
    const toA = sendMessage(
      ctx,
      OPERATOR,
      { to: 'cap-a', body: 'queued', idempotencyKey: 'n3-a' },
      generateRequestId(),
    );
    expect(toA.wakeStatus).toBe('deferred_busy');
    expect(tmux.wakeNudges).toHaveLength(nudgesBefore);

    expect(listAgents(ctx, OPERATOR, {}, generateRequestId()).agents).toHaveLength(2);

    // Capture failing because the session vanished is a dead agent, not an unreadable one.
    tmux.sessions.delete(sessionA);
    expect(reconcileAndWake(ctx, generateRequestId()).markedDead).toEqual([a.agentId]);
  });

  it('I3: gemini targets are not nudged and the result says the message was only stored', () => {
    for (const cli of ['gemini'] as const) {
      const agent = startAgent(ctx, OPERATOR, { cwd: workDir, name: `${cli}-x`, cli }, generateRequestId());
      advance(30_000);
      const sent = sendMessage(
        ctx,
        OPERATOR,
        { to: agent.agentId, body: 'hello', idempotencyKey: `i3-${cli}` },
        generateRequestId(),
      );
      expect(sent.wakeStatus).toBe('not_attempted');
      expect(sent.note).toMatch(/not connected to the orknex inbox/);
      reconcileAndWake(ctx, generateRequestId());
      expect(wakeStatusOf(ctx, sent.messageId)).toBe('not_attempted');
    }
    expect(tmux.wakeNudges).toHaveLength(0);

    startAgent(ctx, OPERATOR, { cwd: workDir, name: 'claude-x' }, generateRequestId());
    advance(30_000);
    const toClaude = sendMessage(
      ctx,
      OPERATOR,
      { to: 'claude-x', body: 'hello', idempotencyKey: 'i3-claude' },
      generateRequestId(),
    );
    expect(toClaude.wakeStatus).toBe('sent');
    expect(toClaude.note).toBeUndefined();
  });

  it('I3b: codex targets are wired to the orknex MCP inbox and get the wake nudge', () => {
    const agent = startAgent(ctx, OPERATOR, { cwd: workDir, name: 'codex-x', cli: 'codex' }, generateRequestId());
    advance(30_000);
    const sent = sendMessage(
      ctx,
      OPERATOR,
      { to: agent.agentId, body: 'hello', idempotencyKey: 'i3-codex' },
      generateRequestId(),
    );
    expect(sent.wakeStatus).toBe('sent');
    expect(sent.wakeStatus).not.toBe('not_attempted');
    expect(sent.note).toBeUndefined();
    expect(tmux.wakeNudges).toHaveLength(1);
    expect(tmux.wakeNudges[0]?.text).toMatch(/inbox_read/);
  });
});

describe('RealTmuxClient.hasSession error classification (fake tmux binary, never the real server)', () => {
  let binDir: string;
  let originalPath: string | undefined;
  const socket = `orknex-test-reliability-${crypto.randomBytes(4).toString('hex')}`;

  beforeAll(() => {
    binDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orknex-fake-tmux-'));
    const script = [
      '#!/bin/sh',
      'if [ -n "$FAKE_TMUX_STDERR" ]; then',
      '  printf "%s\\n" "$FAKE_TMUX_STDERR" >&2',
      '  exit 1',
      'fi',
      'exit 0',
      '',
    ].join('\n');
    fs.writeFileSync(path.join(binDir, 'tmux'), script, { mode: 0o755 });
    originalPath = process.env.PATH;
    process.env.PATH = `${binDir}${path.delimiter}${originalPath ?? ''}`;
  });

  afterEach(() => {
    delete process.env.FAKE_TMUX_STDERR;
  });

  afterAll(() => {
    process.env.PATH = originalPath;
    fs.rmSync(binDir, { recursive: true, force: true });
  });

  it('returns true/false only for definitive answers and throws TMUX_ERROR otherwise', () => {
    const client = new RealTmuxClient(socket);
    expect(client.hasSession('x')).toBe(true);

    for (const stderr of [
      "can't find session: =x",
      'no server running on /tmp/tmux-501/orknex-test',
      'error connecting to /tmp/tmux-501/orknex-test (No such file or directory)',
    ]) {
      process.env.FAKE_TMUX_STDERR = stderr;
      expect(client.hasSession('x')).toBe(false);
    }

    process.env.FAKE_TMUX_STDERR = 'error connecting to /tmp/tmux-501/orknex-test (Permission denied)';
    let thrown: unknown;
    try {
      client.hasSession('x');
    } catch (err) {
      thrown = err;
    }
    expect(thrown).toBeInstanceOf(OrknexError);
    expect((thrown as OrknexError).code).toBe('TMUX_ERROR');
  });
});
