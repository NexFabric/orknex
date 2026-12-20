import { writeAuditLog } from './audit.js';
import { generateMessageId } from './auth.js';
import { pick } from './i18n.js';
import { enqueueNotification } from './outbox.js';
import { redactSecrets } from './redact.js';
import { deliverReadyTasksForAgent } from './tasks.js';
import { stripTerminalControls } from './terminal-text.js';
import type { OrknexContext } from './service.js';
import type { AgentRow } from './types.js';

// A confirmed limit retires the original delivery. Replacement inbox rows and task
// ownership commit together before reconcile can wake the replacement.
interface PendingTaskRow {
  id: string;
  from_key: string;
  live_sender_id: string | null;
  body: string;
  answered: 0 | 1;
}

function shorten(text: string, max: number): string {
  const one = text.replace(/\s+/g, ' ').trim();
  return one.length > max ? `${one.slice(0, max - 3)}...` : one;
}

const CANCELLATION_BATCH_SIZE = 100;
const NOTICE_PREVIEW_SIZE = 5;
const AUDIT_SAMPLE_SIZE = 20;

interface TaskSummary {
  count: number;
  preview: PendingTaskRow[];
}

function addToSummary(summary: TaskSummary, task: PendingTaskRow): void {
  summary.count += 1;
  if (summary.preview.length < NOTICE_PREVIEW_SIZE) {
    summary.preview.push(task);
  }
}

function formatPreview(summary: TaskSummary, includeIds: boolean): string {
  const preview = summary.preview.map((task) => includeIds
    ? `${task.id} "${shorten(task.body, 80)}"`
    : `"${shorten(task.body, 60)}"`).join('; ');
  const remaining = summary.count - summary.preview.length;
  if (remaining === 0) {
    return preview;
  }
  return preview + (includeIds ? ` (and ${remaining} more)` : pick(` (ve ${remaining} görev daha)`, ` (and ${remaining} more)`));
}

