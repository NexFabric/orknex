import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { GIT_HARDENING_ARGS, safeGitEnv } from './git-safe.js';

const GIT_TIMEOUT_MS = 5000;

function runGit(cwd: string, args: string[]): string {
  return execFileSync('git', [...GIT_HARDENING_ARGS, '-C', cwd, ...args], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
    env: safeGitEnv(['-C', cwd]),
    timeout: GIT_TIMEOUT_MS,
  }).trim();
}

function real(p: string): string {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
}

/**
 * The project an agent belongs to: the main repository root for a worktree (git common dir's parent),
 * the repository top level for a plain repo, otherwise the folder itself. Runs git, so it is called ONCE
 * when an agent starts and the result is stored in `agents.project_root`; never per list or panel request.
 */
export function deriveProjectRoot(cwd: string): string {
  const dir = real(cwd);
  try {
    const common = real(path.resolve(dir, runGit(dir, ['rev-parse', '--git-common-dir'])));
    if (path.basename(common) === '.git') {
      return path.dirname(common);
    }
  } catch {
    // not a git folder (or git missing): fall through
  }
  try {
    const top = runGit(dir, ['rev-parse', '--show-toplevel']);
    if (top.length > 0) {
      return real(top);
    }
  } catch {
    // not a git folder
  }
  return dir;
}

/** Heading text for a project key: the last path segment. */
export function projectLabelOf(projectRoot: string): string {
  const trimmed = projectRoot.replace(/[\\/]+$/, '');
  return path.basename(trimmed) || trimmed || projectRoot;
}

const WORKTREE_DIR = '.orknex-worktrees';

/**
 * Display-time project of a stored row: the stored key; else, for a row from before `project_root`
 * whose cwd is an orknex worktree (`<repo>/.orknex-worktrees/<id>[/…]`), that repo by path; else the
 * cwd. No git call.
 */
export function projectRootOrCwd(row: { project_root?: string | null; cwd: string }): string {
  if (row.project_root && row.project_root.length > 0) {
    return row.project_root;
  }
  const parts = row.cwd.split(path.sep);
  const at = parts.lastIndexOf(WORKTREE_DIR);
  if (at > 0 && at < parts.length - 1 && (parts[at + 1] ?? '').length > 0) {
    const repo = parts.slice(0, at).join(path.sep);
    if (repo.length > 0) {
      return repo;
    }
  }
  return row.cwd;
}

/**
 * Headings for project roots: the folder name, or `parent/name` when two different roots share a
 * folder name (two `api` repos stay apart and can be told apart). Keys are the roots themselves.
 */
export function projectLabels(roots: Iterable<string>): Map<string, string> {
  const unique = [...new Set(roots)];
  const byLabel = new Map<string, number>();
  for (const root of unique) {
    const label = projectLabelOf(root);
    byLabel.set(label, (byLabel.get(label) ?? 0) + 1);
  }
  const out = new Map<string, string>();
  for (const root of unique) {
    const label = projectLabelOf(root);
    if ((byLabel.get(label) ?? 0) > 1) {
      const parent = projectLabelOf(path.dirname(root.replace(/[\\/]+$/, '')));
      out.set(root, parent && parent !== label ? `${parent}/${label}` : root);
    } else {
      out.set(root, label);
    }
  }
  return out;
}

export interface ProjectGroup<T> {
  project: string;
  items: T[];
}

/** Groups in first-seen order; items keep their order. `projectOf` must not touch git. */
export function groupByProject<T>(items: readonly T[], projectOf: (item: T) => string): ProjectGroup<T>[] {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const key = projectOf(item);
    const list = groups.get(key);
    if (list) {
      list.push(item);
    } else {
      groups.set(key, [item]);
    }
  }
  return [...groups].map(([project, list]) => ({ project, items: list }));
}
