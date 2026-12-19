import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  createContext,
  DEFAULT_DONE_MIN_BUSY_SEC,
  DEFAULT_NOTIFY_ON_DONE,
  doneNotificationSettings,
  generateRequestId,
  initOrknexHome,
  listAgents,
  loadConfig,
  readAgentScreen,
  sendMessage,
  startAgent,
  stopAgent,
  type CallerContext,
  type OrknexConfig,
  type OrknexContext,
  type TmuxClient,
} from '../src/core/index.js';
import { enableTelegram, type TelegramTransport } from '../src/core/telegram.js';
import { doneClaimer, notifyDoneClaimed, writeObservedStatus } from '../src/core/agents.js';

const TOKEN = `123456789:${'A'.repeat(35)}`;
const IDLE = `${'─'.repeat(30)}\n❯ \n${'─'.repeat(30)}\n  ? for shortcuts`;
const BUSY = [
  '  ● Reading sk-ant-api03-SECRETSECRETSECRETSECRETSECRET https://evil.example/SCREEN-TEXT',
  '  ✻ Thinking… (12s · ↓ 420 tokens)',
  '',
  '─'.repeat(30),
  '❯ ',
  '─'.repeat(30),
  '  esc to interrupt · ctrl+c to exit',
].join('\n');
const APPROVAL = [' Bash command', '   ls', ' Do you want to proceed?', ' ❯ 1. Yes', '   2. No'].join('\n');
const OPERATOR: CallerContext = { kind: 'operator', id: 'operator', label: 'operator', depth: -1 };

class MockTmux implements TmuxClient {
  public readonly sessions = new Map<string, string>();
  newSession(opts: { session: string }): void {
    this.sessions.set(opts.session, IDLE);
  }
  hasSession(session: string): boolean {
    return this.sessions.has(session);
  }
  capturePane(session: string): string {
    return this.sessions.get(session) ?? '';
  }
  sendWakeNudge(): void {}
  sendApprovalChoice(): void {
    throw new Error('no keys in this test');
  }
  killSession(session: string): void {
    this.sessions.delete(session);
  }
  attachSession(): number {
    return 0;
  }
}

