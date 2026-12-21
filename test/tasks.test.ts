import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { minimalPathWithTmux, removeTestTmuxSocket } from './tmux-socket.js';
import {
  addTask,
  cancelTask,
  createContext,
  findDependencyCycle,
  finishTask,
  generateRequestId,
  initOrknexHome,
  listTasks,
  loadConfig,
  OPERATOR_ONLY_BASH_DENY,
  openDatabase,
  startAgent,
  stopAgent,
  taskIdempotencyKey,
  type CallerContext,
  type OrknexContext,
  type TmuxClient,
} from '../src/core/index.js';

const OPERATOR: CallerContext = { kind: 'operator', id: 'operator', label: 'operator', depth: -1 };
const CLI_PATH = path.resolve('dist/cli.js');

const idleScreen = ['─'.repeat(40), '❯ ', '─'.repeat(40), '  ⏸ manual mode on · ? for shortcuts'].join('\n');

class FakeTmux implements TmuxClient {
  readonly sessions = new Set<string>();
  readonly nudged: string[] = [];
  onCapture: (() => void) | null = null;
  newSession(opts: { session: string; args: string[] }): void {
    this.sessions.add(opts.session);
  }
  hasSession(session: string): boolean {
    return this.sessions.has(session);
  }
  capturePane(): string {
    const hook = this.onCapture;
    this.onCapture = null;
    hook?.();
    return idleScreen;
  }
  sendWakeNudge(opts: { session: string }): void {
    this.nudged.push(opts.session);
  }
  sendApprovalChoice(): void {
    throw new Error('a task must never press a key');
  }
  killSession(session: string): void {
    this.sessions.delete(session);
  }
  attachSession(): number {
    return 0;
  }
}

