import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { assertAllowedDir } from './config.js';
import { OrknexError } from './errors.js';
import { GIT_HARDENING_ARGS, safeGitEnv } from './git-safe.js';
import { pick } from './i18n.js';
import type { OrknexConfig } from './types.js';

export interface WorktreeResult {
  worktreePath: string;
  branchName: string;
  repoRoot: string;
  /** Commit the new branch started from; the panel diffs against it. */
  baseSha?: string;
}

export interface WorktreeCleanupResult {
  removed: boolean;
  /**
   * `in_use`: another live agent owns or works inside the path, so it was left in place.
   * `ignored_files` / `unique_commits`: the stop/dead cleanup kept it because removal would lose
   * ignored work files or commits only this worktree holds (same check as `orknex worktrees clean`).
   */
  reason?: 'not_found' | 'dirty_worktree' | 'error' | 'in_use' | 'ignored_files' | 'unique_commits';
  detail?: string;
}

export interface WorktreeManager {
  createAgentWorktree(opts: {
    repoDir: string;
    agentId: string;
    branchName?: string;
    config: OrknexConfig;
  }): WorktreeResult;
  cleanupAgentWorktree(worktreePath: string | null | undefined): WorktreeCleanupResult;
  /** Brings back a removed agent worktree at the same path on its existing branch (`orknex resume`). */
  reattachAgentWorktree(opts: {
    worktreePath: string;
    branchName: string;
    config: OrknexConfig;
  }): { created: boolean };
  rollbackAgentWorktree(opts: {
    repoRoot: string;
    worktreePath: string;
    branchName: string;
  }): void;
}

const BRANCH_NAME_RE = /^[A-Za-z0-9._/-]{1,64}$/;
const AGENT_ID_SEGMENT_RE = /^[A-Za-z0-9._-]{1,64}$/;

function validateAgentIdSegment(agentId: string): void {
  if (
    !AGENT_ID_SEGMENT_RE.test(agentId) ||
    agentId === '.' ||
    agentId === '..' ||
    agentId.includes('..') ||
    agentId.startsWith('-')
  ) {
    throw new OrknexError('VALIDATION_ERROR', `Invalid agentId for worktree path: "${agentId}"`);
  }
}

export function validateBranchName(branchName: string): void {
  if (
    !BRANCH_NAME_RE.test(branchName) ||
    branchName === '@' ||
    branchName.includes('@{') ||
    branchName.startsWith('-') ||
    branchName.includes('..') ||
    branchName.includes('//') ||
    branchName.endsWith('.lock') ||
    branchName.endsWith('.') ||
    branchName.endsWith('/') ||
    branchName.startsWith('/') ||
    branchName.split('/').some((seg) => seg.length === 0 || seg.startsWith('.') || seg.endsWith('.lock'))
  ) {
    throw new OrknexError('VALIDATION_ERROR', `Invalid git branch name: "${branchName}"`);
  }
}

function isEnoent(err: unknown): boolean {
  return Boolean(err && typeof err === 'object' && (err as { code?: unknown }).code === 'ENOENT');
}

export function extractGitError(err: unknown): string {
  if (err && typeof err === 'object') {
    const record = err as { stderr?: unknown; message?: unknown };
    if (typeof record.stderr === 'string' && record.stderr.trim().length > 0) {
      return record.stderr.trim();
    }
    if (Buffer.isBuffer(record.stderr) && record.stderr.length > 0) {
      return record.stderr.toString('utf8').trim();
    }
    if (typeof record.message === 'string' && record.message.trim().length > 0) {
      return record.message.trim();
    }
  }
  return 'Unknown git error';
}

/** Every call starts with the repository location (`-C <dir>` or `--git-dir <dir>`). */
export function runGit(args: string[]): string {
  return execFileSync('git', [...GIT_HARDENING_ARGS, ...args], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    env: safeGitEnv(args.slice(0, 2)),
  });
}

