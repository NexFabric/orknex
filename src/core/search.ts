import type Database from 'better-sqlite3';
import { OrknexError } from './errors.js';
import { redactSecrets } from './redact.js';

export interface MessageSearchHit {
  id: string;
  from: string;
  to: string;
  createdAt: string;
  status: string;
  snippet: string;
}

const SNIPPET_CHARS = 160;

/** Escape LIKE wildcards so the term is matched literally. */
function likePattern(term: string): string {
  return `%${term.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

/**
 * Case-insensitive literal search over stored message bodies (newest first). Bodies are already
 * redacted when stored; the snippet is redacted again before it leaves this function.
 */
export function searchMessages(db: Database.Database, term: string, limit = 20): MessageSearchHit[] {
  const trimmed = term.trim();
  if (trimmed.length === 0 || trimmed.length > 200) {
    throw new OrknexError('VALIDATION_ERROR', 'search term must be 1-200 characters');
  }
  const safeLimit = Number.isFinite(limit) ? Math.max(1, Math.min(Math.trunc(limit), 200)) : 20;
  const rows = db
    .prepare(
      `SELECT m.id, m.from_label AS from_label, COALESCE(a.name, m.to_agent_id) AS to_name,
              m.created_at, m.status, m.body
       FROM messages m
       LEFT JOIN agents a ON a.id = m.to_agent_id
       WHERE m.body LIKE ? ESCAPE '\\'
       ORDER BY m.created_at DESC
       LIMIT ?`,
    )
    .all(likePattern(trimmed), safeLimit) as Array<{
    id: string;
    from_label: string;
    to_name: string;
    created_at: string;
    status: string;
    body: string;
  }>;
  return rows.map((r) => {
    const at = r.body.toLowerCase().indexOf(trimmed.toLowerCase());
    const start = Math.max(0, at - 40);
    const raw = r.body.slice(start, start + SNIPPET_CHARS).replace(/\s+/g, ' ');
    return {
      id: r.id,
      from: r.from_label,
      to: r.to_name,
      createdAt: r.created_at,
      status: r.status,
      snippet: redactSecrets(raw).text,
    };
  });
}
