import fs from 'node:fs';
import path from 'node:path';
import type Database from 'better-sqlite3';
import { OrknexError } from './errors.js';
import type { AgentRow } from './types.js';

/** A reservation older than this is dropped even if its process still looks alive. */
const RESERVATION_MAX_AGE_MS = 15 * 60_000;
/** A removal marker older than this is dropped (a removal is a few git calls). */
const REMOVAL_MAX_AGE_MS = 10 * 60_000;

/** `inner` is `outer` itself or lies below it. */
function isWithin(inner: string, outer: string): boolean {
  const base = outer.replace(/\/+$/, '');
  return inner === base || inner.startsWith(`${base}${path.sep}`);
}

function spellings(p: string): string[] {
  const out = new Set([p]);
  try {
    out.add(fs.realpathSync(p));
  } catch {
    // Gone or unreadable: the stored spelling is all there is.
  }
  return [...out];
}

function dropStaleRemovals(db: Database.Database, nowMs: number): void {
  const rows = db.prepare('SELECT path, pid, created_at FROM worktree_removals').all() as Array<{
    path: string;
    pid: number;
    created_at: string;
  }>;
  const del = db.prepare('DELETE FROM worktree_removals WHERE path = ?');
  for (const row of rows) {
    if (nowMs - Date.parse(row.created_at) > REMOVAL_MAX_AGE_MS || processIsGone(row.pid)) {
      del.run(row.path);
    }
  }
}

function processIsGone(pid: number): boolean {
  if (pid === process.pid) {
    return false;
  }
  try {
    process.kill(pid, 0);
    return false;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'ESRCH';
  }
}

export type StartReservation =
  | { reserved: true }
  | { reserved: false; existing: AgentRow };

/**
 * Reserves an agent start in SQLite BEFORE any worktree, identity file or tmux session is created:
 * in one `.immediate()` transaction it checks the caller-scoped idempotency key, the active-agent cap
 * and the requested name against live agents AND other in-flight starts, then records the
 * reservation. Two concurrent starts can therefore never both take the last slot or both launch for
 * one idempotency key. The final insert transaction removes the reservation (see
 * releaseStartReservation); a crashed starter's row is dropped once its process is gone or it is
 * older than 15 minutes.
 */
