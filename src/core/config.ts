import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { OrknexError } from './errors.js';
import { pick } from './i18n.js';
import { EVREN_MODEL_ID_RE } from './evren.js';
import { AGENT_ENV_NAME_RE, setAgentEnvPassthrough } from './tmux.js';
import { RETENTION_MAX_DAYS, RETENTION_MIN_DAYS } from './retention.js';
import {
  type ClaudeMode,
  type ClaudeModeConfig,
  type MenuLanguage,
  type OrknexConfig,
} from './types.js';

// Allowlist (not denylist): only read-only / caller-own-inbox / messaging orknex MCP tools may be
// auto-approved. Wildcards, whole-server grants and built-in tools (Bash(*), Edit(**), ...) never match.
export const AUTO_ALLOW_TOOL_RE =
  /^mcp__orknex__(?:inbox_read|inbox_ack|agent_list|agent_screen|agent_send)$/;

/** Allowlisted values for the generated `--setting-sources` flag (never taken from a rule file). */
export const CLAUDE_SETTING_SOURCES = ['user', 'user,project', 'user,project,local'] as const;
export type ClaudeSettingSources = (typeof CLAUDE_SETTING_SOURCES)[number];

const AutoAllowToolSchema = z.string().regex(AUTO_ALLOW_TOOL_RE, {
  message:
    'autoAllowMcpTools only accepts exact mcp__orknex__(inbox_read|inbox_ack|agent_list|agent_screen|agent_send)',
});

export const DEFAULT_WORKTREE_SETUP_TIMEOUT_SEC = 600;
export const DEFAULT_WORKTREE_SETUP_PORT_RANGE: readonly [number, number] = Object.freeze([41000, 41999]) as readonly [
  number,
  number,
];

const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;

/** A relative path that stays inside its tree: no absolute path, no `..`, not the tree itself. */
export function worktreeSetupCopyPathProblem(rel: string): string | null {
  if (rel.length === 0 || rel.length > 500 || CONTROL_CHAR_RE.test(rel)) {
    return 'copy entries must be 1-500 characters without control characters';
  }
  if (path.isAbsolute(rel) || rel.startsWith('~')) {
    return 'copy entries must be relative paths';
  }
  const segments = rel.split(/[\\/]/);
  if (segments.includes('..')) {
    return 'copy entries cannot contain ".."';
  }
  if (segments.includes('.git')) {
    return 'copy entries cannot touch ".git"';
  }
  if (segments.every((s) => s === '' || s === '.')) {
    return 'copy entries must name a file';
  }
  return null;
}

const WorktreeSetupEntrySchema = z
  .object({
    copy: z
      .array(
        z.string().superRefine((v, ctx) => {
          const problem = worktreeSetupCopyPathProblem(v);
          if (problem !== null) {
            ctx.addIssue({ code: 'custom', message: problem });
          }
        }),
      )
      .max(100)
      .optional(),
    run: z
      .array(
        z
          .array(
            z
              .string()
              .max(8192)
              .refine((v) => !v.includes('\0'), { message: 'run arguments cannot contain NUL' }),
          )
          .min(1)
          .max(200)
          .refine((argv) => (argv[0] ?? '').length > 0 && !(argv[0] ?? '').startsWith('-'), {
            message: 'run entries need a program name as their first element',
          }),
      )
      .max(50)
      .optional(),
    port: z.boolean().optional(),
  })
  .strict();

function worktreeSetupKeyValid(key: string): boolean {
  return (
    key.length > 0 &&
    key.length <= 1024 &&
    path.isAbsolute(key) &&
    !key.split(/[\\/]/).includes('..') &&
    !CONTROL_CHAR_RE.test(key)
  );
}

const PortSchema = z.number().int().min(1024).max(65535);

