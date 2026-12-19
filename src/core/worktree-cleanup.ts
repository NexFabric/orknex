import fs from 'node:fs';
import path from 'node:path';
import { isWorktreeInUse, removeWorktreeExclusively } from './agents.js';
import { writeAuditLog } from './audit.js';
import { assertAllowedDir } from './config.js';
import type { OrknexContext } from './service.js';
import type { AgentStatus } from './types.js';
import { checkWorktreeSafety } from './worktree-safety.js';
import { extractGitError, runGit, validateBranchName } from './worktree.js';

/** Why `orknex worktrees clean` left a worktree in place. */
export type WorktreeKeepReason =
  | 'missing'
  | 'agent_running'
  | 'outside_allowed_dirs'
  | 'not_agent_worktree'
  | 'dirty'
  | 'ignored_files'
  | 'unique_commits'
  | 'git_error';

export interface WorktreeListItem {
  agentId: string;
  name: string;
  status: AgentStatus;
  branch: string | null;
  path: string;
  exists: boolean;
  /** Inside the allowed dirs and really the agent's own worktree; git is only run when true. */
  allowed: boolean;
  /** null when it could not be checked (missing, not allowed, git error). */
  clean: boolean | null;
  /** Commits on the branch, the worktree HEAD and its reflog not reachable from any other local branch. */
  uniqueCommits: number | null;
  /** Set when `clean` would keep it; absent when it can be removed. */
  keepReason?: WorktreeKeepReason;
  detail?: string;
}

export interface WorktreeListResult {
  worktrees: WorktreeListItem[];
  /** How many `clean` would remove now. */
  removable: number;
}

export interface WorktreeRemovedItem extends WorktreeListItem {
  branchDeleted: boolean;
  /** Why the branch stayed (`not_merged`, `missing`, `git_error`); absent when it was deleted. */
  branchKept?: 'not_merged' | 'missing' | 'git_error';
}

export interface WorktreeCleanResult {
  removed: WorktreeRemovedItem[];
  kept: WorktreeListItem[];
}

const LIVE = new Set<string>(['starting', 'idle', 'busy', 'waiting_approval']);
const ROW_LIMIT = 2000;

interface WorktreeRow {
  id: string;
  name: string;
  status: AgentStatus;
  worktree_path: string;
  worktree_branch: string | null;
}

interface Inspected extends WorktreeListItem {
  canonical?: string;
}

/** One entry per worktree path: a resumed agent reuses its predecessor's path, so rows are grouped. */
function worktreeGroups(ctx: OrknexContext): Array<{ row: WorktreeRow; live: boolean }> {
  const rows = ctx.db
    .prepare(
      `SELECT id, name, status, worktree_path, worktree_branch FROM agents
        WHERE worktree_path IS NOT NULL
        ORDER BY created_at DESC, rowid DESC
        LIMIT ?`,
    )
    .all(ROW_LIMIT) as WorktreeRow[];
  const byPath = new Map<string, { row: WorktreeRow; live: boolean }>();
  for (const row of rows) {
    const live = LIVE.has(row.status);
    const seen = byPath.get(row.worktree_path);
    if (seen === undefined) {
      byPath.set(row.worktree_path, { row, live });
    } else if (live && !seen.live) {
      // Show the agent that is using it now.
      byPath.set(row.worktree_path, { row, live });
    }
  }
  return [...byPath.values()];
}

function pathExists(p: string): boolean {
  try {
    fs.lstatSync(p);
    return true;
  } catch {
    return false;
  }
}

