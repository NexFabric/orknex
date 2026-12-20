import { pick } from './i18n.js';
import type { OrknexContext } from './service.js';
import type { AgentRow, MessageStatus, WakeStatus } from './types.js';

/** Default for `limits.stuckMessageSec`: a message unread this long is flagged. */
export const DEFAULT_STUCK_MESSAGE_SEC = 600;

export type DeliveryState =
  | 'cancelled'
  | 'read'
  | 'delivered'
  | 'waiting_busy'
  | 'held_approval'
  | 'target_gone'
  | 'stuck';

export interface DeliveryMessageInput {
  status: MessageStatus;
  wake_status: WakeStatus;
  created_at: string;
  /** Set when the message was withdrawn (task cancel, usage-limit cancel, stop): it is acked but never read. */
  cancelled_at?: string | null;
}

/** The recipient as far as delivery cares; null for the operator's own inbox (it is never gone or held). */
export type DeliveryTarget = Pick<AgentRow, 'status'> | null;

/**
 * Pure. Precedence, first match wins:
 * 0. `cancelled`     the message was withdrawn (`cancelled_at` set; it is stored as acked but nobody read it);
 * 1. `read`          the message is acked, whatever happened before;
 * 2. `target_gone`   the recipient is stopped/dead (or wake_status says target_dead): nobody will read it;
 * 3. `stuck`         unread for at least `stuckSec` (the boundary itself counts) and the target is not gone;
 * 4. `held_approval` the wake was blocked by an approval prompt;
 * 5. `waiting_busy`  the wake was deferred because the recipient was busy;
 * 6. `delivered`     everything else that is unread: the wake was sent or the message sits in the inbox.
 */
export function deliveryState(
  msg: DeliveryMessageInput,
  target: DeliveryTarget,
  nowMs: number,
  stuckSec: number = DEFAULT_STUCK_MESSAGE_SEC,
): DeliveryState {
  if (msg.cancelled_at !== undefined && msg.cancelled_at !== null) {
    return 'cancelled';
  }
  if (msg.status === 'acked') {
    return 'read';
  }
  if (target !== null && (target.status === 'stopped' || target.status === 'dead')) {
    return 'target_gone';
  }
  if (msg.wake_status === 'target_dead') {
    return 'target_gone';
  }
  const createdMs = Date.parse(msg.created_at);
  if (Number.isFinite(createdMs) && nowMs - createdMs >= stuckSec * 1000) {
    return 'stuck';
  }
  if (msg.wake_status === 'blocked_approval') {
    return 'held_approval';
  }
  if (msg.wake_status === 'deferred_busy') {
    return 'waiting_busy';
  }
  return 'delivered';
}

export function deliveryLabel(state: DeliveryState): string {
  switch (state) {
    case 'cancelled':
      return pick('iptal edildi', 'cancelled');
    case 'read':
      return pick('okundu', 'read');
    case 'delivered':
      return pick('iletildi, okunmadı', 'delivered, unread');
    case 'waiting_busy':
      return pick('ajan meşgul, bekliyor', 'agent busy, waiting');
    case 'held_approval':
      return pick('onay bekliyor, iletilmedi', 'waiting for approval, not delivered');
    case 'target_gone':
      return pick('ajan durdu ya da koptu', 'agent stopped or disconnected');
    case 'stuck':
      return pick('takıldı, uzun süredir okunmadı', 'stuck, unread for a long time');
  }
}

export function stuckThresholdSec(ctx: OrknexContext): number {
  return ctx.config.limits.stuckMessageSec ?? DEFAULT_STUCK_MESSAGE_SEC;
}

/** Load the delivery-relevant columns of the given agents (read only, parameterized). */
export function loadDeliveryTargets(ctx: OrknexContext, agentIds: readonly string[]): Map<string, DeliveryTarget> {
  const out = new Map<string, DeliveryTarget>();
  const unique = [...new Set(agentIds.filter((id) => id !== 'operator'))];
  const stmt = ctx.db.prepare('SELECT status FROM agents WHERE id = ?');
  for (const id of unique) {
    const row = stmt.get(id) as DeliveryTarget | undefined;
    out.set(id, row ?? { status: 'dead' });
  }
  return out;
}

/** Number of stuck messages per recipient agent id (only agents with at least one). */
export function countStuckMessagesByAgent(ctx: OrknexContext): Map<string, number> {
  const rows = ctx.db
    .prepare(
      `SELECT to_agent_id, status, wake_status, created_at
       FROM messages
       WHERE status = 'pending' AND cancelled_at IS NULL
       ORDER BY created_at ASC
       LIMIT 2000`,
    )
    .all() as Array<DeliveryMessageInput & { to_agent_id: string }>;
  const targets = loadDeliveryTargets(ctx, rows.map((r) => r.to_agent_id));
  const nowMs = ctx.now().getTime();
  const stuckSec = stuckThresholdSec(ctx);
  const counts = new Map<string, number>();
  for (const row of rows) {
    if (deliveryState(row, targets.get(row.to_agent_id) ?? null, nowMs, stuckSec) === 'stuck') {
      counts.set(row.to_agent_id, (counts.get(row.to_agent_id) ?? 0) + 1);
    }
  }
  return counts;
}

export interface InboxDeliveryItem {
  delivery: DeliveryState;
}

/**
 * Operator-side only: adds a `delivery` field to each message of an `inboxRead` result. `inboxRead`
 * itself (the agent-facing MCP output) is never changed. Every message is pending, so `read` cannot occur.
 */
export function annotateInboxDelivery<T extends { agentId: string; messages: Array<{ messageId: string; createdAt: string }> }>(
  ctx: OrknexContext,
  result: T,
): Omit<T, 'messages'> & { messages: Array<T['messages'][number] & InboxDeliveryItem> } {
  const nowMs = ctx.now().getTime();
  const stuckSec = stuckThresholdSec(ctx);
  const target = result.agentId === 'operator' ? null : (loadDeliveryTargets(ctx, [result.agentId]).get(result.agentId) ?? null);
  const wakeStmt = ctx.db.prepare('SELECT wake_status FROM messages WHERE id = ?');
  return {
    ...result,
    messages: result.messages.map((m) => {
      const wake = result.agentId === 'operator' ? undefined : (wakeStmt.get(m.messageId) as { wake_status: WakeStatus } | undefined);
      return {
        ...m,
        delivery: deliveryState(
          { status: 'pending', wake_status: wake?.wake_status ?? 'not_attempted', created_at: m.createdAt },
          target,
          nowMs,
          stuckSec,
        ),
      };
    }),
  };
}
