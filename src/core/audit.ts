import type Database from 'better-sqlite3';
import { redactSecrets } from './redact.js';
import { stripTerminalControls, stripTerminalControlsLine } from './terminal-text.js';
import type { AuditLogRow } from './types.js';

export interface AuditLogEntry {
  requestId: string;
  callerId: string;
  action: string;
  targetId?: string | null;
  outcome: 'ok' | 'denied' | 'error';
  errorCode?: string | null;
  meta?: Record<string, unknown>;
}

export function writeAuditLog(db: Database.Database, entry: AuditLogEntry): void {
  // Caller/target can be agent-controlled: no terminal control bytes are stored.
  // JSON.stringify escapes C0 but not C1/format characters, so the meta text is stripped too (stays valid JSON).
  const { text: safeCallerId } = redactSecrets(stripTerminalControlsLine(entry.callerId));
  const safeTargetId = entry.targetId != null ? redactSecrets(stripTerminalControlsLine(entry.targetId)).text : null;
  const { text: metaJson } = redactSecrets(stripTerminalControls(JSON.stringify(entry.meta ?? {})));

  db.prepare(
    `INSERT INTO audit_log (
       timestamp,
       request_id,
       caller_id,
       action,
       target_id,
       outcome,
       error_code,
       meta_json
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    new Date().toISOString(),
    entry.requestId,
    safeCallerId,
    entry.action,
    safeTargetId,
    entry.outcome,
    entry.errorCode ?? null,
    metaJson,
  );
}

export function listAuditLogs(db: Database.Database, limit = 50): AuditLogRow[] {
  const safeLimit = Number.isFinite(limit) ? Math.max(1, Math.min(Math.trunc(limit), 1000)) : 50;

  return db
    .prepare(
      `SELECT id, timestamp, request_id, caller_id, action, target_id, outcome, error_code, meta_json
       FROM audit_log
       ORDER BY id DESC
       LIMIT ?`,
    )
    .all(safeLimit) as AuditLogRow[];
}