export class RealWorktreeManager implements WorktreeManager {
  createAgentWorktree(opts: {
    repoDir: string;
    agentId: string;
    branchName?: string;
    config: OrknexConfig;
  }): WorktreeResult {
    validateAgentIdSegment(opts.agentId);

    if (opts.branchName !== undefined) {
      validateBranchName(opts.branchName);
    }
    const branchName = opts.branchName ?? `orknex/${opts.agentId}`;
    validateBranchName(branchName);

    const canonicalRepoDir = assertAllowedDir(opts.repoDir, opts.config);

    let rawRepoRoot: string;
    try {
      rawRepoRoot = runGit(['-C', canonicalRepoDir, 'rev-parse', '--show-toplevel']).trim();
    } catch {
      throw new OrknexError('VALIDATION_ERROR', 'Directory is not inside a git repository');
    }

    if (rawRepoRoot.length === 0) {
      throw new OrknexError('VALIDATION_ERROR', 'Directory is not inside a git repository');
    }

    const canonicalRepoRoot = assertAllowedDir(rawRepoRoot, opts.config);

    let baseSha: string;
    try {
      baseSha = runGit(['-C', canonicalRepoRoot, 'rev-parse', '--verify', 'HEAD']).trim();
    } catch {
      throw new OrknexError('VALIDATION_ERROR', 'Git repository has no commits yet');
    }

    const worktreeBase = path.join(canonicalRepoRoot, '.orknex-worktrees');
    try {
      const baseStat = fs.lstatSync(worktreeBase);
      if (baseStat.isSymbolicLink() || !baseStat.isDirectory()) {
        throw new OrknexError(
          'DIR_NOT_ALLOWED',
          'Worktree base path cannot be a symlink or non-directory',
        );
      }
    } catch (err) {
      if (!isEnoent(err)) {
        if (err instanceof OrknexError) {
          throw err;
        }
        throw new OrknexError(
          'DIR_NOT_ALLOWED',
          `Cannot inspect worktree base directory: ${extractGitError(err)}`,
        );
      }
    }

    fs.mkdirSync(worktreeBase, { recursive: true, mode: 0o755 });
    const canonicalWorktreeBase = assertAllowedDir(worktreeBase, opts.config);

    const targetWorktreePath = path.join(canonicalWorktreeBase, opts.agentId);
    let targetExists = false;
    try {
      fs.lstatSync(targetWorktreePath);
      targetExists = true;
    } catch (err) {
      if (!isEnoent(err)) {
        throw new OrknexError(
          'VALIDATION_ERROR',
          `Cannot inspect target worktree path: ${extractGitError(err)}`,
        );
      }
    }
    if (targetExists) {
      throw new OrknexError('NAME_CONFLICT', `Worktree path already exists: "${targetWorktreePath}"`);
    }

    try {
      runGit([
        '-C',
        canonicalRepoRoot,
        'worktree',
        'add',
        '-b',
        branchName,
        '--',
        targetWorktreePath,
        baseSha,
      ]);
    } catch (err) {
      throw new OrknexError(
        'VALIDATION_ERROR',
        `Failed to create git worktree: ${extractGitError(err)}`,
      );
    }

    let worktreePath: string;
    try {
      worktreePath = assertAllowedDir(targetWorktreePath, opts.config);
    } catch (err) {
      try {
        // Let Git check the registered worktree from the verified repository root.
        runGit(['-C', canonicalRepoRoot, 'worktree', 'remove', targetWorktreePath]);
        runGit(['-C', canonicalRepoRoot, 'branch', '-D', branchName]);
      } catch {
        // Preserve the worktree and its branch if Git refuses to remove it.
      }
      throw err;
    }

    return {
      worktreePath,
      branchName,
      repoRoot: canonicalRepoRoot,
      baseSha,
    };
  }

