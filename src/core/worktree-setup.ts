import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { z } from 'zod';
import {
  assertAllowedDir,
  DEFAULT_WORKTREE_SETUP_PORT_RANGE,
  DEFAULT_WORKTREE_SETUP_TIMEOUT_SEC,
  worktreeSetupCopyPathProblem,
} from './config.js';
import { OrknexError } from './errors.js';
import { pick } from './i18n.js';
import type { Logger } from './logger.js';
import { redactSecrets } from './redact.js';
import { tmuxSpawnEnv } from './tmux.js';
import type { ErrorCode, OrknexConfig, WorktreeSetupEntry } from './types.js';

/** Tail of each run step's stdout/stderr kept in the JSONL log (after redaction). */
export const WORKTREE_SETUP_LOG_TAIL_CHARS = 4000;
/** Bytes read from the end of each step's output file before redaction (output files can be huge). */
const RUN_TAIL_READ_BYTES = 64 * 1024;
/** Extra time the wrapper gets after its own deadline before spawnSync kills it. */
const RUN_WRAPPER_GRACE_MS = 5_000;
const PORT_PROBE_TIMEOUT_MS = 15_000;

export type WorktreeSetupStage = 'port' | 'copy' | 'run';

export interface WorktreeSetupResult {
  copied: number;
  /** Configured relative paths whose source does not exist in the main checkout. */
  skipped: string[];
  steps: number;
  port: number | null;
  /** Extra environment for the agent's launch (only ORKNEX_PORT today). */
  env: Record<string, string>;
}

/** A setup failure: the worktree is kept for the operator to inspect. */
export class WorktreeSetupError extends OrknexError {
  constructor(
    code: ErrorCode,
    message: string,
    readonly stage: WorktreeSetupStage,
    readonly progress: { copied: number; steps: number; port: number | null },
  ) {
    super(code, message);
    this.name = 'WorktreeSetupError';
  }
}

/**
 * The operator's setup for this repo root, or null. Keys are canonicalized with realpath and must pass
 * assertAllowedDir; a key that does not (missing dir, outside the allowlist) never matches.
 */
export function findWorktreeSetup(config: OrknexConfig, repoRoot: string): WorktreeSetupEntry | null {
  const entries = config.worktreeSetup;
  if (entries === undefined) {
    return null;
  }
  for (const [key, entry] of Object.entries(entries)) {
    let canonical: string;
    try {
      canonical = assertAllowedDir(key, config);
    } catch {
      continue;
    }
    if (canonical === repoRoot) {
      return entry;
    }
  }
  return null;
}

function isInside(target: string, root: string): boolean {
  return target === root || target.startsWith(`${root}${path.sep}`);
}

function errnoCode(err: unknown): string | undefined {
  if (err && typeof err === 'object') {
    const code = (err as { code?: unknown }).code;
    return typeof code === 'string' ? code : undefined;
  }
  return undefined;
}

function copyRefused(rel: string, tr: string, en: string): OrknexError {
  return new OrknexError('VALIDATION_ERROR', pick(`Kopyalama reddedildi (${rel}): ${tr}`, `Copy refused (${rel}): ${en}`));
}

/**
 * Copies one regular file from the main checkout into the same relative place in the worktree. Never
 * follows a symlink (source, destination, or any directory on the destination side), and never logs contents.
 */