describe('task dependencies (core)', () => {
  let tempRoot: string;
  let home: string;
  let tmux: FakeTmux;
  let ctx: OrknexContext;

  const start = (name: string) =>
    startAgent(ctx, OPERATOR, { cwd: tempRoot, name }, generateRequestId());
  const add = (title: string, to: string, after: string[] = [], body?: string) =>
    addTask(ctx, OPERATOR, { title, to, after, ...(body !== undefined ? { body } : {}) }, generateRequestId());
  const done = (id: string) => finishTask(ctx, OPERATOR, id, generateRequestId());
  const status = (id: string) =>
    (ctx.db.prepare('SELECT status FROM tasks WHERE id = ?').get(id) as { status: string }).status;
  const inbox = (agentId: string) =>
    ctx.db.prepare('SELECT id, body FROM messages WHERE to_agent_id = ? ORDER BY created_at').all(agentId) as Array<{
      id: string;
      body: string;
    }>;
  const audits = (action: string) =>
    ctx.db.prepare('SELECT target_id, outcome, meta_json FROM audit_log WHERE action = ? ORDER BY id').all(action) as Array<{
      target_id: string;
      outcome: string;
      meta_json: string;
    }>;

  beforeEach(() => {
    tempRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'orknex-tasks-')));
    home = path.join(tempRoot, 'home');
    initOrknexHome(home, tempRoot);
    process.env.CLAUDE_CONFIG_DIR = path.join(tempRoot, 'claude');
    tmux = new FakeTmux();
    ctx = createContext({ home, tmux, notifier: { notify: () => {} } });
  });
  afterEach(() => {
    ctx.close();
    delete process.env.CLAUDE_CONFIG_DIR;
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  it('sends a task without dependencies at once through the inbox', () => {
    const a = start('w1');
    const res = add('Write the parser', 'w1', [], 'Use zod.');
    expect(res.task).toMatchObject({ status: 'sent', agentId: a.agentId, agentName: 'w1', blockedReason: null });
    expect(res.deliveries).toEqual([
      expect.objectContaining({ taskId: res.task.id, outcome: 'sent', agentName: 'w1', messageId: res.task.messageId }),
    ]);
    const [msg] = inbox(a.agentId);
    expect(msg?.id).toBe(res.task.messageId);
    expect(msg?.body).toContain(`[orknex task ${res.task.id}] Write the parser`);
    expect(msg?.body).toContain('Use zod.');
    expect(audits('task_add')).toHaveLength(1);
    expect(audits('task_sent')).toEqual([expect.objectContaining({ target_id: res.task.id, outcome: 'ok' })]);
    // Never typed into the pane: only the fixed wake nudge.
    expect(tmux.nudged.length).toBeLessThanOrEqual(1);
  });

  it('keeps a task with unfinished dependencies waiting, and releases it only when all are done', () => {
    const a = start('w1');
    const b = start('w2');
    const first = add('A', 'w1').task;
    const second = add('B', 'w1').task;
    const after = add('C', 'w2', [first.id, second.id]).task;
    expect(after.status).toBe('waiting');
    expect(after.blockedReason).toBe('dependencies');
    expect(after.dependsOn.map((d) => d.id).sort()).toEqual([first.id, second.id].sort());
    expect(inbox(b.agentId)).toHaveLength(0);

    const r1 = done(first.id);
    expect(r1.released).toEqual([]);
    expect(status(after.id)).toBe('waiting');
    expect(inbox(b.agentId)).toHaveLength(0);

    const r2 = done(second.id);
    expect(r2.released).toEqual([after.id]);
    expect(r2.deliveries).toEqual([expect.objectContaining({ taskId: after.id, outcome: 'sent' })]);
    expect(status(after.id)).toBe('sent');
    expect(inbox(b.agentId)[0]?.body).toContain('] C');
    expect(inbox(a.agentId)).toHaveLength(2);
    expect(audits('task_done').map((x) => x.target_id)).toEqual([first.id, second.id]);
  });

  it('runs a chain A -> B -> C in order', () => {
    const a = start('w1');
    const tA = add('A', 'w1').task;
    const tB = add('B', 'w1', [tA.id]).task;
    const tC = add('C', 'w1', [tB.id]).task;
    expect([status(tA.id), status(tB.id), status(tC.id)]).toEqual(['sent', 'waiting', 'waiting']);
    done(tA.id);
    expect([status(tB.id), status(tC.id)]).toEqual(['sent', 'waiting']);
    done(tB.id);
    expect(status(tC.id)).toBe('sent');
    expect(inbox(a.agentId).map((m) => m.body.split('\n')[0])).toEqual([
      `[orknex task ${tA.id}] A`,
      `[orknex task ${tB.id}] B`,
      `[orknex task ${tC.id}] C`,
    ]);
    // Done twice is harmless.
    expect(done(tA.id).alreadyDone).toBe(true);
  });

  it('a cancelled dependency blocks its dependents, and the list says why', () => {
    start('w1');
    const tA = add('A', 'w1').task;
    const tB = add('B', 'w1').task;
    const tC = add('C', 'w1', [tA.id, tB.id]).task;
    const cancelled = cancelTask(ctx, OPERATOR, tA.id, generateRequestId());
    expect(cancelled.blockedDependents).toEqual([tC.id]);
    done(tB.id);
    expect(status(tC.id)).toBe('waiting');
    const listed = listTasks(ctx).tasks.find((t) => t.id === tC.id);
    expect(listed?.blockedReason).toBe('cancelled_dependency');
    expect(listed?.dependsOn.find((d) => d.id === tA.id)?.status).toBe('cancelled');
    expect(() => done(tA.id)).toThrow(/cancelled/);
    expect(() => add('D', 'w1', [tA.id])).toThrow(/cancelled/);
    expect(() => cancelTask(ctx, OPERATOR, tB.id, generateRequestId())).toThrow(/already done/);
    expect(cancelTask(ctx, OPERATOR, tA.id, generateRequestId()).alreadyCancelled).toBe(true);
    expect(audits('task_cancel')).toHaveLength(1);
  });

  it('keeps a task ready (not lost) when its agent is gone, and sends it to the resumed agent', () => {
    const a = start('w1');
    start('w2');
    const tA = add('A', 'w2').task;
    const tB = add('B', 'w1', [tA.id]).task;
    stopAgent(ctx, OPERATOR, { agent: 'w1' }, generateRequestId());

    const res = done(tA.id);
    expect(res.released).toEqual([tB.id]);
    expect(res.deliveries).toEqual([
      expect.objectContaining({ taskId: tB.id, outcome: 'kept_ready', reason: 'AGENT_NOT_ACTIVE' }),
    ]);
    expect(status(tB.id)).toBe('ready');
    expect(listTasks(ctx).tasks.find((t) => t.id === tB.id)).toMatchObject({
      status: 'ready',
      agentActive: false,
      blockedReason: 'agent_not_active',
    });
    expect(audits('task_sent').filter((x) => x.outcome === 'error')).toHaveLength(1);

    // `orknex resume` brings the agent back as a new row pointing at the old one.
    const back = start('w1');
    ctx.db.prepare('UPDATE agents SET resumed_from = ? WHERE id = ?').run(a.agentId, back.agentId);
    const other = add('unrelated', 'w2');
    expect(other.deliveries.map((d) => d.taskId)).toContain(tB.id);
    expect(status(tB.id)).toBe('sent');
    expect(listTasks(ctx).tasks.find((t) => t.id === tB.id)?.agentId).toBe(back.agentId);
    expect(inbox(back.agentId)[0]?.body).toContain('] B');
  });

  it('finds the resumed agent after more than ten restarts, and survives a resumed_from cycle', () => {
    const first = start('w1');
    start('w2');
    const tA = add('A', 'w2').task;
    const tB = add('B', 'w1', [tA.id]).task;
    // Eleven restarts in a row, each ended again: the 12th row is the live one.
    let previous = first.agentId;
    const chain: string[] = [first.agentId];
    for (let i = 0; i < 11; i += 1) {
      stopAgent(ctx, OPERATOR, { agent: previous }, generateRequestId());
      const next = start(`w1-r${i}`);
      ctx.db.prepare('UPDATE agents SET resumed_from = ? WHERE id = ?').run(previous, next.agentId);
      previous = next.agentId;
      chain.push(next.agentId);
    }
    const res = done(tA.id);
    expect(res.deliveries).toEqual([expect.objectContaining({ taskId: tB.id, outcome: 'sent', agentName: 'w1-r10' })]);
    expect(inbox(previous)[0]?.body).toContain('] B');

    // A corrupt loop in resumed_from (every row ended) ends the walk instead of spinning.
    stopAgent(ctx, OPERATOR, { agent: previous }, generateRequestId());
    ctx.db.prepare('UPDATE agents SET resumed_from = ? WHERE id = ?').run(previous, first.agentId);
    const tC = add('C', 'w2').task;
    const tD = add('D', 'w2', [tC.id]).task;
    ctx.db.prepare('UPDATE tasks SET agent_id = ? WHERE id = ?').run(chain[3], tD.id);
    // (B went back to ready when its agent stopped; it has no live target in the loop either.)
    const out = done(tC.id).deliveries;
    expect(out).toEqual(expect.arrayContaining([
      expect.objectContaining({ taskId: tD.id, outcome: 'kept_ready', reason: 'AGENT_NOT_ACTIVE' }),
      expect.objectContaining({ taskId: tB.id, outcome: 'kept_ready', reason: 'AGENT_NOT_ACTIVE' }),
    ]));
    expect(out).toHaveLength(2);
  });

  it('refuses unknown dependencies, bad ids, unknown agents and agent callers', () => {
    start('w1');
    expect(() => add('X', 'w1', ['task_00000000'])).toThrow(/Unknown dependency/);
    expect(() => add('X', 'w1', ['nope'])).toThrow(/Invalid task id/);
    expect(() => add('X', 'nobody')).toThrow(/No running agent/);
    expect(() => add('   ', 'w1')).toThrow(/title is required/);
    const agentCaller: CallerContext = { kind: 'agent', id: 'ag_x', label: 'x', depth: 0 };
    expect(() => addTask(ctx, agentCaller, { title: 'X', to: 'w1' }, generateRequestId())).toThrow(/operator-only/);
    expect(listTasks(ctx).tasks).toHaveLength(0);
  });

  it('detects self-dependencies and cycles', () => {
    start('w1');
    const tA = add('A', 'w1').task;
    const tB = add('B', 'w1', [tA.id]).task;
    const tC = add('C', 'w1', [tB.id]).task;
    // A depending on C would close A <- B <- C <- A.
    expect(findDependencyCycle(ctx.db, tA.id, [tC.id])).toEqual([tA.id, tC.id, tB.id, tA.id]);
    expect(findDependencyCycle(ctx.db, tA.id, [tA.id])).toEqual([tA.id, tA.id]);
    expect(findDependencyCycle(ctx.db, 'task_ffffffff', [tC.id])).toBeNull();
    // The schema refuses a self edge as a last line of defence.
    expect(() => ctx.db.prepare('INSERT INTO task_deps (task_id, depends_on) VALUES (?, ?)').run(tA.id, tA.id)).toThrow();
  });

  it('redacts secrets before storing and enforces maxMessageBytes', () => {
    const a = start('w1');
    const token = 'ghp_AbCdEfGhIjKlMnOpQrStUvWxYz1234567890';
    const res = add(`deploy with ${token}`, 'w1', [], `the key is ${token}\nline two`);
    const row = ctx.db.prepare('SELECT title, body FROM tasks WHERE id = ?').get(res.task.id) as { title: string; body: string };
    expect(row.title).not.toContain(token);
    expect(row.body).not.toContain(token);
    expect(row.body).toContain('[REDACTED:github_token]');
    expect(inbox(a.agentId)[0]?.body).not.toContain(token);
    expect(JSON.stringify(ctx.db.prepare('SELECT meta_json FROM audit_log').all())).not.toContain(token);
    // Newlines in a title are flattened to one line.
    expect(add('a\nb', 'w1').task.title).toBe('a b');

    const max = ctx.config.limits.maxMessageBytes;
    expect(() => add('big', 'w1', [], 'ş'.repeat(max))).toThrow(/maxMessageBytes/);
    expect(() => add('x'.repeat(201), 'w1')).toThrow(/200/);
  });

  it('cancelling a sent task withdraws its unacked message and always tells the agent (it may have read it)', () => {
    const a = start('w1');
    const unread = add('Unread task', 'w1');
    cancelTask(ctx, OPERATOR, unread.task.id, generateRequestId());
    expect(ctx.db.prepare('SELECT status, cancel_reason FROM messages WHERE id = ?').get(unread.task.messageId)).toEqual({
      status: 'acked',
      cancel_reason: 'task_cancelled',
    });
    // inbox_read does not ack, so "pending" may still mean "already read": the note goes out anyway.
    expect(inbox(a.agentId).at(-1)?.body).toContain(`Task ${unread.task.id} was cancelled`);
    // A second cancel is a no-op and never sends the note twice.
    cancelTask(ctx, OPERATOR, unread.task.id, generateRequestId());
    expect(inbox(a.agentId).filter((m) => m.body.includes(`Task ${unread.task.id} was cancelled`))).toHaveLength(1);

    const read = add('Read task', 'w1');
    ctx.db.prepare("UPDATE messages SET status = 'acked', acked_at = ? WHERE id = ?").run(new Date().toISOString(), read.task.messageId);
    cancelTask(ctx, OPERATOR, read.task.id, generateRequestId());
    const notice = inbox(a.agentId).at(-1);
    expect(notice?.body).toContain(`Task ${read.task.id} was cancelled`);
    expect(status(read.task.id)).toBe('cancelled');
  });

  it('does not let more than a page of stuck ready tasks starve a newer deliverable one', () => {
    const gone = start('gone');
    stopAgent(ctx, OPERATOR, { agent: 'gone' }, generateRequestId());
    const insert = ctx.db.prepare(
      `INSERT INTO tasks (id, title, body, agent_id, status, created_by, created_at)
       VALUES (?, 'stuck', 'stuck', ?, 'ready', 'operator', ?)`,
    );
    const old = Date.parse('2026-01-01T00:00:00.000Z');
    ctx.db.transaction(() => {
      for (let i = 0; i < 520; i += 1) {
        insert.run(`task_${i.toString(16).padStart(8, '0')}`, gone.agentId, new Date(old + i).toISOString());
      }
    })();
    start('w2');
    const fresh = add('Deliverable', 'w2');
    expect(fresh.task.status).toBe('sent');
    expect(fresh.deliveries.find((d) => d.taskId === fresh.task.id)).toMatchObject({ outcome: 'sent' });
  });

  it('reports a task whose message was stored as sent even when the immediate wake fails', () => {
    const a = start('w1');
    tmux.sendWakeNudge = () => {
      throw new Error('tmux hiccup');
    };
    const res = add('Wake fails', 'w1');
    expect(res.task.status).toBe('sent');
    expect(res.deliveries).toEqual([
      expect.objectContaining({ taskId: res.task.id, outcome: 'sent', messageId: res.task.messageId }),
    ]);
    expect(inbox(a.agentId).map((m) => m.id)).toEqual([res.task.messageId]);
  });

  it('stores the stop note in the cancel transaction: a failed wake loses nothing, a repeat cancel retries it', () => {
    const a = start('w1');
    const sent = add('Read then cancelled', 'w1');
    ctx.db.prepare("UPDATE messages SET status = 'acked', acked_at = ? WHERE id = ?").run(new Date().toISOString(), sent.task.messageId);
    // Debounce the immediate wake out of the way, then make the wake path fail after the commit.
    ctx.db.prepare('UPDATE agents SET last_woken_at = NULL WHERE id = ?').run(a.agentId);
    const original = tmux.sendWakeNudge.bind(tmux);
    tmux.sendWakeNudge = () => {
      throw new Error('tmux went away for a moment');
    };
    const res = cancelTask(ctx, OPERATOR, sent.task.id, generateRequestId());
    expect(res.alreadyCancelled).toBe(false);
    const notice = ctx.db
      .prepare("SELECT status, wake_status FROM messages WHERE to_agent_id = ? AND idempotency_key = ?")
      .get(a.agentId, `task-cancel:${sent.task.id}`) as { status: string; wake_status: string } | undefined;
    expect(notice).toEqual({ status: 'pending', wake_status: 'deferred_busy' });

    // The repeat cancel reports the existing state and wakes the agent for the stored note.
    tmux.sendWakeNudge = original;
    ctx.db.prepare('UPDATE agents SET last_woken_at = NULL WHERE id = ?').run(a.agentId);
    const before = tmux.nudged.length;
    expect(cancelTask(ctx, OPERATOR, sent.task.id, generateRequestId()).alreadyCancelled).toBe(true);
    expect(tmux.nudged.length).toBe(before + 1);
    expect(inbox(a.agentId).filter((m) => m.body.includes(`Task ${sent.task.id} was cancelled`))).toHaveLength(1);
  });

  it('keeps a task ready (AGENT_NOT_WIRED) for an agent that cannot read its inbox, and sends it once wired', () => {
    const g = startAgent(ctx, OPERATOR, { cwd: tempRoot, name: 'g1', cli: 'gemini' }, generateRequestId());
    const res = add('Needs inbox', 'g1');
    expect(res.task.status).toBe('ready');
    expect(res.deliveries).toEqual([
      expect.objectContaining({ taskId: res.task.id, outcome: 'kept_ready', reason: 'AGENT_NOT_WIRED' }),
    ]);
    expect(inbox(g.agentId)).toHaveLength(0);
    expect(audits('task_sent').at(-1)).toMatchObject({ outcome: 'error' });

    ctx.config.integrations = { ...ctx.config.integrations, agyMcpRegistered: true };
    start('w1');
    const other = add('unrelated', 'w1');
    expect(other.deliveries.find((d) => d.taskId === res.task.id)).toMatchObject({ outcome: 'sent' });
    expect(status(res.task.id)).toBe('sent');
  });

  it('links task and message atomically: a cancel during dispatch leaves no task message behind', () => {
    const a = start('w1');
    const tA = add('A', 'w1').task;
    const tB = add('B', 'w1', [tA.id]).task;
    // The cancel lands after dispatch picked the task up, before the message insert.
    tmux.onCapture = () => {
      ctx.db.prepare("UPDATE tasks SET status = 'cancelled' WHERE id = ?").run(tB.id);
    };
    const res = done(tA.id);
    expect(res.deliveries.find((d) => d.taskId === tB.id)).toBeUndefined();
    expect(status(tB.id)).toBe('cancelled');
    expect(inbox(a.agentId).some((m) => m.body.includes('] B'))).toBe(false);
    expect(ctx.db.prepare('SELECT message_id FROM tasks WHERE id = ?').get(tB.id)).toEqual({ message_id: null });
  });

  it('marks a waiting task done (the operator decides) and releases its dependents', () => {
    start('w1');
    const tA = add('A', 'w1').task;
    const tB = add('B', 'w1', [tA.id]).task;
    const tC = add('C', 'w1', [tB.id]).task;
    const res = done(tB.id);
    expect(res.released).toEqual([tC.id]);
    expect(status(tC.id)).toBe('sent');
  });
});