/** Run under the caller's immediate transaction so the batches and notices commit together. */
function cancelPendingTasks(ctx: OrknexContext, agentId: string, reason: string, nowIso: string, targets: AgentRow[] = []) {
  const selectBatch = ctx.db.prepare(
    `SELECT m.id, m.from_key, sender.id AS live_sender_id, m.body,
       CASE
         WHEN m.from_key = 'operator' THEN EXISTS (
           SELECT 1 FROM operator_messages reply
           WHERE reply.reply_to = m.id AND reply.from_agent_id = m.to_agent_id
         )
         ELSE EXISTS (
           SELECT 1 FROM messages reply
           WHERE reply.reply_to = m.id AND reply.from_agent_id = m.to_agent_id
             AND reply.to_agent_id = m.from_agent_id AND reply.cancelled_at IS NULL
         )
       END AS answered
     FROM messages m
     LEFT JOIN agents sender ON sender.id = m.from_agent_id AND sender.id != m.to_agent_id
       AND sender.status NOT IN ('stopped', 'dead')
     WHERE m.to_agent_id = ? AND m.status = 'pending'
     ORDER BY m.created_at, m.id LIMIT ?`,
  );
  const finalizeBatch = ctx.db.prepare(
    `UPDATE messages SET status = 'acked', acked_at = ?, cancelled_at = ?, cancel_reason = ?
     WHERE to_agent_id = ? AND status = 'pending' AND id IN (SELECT value FROM json_each(?))`,
  );
  const requeueTasks = ctx.db.prepare(
    `UPDATE tasks SET status = 'ready', message_id = NULL, sent_at = NULL
     WHERE status = 'sent' AND agent_id = ? AND message_id IN (SELECT value FROM json_each(?))`,
  );
  // Keep the original sender and key. The unique (sender, target, key) index
  // prevents a chain of limited agents from looping back to an earlier recipient.
  const forward = ctx.db.prepare(`
    INSERT INTO messages (id, from_agent_id, from_key, from_label, to_agent_id, body,
      redacted, status, idempotency_key, wake_status, created_at)
    SELECT ?, m.from_agent_id, m.from_key, m.from_label, a.id, m.body,
      m.redacted, 'pending', m.idempotency_key, 'deferred_busy', ?
    FROM messages m JOIN agents a ON a.id = ?
    WHERE m.id = ? AND m.status = 'pending' AND m.reply_to IS NULL
      AND m.from_key NOT IN ('system', a.id) AND m.idempotency_key NOT LIKE 'task-cancel:%'
      AND a.status = 'idle' AND a.limit_notice IS NULL AND a.limit_seen_at IS NULL
      AND a.resume_pending_mode IS NULL AND a.stop_retry_reason IS NULL
      AND NOT EXISTS (SELECT 1 FROM tasks t WHERE t.message_id = m.id AND t.status != 'sent')
    ON CONFLICT(from_key, to_agent_id, idempotency_key) DO NOTHING
  `);
  const relink = ctx.db.prepare(`
    UPDATE tasks SET agent_id = ?, message_id = ?, sent_at = ?
    WHERE agent_id = ? AND message_id = ? AND status = 'sent'
  `);
  const moved = new Map<string, number>();
  const movedBySender = new Map<string, Map<string, number>>();
  let transferred = 0;
  function transfer(task: PendingTaskRow): boolean {
    if (task.from_key !== 'operator' && !task.live_sender_id) return false;
    for (let i = 0; i < targets.length; i++) {
      const target = targets[(transferred + i) % targets.length]!;
      const id = generateMessageId();
      if (!forward.run(id, nowIso, target.id, task.id).changes) continue;
      relink.run(target.id, id, nowIso, agentId, task.id);
      moved.set(target.name, (moved.get(target.name) ?? 0) + 1);
      if (task.live_sender_id) {
        const counts = movedBySender.get(task.live_sender_id) ?? new Map<string, number>();
        counts.set(target.name, (counts.get(target.name) ?? 0) + 1);
        movedBySender.set(task.live_sender_id, counts);
      }
      transferred++;
      return true;
    }
    return false;
  }
  const bySender = new Map<string, TaskSummary>();
  const operator: TaskSummary = { count: 0, preview: [] };
  const ids: string[] = [];
  let count = 0;

  for (;;) {
    const batch = selectBatch.all(agentId, CANCELLATION_BATCH_SIZE) as PendingTaskRow[];
    if (batch.length === 0) {
      break;
    }
    const answeredIds: string[] = [];
    const cancelledIds: string[] = [];
    for (const task of batch) {
      if (task.answered) {
        answeredIds.push(task.id);
        continue;
      }
      cancelledIds.push(task.id);
      if (transfer(task)) continue;
      if (ids.length < AUDIT_SAMPLE_SIZE) {
        ids.push(task.id);
      }
      if (task.from_key === 'operator') {
        addToSummary(operator, task);
      } else if (task.live_sender_id !== null) {
        const summary = bySender.get(task.live_sender_id) ?? { count: 0, preview: [] };
        addToSummary(summary, task);
        bySender.set(task.live_sender_id, summary);
      }
    }
    if (answeredIds.length > 0) {
      finalizeBatch.run(nowIso, null, null, agentId, JSON.stringify(answeredIds));
    }
    if (cancelledIds.length > 0) {
      finalizeBatch.run(nowIso, nowIso, reason, agentId, JSON.stringify(cancelledIds));
      // An operator task whose message was cancelled here was never done: put it back to `ready`
      // (same transaction) so the next delivery or a verified resume sends it again instead of it
      // staying `sent` forever. The operator's own cancel (`task_cancelled`) never comes through here.
      requeueTasks.run(agentId, JSON.stringify(cancelledIds));
      count += cancelledIds.length;
    }
  }
  return { count: count - transferred, ids, bySender, operator, moved, movedBySender, transferred };
}

