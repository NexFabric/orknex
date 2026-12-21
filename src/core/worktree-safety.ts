/**
 * What would be lost if an agent worktree were removed. Shared by `orknex worktrees clean` and the
 * stop/dead cleanup, so both keep the same trees (ignored work files, commits only the worktree holds).
 * Its own module so `agents.ts` can use it without importing `worktree-cleanup.ts` (which imports agents).
 */
import fs from 'node:fs';
import path from 'node:path';
import type { OrknexContext } from './service.js';
import { findWorktreeSetup } from './worktree-setup.js';
import { runGit } from './worktree.js';

/** HEAD reflog entries of a worktree treated as its own commits (the reflog dies with the worktree). */
const REFLOG_LIMIT = 500;

function branchExists(canonical: string, branch: string): boolean {
  try {
    runGit(['-C', canonical, 'show-ref', '--verify', '--quiet', `refs/heads/${branch}`]);
    return true;
  } catch {
    return false;
  }
}

export interface SafetyCheck {
  /** `git status --porcelain` is empty (tracked changes and untracked files). */
  clean: boolean;
  /** Ignored paths that would be deleted with the worktree and are not disposable. */
  ignoredKept: number;
  uniqueCommits: number;
}

/** True when the ignored path is a byte-identical copy that `worktreeSetup.copy` put there. */
function isUnchangedSetupCopy(rel: string, copyList: ReadonlySet<string>, repoRoot: string, canonical: string): boolean {
  if (!copyList.has(rel)) {
    return false;
  }
  try {
    const a = fs.lstatSync(path.join(canonical, rel));
    const b = fs.lstatSync(path.join(repoRoot, rel));
    if (!a.isFile() || !b.isFile() || a.size !== b.size) {
      return false;
    }
    return fs.readFileSync(path.join(canonical, rel)).equals(fs.readFileSync(path.join(repoRoot, rel)));
  } catch {
    return false;
  }
}

/**
 * Everything that would be lost with the worktree. `git worktree remove` (without --force) refuses only
 * tracked changes and untracked files; ignored files are deleted silently, so they are counted here.
 * Disposable: anything under a `node_modules` segment, and files the operator's `worktreeSetup.copy`
 * put there that still equal the main checkout. Unique commits count only local branches (a cached
 * remote-tracking ref can outlive the remote branch) and include the HEAD reflog (detached commits).
 * Throws on any git failure.
 */
export function checkWorktreeSafety(ctx: OrknexContext, canonical: string, branch: string | null): SafetyCheck {
  const clean = runGit(['-C', canonical, 'status', '--porcelain', '--ignore-submodules=all']).trim().length === 0;

  // `<repo>/.orknex-worktrees/<id>`: the main checkout is the copy source.
  const repoRoot = path.dirname(path.dirname(canonical));
  const copyList = new Set(findWorktreeSetup(ctx.config, repoRoot)?.copy ?? []);
  let ignoredKept = 0;
  for (const entry of runGit(['-C', canonical, 'status', '--porcelain', '--ignore-submodules=all', '--ignored=matching', '-z']).split('\0')) {
    if (!entry.startsWith('!! ')) {
      continue;
    }
    const rel = entry.slice(3);
    const isDir = rel.endsWith('/');
    const bare = isDir ? rel.slice(0, -1) : rel;
    if (bare.split('/').includes('node_modules')) {
      continue;
    }
    if (!isDir && isUnchangedSetupCopy(bare, copyList, repoRoot, canonical)) {
      continue;
    }
    ignoredKept += 1;
  }

  const tips = new Set<string>(['HEAD']);
  if (branch !== null && branchExists(canonical, branch)) {
    tips.add(`refs/heads/${branch}`);
  }
  for (const sha of runGit(['-C', canonical, 'log', '-g', `-n${REFLOG_LIMIT}`, '--format=%H', 'HEAD']).split('\n')) {
    if (/^[0-9a-f]{40,64}$/.test(sha)) {
      tips.add(sha);
    }
  }
  // The branch's own ref must not count as "another branch"; every other local branch does.
  // `--exclude` before `--branches` takes the name without `refs/heads/` (validated: no glob characters).
  const exclude = branch !== null ? [`--exclude=${branch}`] : [];
  const count = Number(runGit(['-C', canonical, 'rev-list', '--count', ...tips, '--not', ...exclude, '--branches']).trim());
  if (!Number.isInteger(count)) {
    throw new Error('unexpected rev-list output');
  }
  return { clean, ignoredKept, uniqueCommits: count };
}