function inspect(ctx: OrknexContext, row: WorktreeRow, live: boolean): Inspected {
  let ignoredKept = false;
  const item: Inspected = {
    agentId: row.id,
    name: row.name,
    status: row.status,
    branch: row.worktree_branch,
    path: row.worktree_path,
    exists: pathExists(row.worktree_path),
    allowed: false,
    clean: null,
    uniqueCommits: null,
  };
  if (!item.exists) {
    item.keepReason = 'missing';
    return item;
  }
  let canonical: string;
  try {
    canonical = assertAllowedDir(row.worktree_path, ctx.config);
  } catch {
    item.keepReason = live ? 'agent_running' : 'outside_allowed_dirs';
    return item;
  }
  // Only a worktree orknex itself created (`<repo>/.orknex-worktrees/<id>`, stored canonical) is touched.
  if (canonical !== row.worktree_path || path.basename(path.dirname(canonical)) !== '.orknex-worktrees') {
    item.keepReason = live ? 'agent_running' : 'not_agent_worktree';
    return item;
  }
  if (row.worktree_branch !== null) {
    try {
      validateBranchName(row.worktree_branch);
    } catch {
      item.keepReason = live ? 'agent_running' : 'not_agent_worktree';
      return item;
    }
  }
  try {
    const top = runGit(['-C', canonical, 'rev-parse', '--show-toplevel']).trim();
    if (top !== canonical) {
      item.keepReason = live ? 'agent_running' : 'not_agent_worktree';
      return item;
    }
    item.allowed = true;
    item.canonical = canonical;
    const safety = checkWorktreeSafety(ctx, canonical, row.worktree_branch);
    item.clean = safety.clean;
    item.uniqueCommits = safety.uniqueCommits;
    if (safety.ignoredKept > 0) {
      ignoredKept = true;
    }
  } catch (err) {
    item.keepReason = live ? 'agent_running' : 'git_error';
    item.detail = extractGitError(err);
    return item;
  }
  if (live) {
    item.keepReason = 'agent_running';
  } else if (item.clean !== true) {
    item.keepReason = 'dirty';
  } else if (ignoredKept) {
    item.keepReason = 'ignored_files';
  } else if (item.uniqueCommits !== 0) {
    item.keepReason = 'unique_commits';
  }
  return item;
}

function publicItem(item: Inspected): WorktreeListItem {
  const { canonical: _canonical, ...rest } = item;
  return rest;
}

/** Read-only: every agent worktree known to the database and what `clean` would do with it. */
export function listAgentWorktrees(ctx: OrknexContext): WorktreeListResult {
  const worktrees = worktreeGroups(ctx).map(({ row, live }) =>
    publicItem(inspect(ctx, row, live || isWorktreeInUse(ctx.db, row.worktree_path))),
  );
  return { worktrees, removable: worktrees.filter((w) => w.keepReason === undefined).length };
}

/**
 * Cheap count for the menu (no git): finished agents' worktrees that still exist and no live agent uses.
 * `clean` may still keep some of them (dirty, unique commits).
 */
export function countFinishedWorktrees(ctx: OrknexContext): number {
  return worktreeGroups(ctx).filter(({ live, row }) => !live && pathExists(row.worktree_path)).length;
}

function deleteMergedBranch(
  ctx: OrknexContext,
  canonical: string,
  branch: string | null,
): Pick<WorktreeRemovedItem, 'branchDeleted' | 'branchKept'> {
  if (branch === null) {
    return { branchDeleted: false, branchKept: 'missing' };
  }
  // `<repo>/.orknex-worktrees/<id>`: the repository's main checkout decides what "merged" means.
  let repoRoot: string;
  try {
    repoRoot = assertAllowedDir(path.dirname(path.dirname(canonical)), ctx.config);
  } catch {
    return { branchDeleted: false, branchKept: 'git_error' };
  }
  try {
    runGit(['-C', repoRoot, 'show-ref', '--verify', '--quiet', `refs/heads/${branch}`]);
  } catch {
    return { branchDeleted: false, branchKept: 'missing' };
  }
  try {
    // `-d`, never `-D`: git refuses a branch that is not fully merged.
    runGit(['-C', repoRoot, 'branch', '-d', '--', branch]);
    return { branchDeleted: true };
  } catch (err) {
    return /not fully merged/i.test(extractGitError(err))
      ? { branchDeleted: false, branchKept: 'not_merged' }
      : { branchDeleted: false, branchKept: 'git_error' };
  }
}