describe('task finished notification', () => {
  let root: string;
  let home: string;
  let work: string;
  let tmux: MockTmux;
  let ctx: OrknexContext;
  let nowMs: number;
  let mac: Array<{ title: string; body: string }>;
  const socket = `orknex-test-done-${process.pid}`;

  const writeNotifications = (extra: Partial<OrknexConfig['notifications']>): void => {
    const config = loadConfig(home);
    const next = { ...config, tmuxSocket: socket, notifications: { ...config.notifications, ...extra } };
    fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify(next), { mode: 0o600 });
  };
  const open = (): void => {
    ctx = createContext({
      home,
      tmux,
      notifier: { notify: (title: string, body: string) => mac.push({ title, body }) },
      now: () => new Date(nowMs),
    });
  };
  const reopen = (extra: Partial<OrknexConfig['notifications']>): void => {
    ctx.close();
    writeNotifications(extra);
    open();
  };

  beforeEach(async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'orknex-done-'));
    home = path.join(root, 'home');
    work = path.join(root, 'work');
    fs.mkdirSync(work, { recursive: true });
    initOrknexHome(home, work);
    // The recording notifier stands in for macOS alerts, which a fresh config turns on only on macOS.
    writeNotifications({ macos: true });
    tmux = new MockTmux();
    nowMs = Date.parse('2026-12-10T11:00:00Z');
    mac = [];
    open();
    const ok: TelegramTransport = async () => ({ ok: true, result: {} });
    await enableTelegram(ctx, ok, { token: TOKEN, chatId: '42' }, generateRequestId());
    mac = [];
  });

  afterEach(() => {
    ctx.close();
    fs.rmSync(root, { recursive: true, force: true });
  });

  const bodies = (): string[] =>
    (
      ctx.db.prepare("SELECT body FROM notification_outbox WHERE kind = 'agent_done' ORDER BY id").all() as Array<{
        body: string;
      }>
    ).map((r) => r.body);
  const poll = (advanceSec = 0): void => {
    nowMs += advanceSec * 1000;
    listAgents(ctx, OPERATOR, {}, generateRequestId());
  };
  const start = (name: string): { id: string; session: string } => {
    const started = startAgent(ctx, OPERATOR, { cwd: work, name }, generateRequestId());
    const row = ctx.db.prepare('SELECT tmux_session FROM agents WHERE id = ?').get(started.agentId) as {
      tmux_session: string;
    };
    nowMs += 60_000;
    poll(); // settle starting -> idle
    return { id: started.agentId, session: row.tmux_session };
  };
  const busyFor = (session: string, sec: number): void => {
    tmux.sessions.set(session, BUSY);
    poll();
    poll(sec);
    tmux.sessions.set(session, IDLE);
  };

  it('applies defaults when config.json has no done fields', () => {
    expect(loadConfig(home).notifications.onDone).toBeUndefined();
    expect(doneNotificationSettings(loadConfig(home))).toEqual({ onDone: true, minBusySec: 60 });
    expect(DEFAULT_NOTIFY_ON_DONE).toBe(true);
    expect(DEFAULT_DONE_MIN_BUSY_SEC).toBe(60);
    writeNotifications({ onDone: false, doneMinBusySec: 5 });
    expect(doneNotificationSettings(loadConfig(home))).toEqual({ onDone: false, minBusySec: 5 });
    writeNotifications({ doneMinBusySec: -1 });
    expect(() => loadConfig(home)).toThrow();
  });

  it('notifies once on busy -> idle after a long busy stretch, with a redacted fixed body', () => {
    const w = start('w1');
    busyFor(w.session, 150);
    poll(1);
    poll(1);
    poll(120);
    expect(bodies()).toEqual(['Orknex: w1 (claude) 2 dk çalıştı, işi bitti.']);
    expect(mac).toEqual([{ title: 'Orknex: iş bitti', body: 'w1 (claude) 2 dk çalıştı, işi bitti.' }]);
    const all = JSON.stringify(ctx.db.prepare('SELECT * FROM notification_outbox').all()) + JSON.stringify(mac);
    expect(all).not.toContain('SCREEN-TEXT');
    expect(all).not.toContain('SECRET');
  });

  it('ignores a busy stretch shorter than the threshold (e.g. a wake nudge reaction)', () => {
    const w = start('w1');
    busyFor(w.session, 58); // + the 1 s poll below = 59 s busy
    poll(1);
    expect(bodies()).toEqual([]);
    expect(mac).toEqual([]);
  });

  it('honours a custom threshold', () => {
    reopen({ doneMinBusySec: 10 });
    const w = start('w1');
    busyFor(w.session, 12);
    poll(1);
    expect(bodies()).toEqual(['Orknex: w1 (claude) 13 sn çalıştı, işi bitti.']);
  });

  it('notifies once per busy stretch, again for a new stretch', () => {
    const w = start('w1');
    busyFor(w.session, 90);
    poll(1);
    poll(120); // past the macOS debounce
    busyFor(w.session, 200);
    poll(1);
    poll(1);
    expect(bodies()).toHaveLength(2);
    expect(mac).toHaveLength(2);
  });

  it('a screen read that sees the idle first still sends the done alert, once', () => {
    const w = start('w1');
    busyFor(w.session, 150);
    nowMs += 1000;
    readAgentScreen(ctx, OPERATOR, { agent: 'w1' }, generateRequestId());
    poll(1);
    poll(120);
    expect(bodies()).toEqual(['Orknex: w1 (claude) 2 dk çalıştı, işi bitti.']);
    expect(mac).toHaveLength(1);
  });

  it('a send that sees the idle first still sends the done alert, once', () => {
    const w = start('w1');
    busyFor(w.session, 150);
    nowMs += 1000;
    sendMessage(ctx, OPERATOR, { to: 'w1', body: 'next', idempotencyKey: 'k1' }, generateRequestId());
    poll(1);
    poll(120);
    expect(bodies()).toHaveLength(1);
    expect(mac).toHaveLength(1);
  });

  it('only one observer wins a transition (two trackers with the same snapshot)', () => {
    const w = start('w1');
    tmux.sessions.set(w.session, BUSY);
    poll();
    const snapshot = ctx.db.prepare('SELECT id, status, last_state_at FROM agents WHERE id = ?').get(w.id) as {
      id: string;
      status: string;
      last_state_at: string;
    };
    const later = new Date(nowMs + 120_000).toISOString();
    expect(writeObservedStatus(ctx.db, snapshot, 'idle', later)).toEqual({
      written: true,
      finishedBusySince: snapshot.last_state_at,
      doneClaim: null,
    });
    expect(writeObservedStatus(ctx.db, snapshot, 'idle', later)).toEqual({
      written: false,
      finishedBusySince: null,
      doneClaim: null,
    });
  });

  const busySnapshot = (id: string) =>
    ctx.db.prepare('SELECT id, name, cli, status, last_state_at FROM agents WHERE id = ?').get(id) as {
      id: string;
      name: string;
      cli: string;
      status: string;
      last_state_at: string;
    };

  it('queues the phone row in the status swap itself; a stop before the macOS step sends no macOS alert', () => {
    const w = start('w1');
    tmux.sessions.set(w.session, BUSY);
    poll();
    nowMs += 300_000;
    const snapshot = busySnapshot(w.id);
    const now = new Date(nowMs);
    const written = writeObservedStatus(ctx.db, snapshot, 'idle', now.toISOString(), doneClaimer(ctx, w.id, now, false));
    expect(written.doneClaim).toEqual({ busySince: snapshot.last_state_at, busySec: 300 });
    // Committed with the status: a crash here (before any notify) would not lose the phone message.
    expect(bodies()).toEqual(['Orknex: w1 (claude) 5 dk çalıştı, işi bitti.']);

    stopAgent(ctx, OPERATOR, { agent: 'w1' }, generateRequestId());
    notifyDoneClaimed(ctx, snapshot, written.doneClaim);
    expect(mac.filter((m) => m.title === 'Orknex: iş bitti')).toEqual([]);
  });

  it('only the swap winner gets a claim, and a losing writer queues nothing', () => {
    const w = start('w1');
    tmux.sessions.set(w.session, BUSY);
    poll();
    nowMs += 300_000;
    const snapshot = busySnapshot(w.id);
    const now = new Date(nowMs);
    const first = writeObservedStatus(ctx.db, snapshot, 'idle', now.toISOString(), doneClaimer(ctx, w.id, now, false));
    const second = writeObservedStatus(ctx.db, snapshot, 'idle', now.toISOString(), doneClaimer(ctx, w.id, now, false));
    expect(first.doneClaim).not.toBeNull();
    expect(second).toEqual({ written: false, finishedBusySince: null, doneClaim: null });
    notifyDoneClaimed(ctx, snapshot, first.doneClaim);
    notifyDoneClaimed(ctx, snapshot, second.doneClaim);
    expect(bodies()).toHaveLength(1);
    expect(mac).toHaveLength(1);
    // A blocked (usage-limit) idle claims nothing.
    tmux.sessions.set(w.session, BUSY);
    poll();
    nowMs += 300_000;
    const again = busySnapshot(w.id);
    const later = new Date(nowMs);
    expect(writeObservedStatus(ctx.db, again, 'idle', later.toISOString(), doneClaimer(ctx, w.id, later, true)).doneClaim).toBeNull();
    expect(bodies()).toHaveLength(1);
  });

  it('does not count busy -> waiting_approval -> idle as done', () => {
    const w = start('w1');
    tmux.sessions.set(w.session, BUSY);
    poll();
    poll(300);
    tmux.sessions.set(w.session, APPROVAL);
    poll(5);
    tmux.sessions.set(w.session, IDLE);
    poll(5);
    expect(bodies()).toEqual([]);
    expect(mac.filter((m) => m.title === 'Orknex: iş bitti')).toEqual([]);
  });

  it('sends nothing when onDone is false', () => {
    reopen({ onDone: false });
    const w = start('w1');
    busyFor(w.session, 300);
    poll(1);
    expect(bodies()).toEqual([]);
    expect(mac).toEqual([]);
  });

  it('skips macOS when notifications.macos is off but still queues the phone message', () => {
    reopen({ macos: false });
    const w = start('w1');
    busyFor(w.session, 300);
    poll(1);
    expect(bodies()).toHaveLength(1);
    expect(mac).toEqual([]);
  });

  it('never notifies for a stopped or dead agent', () => {
    const a = start('a1');
    const b = start('b1');
    tmux.sessions.set(a.session, BUSY);
    tmux.sessions.set(b.session, BUSY);
    poll();
    poll(300);
    stopAgent(ctx, OPERATOR, { agent: 'a1' }, generateRequestId());
    tmux.sessions.delete(b.session); // b dies while busy
    poll(1);
    poll(1);
    expect(bodies()).toEqual([]);
    expect(mac.filter((m) => m.title === 'Orknex: iş bitti')).toEqual([]);
  });
});