export function insertSystemMessage(
  ctx: OrknexContext,
  toAgentId: string,
  body: string,
  key: string,
  nowIso: string,
  wakeStatus: 'deferred_busy' | 'not_attempted' = 'deferred_busy',
): void {
  const safe = redactSecrets(stripTerminalControls(body));
  ctx.db
    .prepare(
      `INSERT OR IGNORE INTO messages (
         id, from_agent_id, from_key, from_label, to_agent_id, body, redacted, status,
         idempotency_key, wake_status, created_at, acked_at
       ) VALUES (?, NULL, 'system', 'orknex', ?, ?, ?, 'pending', ?, ?, ?, NULL)`,
    )
    .run(generateMessageId(), toAgentId, safe.text, safe.redacted ? 1 : 0, key, wakeStatus, nowIso);
}

function insertOperatorMessage(ctx: OrknexContext, aboutAgentId: string, body: string, key: string, nowIso: string): void {
  const safe = redactSecrets(stripTerminalControls(body));
  ctx.db
    .prepare(
      `INSERT OR IGNORE INTO operator_messages (
         id, from_agent_id, from_key, from_label, body, redacted, status, idempotency_key, created_at, acked_at
       ) VALUES (?, ?, 'system', 'orknex', ?, ?, 'pending', ?, ?, NULL)`,
    )
    .run(generateMessageId(), aboutAgentId, safe.text, safe.redacted ? 1 : 0, key, nowIso);
}

/** Called by reconcile for every live agent with the (redacted) notice on its screen, or null. */
export function syncLimitNotice(
  ctx: OrknexContext,
  agent: AgentRow,
  notice: string | null,
  requestId: string,
  nowIso: string,
  findTargets: () => AgentRow[],
): void {
  const had = agent.limit_notice ?? null;
  const candidateSince = agent.limit_seen_at ?? null;
  if (notice !== null && had === null) {
    // A CLI stopped by its limit is never busy; a busy agent is printing (maybe about limits).
    if (agent.status === 'busy') {
      clearCandidate(ctx, agent, candidateSince);
      return;
    }
    // Debounced: the notice must still be there LIMIT_CONFIRM_MS after it was first seen, so a line
    // that scrolls by while an agent writes cannot cancel tasks.
    const sinceMs = candidateSince === null ? Number.NaN : Date.parse(candidateSince);
    if (Number.isNaN(sinceMs)) {
      ctx.db
        .prepare('UPDATE agents SET limit_seen_at = ? WHERE id = ? AND limit_notice IS NULL')
        .run(nowIso, agent.id);
      return;
    }
    if (Date.parse(nowIso) - sinceMs < LIMIT_CONFIRM_MS) {
      return;
    }
    onLimitReached(ctx, agent, notice, requestId, nowIso, findTargets());
  } else if (notice === null && had === null) {
    clearCandidate(ctx, agent, candidateSince);
  } else if (notice === null && had !== null) {
    onLimitCleared(ctx, agent, requestId, nowIso);
  }
}

/** How long a limit notice must stay on screen before tasks are cancelled. */
export const LIMIT_CONFIRM_MS = 5000;

function clearCandidate(ctx: OrknexContext, agent: AgentRow, candidateSince: string | null): void {
  if (candidateSince !== null) {
    ctx.db.prepare('UPDATE agents SET limit_seen_at = NULL WHERE id = ? AND limit_notice IS NULL').run(agent.id);
  }
}

function destinations(counts: Map<string, number>): string {
  return [...counts].map(([name, n]) => `${name} (${n})`).join(', ');
}

