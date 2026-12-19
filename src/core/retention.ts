import type Database from 'better-sqlite3';
import { writeAuditLog } from './audit.js';
import type { OrknexConfig } from './types.js';

/**
 * How long the history (audit rows and answered messages) is kept. Absent in config = kept forever: nothing is
 * deleted unless the operator chose a number of days (`orknex retention <days>` or the menu's Settings).
 * Never deleted: unanswered (pending) messages, and the audit rows other code reads back as state.
 */
export const RETENTION_MIN_DAYS = 7;
export const RETENTION_MAX_DAYS = 3650;
export const RETENTION_CHOICES = [30, 90, 365] as const;

/** Automatic clean-up runs at most once per this interval (the last run is its own audit row). */
const AUTO_PRUNE_INTERVAL_MS = 24 * 60 * 60 * 1000;

/**
 * Audit actions read back as state, kept whatever their age: `runtime_exceeded_notified` marks an agent already
 * warned (an agent may run longer than the retention), `retention_prune` is the throttle for the automatic run.
 */
const KEPT_AUDIT_ACTIONS = ['runtime_exceeded_notified', 'retention_prune'] as const;

export interface PruneResult {
  days: number;
  cutoff: string;
  auditRows: number;
  messages: number;
  operatorMessages: number;
}

export function retentionDays(config: OrknexConfig): number | null {
  return config.retention?.days ?? null;
}

/** Deletes audit rows and answered messages older than `days`. One `.immediate()` transaction. */
export function pruneExpired(db: Database.Database, days: number, now: Date): PruneResult {
  if (!Number.isInteger(days) || days < RETENTION_MIN_DAYS || days > RETENTION_MAX_DAYS) {
    throw new RangeError(`retention days must be an integer between ${RETENTION_MIN_DAYS} and ${RETENTION_MAX_DAYS}`);
  }
  const cutoff = new Date(now.getTime() - days * 24 * 60 * 60 * 1000).toISOString();
  const placeholders = KEPT_AUDIT_ACTIONS.map(() => '?').join(', ');
  const run = db.transaction((): PruneResult => {
    const auditRows = db
      .prepare(`DELETE FROM audit_log WHERE timestamp < ? AND action NOT IN (${placeholders})`)
      .run(cutoff, ...KEPT_AUDIT_ACTIONS).changes;
    // Only answered messages: an unanswered one is still work for someone, whatever its age.
    const messages = db
      .prepare("DELETE FROM messages WHERE status = 'acked' AND COALESCE(acked_at, created_at) < ?")
      .run(cutoff).changes;
    const operatorMessages = db
      .prepare("DELETE FROM operator_messages WHERE status = 'acked' AND COALESCE(acked_at, created_at) < ?")
      .run(cutoff).changes;
    return { days, cutoff, auditRows, messages, operatorMessages };
  });
  return run.immediate();
}

/**
 * The automatic clean-up: a no-op when no retention is set or when it already ran in the last 24 hours.
 * Called by operator-side processes only (the panel's background tracker and operator CLI commands).
 */
export function maybePruneExpired(
  db: Database.Database,
  config: OrknexConfig,
  now: Date,
  requestId: string,
): PruneResult | null {
  const days = retentionDays(config);
  if (days === null) {
    return null;
  }
  const last = db
    .prepare("SELECT MAX(timestamp) AS ts FROM audit_log WHERE action = 'retention_prune'")
    .get() as { ts: string | null } | undefined;
  if (last?.ts && now.getTime() - Date.parse(last.ts) < AUTO_PRUNE_INTERVAL_MS) {
    return null;
  }
  const result = pruneExpired(db, days, now);
  writeAuditLog(db, {
    requestId,
    callerId: 'system',
    action: 'retention_prune',
    outcome: 'ok',
    meta: {
      days: result.days,
      auditRows: result.auditRows,
      messages: result.messages,
      operatorMessages: result.operatorMessages,
    },
  });
  return result;
}
