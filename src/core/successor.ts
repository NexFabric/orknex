/**
 * The resume chain: `orknex resume` brings an ended agent back as a new row whose `resumed_from`
 * points at the old one. One walk shared by resume and task delivery, so both agree on who continues
 * an agent however many restarts it took. `UNION` (not `UNION ALL`) visits each row once, which is
 * the cycle guard; there is no hop cap.
 */
import type Database from 'better-sqlite3';
import type { AgentRow } from './types.js';

/** The live agent that continues `id`, directly or after any number of restarts (newest first). */
export function activeSuccessor(db: Database.Database, id: string): AgentRow | undefined {
  return db
    .prepare(
      `WITH RECURSIVE chain(id) AS (
         SELECT id FROM agents WHERE resumed_from = ?
         UNION
         SELECT a.id FROM agents a JOIN chain c ON a.resumed_from = c.id
       )
       SELECT a.* FROM agents a JOIN chain c ON a.id = c.id
       WHERE a.status NOT IN ('stopped', 'dead')
       ORDER BY a.created_at DESC, a.rowid DESC LIMIT 1`,
    )
    .get(id) as AgentRow | undefined;
}
