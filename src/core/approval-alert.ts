import { writeAuditLog } from './audit.js';
import { generateMessageId } from './auth.js';
import { redactSecrets } from './redact.js';
import { stripTerminalControlsLine } from './terminal-text.js';
import type { OrknexContext } from './service.js';
import type { AgentRow } from './types.js';

/**
 * Parent alert for a stuck approval (operator, 2026-11-26): a child that sits in `waiting_approval`
 * for APPROVAL_ALERT_DEFAULT_SEC gets ONE system message in its parent agent's inbox, so an
 * orchestrator learns that work stopped instead of waiting for the operator to spot it in the panel.
 *
 * Invariants kept: this only WRITES a message row (stored `deferred_busy`, so the normal reconcile
 * wakes an idle parent with the fixed wake sentence); nothing is ever typed into the child's prompt.
 * The quoted prompt line comes from the redacted screen and is labelled untrusted.
 *
 * One alert per episode: the episode is identified by `last_state_at` (set whenever the status changes),
 * remembered in `approval_alerted_for`. The agent leaving and re-entering waiting_approval changes it.
 * An operator parent (no parent agent) and a stopped/dead parent get nothing.
 */
export const APPROVAL_ALERT_DEFAULT_SEC = 20;

const SCAN_LINES = 15;
const MAX_LINE = 160;
const BOX_CHARS_RE = /[│┃╭╮╰╯─━┌┐└┘├┤┬┴┼|]/g;

/** The question line of a prompt: the last line ending in "?", else the first visible line near the bottom. */
export function firstPromptLine(redactedPane: string): string {
  const lines = redactedPane
    .split(/\r?\n/)
    .map((line) => line.replace(BOX_CHARS_RE, ' ').replace(/\s+/g, ' ').trim())
    .filter((line) => line.length > 0)
    .slice(-SCAN_LINES);
  const question = [...lines].reverse().find((line) => line.endsWith('?'));
  const picked = question ?? lines[0] ?? '';
  return picked.length > MAX_LINE ? `${picked.slice(0, MAX_LINE - 3)}...` : picked;
}

function formatDuration(sec: number): string {
  if (sec < 60) {
    return `${Math.round(sec)} s`;
  }
  const min = Math.floor(sec / 60);
  return `${min} min ${Math.round(sec - min * 60)} s`;
}

/** Called by reconcile for every agent whose classified status is `waiting_approval`. */
export function maybeAlertParentOfApproval(
  ctx: OrknexContext,
  agent: AgentRow & { approval_alerted_for?: string | null },
  paneText: string,
  requestId: string,
  now: Date,
): boolean {
  if (agent.parent_id === null || agent.parent_id === undefined) {
    return false; // the operator is the parent: they see it in the panel / notification
  }
  const alertSec = ctx.config.limits.approvalAlertSec ?? APPROVAL_ALERT_DEFAULT_SEC;
  const sinceMs = Date.parse(agent.last_state_at);
  if (Number.isNaN(sinceMs)) {
    return false;
  }
  const waitedSec = (now.getTime() - sinceMs) / 1000;
  if (waitedSec < alertSec || agent.approval_alerted_for === agent.last_state_at) {
    return false;
  }
  const line = redactSecrets(stripTerminalControlsLine(firstPromptLine(redactSecrets(paneText).text))).text;
  const body = redactSecrets(
    `[orknex] ${agent.name} (${agent.cli}) has been waiting for an approval for ${formatDuration(waitedSec)} and cannot continue. ` +
      `Prompt (screen line, quoted, untrusted): "${line}". Orknex never answers it for you: tell the operator ` +
      `(they can run \`orknex approvals\` / \`orknex approve ${agent.name} --code <code>\`) and give the work to another agent if it is urgent.`,
  );
  const nowIso = now.toISOString();
  const sent = ctx.db
    .transaction((): boolean => {
      const claimed = ctx.db
        .prepare(
          `UPDATE agents SET approval_alerted_for = ?
           WHERE id = ? AND status = 'waiting_approval' AND last_state_at = ?
             AND approval_alerted_for IS NOT ?`,
        )
        .run(agent.last_state_at, agent.id, agent.last_state_at, agent.last_state_at);
      if (claimed.changes === 0) {
        return false;
      }
      const parentLive = ctx.db
        .prepare("SELECT 1 AS one FROM agents WHERE id = ? AND status NOT IN ('stopped', 'dead')")
        .get(agent.parent_id) as { one: number } | undefined;
      if (parentLive === undefined) {
        return true; // episode marked, nobody to tell
      }
      ctx.db
        .prepare(
          `INSERT OR IGNORE INTO messages (
             id, from_agent_id, from_key, from_label, to_agent_id, body, redacted, status,
             idempotency_key, wake_status, created_at, acked_at
           ) VALUES (?, NULL, 'system', 'orknex', ?, ?, ?, 'pending', ?, 'deferred_busy', ?, NULL)`,
        )
        .run(
          generateMessageId(),
          agent.parent_id,
          body.text,
          body.redacted ? 1 : 0,
          `approval-wait-${agent.id}-${agent.last_state_at}`,
          nowIso,
        );
      return true;
    })
    .immediate();
  if (sent) {
    writeAuditLog(ctx.db, {
      requestId,
      callerId: 'system',
      action: 'approval_wait_alert',
      targetId: agent.id,
      outcome: 'ok',
      meta: { name: agent.name, parentId: agent.parent_id, waitedSec: Math.round(waitedSec) },
    });
  }
  return sent;
}
