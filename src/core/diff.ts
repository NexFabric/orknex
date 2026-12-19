/**
 * Read-only view of what an agent changed, for the panel's "Değişiklikler" tab. Git runs hardened (see
 * git-safe.ts), contents of sensitive files are never read into the answer, and everything is redacted.
 */
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type Database from 'better-sqlite3';
import { assertAllowedDir } from './config.js';
import { GIT_HARDENING_ARGS, safeGitEnvAsync } from './git-safe.js';
import { pickIn, getUiLanguage } from './i18n.js';
import { redactSecrets } from './redact.js';
import { sensitivePathReason } from './sensitive-paths.js';
import type { MenuLanguage, OrknexConfig } from './types.js';

export interface DiffTarget {
  agentId: string;
  cwd: string;
  worktreePath: string | null;
  baseSha: string | null;
}

export interface DiffFileItem {
  path: string;
  /** null for binary files. */
  additions: number | null;
  deletions: number | null;
  binary: boolean;
  /** A sensitive file: listed, but its content is not shown. */
  hidden: boolean;
}

/**
 * `since_start`: everything on the agent's own branch since it was created, committed or not.
 * `own_uncommitted`: an own worktree whose start commit was not recorded.
 * `shared_uncommitted`: a folder other agents may be using too.
 */
export type DiffScope = 'since_start' | 'own_uncommitted' | 'shared_uncommitted';

export interface AgentDiff {
  agentId: string;
  available: boolean;
  /** User-facing explanation when `available` is false. */
  reason: string | null;
  scope: DiffScope;
  files: DiffFileItem[];
  /** New files git does not track yet: names only. */
  untracked: string[];
  patch: string;
  truncated: boolean;
}

export const DIFF_MAX_PATCH_BYTES = 200 * 1024;
export const DIFF_MAX_PATCH_LINES = 3000;
const DIFF_MAX_FILES = 300;
const GIT_TIMEOUT_MS = 3000;
const GIT_MAX_BUFFER = 2 * 1024 * 1024;
const SHA_RE = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;
const DIFF_FLAGS: readonly string[] = [
  'diff',
  '--no-ext-diff',
  '--no-textconv',
  '--no-color',
  '--no-renames',
  '--ignore-submodules=all',
  '--relative',
];

export function findDiffTarget(db: Database.Database, agent: string): DiffTarget | null {
  const row = db
    .prepare(
      `SELECT id, cwd, worktree_path, worktree_base_sha
       FROM agents
       WHERE id = ? OR name = ?
       ORDER BY (id = ?) DESC, created_at DESC
       LIMIT 1`,
    )
    .get(agent, agent, agent) as
    | { id: string; cwd: string; worktree_path: string | null; worktree_base_sha: string | null }
    | undefined;
  return row
    ? { agentId: row.id, cwd: row.cwd, worktreePath: row.worktree_path, baseSha: row.worktree_base_sha }
    : null;
}

interface GitOutput {
  stdout: string;
  /** Output was cut at the buffer limit. */
  overflow: boolean;
}

function runReadGit(cwd: string, env: NodeJS.ProcessEnv, args: readonly string[]): Promise<GitOutput> {
  return new Promise((resolve, reject) => {
    execFile(
      'git',
      [...GIT_HARDENING_ARGS, '--literal-pathspecs', '-c', 'core.quotepath=false', '-C', cwd, ...args],
      { encoding: 'utf8', env, timeout: GIT_TIMEOUT_MS, maxBuffer: GIT_MAX_BUFFER },
      (err, stdout) => {
        if (!err) {
          resolve({ stdout, overflow: false });
        } else if ((err as { code?: unknown }).code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
          resolve({ stdout, overflow: true });
        } else {
          reject(err);
        }
      },
    );
  });
}

/**
 * `git diff` refreshes the index it reads, even with `--no-optional-locks`, so it gets a throwaway copy.
 * The copy keeps the original mtime: git relies on it to notice files changed just after the last write.
 */
async function useIndexCopy(cwd: string, env: NodeJS.ProcessEnv, tempDir: string): Promise<NodeJS.ProcessEnv> {
  const out = await runReadGit(cwd, env, ['rev-parse', '--git-path', 'index']);
  const index = path.resolve(cwd, out.stdout.replace(/\n$/, ''));
  const copy = path.join(tempDir, 'index');
  try {
    const stat = await fs.promises.stat(index);
    await fs.promises.copyFile(index, copy);
    await fs.promises.utimes(copy, stat.atime, stat.mtime);
  } catch (err) {
    if ((err as { code?: unknown }).code !== 'ENOENT') {
      throw err;
    }
  }
  return { ...env, GIT_INDEX_FILE: copy };
}