export const OrknexConfigSchema: z.ZodType<OrknexConfig> = z.object({
  version: z.literal(1),
  tmuxSocket: z.string().min(1).regex(/^[A-Za-z0-9._-]+$/),
  allowedDirs: z.array(z.string().min(1)),
  limits: z.object({
    maxAgents: z.number().int().min(1),
    maxDepth: z.number().int().min(0),
    maxRuntimeSec: z.number().int().min(1),
    onRuntimeExceeded: z.enum(['notify', 'stop']),
    maxMessageBytes: z.number().int().min(1),
    maxScreenLines: z.number().int().min(1),
    wakeDebounceSec: z.number().min(0),
    approvalAlertSec: z.number().min(0).optional(),
    /** Seconds after which an unread message is flagged `stuck` (default 600). */
    stuckMessageSec: z.number().int().min(1).optional(),
    /** Messages one agent may send per minute (default 30); the operator and orknex itself are not limited. */
    maxMessagesPerMinute: z.number().int().min(1).max(10000).optional(),
  }),
  permissions: z.object({
    autoAllowMcpTools: z.array(AutoAllowToolSchema),
    claudeMode: z.object({ root: z.enum(['manual', 'auto']), child: z.enum(['manual', 'auto']) }).optional(),
  }),
  notifications: z.object({
    macos: z.boolean(),
    debounceSec: z.number().min(0),
    telegram: z.object({ enabled: z.boolean() }).optional(),
    // Optional (not defaulted) so config files written before them load unchanged; read through
    // DEFAULT_NOTIFY_ON_DONE / DEFAULT_DONE_MIN_BUSY_SEC.
    onDone: z.boolean().optional(),
    doneMinBusySec: z.number().int().min(0).optional(),
  }),
  defaultCli: z.string().min(1),
  claude: z
    .object({ settingSources: z.enum(CLAUDE_SETTING_SOURCES).optional() })
    .strict()
    .optional(),
  agentEnv: z
    .object({
      passthrough: z
        .array(z.string().regex(AGENT_ENV_NAME_RE, { message: 'agentEnv.passthrough entries must be exact variable names' }))
        .max(200)
        .optional(),
    })
    .strict()
    .optional(),
  retention: z
    .object({ days: z.number().int().min(RETENTION_MIN_DAYS).max(RETENTION_MAX_DAYS) })
    .strict()
    .optional(),
  language: z.enum(['tr', 'en']).optional(),
  worktreeSetup: z
    .record(z.string(), WorktreeSetupEntrySchema)
    .superRefine((entries, ctx) => {
      for (const key of Object.keys(entries)) {
        if (!worktreeSetupKeyValid(key)) {
          ctx.addIssue({
            code: 'custom',
            path: [key],
            message: 'worktreeSetup keys must be absolute repo root paths without ".."',
          });
        }
      }
    })
    .optional(),
  worktreeSetupPortRange: z
    .tuple([PortSchema, PortSchema])
    .refine(([from, to]) => from <= to, { message: 'worktreeSetupPortRange must be [from, to] with from <= to' })
    .optional(),
  worktreeSetupTimeoutSec: z.number().int().min(1).max(7200).optional(),
  integrations: z
    .object({
      agyMcpRegistered: z.boolean().default(false),
      grokMcpRegistered: z.boolean().default(false),
      // Default Evren model for `evren` agents; absent means DEFAULT_EVREN_MODEL (deepseek-v4.1-flash).
      evrenModel: z.string().regex(EVREN_MODEL_ID_RE).optional(),
    })
    .default({ agyMcpRegistered: false, grokMcpRegistered: false }),
});

export function resolveOrknexHome(overrideHome?: string): string {
  const candidate =
    overrideHome && overrideHome.trim().length > 0
      ? overrideHome.trim()
      : process.env.ORKNEX_HOME && process.env.ORKNEX_HOME.trim().length > 0
        ? process.env.ORKNEX_HOME.trim()
        : path.join(os.homedir(), '.orknex');

  return path.resolve(candidate);
}