function copyOne(rel: string, srcRoot: string, dstRoot: string): 'copied' | 'skipped' {
  const problem = worktreeSetupCopyPathProblem(rel);
  if (problem !== null) {
    throw copyRefused(rel, 'geçersiz yol', problem);
  }

  const src = path.resolve(srcRoot, rel);
  const dest = path.resolve(dstRoot, rel);
  if (!isInside(src, srcRoot) || src === srcRoot || !isInside(dest, dstRoot) || dest === dstRoot) {
    throw copyRefused(rel, 'yol ağacın dışına çıkıyor', 'path leaves its tree');
  }

  let srcStat: fs.Stats;
  try {
    srcStat = fs.lstatSync(src);
  } catch (err) {
    const code = errnoCode(err);
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      return 'skipped';
    }
    throw copyRefused(rel, 'kaynak okunamadı', 'cannot read the source');
  }
  if (srcStat.isSymbolicLink()) {
    throw copyRefused(rel, 'kaynak bir sembolik bağ', 'the source is a symlink');
  }
  if (!srcStat.isFile()) {
    throw copyRefused(rel, 'kaynak normal bir dosya değil', 'the source is not a regular file');
  }
  // A symlinked directory on the source side could point anywhere on the machine.
  let realSrc: string;
  try {
    realSrc = fs.realpathSync(src);
  } catch {
    throw copyRefused(rel, 'kaynak çözümlenemedi', 'cannot resolve the source');
  }
  if (!isInside(realSrc, srcRoot)) {
    throw copyRefused(rel, 'kaynak ana dizinin dışına çıkıyor', 'the source resolves outside the repo');
  }

  // Walk the destination's parent chain from the worktree root: no symlinks, create what is missing.
  const parentParts = path.relative(dstRoot, path.dirname(dest)).split(path.sep).filter((p) => p.length > 0);
  let current = dstRoot;
  for (const part of parentParts) {
    current = path.join(current, part);
    let st: fs.Stats | undefined;
    try {
      st = fs.lstatSync(current);
    } catch (err) {
      if (errnoCode(err) !== 'ENOENT') {
        throw copyRefused(rel, 'hedef klasör okunamadı', 'cannot inspect the destination folder');
      }
    }
    if (st === undefined) {
      fs.mkdirSync(current, { mode: 0o755 });
      continue;
    }
    if (st.isSymbolicLink()) {
      throw copyRefused(rel, 'hedef yolda sembolik bağ var', 'the destination path contains a symlink');
    }
    if (!st.isDirectory()) {
      throw copyRefused(rel, 'hedef yolda klasör olmayan bir öğe var', 'the destination path contains a non-directory');
    }
  }
  if (!isInside(fs.realpathSync(path.dirname(dest)), dstRoot)) {
    throw copyRefused(rel, 'hedef çalışma alanının dışına çıkıyor', 'the destination resolves outside the worktree');
  }
  try {
    const destStat = fs.lstatSync(dest);
    if (destStat.isSymbolicLink()) {
      throw copyRefused(rel, 'hedef bir sembolik bağ', 'the destination is a symlink');
    }
    if (!destStat.isFile()) {
      throw copyRefused(rel, 'hedef normal bir dosya değil', 'the destination is not a regular file');
    }
  } catch (err) {
    if (err instanceof OrknexError) {
      throw err;
    }
    if (errnoCode(err) !== 'ENOENT') {
      throw copyRefused(rel, 'hedef okunamadı', 'cannot inspect the destination');
    }
  }

  // O_NOFOLLOW only covers the last component and O_NONBLOCK keeps a FIFO swapped in from blocking the
  // open, so after opening: the fd must be the very file lstat saw, and the path must still resolve
  // inside the repo (a parent directory swapped for a symlink would fail here).
  const mode = srcStat.mode & 0o7777;
  let data: Buffer;
  let fdIn: number;
  try {
    fdIn = fs.openSync(src, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  } catch {
    throw copyRefused(rel, 'kaynak açılamadı', 'cannot open the source');
  }
  try {
    const opened = fs.fstatSync(fdIn);
    if (!opened.isFile()) {
      throw copyRefused(rel, 'kaynak normal bir dosya değil', 'the source is not a regular file');
    }
    if (opened.dev !== srcStat.dev || opened.ino !== srcStat.ino) {
      throw copyRefused(rel, 'kaynak kontrol sırasında değişti', 'the source changed during the checks');
    }
    let realAfter: string;
    try {
      realAfter = fs.realpathSync(src);
    } catch {
      throw copyRefused(rel, 'kaynak çözümlenemedi', 'cannot resolve the source');
    }
    if (realAfter !== realSrc || !isInside(realAfter, srcRoot)) {
      throw copyRefused(rel, 'kaynak ana dizinin dışına çıkıyor', 'the source resolves outside the repo');
    }
    data = fs.readFileSync(fdIn);
  } finally {
    fs.closeSync(fdIn);
  }
  const fdOut = fs.openSync(
    dest,
    fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_TRUNC | fs.constants.O_NOFOLLOW,
    mode,
  );
  try {
    fs.writeFileSync(fdOut, data);
    fs.fchmodSync(fdOut, mode);
  } finally {
    fs.closeSync(fdOut);
  }
  return 'copied';
}

