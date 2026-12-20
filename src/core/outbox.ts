import { loadConfig } from './config.js';
import { getUiLanguage, pickIn } from './i18n.js';
import type { MenuLanguage } from './types.js';
import { redactSecrets } from './redact.js';
import type { OrknexContext } from './service.js';

/**
 * Notification outbox: SQLite only, so every process (including agents' MCP servers) may enqueue.
 * Sending lives in `telegram.ts` and is done only by the operator side (`orknex ui` and the operator
 * CLI). A body is built here from fixed words plus agent name, CLI, duration and the reset time of a
 * usage limit: never screen text, message text, approval codes, links or commands.
 */

export type NotificationEvent =
  | { kind: 'approval'; agentId: string; episode: string; waitedSec: number }
  | { kind: 'limit_reached'; agentId: string; at: string; notice: string }
  | { kind: 'limit_cleared'; agentId: string; at: string }
  | { kind: 'operator_message'; agentId: string; messageId: string }
  | { kind: 'agent_dead'; agentId: string }
  // `episode` is the busy stretch's start (`last_state_at` when it turned busy): one row per stretch.
  | { kind: 'agent_done'; agentId: string; episode: string; busySec: number };

// Only a clock time or a bounded countdown can leave the machine.
const RESET_DURATION_RE = /^usage limit \(resets in ((?=\d)(?:\d{1,3}h)?(?:\d{1,2}m)?(?:\d{1,2}s)?)\)$/;
const RESET_TIME_RE = /^usage limit \((?:try again at|resets?(?: at)?) (\d{1,2}(?::\d{2})?(?:\s*[ap]\.?m\.?)?)\)$/i;

/** Read from disk each time: long-lived MCP processes must see `telegram setup` / `off`. */
export function isTelegramEnabled(home: string): boolean {
  try {
    return loadConfig(home).notifications.telegram?.enabled === true;
  } catch {
    return false;
  }
}

function dedupeKey(event: NotificationEvent): string {
  switch (event.kind) {
    case 'approval':
      return `approval-${event.agentId}-${event.episode}`;
    case 'limit_reached':
    case 'limit_cleared':
      return `${event.kind}-${event.agentId}-${event.at}`;
    case 'operator_message':
      return `operator_message-${event.messageId}`;
    case 'agent_dead':
      return `agent_dead-${event.agentId}`;
    case 'agent_done':
      return `agent_done-${event.agentId}-${event.episode}`;
  }
}

/** Whole minutes from one minute up; below that whole seconds (only when the threshold is set under 60). */
export function formatBusyDuration(busySec: number, language: MenuLanguage = getUiLanguage()): string {
  return busySec < 60
    ? `${Math.max(0, Math.round(busySec))} ${pickIn(language, 'sn', 's')}`
    : `${Math.floor(busySec / 60)} ${pickIn(language, 'dk', 'min')}`;
}

function describe(event: NotificationEvent, language: MenuLanguage): string {
  const pick = (tr: string, en: string): string => pickIn(language, tr, en);
  switch (event.kind) {
    case 'approval':
      return event.waitedSec < 60
        ? pick(`${Math.round(event.waitedSec)} sn'dir onay bekliyor.`, `has been waiting for approval for ${Math.round(event.waitedSec)} s.`)
        : pick(`${Math.floor(event.waitedSec / 60)} dk'dır onay bekliyor.`, `has been waiting for approval for ${Math.floor(event.waitedSec / 60)} min.`);
    case 'limit_reached': {
      const duration = RESET_DURATION_RE.exec(event.notice)?.[1];
      if (duration) return pick(`kota doldu. Kalan süre: ${duration}.`, `hit its usage limit. Time left: ${duration}.`);
      const reset = RESET_TIME_RE.exec(event.notice)?.[1];
      return reset === undefined
        ? pick('kota doldu.', 'hit its usage limit.')
        : pick(`kota doldu. Sıfırlanma: ${reset.replace(/\.$/, '')}.`, `hit its usage limit. Resets: ${reset.replace(/\.$/, '')}.`);
    }
    case 'limit_cleared':
      return pick('kota açıldı.', 'usage limit cleared.');
    case 'operator_message':
      return pick('sana mesaj yazdı.', 'sent you a message.');
    case 'agent_dead':
      return pick('koptu.', 'disconnected.');
    case 'agent_done':
      return pick(`${formatBusyDuration(event.busySec, language)} çalıştı, işi bitti.`, `worked for ${formatBusyDuration(event.busySec, language)} and is done.`);
  }
}

/** Safe inside the caller's transaction. Does nothing while Telegram is off; one row per dedupe key. */
export function enqueueNotification(ctx: OrknexContext, event: NotificationEvent): boolean {
  if (!isTelegramEnabled(ctx.home)) {
    return false;
  }
  const agent = ctx.db.prepare('SELECT name, cli FROM agents WHERE id = ?').get(event.agentId) as
    | { name: string; cli: string }
    | undefined;
  if (agent === undefined) {
    return false;
  }
  const body = redactSecrets(`Orknex: ${agent.name} (${agent.cli}) ${describe(event, ctx.config.language ?? getUiLanguage())}`).text;
  const res = ctx.db
    .prepare(
      `INSERT OR IGNORE INTO notification_outbox (kind, agent_id, dedupe_key, body, created_at)
       VALUES (?, ?, ?, ?, ?)`,
    )
    .run(event.kind, event.agentId, dedupeKey(event), body, ctx.now().toISOString());
  return res.changes > 0;
}