export function loadConfig(home?: string): OrknexConfig {
  const resolvedHome = resolveOrknexHome(home);
  const configPath = path.join(resolvedHome, 'config.json');

  let raw: string;
  try {
    raw = fs.readFileSync(configPath, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
      throw new OrknexError(
        'VALIDATION_ERROR',
        pick(
          'Orknex henüz kurulmadı. Proje klasöründe `ork init` yaz (ya da `ork` menüsünden ilk ajanını başlat).',
          'Orknex is not set up yet. Run `ork init` in your project folder (or start your first agent from the `ork` menu).',
        ),
      );
    }
    throw new OrknexError(
      'VALIDATION_ERROR',
      `Failed to read Orknex config at ${configPath}: ${err instanceof Error ? err.message : 'unknown error'}`,
    );
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(raw);
  } catch (err) {
    throw new OrknexError(
      'VALIDATION_ERROR',
      `Invalid JSON in Orknex config at ${configPath}: ${err instanceof Error ? err.message : 'unknown error'}`,
    );
  }

  const result = OrknexConfigSchema.safeParse(parsedJson);
  if (!result.success) {
    throw new OrknexError(
      'VALIDATION_ERROR',
      `Invalid Orknex config schema at ${configPath}: ${result.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`,
    );
  }

  // The tmux server and worktree steps strip secret-looking variables; the operator's exact-name opt-ins
  // reach them through this process-wide setting (see tmuxSpawnEnv).
  setAgentEnvPassthrough(result.data.agentEnv?.passthrough ?? []);
  return result.data;
}

export function initOrknexHome(
  home: string,
  initialAllowedDir: string,
): { home: string; configPath: string; dbPath: string; created: boolean } {
  const resolvedHome = resolveOrknexHome(home);
  const dirs = [
    resolvedHome,
    path.join(resolvedHome, 'run'),
    path.join(resolvedHome, 'logs'),
    path.join(resolvedHome, 'rules'),
  ];

  for (const dir of dirs) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    fs.chmodSync(dir, 0o700);
  }

  const configPath = path.join(resolvedHome, 'config.json');
  const dbPath = path.join(resolvedHome, 'orknex.db');

  if (fs.existsSync(configPath)) {
    fs.chmodSync(configPath, 0o600);
    return { home: resolvedHome, configPath, dbPath, created: false };
  }

  let canonicalAllowedDir: string;
  try {
    const stat = fs.statSync(initialAllowedDir);
    if (!stat.isDirectory()) {
      throw new OrknexError('VALIDATION_ERROR', `Initial allowed path is not a directory: ${initialAllowedDir}`);
    }
    canonicalAllowedDir = fs.realpathSync(initialAllowedDir);
  } catch (err) {
    if (err instanceof OrknexError) {
      throw err;
    }
    throw new OrknexError(
      'VALIDATION_ERROR',
      `Initial allowed directory does not exist or cannot be resolved: ${initialAllowedDir}`,
    );
  }
  // Same refusal as the `ork` auto-allow path: init must not persist /, the home root or a sensitive dir.
  assertSafeAutoAllowDir(canonicalAllowedDir, resolvedHome);

  const defaultConfig: OrknexConfig = {
    version: 1,
    tmuxSocket: 'orknex',
    allowedDirs: [canonicalAllowedDir],
    limits: {
      maxAgents: 4,
      maxDepth: 2,
      maxRuntimeSec: 28800,
      onRuntimeExceeded: 'notify',
      maxMessageBytes: 16384,
      maxScreenLines: 200,
      wakeDebounceSec: 2,
    },
    permissions: {
      autoAllowMcpTools: [
        'mcp__orknex__inbox_read',
        'mcp__orknex__inbox_ack',
        'mcp__orknex__agent_list',
        'mcp__orknex__agent_screen',
        'mcp__orknex__agent_send',
      ],
    },
    notifications: {
      // osascript exists on macOS only; elsewhere the setting would be a silent no-op.
      macos: process.platform === 'darwin',
      debounceSec: 60,
    },
    defaultCli: 'claude',
  };

  fs.writeFileSync(configPath, `${JSON.stringify(defaultConfig, null, 2)}\n`, {
    encoding: 'utf8',
    mode: 0o600,
  });
  fs.chmodSync(configPath, 0o600);

  return { home: resolvedHome, configPath, dbPath, created: true };
}