// Ports handed out by this process, held for a while. The lasting record is `agents.worktree_port`
// (the caller passes live agents' ports as `reserved`); this map only covers the gap between the
// probe and the agent row being written, for starts from the same process.
// Known limit (accepted): two processes (two CLIs, or a CLI and the MCP server) that
// start worktree agents at the same instant can both pick the same free port, because neither has
// written its agent row yet and the probe closes its socket before returning. There is no
// cross-process port reservation; the second app to bind simply fails to listen.
const PORT_HOLD_MS = 10 * 60 * 1000;
const allocatedPorts = new Map<number, number>();

function heldPorts(now: number): number[] {
  for (const [port, at] of allocatedPorts) {
    if (now - at > PORT_HOLD_MS) {
      allocatedPorts.delete(port);
    }
  }
  return [...allocatedPorts.keys()];
}

// Runs in a child `node -e` because startAgent is synchronous and a bind test is not. A port is free only
// when 127.0.0.1, ::1 and both wildcard addresses can be bound exclusively (a server on [::1] is what
// "localhost" reaches first). Without IPv6 on the machine the two IPv6 binds fail with
// EAFNOSUPPORT/EADDRNOTAVAIL, which counts as free.
const PORT_PROBE_SCRIPT = `
const net = require('node:net');
const [from, to, start, ...skipList] = process.argv.slice(1).map(Number);
const skip = new Set(skipList);
const total = to - from + 1;
const NO_IPV6 = new Set(['EAFNOSUPPORT', 'EADDRNOTAVAIL']);
const tryBind = (port, host) => new Promise((resolve) => {
  const server = net.createServer();
  server.once('error', (err) => resolve(host.includes(':') && NO_IPV6.has(err && err.code)));
  server.listen({ port, host, exclusive: true }, () => server.close(() => resolve(true)));
});
(async () => {
  for (let i = 0; i < total; i += 1) {
    const port = from + ((start - from + i) % total);
    if (skip.has(port)) continue;
    if (
      (await tryBind(port, '127.0.0.1')) &&
      (await tryBind(port, '0.0.0.0')) &&
      (await tryBind(port, '::1')) &&
      (await tryBind(port, '::'))
    ) {
      process.stdout.write(String(port));
      return;
    }
  }
  process.exitCode = 3;
})();
`;

/** `reserved`: ports live agents already hold (`agents.worktree_port`); never handed out. */
export function allocateWorktreePort(range: readonly [number, number], reserved: readonly number[] = []): number {
  const [from, to] = range;
  const start = from + Math.floor(Math.random() * (to - from + 1));
  const skip = new Set([...heldPorts(Date.now()), ...reserved.filter((p) => p >= from && p <= to)]);
  const result = spawnSync(
    process.execPath,
    ['-e', PORT_PROBE_SCRIPT, '--', String(from), String(to), String(start), ...[...skip].map(String)],
    {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: PORT_PROBE_TIMEOUT_MS,
      env: { PATH: process.env.PATH ?? '' },
    },
  );
  const port = Number(result.stdout);
  if (result.status !== 0 || !Number.isInteger(port) || port < from || port > to) {
    throw new OrknexError(
      'LIMIT_EXCEEDED',
      pick(`${from}-${to} aralığında boş port bulunamadı`, `No free port in the range ${from}-${to}`),
    );
  }
  allocatedPorts.set(port, Date.now());
  return port;
}

function logTail(text: string): string {
  const redacted = redactSecrets(text).text;
  return redacted.length > WORKTREE_SETUP_LOG_TAIL_CHARS
    ? `…${redacted.slice(-WORKTREE_SETUP_LOG_TAIL_CHARS)}`
    : redacted;
}

/** The last RUN_TAIL_READ_BYTES of an output file, redacted and cut to the log tail. */
function fileTail(fd: number): string {
  const size = fs.fstatSync(fd).size;
  const length = Math.min(size, RUN_TAIL_READ_BYTES);
  const buf = Buffer.alloc(length);
  const read = length > 0 ? fs.readSync(fd, buf, 0, length, size - length) : 0;
  return logTail(buf.subarray(0, read).toString('utf8'));
}

/**
 * Runs one step inside a tiny node wrapper. The step's stdout/stderr go to files (never pipes), so a
 * process it leaves running in the background cannot hold the start open; the step runs in its own
 * process group (detached) so the deadline kills the whole group, not only the direct child. A
 * descendant that starts its own session (setsid/daemonize) leaves that group and survives a timeout:
 * that is the documented limit. A successful step's background processes are left running on purpose
 * (e.g. a database it started). The wrapper reports on its stdout pipe, which the step never inherits.
 */