function parseNumstat(raw: string): DiffFileItem[] {
  const files: DiffFileItem[] = [];
  // `-z` output ends every record with NUL; anything after the last NUL is a cut record.
  for (const record of raw.split('\0').slice(0, -1)) {
    const match = /^(\d+|-)\t(\d+|-)\t([\s\S]+)$/.exec(record);
    if (!match) {
      continue;
    }
    const [, added = '-', deleted = '-', filePath = ''] = match;
    const binary = added === '-';
    files.push({
      path: filePath,
      additions: binary ? null : Number(added),
      deletions: binary ? null : Number(deleted),
      binary,
      hidden: sensitivePathReason(filePath) !== null,
    });
  }
  return files;
}

function capPatch(raw: string, overflow: boolean): { patch: string; truncated: boolean } {
  // A line cut in half could hide a secret from the redaction patterns, so it is dropped.
  const whole = overflow ? raw.slice(0, raw.lastIndexOf('\n') + 1) : raw;
  let text = redactSecrets(whole).text;
  let truncated = overflow;
  // A key block whose END line was cut off does not match the redaction pattern.
  const openKey = text.search(/-----BEGIN [A-Z ]*PRIVATE KEY-----/);
  if (openKey >= 0) {
    text = `${text.slice(0, openKey)}[REDACTED:private_key]\n`;
    truncated = true;
  }
  const lines = text.split('\n');
  const kept: string[] = [];
  let bytes = 0;
  for (const line of lines) {
    bytes += Buffer.byteLength(line, 'utf8') + 1;
    if (kept.length >= DIFF_MAX_PATCH_LINES || bytes > DIFF_MAX_PATCH_BYTES) {
      truncated = true;
      break;
    }
    kept.push(line);
  }
  return { patch: kept.join('\n'), truncated };
}

export async function computeAgentDiff(target: DiffTarget, config: OrknexConfig, language: MenuLanguage = getUiLanguage()): Promise<AgentDiff> {
  const baseSha = target.worktreePath && target.baseSha && SHA_RE.test(target.baseSha) ? target.baseSha : null;
  const scope: DiffScope = !target.worktreePath
    ? 'shared_uncommitted'
    : baseSha
      ? 'since_start'
      : 'own_uncommitted';
  const result: AgentDiff = {
    agentId: target.agentId,
    available: false,
    reason: null,
    scope,
    files: [],
    untracked: [],
    patch: '',
    truncated: false,
  };

  let cwd: string;
  try {
    cwd = assertAllowedDir(target.cwd, config);
  } catch {
    return {
      ...result,
      reason: pickIn(
        language,
        'Bu ajanın klasörü artık yok ya da izin verilen klasörlerin dışında.',
        'This agent folder no longer exists or is outside the allowed folders.',
      ),
    };
  }

  let env: NodeJS.ProcessEnv;
  try {
    env = await safeGitEnvAsync(['-C', cwd], GIT_TIMEOUT_MS);
    await runReadGit(cwd, env, ['rev-parse', '--verify', '--quiet', 'HEAD']);
  } catch {
    return { ...result, reason: pickIn(language, 'Bu klasörde karşılaştırılacak bir git kaydı yok.', 'There is no git history to compare in this folder.') };
  }

  let tempDir: string | undefined;
  try {
    tempDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'orknex-diff-index-'));
    env = await useIndexCopy(cwd, env, tempDir);
    const base = baseSha ?? 'HEAD';
    const numstat = await runReadGit(cwd, env, [...DIFF_FLAGS, '--numstat', '-z', base, '--']);
    const allFiles = parseNumstat(numstat.stdout);
    const files = allFiles.slice(0, DIFF_MAX_FILES);

    const others = await runReadGit(cwd, env, ['ls-files', '--others', '--exclude-standard', '-z']);
    const allUntracked = others.stdout
      .split('\0')
      .slice(0, -1)
      .filter((p) => !p.startsWith('.orknex-worktrees/'));

    // Only the files that may be shown are named, so hidden content never enters this process.
    // A pathspec also matches everything below it, so a file that became a folder holding a hidden
    // file must not be named either.
    const hidden = allFiles.filter((f) => f.hidden).map((f) => f.path);
    const shown = files
      .filter((f) => !f.hidden && !hidden.some((h) => h.startsWith(`${f.path}/`)))
      .map((f) => f.path);
    const raw =
      shown.length > 0
        ? await runReadGit(cwd, env, [...DIFF_FLAGS, base, '--', ...shown])
        : { stdout: '', overflow: false };
    const { patch, truncated } = capPatch(raw.stdout, raw.overflow);

    return {
      ...result,
      available: true,
      files: files.map((f) => ({ ...f, path: redactSecrets(f.path).text })),
      untracked: allUntracked.slice(0, DIFF_MAX_FILES).map((p) => redactSecrets(p).text),
      patch,
      truncated:
        truncated ||
        numstat.overflow ||
        others.overflow ||
        allFiles.length > DIFF_MAX_FILES ||
        allUntracked.length > DIFF_MAX_FILES,
    };
  } catch {
    return { ...result, reason: pickIn(language, 'Değişiklikler okunamadı. Birazdan yeniden denenecek.', 'Could not read the changes. Will retry shortly.') };
  } finally {
    if (tempDir) {
      await fs.promises.rm(tempDir, { recursive: true, force: true });
    }
  }
}