describe('tasks migration', () => {
  it('adds the task tables to an older database without touching its data', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'orknex-tasks-mig-'));
    try {
      const first = openDatabase(home);
      first.exec('DROP TABLE task_deps; DROP TABLE tasks;');
      first.prepare('DELETE FROM schema_migrations WHERE version = 16').run();
      first
        .prepare(
          `INSERT INTO agents (id, name, depth, cli, cwd, tmux_session, token_hash, status, max_runtime_sec, last_state_at, created_at)
           VALUES ('ag_old', 'old', 0, 'claude', '/tmp', 'orknex-old', 'h', 'stopped', 60, 'now', 'now')`,
        )
        .run();
      first.close();

      const db = openDatabase(home);
      try {
        const versions = (db.prepare('SELECT version FROM schema_migrations ORDER BY version').all() as Array<{ version: number }>).map(
          (r) => r.version,
        );
        expect(versions).toContain(16);
        expect(versions).toContain(15);
        expect(db.prepare("SELECT name FROM agents WHERE id = 'ag_old'").get()).toEqual({ name: 'old' });
        const cols = (db.prepare('PRAGMA table_info(tasks)').all() as Array<{ name: string }>).map((c) => c.name);
        expect(cols).toEqual([
          'id', 'title', 'body', 'agent_id', 'status', 'created_by', 'created_at', 'sent_at', 'done_at', 'message_id',
        ]);
        expect(() =>
          db
            .prepare("INSERT INTO tasks (id, title, body, status, created_by, created_at) VALUES ('task_1', 't', '', 'bogus', 'operator', 'now')")
            .run(),
        ).toThrow();
      } finally {
        db.close();
      }
      // Re-opening is a no-op.
      openDatabase(home).close();
      const check = new Database(path.join(home, 'orknex.db'));
      expect(check.prepare('SELECT COUNT(*) AS n FROM schema_migrations WHERE version = 16').get()).toEqual({ n: 1 });
      check.close();
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
});