const RUN_WRAPPER_SCRIPT = `
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const [ms, program, ...args] = process.argv.slice(1);
let done = false;
let timer;
const report = (r) => {
  if (done) return;
  done = true;
  clearTimeout(timer);
  fs.writeSync(1, JSON.stringify(r));
  process.exit(0);
};
let child;
try {
  child = spawn(program, args, { detached: true, stdio: ['ignore', 3, 4], windowsHide: true });
} catch (err) {
  report({ error: (err && err.code) || 'SPAWN_FAILED' });
}
if (child) {
  child.once('error', (err) => report({ error: (err && err.code) || 'SPAWN_FAILED' }));
  child.once('exit', (status, signal) => report({ status, signal }));
  timer = setTimeout(() => {
    try { process.kill(-child.pid, 'SIGKILL'); } catch {}
    try { child.kill('SIGKILL'); } catch {}
    report({ error: 'ETIMEDOUT' });
  }, Number(ms));
}
`;

const RunReportSchema = z.object({
  status: z.number().int().nullable().optional(),
  signal: z.string().nullable().optional(),
  error: z.string().optional(),
});

function parseRunReport(raw: string): { status: number | null; signal: string | null; error: string | null } {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return { status: null, signal: null, error: 'WRAPPER_FAILED' };
  }
  const parsed = RunReportSchema.safeParse(value);
  if (!parsed.success) {
    return { status: null, signal: null, error: 'WRAPPER_FAILED' };
  }
  return { status: parsed.data.status ?? null, signal: parsed.data.signal ?? null, error: parsed.data.error ?? null };
}

interface StepOutcome {
  status: number | null;
  signal: string | null;
  error: string | null;
  stdout: string;
  stderr: string;
}

