import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { renderPanelHtml } from '../src/core/panel-html.js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  annotateInboxDelivery,
  buildPanelSnapshot,
  countStuckMessagesByAgent,
  createContext,
  deliveryLabel,
  deliveryState,
  generateRequestId,
  inboxRead,
  initOrknexHome,
  sendMessage,
  startAgent,
  type CallerContext,
  type DeliveryMessageInput,
  type DeliveryTarget,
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

class MockTmuxClient implements TmuxClient {
  public readonly sessions = new Map<string, string>();
  newSession(opts: { session: string }): void {
    this.sessions.set(opts.session, IDLE_SCREEN);
  }
  hasSession(session: string): boolean {
    return this.sessions.has(session);
  }
  capturePane(session: string): string {
    return this.sessions.get(session) ?? '';
  }
  sendWakeNudge(): void {}
  sendApprovalChoice(): void {
    throw new Error('not expected');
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

const OPERATOR: CallerContext = { kind: 'operator', id: 'operator', label: 'operator', depth: -1 };
const NOW = Date.parse('2026-12-11T12:00:00.000Z');
const iso = (agoSec: number): string => new Date(NOW - agoSec * 1000).toISOString();
const live: DeliveryTarget = { status: 'idle' };
const msg = (over: Partial<DeliveryMessageInput> = {}): DeliveryMessageInput => ({
  status: 'pending',
  wake_status: 'sent',
  created_at: iso(5),
  ...over,
});

describe('deliveryState (pure)', () => {
  it('maps each state', () => {
    expect(deliveryState(msg({ status: 'acked' }), live, NOW)).toBe('read');
    expect(deliveryState(msg(), live, NOW)).toBe('delivered');
    expect(deliveryState(msg({ wake_status: 'not_attempted' }), live, NOW)).toBe('delivered');
    expect(deliveryState(msg({ wake_status: 'deferred_busy' }), live, NOW)).toBe('waiting_busy');
    expect(deliveryState(msg({ wake_status: 'blocked_approval' }), live, NOW)).toBe('held_approval');
    expect(deliveryState(msg({ created_at: iso(900) }), live, NOW)).toBe('stuck');
  });

  it('flags target_gone for stopped/dead agents and for wake_status target_dead', () => {
    for (const status of ['stopped', 'dead'] as const) {
      expect(deliveryState(msg(), { ...live, status }, NOW)).toBe('target_gone');
    }
    expect(deliveryState(msg({ wake_status: 'target_dead' }), live, NOW)).toBe('target_gone');
    // gone beats stuck: an old message to a dead agent is not "stuck"
    expect(deliveryState(msg({ created_at: iso(9999) }), { ...live, status: 'dead' }, NOW)).toBe('target_gone');
  });

  it('uses an inclusive stuck threshold (default 600 s) and a custom one', () => {
    expect(deliveryState(msg({ created_at: iso(599) }), live, NOW)).toBe('delivered');
    expect(deliveryState(msg({ created_at: iso(600) }), live, NOW)).toBe('stuck');
    expect(deliveryState(msg({ created_at: iso(30) }), live, NOW, 30)).toBe('stuck');
    expect(deliveryState(msg({ created_at: iso(29) }), live, NOW, 30)).toBe('delivered');
  });

  it('stuck outranks held_approval and waiting_busy; read outranks everything', () => {
    const old = iso(5000);
    expect(deliveryState(msg({ wake_status: 'blocked_approval', created_at: old }), live, NOW)).toBe('stuck');
    expect(deliveryState(msg({ wake_status: 'deferred_busy', created_at: old }), live, NOW)).toBe('stuck');
    expect(deliveryState(msg({ status: 'acked', created_at: old }), { ...live, status: 'dead' }, NOW)).toBe('read');
  });

  it('cancelled outranks read: a withdrawn message is acked but was never read', () => {
    expect(deliveryState(msg({ status: 'acked', cancelled_at: iso(5) }), live, NOW)).toBe('cancelled');
    expect(deliveryState(msg({ status: 'acked', cancelled_at: iso(5) }), { ...live, status: 'dead' }, NOW)).toBe('cancelled');
    expect(deliveryState(msg({ status: 'acked', cancelled_at: null }), live, NOW)).toBe('read');
    expect(deliveryLabel('cancelled')).toMatch(/iptal edildi|cancelled/);
  });

  it('the panel labels a cancelled message in its main badge, not as read', () => {
    const html = renderPanelHtml('n0nce');
    expect(html).toContain("if (delivery === 'cancelled') return 'iptal edildi';");
    expect(html).toContain("const cancelled = m.delivery === 'cancelled';");
  });

  it('operator inbox (null target) is never gone or held', () => {
    expect(deliveryState(msg({ wake_status: 'not_attempted' }), null, NOW)).toBe('delivered');
    expect(deliveryState(msg({ created_at: iso(700) }), null, NOW)).toBe('stuck');
  });

  it('has a short label for every state', () => {
    for (const s of ['cancelled', 'read', 'delivered', 'waiting_busy', 'held_approval', 'target_gone', 'stuck'] as const) {
      expect(deliveryLabel(s).length).toBeGreaterThan(0);
    }
  });
});

describe('delivery state in operator surfaces', () => {
  let tempRoot: string;
  let home: string;
  let workDir: string;
  let currentMs: number;
  let ctx: OrknexContext;
  let tmux: MockTmuxClient;
  let workerId: string;

  beforeEach(() => {
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'orknex-delivery-'));
    home = path.join(tempRoot, 'home');
    workDir = path.join(tempRoot, 'workspace');
    fs.mkdirSync(workDir, { recursive: true });
    initOrknexHome(home, workDir);
    currentMs = NOW;
    tmux = new MockTmuxClient();
    ctx = createContext({ home, tmux, notifier: new NoopNotifier(), now: () => new Date(currentMs) });
    workerId = startAgent(ctx, OPERATOR, { cwd: workDir, name: 'worker' }, generateRequestId()).agentId;
  });

  afterEach(() => {
    ctx.close();
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  function send(key: string): string {
    return sendMessage(ctx, OPERATOR, { to: workerId, body: 'do it', idempotencyKey: key }, generateRequestId()).messageId;
  }

  it('annotates the operator inbox additively while inbox_read output stays unchanged', () => {
    const id = send('k1');
    const plain = inboxRead(ctx, OPERATOR, {}, generateRequestId(), { asAgent: workerId });
    expect(Object.keys(plain.messages[0] ?? {}).sort()).toEqual(
      ['body', 'createdAt', 'from', 'fromAgentId', 'messageId', 'redacted', 'untrusted'].sort(),
    );
    expect(JSON.stringify(plain)).not.toContain('delivery');

    const annotated = JSON.parse(JSON.stringify(annotateInboxDelivery(ctx, plain))) as {
      messages: Array<{ messageId: string; delivery: string }>;
    };
    expect(annotated.messages[0]?.messageId).toBe(id);
    expect(annotated.messages[0]?.delivery).toBe('delivered');

    currentMs = NOW + 601_000;
    const later = annotateInboxDelivery(ctx, plain);
    expect(later.messages[0]?.delivery).toBe('stuck');
  });

  it('counts stuck messages per agent for status and drops them for a dead agent', () => {
    send('k2');
    expect(countStuckMessagesByAgent(ctx).get(workerId)).toBeUndefined();
    currentMs = NOW + 601_000;
    expect(countStuckMessagesByAgent(ctx).get(workerId)).toBe(1);
    ctx.db.prepare("UPDATE agents SET status = 'dead' WHERE id = ?").run(workerId);
    expect(countStuckMessagesByAgent(ctx).get(workerId)).toBeUndefined();
  });

  it('honors limits.stuckMessageSec from config', () => {
    const configPath = path.join(home, 'config.json');
    const current = JSON.parse(fs.readFileSync(configPath, 'utf8')) as { limits: Record<string, unknown> };
    fs.writeFileSync(configPath, JSON.stringify({ ...current, limits: { ...current.limits, stuckMessageSec: 30 } }), 'utf8');
    const second = createContext({
      home,
      tmux: new MockTmuxClient(),
      notifier: new NoopNotifier(),
      now: () => new Date(currentMs),
    });
    try {
      send('k3');
      currentMs = NOW + 31_000;
      expect(countStuckMessagesByAgent(second).get(workerId)).toBe(1);
    } finally {
      second.close();
    }
  });

  it('panel payload carries delivery per message and the snapshot writes nothing', () => {
    const id = send('k4');
    ctx.db.prepare("UPDATE messages SET wake_status = 'deferred_busy' WHERE id = ?").run(id);
    const before = ctx.db.prepare('SELECT COUNT(*) AS n FROM audit_log').get() as { n: number };
    const snap = buildPanelSnapshot(ctx, {});
    const item = snap.messages.find((m) => m.id === id);
    expect(item?.delivery).toBe('waiting_busy');

    ctx.db.prepare("UPDATE messages SET status = 'acked' WHERE id = ?").run(id);
    expect(buildPanelSnapshot(ctx, {}).messages.find((m) => m.id === id)?.delivery).toBe('read');

    // Withdrawn (task cancel / limit cancel): acked with cancelled_at, shown as cancelled, not read.
    const cancelledAt = new Date(NOW).toISOString();
    ctx.db.prepare("UPDATE messages SET cancelled_at = ?, cancel_reason = 'task_cancelled' WHERE id = ?").run(cancelledAt, id);
    expect(buildPanelSnapshot(ctx, {}).messages.find((m) => m.id === id)).toMatchObject({ delivery: 'cancelled', cancelledAt });

    const after = ctx.db.prepare('SELECT COUNT(*) AS n FROM audit_log').get() as { n: number };
    expect(after.n).toBe(before.n);
  });
});