describe('orknex task CLI', () => {
  const suffix = `${process.pid}-${Date.now().toString(36)}`;
  const socket = `orknex-test-tasks-${suffix}`;
  const tempRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'orknex-tasks-cli-')));
  const home = path.join(tempRoot, 'home');
  initOrknexHome(home, tempRoot);
  const config = loadConfig(home);
  fs.writeFileSync(
    path.join(home, 'config.json'),
    JSON.stringify({ ...config, tmuxSocket: socket, notifications: { ...config.notifications, macos: false } }),
  );
  let zeroId = '';
  // An agent row whose session does not exist on the (empty) test socket: deliveries keep tasks ready.
  {
    process.env.CLAUDE_CONFIG_DIR = path.join(tempRoot, 'claude');
    const ctx = createContext({ home, tmux: new FakeTmux(), notifier: { notify: () => {} } });
    try {
      startAgent(ctx, OPERATOR, { cwd: tempRoot, name: 'w1' }, generateRequestId());
      startAgent(ctx, OPERATOR, { cwd: tempRoot, name: 'w2' }, generateRequestId());
      // Sent while the fake session exists; the CLI below sees no session for w1/w2.
      zeroId = addTask(ctx, OPERATOR, { title: 'Zero', to: 'w1' }, generateRequestId()).task.id;
    } finally {
      ctx.close();
      delete process.env.CLAUDE_CONFIG_DIR;
    }
  }

  afterAll(() => {
    spawnSync('tmux', ['-L', socket, 'kill-server'], { stdio: 'ignore' });
    removeTestTmuxSocket(socket);
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  // `script` gives the command a terminal, so only the guard under test can refuse it.
  const run = (args: string[], extra: Record<string, string> = {}) => {
    const argv = [process.execPath, CLI_PATH, 'task', ...args];
    const quoted = argv.map((a) => `'${a.replace(/'/g, `'\\''`)}'`).join(' ');
    const [cmd, cmdArgs] =
      process.platform === 'darwin' ? ['script', ['-q', '/dev/null', ...argv]] : ['script', ['-qec', quoted, '/dev/null']];
    return spawnSync(cmd as string, cmdArgs as string[], {
      env: { PATH: minimalPathWithTmux(), HOME: os.homedir(), ORKNEX_HOME: home, ...extra },
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 15_000,
    });
  };
  const json = (args: string[]) => {
    const res = run([...args, '--json']);
    const line = res.stdout
      .split(/\r?\n/)
      // `script` may echo the terminal's EOF (^D, backspaces) in front of the JSON line.
      .map((l) => l.replace(/\r/g, '').slice(Math.max(0, l.indexOf('{"ok"'))).trim())
      .filter((l) => l.startsWith('{"ok"'))
      .pop();
    return JSON.parse(line ?? '{}') as { ok: boolean; data: Record<string, unknown>; error?: { code: string } };
  };

  it('prints JSON envelopes with the documented shapes', () => {
    const initial = json(['list']);
    expect(initial).toMatchObject({ ok: true, data: { tasks: [{ id: zeroId, status: 'sent' }] } });

    const first = json(['add', 'First', '--to', 'w1', '--after', zeroId]);
    expect(first).toMatchObject({ ok: true, data: { deliveries: [] } });
    const firstTask = first.data.task as { id: string };
    expect(first.data.task).toMatchObject({
      status: 'waiting',
      agentName: 'w1',
      blockedReason: 'dependencies',
      dependsOn: [{ id: zeroId, title: 'Zero', status: 'sent' }],
    });

    const bodyFile = path.join(tempRoot, 'body.txt');
    fs.writeFileSync(bodyFile, 'details from a file');
    const second = json(['add', 'Second', '--to', 'w2', '--after', firstTask.id, '--body-file', bodyFile]);
    const secondTask = second.data.task as { id: string };
    expect(second.data.task).toMatchObject({ status: 'waiting', body: 'details from a file' });

    const listed = json(['list']);
    const tasks = listed.data.tasks as Array<Record<string, unknown>>;
    expect(tasks).toHaveLength(3);
    expect(Object.keys(tasks[0]!).sort()).toEqual(
      [
        'agentActive', 'agentId', 'agentName', 'blockedReason', 'body', 'createdAt', 'createdBy', 'dependsOn', 'doneAt',
        'id', 'messageId', 'sentAt', 'status', 'title',
      ].sort(),
    );

    // Zero done releases First; the test socket has no session for w1, so First is kept ready, not lost.
    expect(json(['done', zeroId])).toMatchObject({
      ok: true,
      data: {
        alreadyDone: false,
        released: [firstTask.id],
        deliveries: [{ taskId: firstTask.id, outcome: 'kept_ready', reason: 'AGENT_NOT_ACTIVE' }],
      },
    });
    const afterDone = new Map((json(['list']).data.tasks as Array<Record<string, unknown>>).map((t) => [t.id, t]));
    expect(afterDone.get(firstTask.id)).toMatchObject({ status: 'ready', blockedReason: 'agent_not_active', agentActive: false });
    expect(afterDone.get(zeroId)).toMatchObject({ status: 'done' });

    expect(json(['done', firstTask.id])).toMatchObject({
      ok: true,
      data: { released: [secondTask.id], deliveries: [{ taskId: secondTask.id, outcome: 'kept_ready' }] },
    });
    expect(json(['cancel', secondTask.id])).toMatchObject({
      ok: true,
      data: { alreadyCancelled: false, blockedDependents: [], task: { id: secondTask.id, status: 'cancelled' } },
    });
    expect(json(['cancel', zeroId])).toMatchObject({ ok: false, error: { code: 'VALIDATION_ERROR' } });
    expect(json(['done', 'task_zzzz'])).toMatchObject({ ok: false, error: { code: 'VALIDATION_ERROR' } });
    // w1 is dead now (the delivery probe found no session), so a new task for it is refused.
    expect(json(['add', 'Third', '--to', 'w1'])).toMatchObject({ ok: false, error: { code: 'AGENT_NOT_FOUND' } });
    expect(json(['add', 'x', '--to', 'w1', '--body', 'a', '--body-file', bodyFile])).toMatchObject({ ok: false });
    expect(json(['add', '--to', 'w1'])).toMatchObject({ ok: false, error: { code: 'VALIDATION_ERROR' } });
  });

  it('refuses to add, finish or cancel tasks from inside an agent shell, but lets it list them', () => {
    for (const env of [{ ORKNEX_AGENT_ID: 'agt_x' }, { TMUX: `/tmp/tmux-0/${socket},1,0` }]) {
      for (const args of [['add', 'evil', '--to', 'w1'], ['done', 'task_00000000'], ['cancel', 'task_00000000']]) {
        const res = run(args, env);
        expect(res.status, args.join(' ')).toBe(1);
        expect(res.stdout).toContain('POLICY_DENIED');
      }
      expect(run(['list'], env).status).toBe(0);
    }
    for (const action of ['add', 'done', 'cancel']) {
      expect(OPERATOR_ONLY_BASH_DENY).toContain(`Bash(ork task ${action}:*)`);
      expect(OPERATOR_ONLY_BASH_DENY).toContain(`Bash(*orknex task ${action}*)`);
    }
    expect(OPERATOR_ONLY_BASH_DENY.join()).not.toMatch(/task list/);
  });

  it('denies the other operator-only workflow commands to Claude agents', () => {
    for (const command of ['issue', 'review', 'worktrees clean', 'attach', 'resume']) {
      expect(OPERATOR_ONLY_BASH_DENY).toContain(`Bash(orknex ${command}:*)`);
      expect(OPERATOR_ONLY_BASH_DENY).toContain(`Bash(*cli.js ${command}*)`);
    }
    // Listing worktrees stays allowed.
    expect(OPERATOR_ONLY_BASH_DENY).not.toContain('Bash(orknex worktrees:*)');
  });
});

describe('task attempt keys after history clean-up', () => {
  const db = (rows: Array<[string, string | null]>): Database.Database => {
    const memory = new Database(':memory:');
    memory.exec('CREATE TABLE messages (from_key TEXT, idempotency_key TEXT, cancelled_at TEXT)');
    for (const [key, cancelled] of rows) memory.prepare("INSERT INTO messages VALUES ('operator', ?, ?)").run(key, cancelled);
    return memory;
  };

  it('follows the highest attempt on record, not the number of rows left', () => {
    expect(taskIdempotencyKey(db([]), 't1')).toBe('task:t1');
    expect(taskIdempotencyKey(db([['task:t1:r2', 'x']]), 't1')).toBe('task:t1:r3');
    expect(taskIdempotencyKey(db([['task:t1:r1', null]]), 't1')).toBe('task:t1:r1');
  });
});