function announceCancelled(
  ctx: OrknexContext, agent: AgentRow, notice: string, nowIso: string, targets: AgentRow[],
): ReturnType<typeof cancelPendingTasks> {
  const pending = cancelPendingTasks(ctx, agent.id, `usage limit: ${notice}`, nowIso, targets);
  const recipients = new Set([...pending.bySender.keys(), ...pending.movedBySender.keys()]);
  if (agent.parent_id) recipients.add(agent.parent_id);
  for (const recipient of recipients) {
    const tasks = pending.bySender.get(recipient);
    const moved = recipient === agent.parent_id ? pending.moved : pending.movedBySender.get(recipient);
    const parts = [`[orknex] ${agent.name} hit its usage limit (${notice}). It cannot work until the limit clears.`];
    if (moved?.size) parts.push(`Automatically reassigned to ${destinations(moved)}. Do not duplicate this work.`);
    if (tasks) parts.push(`${tasks.count} pending task(s) were CANCELLED: ${formatPreview(tasks, true)}. Reassign only these.`);
    insertSystemMessage(ctx, recipient, parts.join(' '), `limit-${agent.id}-${nowIso}`, nowIso);
  }
  const fromOperator = pending.operator.count;
  const parts = [pick(`${agent.name} kotası doldu (${notice}).`, `${agent.name} hit its usage limit (${notice}).`)];
  if (pending.transferred) parts.push(pick(`Otomatik aktarılan işler: ${destinations(pending.moved)}.`, `Automatically reassigned: ${destinations(pending.moved)}.`));
  if (pending.count) {
    parts.push(pick(
      `${pending.count} bekleyen görev iptal edildi` +
        (fromOperator > 0 ? ` (${fromOperator} tanesi senindi)` : '') + '. Aktarılamayan işleri kontrol et.',
      `${pending.count} pending task(s) were cancelled` +
        (fromOperator > 0 ? ` (${fromOperator} of them yours)` : '') + '. Check the work that was not reassigned.',
    ));
  }
  parts.push(pick('Kota açılınca haber verilecek.', 'You will be told when the limit clears.'));
  insertOperatorMessage(ctx, agent.id, parts.join(' '), `limit-${agent.id}-${nowIso}`, nowIso);
  return pending;
}

function notifyLimit(ctx: OrknexContext, agentName: string, text: string): void {
  if (ctx.config.notifications.macos) {
    ctx.notifier.notify(pick('Orknex: kota doldu', 'Orknex: usage limit reached'), `${agentName}: ${shorten(text, 120)}`);
  }
}

function onLimitReached(
  ctx: OrknexContext,
  agent: AgentRow,
  notice: string,
  requestId: string,
  nowIso: string,
  targets: AgentRow[],
): void {
  const pending = ctx.db
    .transaction(() => {
      const flagged = ctx.db
        .prepare(
          `UPDATE agents SET limit_notice = ?, limit_seen_at = ?
           WHERE id = ? AND limit_notice IS NULL AND status NOT IN ('stopped', 'dead')`,
        )
        .run(notice, nowIso, agent.id);
      if (flagged.changes === 0) {
        return null; // another poll already handled it
      }
      const result = announceCancelled(ctx, agent, notice, nowIso, targets);
      enqueueNotification(ctx, { kind: 'limit_reached', agentId: agent.id, at: nowIso, notice });
      return result;
    })
    .immediate();

  if (pending === null) {
    return;
  }
  writeAuditLog(ctx.db, {
    requestId,
    callerId: 'system',
    action: 'agent_limit',
    targetId: agent.id,
    outcome: 'ok',
    meta: { name: agent.name, notice, cancelled: pending.ids, cancelledCount: pending.count, transferred: [...pending.moved] },
  });
  ctx.logger.warn('agent_limit_reached', {
    requestId,
    agentId: agent.id,
    name: agent.name,
    cancelled: pending.count,
  });
  notifyLimit(ctx, agent.name, pending.transferred ? `${notice} · ${pick('Aktarıldı', 'Reassigned')}: ${destinations(pending.moved)}` : notice);
}