function runStep(program: string, args: string[], cwd: string, env: NodeJS.ProcessEnv, timeoutMs: number): StepOutcome {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orknex-setup-'));
  const outPath = path.join(dir, 'stdout');
  const errPath = path.join(dir, 'stderr');
  const flags = fs.constants.O_RDWR | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW;
  let outFd: number | undefined;
  let errFd: number | undefined;
  try {
    outFd = fs.openSync(outPath, flags, 0o600);
    errFd = fs.openSync(errPath, flags, 0o600);
    // The files stay reachable through the fds only: nothing else can open them while the step runs.
    fs.unlinkSync(outPath);
    fs.unlinkSync(errPath);
    const result = spawnSync(process.execPath, ['-e', RUN_WRAPPER_SCRIPT, '--', String(timeoutMs), program, ...args], {
      cwd,
      env,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore', outFd, errFd],
      timeout: timeoutMs + RUN_WRAPPER_GRACE_MS,
      killSignal: 'SIGKILL',
      windowsHide: true,
    });
    const wrapperError = errnoCode(result.error);
    const report =
      wrapperError !== undefined
        ? { status: null, signal: null, error: wrapperError }
        : parseRunReport(result.stdout ?? '');
    return { ...report, stdout: fileTail(outFd), stderr: fileTail(errFd) };
  } finally {
    if (outFd !== undefined) fs.closeSync(outFd);
    if (errFd !== undefined) fs.closeSync(errFd);
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** The environment a setup step runs with: never the caller's own orknex identity or port. */
export function setupStepEnv(source: NodeJS.ProcessEnv, extra: Record<string, string>): NodeJS.ProcessEnv {
  // Setup steps (npm install, build scripts) never need the agents' sign-in keys; only the operator's passthrough names.
  const env = tmuxSpawnEnv(source, { keepAgentAuth: false });
  for (const key of Object.keys(env)) {
    if (key.startsWith('ORKNEX_')) {
      delete env[key];
    }
  }
  return { ...env, ...extra };
}

export interface RunWorktreeSetupOptions {
  entry: WorktreeSetupEntry;
  /** Canonical main checkout (copy source). */
  repoRoot: string;
  /** Canonical new worktree (copy destination, run cwd). */
  worktreePath: string;
  config: OrknexConfig;
  logger: Logger;
  requestId: string;
  agentId: string;
  /** Ports live agents already hold (from `agents.worktree_port`). */
  reservedPorts?: readonly number[];
}

/** Port, then copy, then run. Throws WorktreeSetupError on the first failure; never removes the worktree. */
export function runWorktreeSetup(opts: RunWorktreeSetupOptions): WorktreeSetupResult {
  const { entry, repoRoot, worktreePath, config, logger, requestId, agentId, reservedPorts = [] } = opts;
  const progress = { copied: 0, steps: 0, port: null as number | null };
  const fail = (stage: WorktreeSetupStage, err: unknown): WorktreeSetupError => {
    const code: ErrorCode = err instanceof OrknexError ? err.code : 'INTERNAL_ERROR';
    const reason = err instanceof Error ? redactSecrets(err.message).text : 'unknown error';
    logger.warn('worktree_setup_failed', { requestId, agentId, stage, ...progress });
    return new WorktreeSetupError(
      code,
      pick(
        `Çalışma alanı hazırlığı başarısız oldu (${stage}): ${reason}. Çalışma alanı incelemen için bırakıldı: ${worktreePath}`,
        `Worktree setup failed (${stage}): ${reason}. The worktree was kept for you to inspect: ${worktreePath}`,
      ),
      stage,
      { ...progress },
    );
  };

  const env: Record<string, string> = {};
  if (entry.port === true) {
    try {
      progress.port = allocateWorktreePort(
        config.worktreeSetupPortRange ?? DEFAULT_WORKTREE_SETUP_PORT_RANGE,
        reservedPorts,
      );
      env.ORKNEX_PORT = String(progress.port);
    } catch (err) {
      throw fail('port', err);
    }
  }

  const skipped: string[] = [];
  for (const rel of entry.copy ?? []) {
    try {
      if (copyOne(rel, repoRoot, worktreePath) === 'copied') {
        progress.copied += 1;
      } else {
        skipped.push(rel);
      }
    } catch (err) {
      throw fail('copy', err);
    }
  }

  const runEnv = setupStepEnv(process.env, env);
  const deadline = Date.now() + (config.worktreeSetupTimeoutSec ?? DEFAULT_WORKTREE_SETUP_TIMEOUT_SEC) * 1000;
  const steps = entry.run ?? [];
  for (const [index, argv] of steps.entries()) {
    const [program, ...args] = argv;
    const remainingMs = deadline - Date.now();
    const stepNo = index + 1;
    const programLabel = redactSecrets(path.basename(program ?? '')).text;
    if (program === undefined || program.length === 0) {
      throw fail('run', new OrknexError('VALIDATION_ERROR', pick(`${stepNo}. adımda program yok`, `step ${stepNo} has no program`)));
    }
    if (remainingMs <= 0) {
      throw fail('run', new OrknexError('LIMIT_EXCEEDED', pick(`${stepNo}. adımdan önce süre doldu`, `time ran out before step ${stepNo}`)));
    }
    const startedAt = Date.now();
    const result = runStep(program, args, worktreePath, runEnv, remainingMs);
    const errCode = result.error ?? undefined;
    logger.info('worktree_setup_step', {
      requestId,
      agentId,
      step: stepNo,
      program: programLabel,
      exitCode: result.status,
      signal: result.signal,
      error: errCode ?? null,
      durationMs: Date.now() - startedAt,
      stdout: result.stdout,
      stderr: result.stderr,
    });
    if (errCode === 'ETIMEDOUT') {
      throw fail(
        'run',
        new OrknexError(
          'LIMIT_EXCEEDED',
          pick(`${stepNo}. adım (${programLabel}) süre sınırını aştı`, `step ${stepNo} (${programLabel}) timed out`),
        ),
      );
    }
    if (errCode !== undefined) {
      throw fail(
        'run',
        new OrknexError(
          'VALIDATION_ERROR',
          pick(
            `${stepNo}. adım (${programLabel}) çalıştırılamadı: ${errCode ?? 'hata'}`,
            `step ${stepNo} (${programLabel}) could not run: ${errCode ?? 'error'}`,
          ),
        ),
      );
    }
    if (result.status !== 0) {
      const how = result.status === null ? `signal ${result.signal ?? '?'}` : `exit ${result.status}`;
      throw fail(
        'run',
        new OrknexError(
          'VALIDATION_ERROR',
          pick(`${stepNo}. adım (${programLabel}) başarısız: ${how}`, `step ${stepNo} (${programLabel}) failed: ${how}`),
        ),
      );
    }
    progress.steps += 1;
  }

  logger.info('worktree_setup_done', { requestId, agentId, ...progress, skipped: skipped.length });
  return { copied: progress.copied, skipped, steps: progress.steps, port: progress.port, env };
}