export function reserveAgentStart(
  db: Database.Database,
  input: {
    agentId: string;
    parentId: string | null;
    idempotencyKey: string | undefined;
    name: string | undefined;
    /** Canonical cwd of the new agent (for a resume, inside its worktree). */
    cwd: string;
    maxAgents: number;
    nowMs: number;
  },
): StartReservation {
  return db
    .transaction((): StartReservation => {
      const rows = db.prepare('SELECT agent_id, pid, created_at FROM agent_start_reservations').all() as Array<{
        agent_id: string;
        pid: number;
        created_at: string;
      }>;
      const del = db.prepare('DELETE FROM agent_start_reservations WHERE agent_id = ?');
      for (const row of rows) {
        if (input.nowMs - Date.parse(row.created_at) > RESERVATION_MAX_AGE_MS || processIsGone(row.pid)) {
          del.run(row.agent_id);
        }
      }

      dropStaleRemovals(db, input.nowMs);
      const removals = db.prepare('SELECT path FROM worktree_removals').all() as Array<{ path: string }>;
      if (removals.some((r) => isWithin(input.cwd, r.path))) {
        throw new OrknexError(
          'POLICY_DENIED',
          'This directory is a worktree being removed right now; start the agent elsewhere or retry',
        );
      }

      if (input.idempotencyKey !== undefined) {
        const existing = db
          .prepare(
            "SELECT * FROM agents WHERE idempotency_key = ? AND parent_id IS ? AND status NOT IN ('stopped', 'dead') LIMIT 1",
          )
          .get(input.idempotencyKey, input.parentId) as AgentRow | undefined;
        if (existing !== undefined) {
          return { reserved: false, existing };
        }
        const inFlight = db
          .prepare('SELECT 1 AS one FROM agent_start_reservations WHERE idempotency_key = ? AND parent_key = ?')
          .get(input.idempotencyKey, input.parentId ?? '');
        if (inFlight !== undefined) {
          throw new OrknexError(
            'NAME_CONFLICT',
            'A start with this idempotencyKey is already in progress; retry in a moment to get its agent',
          );
        }
      }

      const active = db
        .prepare("SELECT COUNT(*) AS count FROM agents WHERE status NOT IN ('stopped', 'dead')")
        .get() as { count: number };
      const pending = db.prepare('SELECT COUNT(*) AS count FROM agent_start_reservations').get() as {
        count: number;
      };
      if (active.count + pending.count >= input.maxAgents) {
        throw new OrknexError('LIMIT_EXCEEDED', `Max active agents (${input.maxAgents}) reached`);
      }

      if (input.name !== undefined) {
        const taken =
          db.prepare("SELECT 1 AS one FROM agents WHERE name = ? AND status NOT IN ('stopped', 'dead') LIMIT 1").get(input.name) ??
          db.prepare('SELECT 1 AS one FROM agent_start_reservations WHERE name = ? LIMIT 1').get(input.name);
        if (taken !== undefined) {
          throw new OrknexError('NAME_CONFLICT', `Active agent already exists with name "${input.name}"`);
        }
      }

      db.prepare(
        `INSERT INTO agent_start_reservations (agent_id, parent_key, idempotency_key, name, pid, created_at, cwd)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        input.agentId,
        input.parentId ?? '',
        input.idempotencyKey ?? null,
        input.name ?? null,
        process.pid,
        new Date(input.nowMs).toISOString(),
        input.cwd,
      );
      return { reserved: true };
    })
    .immediate();
}

/** Drops this start's reservation (inside the final insert transaction, or on any failure). */
export function releaseStartReservation(db: Database.Database, agentId: string): void {
  db.prepare('DELETE FROM agent_start_reservations WHERE agent_id = ?').run(agentId);
}

/**
 * Marks a worktree as being removed, in one `.immediate()` transaction with the in-use check: refused
 * (null) while a live agent (`inUse`) or an in-flight start/resume works in it. While the marker
 * stands, reserveAgentStart refuses a cwd inside it, so a removal and a start into the same tree can
 * no longer interleave across processes. Returns the marked spellings; always pass them to
 * endWorktreeRemoval (the path may be gone by then, so it cannot be re-resolved).
 */
export function beginWorktreeRemoval(
  db: Database.Database,
  worktreePath: string,
  inUse: (p: string) => boolean,
  nowMs: number,
): string[] | null {
  const paths = spellings(worktreePath);
  return db
    .transaction((): string[] | null => {
      dropStaleRemovals(db, nowMs);
      if (paths.some((p) => inUse(p))) {
        return null;
      }
      const starting = db
        .prepare('SELECT agent_id, pid, created_at, cwd FROM agent_start_reservations WHERE cwd IS NOT NULL')
        .all() as Array<{ agent_id: string; pid: number; created_at: string; cwd: string }>;
      if (
        starting.some(
          (r) =>
            nowMs - Date.parse(r.created_at) <= RESERVATION_MAX_AGE_MS &&
            !processIsGone(r.pid) &&
            paths.some((p) => isWithin(r.cwd, p)),
        )
      ) {
        return null;
      }
      if (paths.some((p) => db.prepare('SELECT 1 AS one FROM worktree_removals WHERE path = ?').get(p) !== undefined)) {
        return null; // another process is removing it
      }
      const insert = db.prepare('INSERT INTO worktree_removals (path, pid, created_at) VALUES (?, ?, ?)');
      for (const p of paths) {
        insert.run(p, process.pid, new Date(nowMs).toISOString());
      }
      return paths;
    })
    .immediate();
}

export function endWorktreeRemoval(db: Database.Database, markedPaths: readonly string[]): void {
  const del = db.prepare('DELETE FROM worktree_removals WHERE path = ? AND pid = ?');
  for (const p of markedPaths) {
    del.run(p, process.pid);
  }
}