function onLimitCleared(ctx: OrknexContext, agent: AgentRow, requestId: string, nowIso: string): void {
  const cleared = ctx.db
    .transaction((): boolean => {
      const res = ctx.db
        .prepare(
          `UPDATE agents SET limit_notice = NULL, limit_seen_at = NULL
           WHERE id = ? AND limit_notice IS NOT NULL`,
        )
        .run(agent.id);
      if (res.changes === 0) {
        return false;
      }
      if (agent.parent_id !== null) {
        insertSystemMessage(
          ctx,
          agent.parent_id,
          `[orknex] ${agent.name} is available again (its usage-limit notice is gone).`,
          `limit-clear-${agent.id}-${nowIso}`,
          nowIso,
        );
      }
      enqueueNotification(ctx, { kind: 'limit_cleared', agentId: agent.id, at: nowIso });
      return true;
    })
    .immediate();
  if (cleared) {
    writeAuditLog(ctx.db, {
      requestId,
      callerId: 'system',
      action: 'agent_limit_cleared',
      targetId: agent.id,
      outcome: 'ok',
      meta: { name: agent.name },
    });
    // Only after the clear committed, and only for the agent that cleared: tasks the limit put back
    // to `ready` go out again. A failure here must never break reconcile; the tasks just stay `ready`.
    let redelivered = 0;
    try {
      redelivered = deliverReadyTasksForAgent(ctx, agent.id, requestId).filter((d) => d.outcome === 'sent').length;
    } catch (err) {
      ctx.logger.warn('limit_clear_redelivery_failed', {
        requestId,
        agentId: agent.id,
        error: err instanceof Error ? err.message : String(err),
      });
    }
    insertOperatorMessage(
      ctx,
      agent.id,
      pick(
        `${agent.name} tekrar kullanılabilir: kota uyarısı ekrandan kalktı.` +
          (redelivered > 0 ? ' Kuyruktaki görevler yeniden gönderildi.' : ''),
        `${agent.name} is available again: the usage-limit notice cleared from the screen.` +
          (redelivered > 0 ? ' Queued tasks were sent again.' : ''),
      ),
      `limit-clear-${agent.id}-${nowIso}`,
      nowIso,
    );
  }
}

/**
 * A stopped or dead agent will never read its inbox. Acknowledge tasks that already have a reply,
 * cancel the remaining pending tasks and tell each live sender once so work can be reassigned.
 * Called inside the terminal transition transaction.
 */
export function cancelUndeliveredTasks(
  ctx: OrknexContext,
  agent: Pick<AgentRow, 'id' | 'name'>,
  reason: 'agent stopped' | 'agent dead',
  requestId: string,
  nowIso: string,
): number {
  const cancelled = cancelPendingTasks(ctx, agent.id, reason, nowIso);
  for (const [senderId, tasks] of cancelled.bySender) {
    insertSystemMessage(
      ctx,
      senderId,
      `[orknex] ${agent.name} ${reason === 'agent dead' ? 'disconnected' : 'was stopped'} with ${tasks.count} unfinished task(s) you sent it (never acknowledged); they were CANCELLED: ${formatPreview(tasks, true)}. Give them to another agent.`,
      `undelivered-${agent.id}-${nowIso}`,
      nowIso,
    );
  }
  // Tasks the operator sent are the operator's to reassign.
  if (cancelled.operator.count > 0) {
    insertOperatorMessage(
      ctx,
      agent.id,
      pick(
        `${agent.name} ${reason === 'agent dead' ? 'koptu' : 'durduruldu'}; senin verdiğin ${cancelled.operator.count} görev bitmeden iptal edildi: ` +
          formatPreview(cancelled.operator, false) + '. Başka bir ajana ver.',
        `${agent.name} ${reason === 'agent dead' ? 'disconnected' : 'was stopped'}; ${cancelled.operator.count} task(s) you gave were cancelled before finishing: ` +
          formatPreview(cancelled.operator, false) + '. Give them to another agent.',
      ),
      `undelivered-${agent.id}-${nowIso}`,
      nowIso,
    );
  }
  if (cancelled.count > 0) {
    writeAuditLog(ctx.db, {
      requestId,
      callerId: 'system',
      action: 'tasks_cancelled',
      targetId: agent.id,
      outcome: 'ok',
      meta: { name: agent.name, reason, cancelled: cancelled.ids, cancelledCount: cancelled.count },
    });
  }
  return cancelled.count;
}
