/**
 * Conversation ids of the CLIs that do not let orknex choose one (claude and grok do).
 * - codex sends its thread id in the `_meta` of every MCP tool call.
 * - agy writes it into its log, and orknex gives each agy agent its own log file.
 * Only an id bound to that one agent is recorded; "the latest session in this folder" is never used.
 */
import fs from 'node:fs';
import path from 'node:path';
import type Database from 'better-sqlite3';

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const UUID_RE = new RegExp(`^${UUID}$`);
// Anchored on agy's own log prefix, so text quoted inside a log line cannot pose as one.
const AGY_PREFIX = '^[IWE]\\d{4} [\\d:.]+\\s+\\d+ [a-z_]+\\.go:\\d+\\] ';
const AGY_SENT_RE = new RegExp(`${AGY_PREFIX}Forwarding user message to conversation (${UUID})`, 'gm');
const AGY_CREATED_RE = new RegExp(`${AGY_PREFIX}Created conversation (${UUID})`, 'm');
/** Only the end of a long log is read for the latest message. */
const AGY_LOG_TAIL_BYTES = 4 * 1024 * 1024;

export function agyLogPath(home: string, agentId: string): string {
  return path.join(home, 'logs', 'agy', `${agentId}.log`);
}

/** The conversation the operator last wrote to in this agent's agy, else the one it created. */
export function readAgySessionId(home: string, agentId: string): string | null {
  let fd: number | undefined;
  try {
    fd = fs.openSync(agyLogPath(home, agentId), 'r');
    const { size } = fs.fstatSync(fd);
    const length = Math.min(size, AGY_LOG_TAIL_BYTES);
    const buffer = Buffer.alloc(length);
    fs.readSync(fd, buffer, 0, length, size - length);
    const text = buffer.toString('utf8');
    const sent = [...text.matchAll(AGY_SENT_RE)].at(-1)?.[1];
    return sent ?? AGY_CREATED_RE.exec(text)?.[1] ?? null;
  } catch {
    return null;
  } finally {
    if (fd !== undefined) {
      fs.closeSync(fd);
    }
  }
}

/** The user's own thread id from a codex tool call's `_meta`; helper threads inside codex are ignored. */
export function codexThreadId(meta: unknown): string | null {
  if (typeof meta !== 'object' || meta === null) {
    return null;
  }
  const record = meta as Record<string, unknown>;
  const turn = record['x-codex-turn-metadata'];
  const source = typeof turn === 'object' && turn !== null ? (turn as Record<string, unknown>)['thread_source'] : undefined;
  const id = record['threadId'];
  return source === 'user' && typeof id === 'string' && UUID_RE.test(id) ? id : null;
}

export function recordCodexSessionId(db: Database.Database, agentId: string, meta: unknown): void {
  const id = codexThreadId(meta);
  if (id !== null) {
    db.prepare("UPDATE agents SET cli_session_id = ? WHERE id = ? AND cli = 'codex' AND cli_session_id IS NOT ?").run(id, agentId, id);
  }
}
