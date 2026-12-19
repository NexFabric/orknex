import type Database from 'better-sqlite3';

/** An unreleased claim younger than this blocks every other key press on the same agent. */
const IN_PROGRESS_LEASE_MS = 15_000;
/** How long an answered prompt (agent + prompt digest) stays consumed for every entry point. */
const CONSUMED_TTL_MS = 10 * 60_000;

export type ApprovalClaimResult =
  | { ok: true }
  | { ok: false; reason: 'approval_in_progress' | 'prompt_already_answered' };

/**
 * Cross-process exclusion for the key-pressing approval path (operator `approve`; two terminals or a retry). Taken in one `.immediate()` transaction before the final (TOCTOU) capture and the
 * key: a second claimant for the same prompt (same agent + digest), or any claimant while another
 * press on that agent is still in flight, is refused, so one prompt is answered at most once. The
 * caller re-verifies the prompt under the claim, so a claim taken after another press finished sees
 * the changed screen.
 */
export function claimApprovalPress(
  db: Database.Database,
  agentId: string,
  promptDigest: string,
  requestId: string,
  nowMs: number,
): ApprovalClaimResult {
  return db
    .transaction((): ApprovalClaimResult => {
      db.prepare('DELETE FROM approval_claims WHERE claimed_at < ?').run(
        new Date(nowMs - CONSUMED_TTL_MS).toISOString(),
      );
      const inFlight = db
        .prepare(
          'SELECT 1 AS one FROM approval_claims WHERE agent_id = ? AND released_at IS NULL AND claimed_at >= ? LIMIT 1',
        )
        .get(agentId, new Date(nowMs - IN_PROGRESS_LEASE_MS).toISOString());
      if (inFlight !== undefined) {
        return { ok: false, reason: 'approval_in_progress' };
      }
      const consumed = db
        .prepare('SELECT 1 AS one FROM approval_claims WHERE agent_id = ? AND prompt_digest = ?')
        .get(agentId, promptDigest);
      if (consumed !== undefined) {
        return { ok: false, reason: 'prompt_already_answered' };
      }
      db.prepare(
        'INSERT INTO approval_claims (agent_id, prompt_digest, request_id, claimed_at, released_at) VALUES (?, ?, ?, ?, NULL)',
      ).run(agentId, promptDigest, requestId, new Date(nowMs).toISOString());
      return { ok: true };
    })
    .immediate();
}

/**
 * Ends the in-flight lease. `forget` drops the record (nothing was pressed, or the prompt was seen to
 * go away so its episode is over); otherwise the prompt digest stays consumed until it ages out.
 */
export function releaseApprovalClaim(
  db: Database.Database,
  agentId: string,
  promptDigest: string,
  nowMs: number,
  options: { forget: boolean },
): void {
  if (options.forget) {
    db.prepare('DELETE FROM approval_claims WHERE agent_id = ? AND prompt_digest = ?').run(agentId, promptDigest);
    return;
  }
  db.prepare(
    'UPDATE approval_claims SET released_at = ? WHERE agent_id = ? AND prompt_digest = ? AND released_at IS NULL',
  ).run(new Date(nowMs).toISOString(), agentId, promptDigest);
}

/** The agent was seen not waiting for an approval: every answered prompt episode on it is over. */
export function endApprovalEpisodes(db: Database.Database, agentId: string): void {
  db.prepare('DELETE FROM approval_claims WHERE agent_id = ? AND released_at IS NOT NULL').run(agentId);
}