export function assertAllowedDir(requestedCwd: string, config: OrknexConfig): string {
  if (!requestedCwd || requestedCwd.includes('\0')) {
    throw new OrknexError('DIR_NOT_ALLOWED', 'Requested directory is empty or invalid');
  }

  // Reject unnormalized '..' segments explicitly before realpath resolution.
  const segments = requestedCwd.split(/[\\/]/);
  if (segments.includes('..')) {
    throw new OrknexError('DIR_NOT_ALLOWED', `Path traversal is not allowed: ${requestedCwd}`);
  }

  let canonicalCwd: string;
  try {
    const stat = fs.statSync(requestedCwd);
    if (!stat.isDirectory()) {
      throw new OrknexError('DIR_NOT_ALLOWED', `Requested path is not a directory: ${requestedCwd}`);
    }
    canonicalCwd = fs.realpathSync(requestedCwd);
    const canonicalStat = fs.statSync(canonicalCwd);
    if (!canonicalStat.isDirectory()) {
      throw new OrknexError('DIR_NOT_ALLOWED', `Resolved path is not a directory: ${requestedCwd}`);
    }
  } catch (err) {
    if (err instanceof OrknexError) {
      throw err;
    }
    throw new OrknexError('DIR_NOT_ALLOWED', `Requested directory cannot be accessed: ${requestedCwd}`);
  }

  for (const entry of config.allowedDirs) {
    let allowedDir: string;
    try {
      const entryStat = fs.statSync(entry);
      if (!entryStat.isDirectory()) {
        continue;
      }
      allowedDir = fs.realpathSync(entry);
    } catch {
      continue;
    }

    if (allowedDir === path.sep) {
      if (canonicalCwd.startsWith(path.sep)) {
        return canonicalCwd;
      }
      continue;
    }

    if (canonicalCwd === allowedDir || canonicalCwd.startsWith(`${allowedDir}${path.sep}`)) {
      return canonicalCwd;
    }
  }

  throw new OrknexError('DIR_NOT_ALLOWED', `Directory is outside Orknex allowlist: ${requestedCwd}`);
}

function isSameOrDescendant(targetPath: string, parentPath: string): boolean {
  if (parentPath === path.sep) {
    return targetPath.startsWith(path.sep);
  }
  return targetPath === parentPath || targetPath.startsWith(`${parentPath}${path.sep}`);
}

/** System trees nobody should auto-allow on Linux (macOS keeps its own list below). */
const isLinuxBlocked = (dir: string): boolean => (LINUX_BLOCKED_DIRS as readonly string[]).includes(dir);
const LINUX_BLOCKED_DIRS = ['/root', '/var', '/boot', '/lib', '/lib64', '/opt', '/proc', '/sys', '/dev', '/run', '/srv'] as const;