  reattachAgentWorktree(opts: {
    worktreePath: string;
    branchName: string;
    config: OrknexConfig;
  }): { created: boolean } {
    validateBranchName(opts.branchName);
    const base = path.dirname(opts.worktreePath);
    validateAgentIdSegment(path.basename(opts.worktreePath));
    if (!path.isAbsolute(opts.worktreePath) || path.basename(base) !== '.orknex-worktrees') {
      throw new OrknexError('DIR_NOT_ALLOWED', 'Not an orknex worktree path');
    }

    let existing: fs.Stats | undefined;
    try {
      existing = fs.lstatSync(opts.worktreePath);
    } catch (err) {
      if (!isEnoent(err)) {
        throw new OrknexError('VALIDATION_ERROR', `Cannot inspect worktree path: ${extractGitError(err)}`);
      }
    }
    if (existing) {
      // A worktree with uncommitted work was preserved when the agent ended: use it as it is.
      const canonical = assertAllowedDir(opts.worktreePath, opts.config);
      let top = '';
      try {
        top = runGit(['-C', canonical, 'rev-parse', '--show-toplevel']).trim();
      } catch {
        // Reported below.
      }
      if (existing.isSymbolicLink() || canonical !== opts.worktreePath || top !== canonical) {
        throw new OrknexError('VALIDATION_ERROR', `Path exists but is not the agent's worktree: "${opts.worktreePath}"`);
      }
      return { created: false };
    }

    const repoRoot = assertAllowedDir(path.dirname(base), opts.config);
    fs.mkdirSync(base, { recursive: true, mode: 0o755 });
    if (fs.lstatSync(base).isSymbolicLink() || assertAllowedDir(base, opts.config) !== base) {
      throw new OrknexError('DIR_NOT_ALLOWED', 'Worktree base path cannot be a symlink');
    }
    try {
      runGit(['-C', repoRoot, 'show-ref', '--verify', '--quiet', `refs/heads/${opts.branchName}`]);
    } catch {
      throw new OrknexError('VALIDATION_ERROR', pick(`Dal artık yok: "${opts.branchName}"`, `The branch no longer exists: "${opts.branchName}"`));
    }
    try {
      // No `-b`: check out the existing branch, never create or reset one.
      runGit(['-C', repoRoot, 'worktree', 'add', '--', opts.worktreePath, opts.branchName]);
    } catch (err) {
      throw new OrknexError('VALIDATION_ERROR', `Failed to reattach git worktree: ${extractGitError(err)}`);
    }
    assertAllowedDir(opts.worktreePath, opts.config);
    return { created: true };
  }

  rollbackAgentWorktree(opts: {
    repoRoot: string;
    worktreePath: string;
    branchName: string;
  }): void {
    const cleanup = this.cleanupAgentWorktree(opts.worktreePath);
    if (cleanup.removed || cleanup.reason === 'not_found') {
      try {
        runGit(['-C', opts.repoRoot, 'branch', '-D', opts.branchName]);
      } catch {
        // Best-effort rollback of newly created branch on failed start.
      }
    }
  }

  cleanupAgentWorktree(worktreePath: string | null | undefined): WorktreeCleanupResult {
    if (!worktreePath || !fs.existsSync(worktreePath)) {
      return { removed: false, reason: 'not_found' };
    }

    let canonicalWorktreePath: string;
    try {
      canonicalWorktreePath = fs.realpathSync(worktreePath);
    } catch (err) {
      return {
        removed: false,
        reason: 'error',
        detail: extractGitError(err),
      };
    }

    let statusOutput: string;
    try {
      statusOutput = runGit(['-C', canonicalWorktreePath, 'status', '--porcelain', '--ignore-submodules=all']);
    } catch (err) {
      return {
        removed: false,
        reason: 'error',
        detail: extractGitError(err),
      };
    }

    if (statusOutput.trim().length > 0) {
      return { removed: false, reason: 'dirty_worktree' };
    }

    try {
      const rawCommonDir = runGit([
        '-C',
        canonicalWorktreePath,
        'rev-parse',
        '--git-common-dir',
      ]).trim();
      const resolvedCommonDir = path.resolve(canonicalWorktreePath, rawCommonDir);

      runGit(['--git-dir', resolvedCommonDir, 'worktree', 'remove', canonicalWorktreePath]);
      return { removed: true };
    } catch (err) {
      return {
        removed: false,
        reason: 'error',
        detail: extractGitError(err),
      };
    }
  }
}