/**
 * Removes only worktrees of stopped/dead agents that exist, are inside the allowed dirs, are clean and
 * hold no commit missing from every other branch. Uses the normal `cleanupAgentWorktree` (never
 * `--force`); a branch is deleted only with `git branch -d`. Every removal is audited.
 */
export function cleanAgentWorktrees(
  ctx: OrknexContext,
  callerId: string,
  requestId: string,
  opts: { onlyPaths?: readonly string[] } = {},
): WorktreeCleanResult {
  const removed: WorktreeRemovedItem[] = [];
  const kept: WorktreeListItem[] = [];
  // `--path`: only the worktrees the operator confirmed (exact paths as `worktrees` lists them); each is
  // still re-checked below, and anything else is left alone even if it became removable meanwhile.
  const only = opts.onlyPaths !== undefined ? new Set(opts.onlyPaths) : undefined;
  for (const { row, live } of worktreeGroups(ctx)) {
    if (only !== undefined && !only.has(row.worktree_path)) {
      continue;
    }
    const item = inspect(ctx, row, live || isWorktreeInUse(ctx.db, row.worktree_path));
    if (item.keepReason !== undefined || item.canonical === undefined) {
      kept.push(publicItem(item));
      continue;
    }
    // An agent may have been resumed into this worktree since the list was read.
    if (isWorktreeInUse(ctx.db, row.worktree_path)) {
      kept.push({ ...publicItem(item), keepReason: 'agent_running' });
      continue;
    }
    const canonical = item.canonical;
    // Re-checked right before removal: work may have landed since the inspection above.
    let recheck: WorktreeKeepReason | undefined;
    let recheckDetail: string | undefined;
    try {
      const safety = checkWorktreeSafety(ctx, canonical, row.worktree_branch);
      recheck = !safety.clean
        ? 'dirty'
        : safety.ignoredKept > 0
          ? 'ignored_files'
          : safety.uniqueCommits !== 0
            ? 'unique_commits'
            : undefined;
    } catch (err) {
      recheck = 'git_error';
      recheckDetail = extractGitError(err);
    }
    if (recheck !== undefined) {
      kept.push({ ...publicItem(item), keepReason: recheck, ...(recheckDetail ? { detail: recheckDetail } : {}) });
      continue;
    }
    // Liveness again, after the git re-checks, atomically with a removal marker: a start or resume into
    // this tree is refused until the removal is over (removeWorktreeExclusively).
    if (isWorktreeInUse(ctx.db, row.worktree_path)) {
      kept.push({ ...publicItem(item), keepReason: 'agent_running' });
      continue;
    }
    const result = removeWorktreeExclusively(ctx, canonical);
    if (result === undefined) {
      kept.push({ ...publicItem(item), keepReason: 'agent_running' });
      continue;
    }
    if (!result.removed) {
      const keepReason: WorktreeKeepReason =
        result.reason === 'dirty_worktree' ? 'dirty' : result.reason === 'not_found' ? 'missing' : 'git_error';
      kept.push({ ...publicItem(item), keepReason, ...(result.detail ? { detail: result.detail } : {}) });
      writeAuditLog(ctx.db, {
        requestId,
        callerId,
        action: 'worktree_cleanup',
        targetId: row.id,
        outcome: 'error',
        meta: { path: row.worktree_path, branch: row.worktree_branch, reason: keepReason },
      });
      continue;
    }
    const branch = deleteMergedBranch(ctx, canonical, row.worktree_branch);
    removed.push({ ...publicItem(item), exists: false, ...branch });
    writeAuditLog(ctx.db, {
      requestId,
      callerId,
      action: 'worktree_cleanup',
      targetId: row.id,
      outcome: 'ok',
      meta: {
        path: row.worktree_path,
        branch: row.worktree_branch,
        branchDeleted: branch.branchDeleted,
        ...(branch.branchKept ? { branchKept: branch.branchKept } : {}),
      },
    });
  }
  return { removed, kept };
}