export function assertSafeAutoAllowDir(
  canonicalDir: string,
  resolvedHome: string,
  platform: NodeJS.Platform = process.platform,
  tmpDir: string = os.tmpdir(),
): void {
  if (canonicalDir === path.sep) {
    throw new OrknexError('DIR_NOT_ALLOWED', 'Refusing to auto-allow filesystem root "/"');
  }

  let canonicalUserHome: string;
  try {
    canonicalUserHome = fs.realpathSync(os.homedir());
  } catch {
    canonicalUserHome = path.resolve(os.homedir());
  }

  if (canonicalDir === canonicalUserHome) {
    throw new OrknexError(
      'DIR_NOT_ALLOWED',
      `Refusing to auto-allow home root "${canonicalUserHome}"; run inside a project subdirectory`,
    );
  }

  const blockedExactOrParents = [
    '/etc',
    '/private/etc',
    '/System',
    '/usr',
    '/bin',
    '/sbin',
    '/Library',
    '/Applications',
    '/private/var/db',
    path.join(canonicalUserHome, '.ssh'),
    path.join(canonicalUserHome, '.gnupg'),
    path.join(canonicalUserHome, '.aws'),
    path.join(canonicalUserHome, '.config'),
    path.join(canonicalUserHome, '.kube'),
    path.join(canonicalUserHome, '.docker'),
    path.join(canonicalUserHome, '.netrc'),
    resolvedHome,
  ];
  // On macOS /var is a symlink to /private/var and holds the per-user temp dirs (/var/folders/...), so only
  // /private/var/db is blocked there. Elsewhere the whole of /var goes, except under the temp dir itself.
  if (platform !== 'darwin') {
    blockedExactOrParents.push(...LINUX_BLOCKED_DIRS);
  }
  let canonicalTmp: string;
  try {
    canonicalTmp = fs.realpathSync(tmpDir);
  } catch {
    canonicalTmp = path.resolve(tmpDir);
  }
  const underTmp = canonicalTmp !== path.sep && isSameOrDescendant(canonicalDir, canonicalTmp);

  for (const rawBlocked of blockedExactOrParents) {
    let resolvedBlocked: string;
    try {
      resolvedBlocked = fs.realpathSync(rawBlocked);
    } catch {
      resolvedBlocked = path.resolve(rawBlocked);
    }
    // The temp dir may itself live under a blocked system tree (Linux /var/tmp); a dir inside it stays fine.
    const tmpExempt = underTmp && isLinuxBlocked(rawBlocked) && isSameOrDescendant(canonicalTmp, resolvedBlocked);
    // Both spellings: a blocked tree may be a symlink (Debian /lib64 -> usr/lib64) and the dir may be given either way.
    const inBlocked = isSameOrDescendant(canonicalDir, resolvedBlocked) || isSameOrDescendant(canonicalDir, path.resolve(rawBlocked));
    if (inBlocked && !tmpExempt) {
      throw new OrknexError(
        'DIR_NOT_ALLOWED',
        `Refusing to auto-allow sensitive directory: ${canonicalDir}`,
      );
    }
  }
}

/** The checks `ork go` runs before it allows a folder; throws DIR_NOT_ALLOWED and writes nothing. */
export function resolveSafeWorkspaceDir(home: string, targetDir: string): string {
  if (!targetDir || targetDir.includes('\0')) {
    throw new OrknexError('DIR_NOT_ALLOWED', 'Requested workspace directory is empty or invalid');
  }

  const resolvedHome = resolveOrknexHome(home);
  let canonicalDir: string;
  try {
    const stat = fs.statSync(targetDir);
    if (!stat.isDirectory()) {
      throw new OrknexError('DIR_NOT_ALLOWED', `Requested path is not a directory: ${targetDir}`);
    }
    canonicalDir = fs.realpathSync(targetDir);
  } catch (err) {
    if (err instanceof OrknexError) {
      throw err;
    }
    throw new OrknexError('DIR_NOT_ALLOWED', `Workspace directory does not exist: ${targetDir}`);
  }

  assertSafeAutoAllowDir(canonicalDir, resolvedHome);
  return canonicalDir;
}

const CONFIG_LOCK_TIMEOUT_MS = 5_000;
const CONFIG_LOCK_STALE_MS = 15_000;
const CONFIG_LOCK_POLL_MS = 25;
const CONFIG_LOCK_SLEEP = new Int32Array(new SharedArrayBuffer(4));

function configLockIsStale(lockPath: string, nowMs: number): boolean {
  let raw: string;
  let mtimeMs: number;
  try {
    raw = fs.readFileSync(lockPath, 'utf8');
    mtimeMs = fs.statSync(lockPath).mtimeMs;
  } catch {
    return false; // gone already: the next create attempt decides
  }
  const pid = Number.parseInt(raw.trim(), 10);
  if (Number.isInteger(pid) && pid > 0 && pid !== process.pid) {
    try {
      process.kill(pid, 0);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ESRCH') {
        return true; // its holder is gone
      }
    }
  }
  return nowMs - mtimeMs > CONFIG_LOCK_STALE_MS;
}

/**
 * Serializes every read-modify-write of config.json across processes: an exclusive lock file
 * (O_EXCL create) is held around load → edit → atomic rename, so two operator commands can never
 * publish an older copy over each other's change (e.g. bring back a setting just turned
 * off). A lock whose holder process is gone, or that is older than 15 s, is taken over by renaming
 * it away first (only one contender wins that rename).
 */
function withConfigLock<T>(resolvedHome: string, fn: () => T): T {
  const lockPath = path.join(resolvedHome, 'config.json.lock');
  const deadline = Date.now() + CONFIG_LOCK_TIMEOUT_MS;
  let fd: number | undefined;
  while (fd === undefined) {
    try {
      fd = fs.openSync(lockPath, 'wx', 0o600);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') {
        throw err;
      }
      if (configLockIsStale(lockPath, Date.now())) {
        const aside = `${lockPath}.stale.${process.pid}.${crypto.randomBytes(4).toString('hex')}`;
        try {
          fs.renameSync(lockPath, aside);
          fs.rmSync(aside, { force: true });
        } catch {
          // Another process took it over first.
        }
        continue;
      }
      if (Date.now() >= deadline) {
        throw new OrknexError('INTERNAL_ERROR', 'config.json is being changed by another orknex command; try again');
      }
      Atomics.wait(CONFIG_LOCK_SLEEP, 0, 0, CONFIG_LOCK_POLL_MS);
    }
  }
  try {
    fs.writeSync(fd, `${process.pid}\n`);
    return fn();
  } finally {
    fs.closeSync(fd);
    fs.rmSync(lockPath, { force: true });
  }
}

function writeConfigAtomic(resolvedHome: string, updatedConfig: OrknexConfig): void {
  const configPath = path.join(resolvedHome, 'config.json');
  const tmpPath = path.join(
    resolvedHome,
    `config.json.tmp.${process.pid}.${crypto.randomBytes(6).toString('hex')}`,
  );
  fs.writeFileSync(tmpPath, `${JSON.stringify(updatedConfig, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmpPath, configPath);
  fs.chmodSync(configPath, 0o600);
}

/**
 * The one way to change config.json after init: under the cross-process lock, reads the current
 * file, lets `edit` derive the new document (or `null` for no change) and publishes it atomically.
 */
export function updateConfig<T>(
  home: string,
  edit: (config: OrknexConfig) => { config: OrknexConfig | null; result: T },
): T {
  const resolvedHome = resolveOrknexHome(home);
  return withConfigLock(resolvedHome, () => {
    const { config, result } = edit(loadConfig(resolvedHome));
    if (config !== null) {
      writeConfigAtomic(resolvedHome, config);
    }
    return result;
  });
}

export function ensureAllowedWorkspaceDir(
  home: string,
  targetDir: string,
): { canonicalDir: string; added: boolean; initialized: boolean } {
  const resolvedHome = resolveOrknexHome(home);
  const canonicalDir = resolveSafeWorkspaceDir(resolvedHome, targetDir);

  const configPath = path.join(resolvedHome, 'config.json');
  if (!fs.existsSync(configPath)) {
    initOrknexHome(resolvedHome, canonicalDir);
    return { canonicalDir, added: true, initialized: true };
  }

  const config = loadConfig(resolvedHome);
  try {
    assertAllowedDir(canonicalDir, config);
    return { canonicalDir, added: false, initialized: false };
  } catch (err) {
    if (!(err instanceof OrknexError) || err.code !== 'DIR_NOT_ALLOWED') {
      throw err;
    }
  }

  // Re-read under the config lock: a concurrent command's change is never overwritten.
  const added = updateConfig(resolvedHome, (current) =>
    current.allowedDirs.includes(canonicalDir)
      ? { config: null, result: false }
      : { config: { ...current, allowedDirs: [...current.allowedDirs, canonicalDir] }, result: true },
  );
  if (!added) {
    return { canonicalDir, added: false, initialized: false };
  }
  return { canonicalDir, added: true, initialized: false };
}

export type IntegrationFlag = 'agyMcpRegistered' | 'grokMcpRegistered';

/**
 * Records a one-time operator integration flag (set only by `orknex setup-agy` / `orknex setup-grok`).
 * Written through updateConfig (cross-process lock + atomic rename).
 */
export function setIntegrationFlag(home: string, flag: IntegrationFlag, value: boolean): OrknexConfig {
  return updateConfig(home, (config) => {
    const updatedConfig: OrknexConfig = {
      ...config,
      integrations: {
        agyMcpRegistered: config.integrations?.agyMcpRegistered ?? false,
        grokMcpRegistered: config.integrations?.grokMcpRegistered ?? false,
        ...(config.integrations?.evrenModel !== undefined ? { evrenModel: config.integrations.evrenModel } : {}),
        [flag]: value,
      },
    };
    return { config: updatedConfig, result: updatedConfig };
  });
}

/** The operator's own agents ask; agents started by an agent run in auto (operator, 2026-12-10). */
export const DEFAULT_CLAUDE_MODE: Readonly<ClaudeModeConfig> = Object.freeze({ root: 'manual', child: 'auto' });

/** Called only by the operator CLI `orknex mode`. Same atomic 0600 write as the other setters. */
export function setClaudeMode(
  home: string,
  role: keyof ClaudeModeConfig,
  mode: ClaudeMode,
): { previous: ClaudeMode; modes: ClaudeModeConfig } {
  return updateConfig(home, (config) => {
    const current = config.permissions.claudeMode ?? DEFAULT_CLAUDE_MODE;
    const modes: ClaudeModeConfig = { ...current, [role]: mode };
    return {
      config: { ...config, permissions: { ...config.permissions, claudeMode: modes } },
      result: { previous: current[role], modes },
    };
  });
}

export const DEFAULT_NOTIFY_ON_DONE = true;
export const DEFAULT_DONE_MIN_BUSY_SEC = 60;

/** "Task finished" notification settings with defaults applied (fields are optional in config.json). */
export function doneNotificationSettings(config: Pick<OrknexConfig, 'notifications'>): {
  onDone: boolean;
  minBusySec: number;
} {
  return {
    onDone: config.notifications.onDone ?? DEFAULT_NOTIFY_ON_DONE,
    minBusySec: config.notifications.doneMinBusySec ?? DEFAULT_DONE_MIN_BUSY_SEC,
  };
}

/** Called only by the interactive menu, which opens only in the operator's terminal. */
export function setLanguage(home: string, language: MenuLanguage): void {
  updateConfig(home, (config) => ({ config: { ...config, language }, result: undefined }));
}

/** Called only by the operator CLI `orknex retention` (the menu runs that command). `null` = keep forever. */
export function setRetentionDays(home: string, days: number | null): void {
  updateConfig(home, (config) => {
    const { retention: _previous, ...rest } = config;
    return { config: days === null ? rest : { ...rest, retention: { days } }, result: undefined };
  });
}

/** Called only by the operator CLI `orknex telegram`. The token and chat id are never in config.json. */
export function setTelegramEnabled(home: string, enabled: boolean): void {
  updateConfig(home, (config) => ({
    config: { ...config, notifications: { ...config.notifications, telegram: { enabled } } },
    result: undefined,
  }));
}

/** Records whether agy has the static `orknex` MCP server registered (set only by `orknex setup-agy`). */
export function setAgyMcpRegistered(home: string, registered: boolean): OrknexConfig {
  return setIntegrationFlag(home, 'agyMcpRegistered', registered);
}

/** Records whether grok has the static `orknex` MCP server registered (set only by `orknex setup-grok`). */
export function setGrokMcpRegistered(home: string, registered: boolean): OrknexConfig {
  return setIntegrationFlag(home, 'grokMcpRegistered', registered);
}
