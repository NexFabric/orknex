import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type Database from 'better-sqlite3';
import { z } from 'zod';
import { writeAuditLog } from './audit.js';
import {
  generateAgentId,
  generateSessionToken,
  hashToken,
  removeAgentMcpConfig,
  writeAgentMcpConfig,
} from './auth.js';
import { assertAllowedDir, DEFAULT_CLAUDE_MODE, DEFAULT_WORKTREE_SETUP_PORT_RANGE, doneNotificationSettings } from './config.js';
import { OrknexError } from './errors.js';
import { allocateWorktreePort, findWorktreeSetup, runWorktreeSetup, WorktreeSetupError } from './worktree-setup.js';
import { shouldNotify } from './notify.js';
import { redactSecrets } from './redact.js';
import { extractGitError, validateBranchName, type WorktreeCleanupResult } from './worktree.js';
import { checkWorktreeSafety, type SafetyCheck } from './worktree-safety.js';
import { DEFAULT_EVREN_MODEL, evrenModelSpec, readEvrenConfig } from './evren.js';
import {
  buildLaunchCommand,
  loadCliRule,
  READ_ONLY_MAX_WEB_DOMAINS,
  type EvrenLaunchParams,
  type ReadOnlyLaunchParams,
} from './rules.js';
import type { OrknexContext } from './service.js';
import { classifyScreen, detectLimitNotice, showsGeminiSurvey, wakeBlockedAt } from './state.js';
import { APPROVAL_ALERT_DEFAULT_SEC, maybeAlertParentOfApproval } from './approval-alert.js';
import { enqueueNotification, formatBusyDuration } from './outbox.js';
import {
  cancelUndeliveredTasks,
  insertSystemMessage,
  syncLimitNotice,
} from './limits.js';
import { claimSurveySkip, ruleWiresOrknexMcp } from './messages.js';
import { getUiLanguage, pick } from './i18n.js';
import { deriveProjectRoot, projectLabelOf, projectRootOrCwd } from './project.js';
import { findRole, listRoles, roleMessage, roleMessageKey, type Role } from './roles.js';
import { forbiddenModeOnScreen } from './resume-mode.js';
import { insertNotesMessage, listNotes } from './notes.js';
import { agyLogPath } from './session-id.js';
import {
  beginWorktreeRemoval,
  endWorktreeRemoval,
  releaseStartReservation,
  reserveAgentStart,
  type StartReservation,
} from './start-reservation.js';
import { SUPPORTED_CLIS, type AgentRow, type AgentStatus, type CallerContext, type CliRule } from './types.js';

export interface StartAgentResult {
  agentId: string;
  name: string;
  parentId: string | null;
  depth: number;
  cli: string;
  cwd: string;
  worktreePath: string | null;
  worktreeBranch: string | null;
  status: AgentStatus;
  tmuxAttachCmd: string;
  deduplicated: boolean;
  /** Read-only profile only: the one directory the agent may write its report into. */
  outDir?: string;
  /** The role it was started with. */
  role?: string;
  /** Set when the project's notes were put into its inbox. */
  notesMessageId?: string;
  /** One-time operator notice shown when the agent starts (e.g. the permission mode it runs in). */
  notice?: string;
}

export interface ReconcileResult {
  reconciled: number;
  woken: string[];
  markedDead: string[];
}

export interface AgentListItem {
  id: string;
  name: string;
  parentId: string | null;
  depth: number;
  cli: string;
  cwd: string;
  worktreePath: string | null;
  worktreeBranch: string | null;
  /** Project label (last segment of `projectRoot`); a row without a stored root falls back to its cwd. */
  project: string;
  /** Project key: main repository root, or the folder itself. */
  projectRoot: string;
  status: AgentStatus;
  unreadCount: number;
  runtimeExceeded: boolean;
  /** Usage-limit notice on the agent's screen, null when none. */
  limitNotice: string | null;
  /** Operator CLI `status` only: unread messages older than `limits.stuckMessageSec`. */
  stuckMessages?: number;
  /** The role it was started with, null for none. */
  role: string | null;
  createdAt: string;
  lastStateAt: string;
}

export interface ListAgentsResult {
  agents: AgentListItem[];
}

export interface ReadAgentScreenResult {
  agentId: string;
  name: string;
  status: AgentStatus;
  lines: number;
  redacted: boolean;
  text: string;
}

export interface StopAgentResult {
  agentId: string;
  name: string;
  status: 'stopped';
  alreadyStopped: boolean;
  stoppedDescendants: string[];
}

export interface StopAllAgentsResult {
  stopped: Array<{
    agentId: string;
    name: string;
    stoppedDescendants: string[];
  }>;
  markedDead: string[];
  totalStopped: number;
}

// 'operator' routes messages to operator_messages and 'system' is the audit caller id for internal actions.
const RESERVED_AGENT_NAMES: ReadonlySet<string> = new Set(['operator', 'system']);

/** Wake statuses of pending messages that still owe the recipient a nudge once it is idle. */
const REWAKE_WAKE_STATUSES_SQL = "('deferred_busy', 'blocked_approval')";

/**
 * Names of the operator's agy MCP servers except orknex (plugin servers live as folders under
 * `~/.gemini/antigravity-cli/mcp`, user servers in `~/.gemini/config/mcp_config.json`). A read-only
 * agy agent denies each by name; unreadable sources are skipped (a server missed here still prompts).
 */
function listAgyMcpServers(): string[] {
  const home = process.env.HOME ?? '';
  const names = new Set<string>();
  try {
    for (const entry of fs.readdirSync(path.join(home, '.gemini', 'antigravity-cli', 'mcp'), { withFileTypes: true })) {
      if (entry.isDirectory()) names.add(entry.name);
    }
  } catch {
    // No plugin folder: nothing to deny from it.
  }
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(home, '.gemini', 'config', 'mcp_config.json'), 'utf8')) as unknown;
    const servers =
      raw !== null && typeof raw === 'object' && 'mcpServers' in raw ? (raw as { mcpServers: unknown }).mcpServers : raw;
    if (servers !== null && typeof servers === 'object') {
      for (const key of Object.keys(servers)) names.add(key);
    }
  } catch {
    // Missing or invalid config: nothing to deny from it.
  }
  names.delete('orknex');
  return [...names].filter((n) => /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(n)).sort();
}

const StartAgentInputSchema = z.object({
  cwd: z.string().min(1),
  cli: z.enum(SUPPORTED_CLIS).default('claude'),
  name: z
    .string()
    .regex(/^[a-z0-9][a-z0-9_-]{0,31}$/)
    .refine((val) => !RESERVED_AGENT_NAMES.has(val), {
      message: 'Agent name is reserved',
    })
    // The `ag_` namespace belongs to generated ids, so a name can never shadow another agent's id.
    .refine((val) => !val.startsWith('ag_'), {
      message: 'Agent name must not start with ag_ (reserved for agent ids)',
    })
    .optional(),
  idempotencyKey: z.string().min(1).max(128).optional(),
  worktree: z.union([z.boolean(), z.string().min(1).max(64)]).optional(),
  /** Model: Evren id (cli "evren", defaults to config integrations.evrenModel), Claude alias/id, or agy id `gemini-*` (cli "gemini"). */
  model: z.string().min(1).max(40).optional(),
  /** Read-only analysis profile (claude/gemini/codex): reads + listed web domains + writes only to outDir. */
  readOnly: z.boolean().optional(),
  webDomains: z.array(z.string().min(1).max(253)).max(READ_ONLY_MAX_WEB_DOMAINS).optional(),
  /** Name of a role (ready-made or the operator's own) the agent starts with. */
  role: z.string().min(1).max(64).optional(),
});

/**
 * Resolves the Evren gateway settings for an `evren` launch: the model (explicit, config default or
 * DEFAULT_EVREN_MODEL) and the base URL from the operator's env file. The API key is never read here
 * beyond checking that it exists; Codex fetches it itself through `orknex evren-key`.
 */
/** agy writes its log here; the folder is private because the log names the conversation. */
function prepareAgyLog(home: string, agentId: string): string {
  const file = agyLogPath(home, agentId);
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  return file;
}

function resolveEvrenLaunch(ctx: OrknexContext, model: string | undefined): EvrenLaunchParams {
  const spec = evrenModelSpec(model ?? ctx.config.integrations?.evrenModel ?? DEFAULT_EVREN_MODEL);
  const evren = readEvrenConfig();
  if (!evren.hasKey) {
    throw new OrknexError('VALIDATION_ERROR', 'EVREN_API_KEY is missing from the Evren env file');
  }
  return { model: spec.model, baseUrl: evren.baseUrl, envFile: evren.envFile };
}

const ListAgentsInputSchema = z.object({
  includeStopped: z.boolean().default(false),
  limit: z.number().int().min(1).max(100).default(50),
});

const StopAgentInputSchema = z.object({
  agent: z.string().min(1),
  reason: z
    .string()
    .regex(/^[a-z_]{1,32}$/)
    .optional(),
});

export function parseWithZod<T>(schema: z.ZodType<T>, rawInput: unknown): T {
  const parsed = schema.safeParse(rawInput);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((issue) => `${issue.path.join('.') || 'input'}: ${issue.message}`)
      .join('; ');
    throw new OrknexError('VALIDATION_ERROR', details);
  }
  return parsed.data;
}

export function isUniqueConstraintError(err: unknown): boolean {
  if (!err || typeof err !== 'object') {
    return false;
  }
  const code = (err as { code?: unknown }).code;
  return typeof code === 'string' && code.startsWith('SQLITE_CONSTRAINT');
}

export function isOutsideWakeDebounce(
  lastWokenAt: string | null,
  debounceSec: number,
  now: Date,
): boolean {
  if (lastWokenAt === null || debounceSec <= 0) {
    return true;
  }
  const lastMs = Date.parse(lastWokenAt);
  if (Number.isNaN(lastMs)) {
    return true;
  }
  return now.getTime() - lastMs >= debounceSec * 1000;
}

function formatAttachCmd(socket: string, tmuxSession: string): string {
  return `tmux -L ${socket} attach -t =${tmuxSession}`;
}

/** Claims the shared macOS notification slot (`last_notified_at` + debounce); true once per window. */
function claimMacNotification(
  ctx: OrknexContext,
  agent: { id: string; last_notified_at: string | null },
  now: Date,
): boolean {
  return ctx.db.transaction((): boolean => {
    const row = ctx.db
      .prepare('SELECT last_notified_at FROM agents WHERE id = ?')
      .get(agent.id) as { last_notified_at: string | null } | undefined;
    const currentLast = row?.last_notified_at ?? agent.last_notified_at;
    if (!shouldNotify(currentLast, ctx.config.notifications.debounceSec, now)) {
      return false;
    }
    const nowIso = now.toISOString();
    const res = ctx.db
      .prepare('UPDATE agents SET last_notified_at = ? WHERE id = ? AND (last_notified_at IS ?)')
      .run(nowIso, agent.id, currentLast);
    if (res.changes === 0) {
      return false;
    }
    agent.last_notified_at = nowIso;
    return true;
  }).immediate();
}

function maybeNotifyApproval(
  ctx: OrknexContext,
  agent: { id: string; name: string; last_notified_at: string | null },
  now: Date,
): boolean {
  if (!claimMacNotification(ctx, agent, now)) {
    return false;
  }

  if (ctx.config.notifications.macos) {
    ctx.notifier.notify(
      pick('Orknex: onay gerekiyor', 'Orknex: approval needed'),
      pick(
        `${agent.name} onay bekliyor — bağlan: orknex attach ${agent.name}`,
        `${agent.name} is waiting for approval — connect: orknex attach ${agent.name}`,
      ),
    );
  }
  return true;
}

/** Phone notification: once per episode (`last_state_at`), after the same delay as the parent alert. */
function maybeEnqueueApproval(
  ctx: OrknexContext,
  agent: { id: string; last_state_at: string },
  now: Date,
): void {
  const waitedSec = (now.getTime() - Date.parse(agent.last_state_at)) / 1000;
  // NaN (unreadable timestamp) fails the comparison and sends nothing.
  if (waitedSec >= (ctx.config.limits.approvalAlertSec ?? APPROVAL_ALERT_DEFAULT_SEC)) {
    enqueueNotification(ctx, { kind: 'approval', agentId: agent.id, episode: agent.last_state_at, waitedSec });
  }
}

/** A "done" alert claimed by the writer that won a busy -> idle compare-and-swap. */
export interface DoneClaim {
  busySince: string;
  busySec: number;
}

/**
 * Writes a status change observed on the pane as a compare-and-swap on the caller's snapshot (status
 * and `last_state_at`). Every observer (reconcile in each tracker process, `agent_screen`, the send
 * path) goes through here, so exactly one of them wins a given transition: that winner alone owns the
 * per-transition side effects such as the "done" notification (macOS has no other dedupe).
 * `finishedBusySince` is the start of the busy stretch this write ended (busy -> idle only). `claimDone`
 * (from `doneClaimer`) runs in the SAME transaction as the swap, so the phone row is committed with the
 * status or not at all: a crash right after the swap cannot lose it. Inside a caller's transaction this
 * is a savepoint of it, and rolls back with it.
 */
export function writeObservedStatus(
  db: Database.Database,
  agent: { id: string; status: string; last_state_at: string },
  nextStatus: AgentStatus,
  nowIso: string,
  claimDone?: (busySince: string) => DoneClaim | null,
): { written: boolean; finishedBusySince: string | null; doneClaim: DoneClaim | null } {
  return db.transaction(() => {
    const res = db
      .prepare(
        `UPDATE agents SET status = ?, last_state_at = ?
         WHERE id = ? AND status = ? AND last_state_at = ? AND status NOT IN ('stopped', 'dead')`,
      )
      .run(nextStatus, nowIso, agent.id, agent.status, agent.last_state_at);
    if (res.changes === 0) {
      return { written: false, finishedBusySince: null, doneClaim: null };
    }
    const finishedBusySince = agent.status === 'busy' && nextStatus === 'idle' ? agent.last_state_at : null;
    const doneClaim = finishedBusySince !== null && claimDone !== undefined ? claimDone(finishedBusySince) : null;
    return { written: true, finishedBusySince, doneClaim };
  }).immediate();
}

/**
 * "Task finished": a busy -> idle change after a busy stretch of at least `doneMinBusySec`.
 * Only a direct busy -> idle change counts, and the stretch is measured from the moment the agent
 * turned busy (`last_state_at` before this change). So a short wake-nudge reaction, an idle that
 * follows an approval prompt (busy -> waiting_approval -> idle: the busy stretch was cut by the
 * prompt and the human's answer is not the agent's work finishing), and an idle under a usage limit
 * (`blocked`: a limit notice on the pane, or the agent held/marked by one) are not "done". Returns the
 * claim for `writeObservedStatus`; it queues the Telegram row (one per busy stretch, dedupe key = its
 * start) inside the swap's transaction. macOS follows after the commit (`notifyDoneClaimed`).
 */
export function doneClaimer(
  ctx: OrknexContext,
  agentId: string,
  now: Date,
  blocked: boolean,
): (busySince: string) => DoneClaim | null {
  return (busySince) => {
    const settings = doneNotificationSettings(ctx.config);
    if (blocked || !settings.onDone) {
      return null;
    }
    const busySec = (now.getTime() - Date.parse(busySince)) / 1000;
    // NaN (unreadable timestamp) fails the comparison and sends nothing.
    if (!(busySec >= settings.minBusySec)) {
      return null;
    }
    enqueueNotification(ctx, { kind: 'agent_done', agentId, episode: busySince, busySec });
    return { busySince, busySec };
  };
}

/**
 * The macOS half of a claimed "done", after the swap committed: only the winning writer has a claim,
 * and an agent stopped or dead in the meantime gets no alert. Not through `claimMacNotification`: a
 * "done" alert must never use up the debounce slot that would silence an approval alert right after it.
 */
export function notifyDoneClaimed(
  ctx: OrknexContext,
  agent: { id: string; name: string; cli: string },
  claim: DoneClaim | null,
): void {
  if (claim === null || !ctx.config.notifications.macos) {
    return;
  }
  const row = ctx.db.prepare('SELECT status FROM agents WHERE id = ?').get(agent.id) as { status: string } | undefined;
  if (row === undefined || row.status === 'stopped' || row.status === 'dead') {
    return;
  }
  ctx.notifier.notify(
    pick('Orknex: iş bitti', 'Orknex: work finished'),
    redactSecrets(
      pick(
        `${agent.name} (${agent.cli}) ${formatBusyDuration(claim.busySec)} çalıştı, işi bitti.`,
        `${agent.name} (${agent.cli}) worked for ${formatBusyDuration(claim.busySec)} and finished.`,
      ),
    ).text,
  );
}

function transitionAgentToTerminal(
  ctx: OrknexContext,
  agent: Pick<AgentRow, 'id' | 'name'>,
  status: 'stopped' | 'dead',
  requestId: string,
  nowIso: string,
  endReason: string = status,
): boolean {
  return ctx.db.transaction(() => {
    const res = ctx.db
      .prepare(
        `UPDATE agents
         SET status = ?, last_state_at = ?, stopped_at = COALESCE(?, stopped_at), stop_retry_reason = NULL,
             end_reason = ?
         WHERE id = ? AND status NOT IN ('stopped', 'dead')`,
      )
      .run(status, nowIso, status === 'stopped' ? nowIso : null, endReason, agent.id);
    if (res.changes === 0) {
      return false;
    }
    cancelUndeliveredTasks(ctx, agent, status === 'stopped' ? 'agent stopped' : 'agent dead', requestId, nowIso);
    if (status === 'dead') {
      enqueueNotification(ctx, { kind: 'agent_dead', agentId: agent.id });
    }
    return true;
  }).immediate();
}

export function markAgentDead(
  ctx: OrknexContext,
  agent: Pick<AgentRow, 'id' | 'name' | 'status' | 'mcp_config_path' | 'worktree_path' | 'worktree_branch'>,
  requestId: string,
  nowIso: string,
): boolean {
  if (!transitionAgentToTerminal(ctx, agent, 'dead', requestId, nowIso)) {
    // A concurrent stop (or an earlier dead marking) already finalized this agent and its artifacts.
    return false;
  }
  removeAgentMcpConfig(agent.mcp_config_path);
  const worktreeCleanup = cleanupWorktreeUnlessInUse(ctx, agent.worktree_path, agent.worktree_branch);
  writeAuditLog(ctx.db, {
    requestId,
    callerId: 'system',
    action: 'agent_dead',
    targetId: agent.id,
    outcome: 'ok',
    meta: {
      name: agent.name,
      previousStatus: agent.status,
      ...(worktreeCleanup ? { worktreeCleanup } : {}),
    },
  });
  return true;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * `true`/`false` when tmux answered definitively, `null` when tmux itself failed (unknown).
 * Callers must never treat `null` as "session gone": only `false` may mark an agent dead.
 */
export function safeHasSession(ctx: OrknexContext, session: string): boolean | null {
  try {
    return ctx.tmux.hasSession(session);
  } catch {
    return null;
  }
}

export type PaneProbe =
  | { readable: true; hasSession: boolean; paneText: string }
  | { readable: false; error: string };

/**
 * Read an agent pane without letting one broken tmux call abort a multi-agent operation.
 * A capture failure on a session that has since vanished is reported as a missing session.
 */
export function probeAgentPane(ctx: OrknexContext, session: string): PaneProbe {
  let hasSession: boolean;
  try {
    hasSession = ctx.tmux.hasSession(session);
  } catch (err) {
    return { readable: false, error: errorMessage(err) };
  }
  if (!hasSession) {
    return { readable: true, hasSession: false, paneText: '' };
  }
  try {
    return { readable: true, hasSession: true, paneText: ctx.tmux.capturePane(session) };
  } catch (err) {
    if (safeHasSession(ctx, session) === false) {
      return { readable: true, hasSession: false, paneText: '' };
    }
    return { readable: false, error: errorMessage(err) };
  }
}

export function resolveAgent(
  db: Database.Database,
  idOrName: string,
  activeOnly = false,
): AgentRow | undefined {
  if (activeOnly) {
    return db
      .prepare(
        `SELECT *
         FROM agents
         WHERE (id = ? OR name = ?) AND status NOT IN ('stopped', 'dead')
         ORDER BY CASE WHEN id = ? THEN 0 ELSE 1 END, created_at DESC
         LIMIT 1`,
      )
      .get(idOrName, idOrName, idOrName) as AgentRow | undefined;
  }

  return db
    .prepare(
      `SELECT *
       FROM agents
       WHERE id = ? OR name = ?
       ORDER BY
         CASE WHEN status NOT IN ('stopped', 'dead') THEN 0 ELSE 1 END,
         CASE WHEN id = ? THEN 0 ELSE 1 END,
         created_at DESC
       LIMIT 1`,
    )
    .get(idOrName, idOrName, idOrName) as AgentRow | undefined;
}

/** True when `candidate` is `dir` itself or below it (both already canonical). */
export function isInsideDir(dir: string, candidate: string): boolean {
  const rel = path.relative(dir, candidate);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}

/**
 * The project an agent caller works in (realpath): its stored `project_root`, else the repo root of its cwd.
 * An agent may start children only inside it (V2: no lateral spawns into projects never delegated to it).
 */
function callerProjectRoot(db: Database.Database, callerId: string): string | null {
  const row = db.prepare('SELECT cwd, project_root FROM agents WHERE id = ?').get(callerId) as
    | { cwd: string; project_root: string | null }
    | undefined;
  if (row === undefined) {
    return null;
  }
  const root = row.project_root !== null && row.project_root.length > 0 ? row.project_root : deriveProjectRoot(row.cwd);
  try {
    return fs.realpathSync(root);
  } catch {
    return path.resolve(root);
  }
}

/**
 * What an agent caller may see and message: itself, its parent, its descendants and agents of its own
 * project (stored `project_root`, else cwd). Everything else belongs to another project or the operator.
 */
export function isInCallerScope(
  db: Database.Database,
  callerId: string,
  target: Pick<AgentRow, 'id' | 'parent_id' | 'project_root' | 'cwd'>,
): boolean {
  if (target.id === callerId || isDescendant(db, callerId, target.id)) {
    return true;
  }
  const self = db.prepare('SELECT parent_id, project_root, cwd FROM agents WHERE id = ?').get(callerId) as
    | { parent_id: string | null; project_root: string | null; cwd: string }
    | undefined;
  if (self === undefined) {
    return false;
  }
  if (self.parent_id !== null && self.parent_id === target.id) {
    return true;
  }
  const keyOf = (r: { project_root?: string | null; cwd: string }): string =>
    r.project_root ? r.project_root : r.cwd;
  return keyOf(self) === keyOf(target);
}

/**
 * Agents started with the read-only profile analyse untrusted content; they may not start, stop or approve
 * agents, whatever their CLI's own MCP approval does (codex read-only runs with approval policy `never`).
 * A profile that is present but unreadable counts as read-only (fail closed).
 */
export function assertNotReadOnlyCaller(
  ctx: OrknexContext,
  caller: CallerContext,
  action: 'agent_start' | 'agent_stop',
  requestId: string,
): void {
  if (caller.kind !== 'agent') {
    return;
  }
  const row = ctx.db.prepare('SELECT launch_profile FROM agents WHERE id = ?').get(caller.id) as
    | { launch_profile: string | null }
    | undefined;
  let readOnly = row === undefined;
  if (row !== undefined && row.launch_profile !== null && row.launch_profile.length > 0) {
    try {
      const parsed = JSON.parse(row.launch_profile) as unknown;
      readOnly =
        typeof parsed !== 'object' || parsed === null || (parsed as { readOnly?: unknown }).readOnly !== false;
    } catch {
      readOnly = true;
    }
  }
  if (!readOnly) {
    return;
  }
  writeAuditLog(ctx.db, {
    requestId,
    callerId: caller.id,
    action,
    outcome: 'denied',
    errorCode: 'POLICY_DENIED',
    meta: { reason: 'read_only_caller' },
  });
  throw new OrknexError('POLICY_DENIED', `${action} is not available to agents started with the read-only profile`);
}

export function isDescendant(
  db: Database.Database,
  ancestorId: string,
  candidateId: string,
): boolean {
  if (candidateId === ancestorId) {
    return false;
  }

  const row = db
    .prepare(
      `WITH RECURSIVE tree(id) AS (
         SELECT id FROM agents WHERE parent_id = ?
         UNION ALL
         SELECT a.id FROM agents a JOIN tree t ON a.parent_id = t.id
       )
       SELECT 1 AS found FROM tree WHERE id = ? LIMIT 1`,
    )
    .get(ancestorId, candidateId) as { found: number } | undefined;

  return row !== undefined;
}

export function getActiveDescendantsBottomUp(
  db: Database.Database,
  rootId: string,
): AgentRow[] {
  return db
    .prepare(
      `WITH RECURSIVE tree(id) AS (
         SELECT id FROM agents WHERE parent_id = ?
         UNION ALL
         SELECT a.id FROM agents a JOIN tree t ON a.parent_id = t.id
       )
       SELECT a.*
       FROM agents a
       JOIN tree t ON a.id = t.id
       WHERE a.status NOT IN ('stopped', 'dead')
       ORDER BY a.depth DESC, a.created_at DESC`,
    )
    .all(rootId) as AgentRow[];
}

function stopAgentCascade(
  ctx: OrknexContext,
  target: AgentRow,
  callerId: string,
  requestId: string,
  reason?: string,
  attemptedIds = new Set<string>(),
): { descendants: AgentRow[]; failures: string[] } {
  const descendants: AgentRow[] = [];
  const failures: string[] = [];
  let batch = getActiveDescendantsBottomUp(ctx.db, target.id).filter((agent) => !attemptedIds.has(agent.id));
  if (target.status !== 'stopped' && target.status !== 'dead') {
    batch.push(target);
  }

  // Keep sweeping for late reservations, but try each session at most once in this pass.
  while (batch.length > 0) {
    for (const agent of batch) {
      attemptedIds.add(agent.id);
      // Unknown (tmux error) still attempts the kill: stopping must not be blocked by a flaky probe.
      if (safeHasSession(ctx, agent.tmux_session) !== false) {
        try {
          ctx.tmux.killSession(agent.tmux_session);
        } catch (err) {
          if (safeHasSession(ctx, agent.tmux_session) !== false) {
            const message = redactSecrets(errorMessage(err)).text;
            failures.push(`${agent.name}: ${message}`);
            ctx.db.transaction(() => {
              if (reason === 'terminal_closed' || reason === 'runtime_exceeded') {
                ctx.db.prepare(
                  `UPDATE agents SET stop_retry_reason = COALESCE(stop_retry_reason, ?)
                   WHERE id = ? AND status NOT IN ('stopped', 'dead')`,
                ).run(reason, agent.id);
              }
              writeAuditLog(ctx.db, {
                requestId,
                callerId,
                action: 'agent_stop',
                targetId: agent.id,
                outcome: 'error',
                errorCode: 'TMUX_ERROR',
                meta: { name: agent.name, cascadeRootId: target.id, reason, message },
              });
            }).immediate();
            continue;
          }
        }
      }
      const nowIso = ctx.now().toISOString();
      if (!transitionAgentToTerminal(ctx, agent, 'stopped', requestId, nowIso, reason)) {
        continue;
      }
      if (agent.id !== target.id) {
        descendants.push(agent);
      }
      removeAgentMcpConfig(agent.mcp_config_path);
      const worktreeCleanup = cleanupWorktreeUnlessInUse(ctx, agent.worktree_path, agent.worktree_branch);
      writeAuditLog(ctx.db, {
        requestId,
        callerId,
        action: 'agent_stop',
        targetId: agent.id,
        outcome: 'ok',
        meta: {
          name: agent.name,
          cascadeRootId: agent.id === target.id ? null : target.id,
          ...(worktreeCleanup ? { worktreeCleanup } : {}),
          ...(reason ? { reason } : {}),
        },
      });
    }
    // The previous scan can miss children reserved before their parent's terminal transition.
    batch = getActiveDescendantsBottomUp(ctx.db, target.id).filter((agent) => !attemptedIds.has(agent.id));
  }

  return { descendants, failures };
}

/**
 * A live agent owns this worktree, or merely works inside it (`--cwd` pointing into it, no `--worktree`).
 * Agent cwds are stored canonical, so a prefix match on the canonical path is enough.
 */
export function isWorktreeInUse(db: Database.Database, worktreePath: string): boolean {
  const paths = new Set([worktreePath]);
  try {
    paths.add(fs.realpathSync(worktreePath));
  } catch {
    // Gone or unreadable: the stored spelling is all there is.
  }
  const stmt = db.prepare(
    `SELECT 1 FROM agents
      WHERE status NOT IN ('stopped', 'dead')
        AND (worktree_path = ? OR cwd = ? OR substr(cwd, 1, length(?)) = ?)
      LIMIT 1`,
  );
  for (const p of paths) {
    const prefix = `${p.replace(/\/+$/, '')}${path.sep}`;
    if (stmt.get(p, p, prefix, prefix) !== undefined) {
      return true;
    }
  }
  return false;
}

/**
 * Removes a stopped/dead agent's worktree unless another live agent owns it or works inside it
 * (a resumed successor, or a second agent started with `--cwd` into it), or removing it would lose
 * work: the same check as `orknex worktrees clean` (ignored files other than `node_modules` and
 * unchanged setup copies, and commits no other local branch has, the HEAD reflog included — `git
 * worktree remove` deletes ignored files and the reflog silently). A tree that cannot be checked is
 * kept. The removal runs under a removal marker taken together with the in-use check
 * (beginWorktreeRemoval), so a start or resume into the tree cannot land between check and removal.
 */
export function cleanupWorktreeUnlessInUse(
  ctx: OrknexContext,
  worktreePath: string | null | undefined,
  branch: string | null | undefined,
): WorktreeCleanupResult | undefined {
  if (!worktreePath) {
    return undefined;
  }
  if (isWorktreeInUse(ctx.db, worktreePath)) {
    return { removed: false, reason: 'in_use' };
  }
  if (fs.existsSync(worktreePath)) {
    let safety: SafetyCheck;
    try {
      if (branch) {
        validateBranchName(branch);
      }
      safety = checkWorktreeSafety(ctx, fs.realpathSync(worktreePath), branch ?? null);
    } catch (err) {
      return { removed: false, reason: 'error', detail: extractGitError(err) };
    }
    // A dirty tree is refused (and reported) by the removal itself.
    if (safety.clean && safety.ignoredKept > 0) {
      return { removed: false, reason: 'ignored_files' };
    }
    if (safety.clean && safety.uniqueCommits > 0) {
      return { removed: false, reason: 'unique_commits' };
    }
  }
  return removeWorktreeExclusively(ctx, worktreePath) ?? { removed: false, reason: 'in_use' };
}

/**
 * `cleanupAgentWorktree` under a removal marker: undefined (nothing removed) when a live agent or an
 * in-flight start/resume works in the tree, or another process is removing it.
 */
export function removeWorktreeExclusively(ctx: OrknexContext, worktreePath: string): WorktreeCleanupResult | undefined {
  const marked = beginWorktreeRemoval(ctx.db, worktreePath, (p) => isWorktreeInUse(ctx.db, p), Date.now());
  if (marked === null) {
    return undefined;
  }
  try {
    return ctx.worktree.cleanupAgentWorktree(worktreePath);
  } finally {
    endWorktreeRemoval(ctx.db, marked);
  }
}

function assertStopSucceeded(failures: string[]): void {
  if (failures.length > 0) {
    throw new OrknexError('TMUX_ERROR', `Cannot stop ${failures.join('; ')}`);
  }
}

/**
 * Mark active DB agent rows whose tmux session no longer exists as `dead` and clean up artifacts.
 */
export function pruneDeadAgents(ctx: OrknexContext, requestId: string): string[] {
  const activeAgents = ctx.db
    .prepare("SELECT * FROM agents WHERE status NOT IN ('stopped', 'dead') ORDER BY created_at ASC")
    .all() as AgentRow[];

  const markedDead: string[] = [];
  for (const agent of activeAgents) {
    if (safeHasSession(ctx, agent.tmux_session) !== false) {
      continue;
    }
    if (markAgentDead(ctx, agent, requestId, ctx.now().toISOString())) {
      markedDead.push(agent.id);
    }
  }
  return markedDead;
}

/** Set only by `resumeAgents` (never part of the validated tool/CLI input). */
export interface ResumeLaunch {
  /** The ended row being continued. */
  from: AgentRow;
  sessionId: string;
  /** The already-resumed parent, or null for a root agent. */
  parent: Pick<AgentRow, 'id' | 'name' | 'depth'> | null;
  /** The role name saved with the ended row; its text travels in the resume note. */
  role?: string;
}

/** Saved on every agent row so a resume reopens it with the same restrictions. */
export const LaunchProfileSchema = z
  .object({
    v: z.literal(1),
    readOnly: z.boolean(),
    webDomains: z.array(z.string()),
    model: z.string().optional(),
    role: z.string().optional(),
    claudeMode: z.enum(['manual', 'auto']).optional(),
  })
  .strict();

function roleOfProfile(launchProfile: string | null): string | null {
  try {
    const parsed = LaunchProfileSchema.safeParse(JSON.parse(launchProfile ?? ''));
    return parsed.success ? (parsed.data.role ?? null) : null;
  } catch {
    return null;
  }
}

/** The role asked for, refused up front when it does not exist or this CLI could never read it. */
function requireRole(ctx: OrknexContext, wanted: string, rule: CliRule): Role {
  const language = ctx.config.language ?? getUiLanguage();
  const role = findRole(ctx.home, wanted, language);
  if (role === null) {
    const names = listRoles(ctx.home, language).map((r) => r.name).join(', ');
    throw new OrknexError(
      'VALIDATION_ERROR',
      pick(`"${wanted}" adında bir rol yok. Var olan roller: ${names}`, `There is no role named "${wanted}". Available roles: ${names}`),
    );
  }
  if (!ruleWiresOrknexMcp(rule, ctx.config).wired) {
    const setup = rule.cli === 'gemini' ? 'ork setup-agy' : rule.cli === 'grok' ? 'ork setup-grok' : null;
    throw new OrknexError(
      'VALIDATION_ERROR',
      setup !== null
        ? pick(`${rule.cli} ajanına henüz rol verilemiyor: mesaj kutusu bağlı değil. Bir kez "${setup}" çalıştır, ya da rolsüz başlat.`, `${rule.cli} agents cannot receive a role yet: their inbox is not connected. Run "${setup}" once, or start without a role.`)
        : pick(`${rule.cli} ajanına rol verilemiyor: bu aracın mesaj kutusu yok.`, `${rule.cli} agents cannot receive a role: this tool has no inbox.`),
    );
  }
  return role;
}

export function startAgent(
  ctx: OrknexContext,
  caller: CallerContext,
  rawInput: unknown,
  requestId: string,
  resume?: ResumeLaunch,
): StartAgentResult {
  if (resume !== undefined && caller.kind !== 'operator') {
    throw new OrknexError('POLICY_DENIED', 'Only the operator can resume agents');
  }
  assertNotReadOnlyCaller(ctx, caller, 'agent_start', requestId);
  const input = parseWithZod(StartAgentInputSchema, rawInput);
  if (input.model !== undefined && input.cli !== 'evren' && input.cli !== 'claude' && input.cli !== 'gemini') {
    throw new OrknexError('VALIDATION_ERROR', 'model is only supported for cli "evren", "claude" and "gemini"');
  }
  if (input.readOnly === true && input.cli === 'grok') {
    // Live-checked on grok 2026-11-26: `--permission-mode dontAsk` refuses unapproved shell commands instead of
    // prompting, but grok's file-edit tool still writes anywhere (also outside cwd and outside an `Edit(...)`
    // allow rule), and the vendor `--sandbox` profiles cannot name a custom report dir without a global
    // sandbox.toml. There is no safe read-only mode, and the bypass flags stay forbidden: refuse.
    throw new OrknexError(
      'VALIDATION_ERROR',
      'readOnly is not supported for cli "grok" (no way to refuse writes outside a report dir without prompting). Start grok normally and give it read/grep-only tasks, or use claude, codex or gemini for read-only reviews',
    );
  }
  if (input.readOnly === true && input.cli !== 'claude' && input.cli !== 'gemini') {
    throw new OrknexError('VALIDATION_ERROR', 'readOnly is only supported for cli "claude" and "gemini" (codex would still run the commands your own codex rules allow, outside its sandbox)');
  }
  if (input.readOnly === true && input.cli === 'codex' && (input.webDomains ?? []).length > 0) {
    throw new OrknexError('VALIDATION_ERROR', 'webDomains is not supported for codex (its read-only sandbox has no network)');
  }
  if (input.webDomains !== undefined && input.readOnly !== true) {
    throw new OrknexError('VALIDATION_ERROR', 'webDomains requires readOnly');
  }
  if (caller.kind === 'agent' && (input.webDomains ?? []).length > 0) {
    // A web domain is an exfiltration channel for what a read-only child reads: only the operator picks it.
    writeAuditLog(ctx.db, {
      requestId,
      callerId: caller.id,
      action: 'agent_start',
      outcome: 'denied',
      errorCode: 'POLICY_DENIED',
      meta: { reason: 'agent_web_domains', cli: input.cli },
    });
    throw new OrknexError('POLICY_DENIED', 'Only the operator may grant web domains; start the read-only agent without webDomains');
  }

  let canonicalCwd: string;
  try {
    canonicalCwd = assertAllowedDir(input.cwd, ctx.config);
  } catch (err) {
    if (err instanceof OrknexError && err.code === 'DIR_NOT_ALLOWED') {
      writeAuditLog(ctx.db, {
        requestId,
        callerId: caller.id,
        action: 'agent_start',
        outcome: 'denied',
        errorCode: err.code,
        meta: { cwd: input.cwd, cli: input.cli },
      });
    }
    throw err;
  }

  if (caller.kind === 'agent' && resume === undefined) {
    const projectRoot = callerProjectRoot(ctx.db, caller.id);
    if (projectRoot === null || !isInsideDir(projectRoot, canonicalCwd)) {
      writeAuditLog(ctx.db, {
        requestId,
        callerId: caller.id,
        action: 'agent_start',
        outcome: 'denied',
        errorCode: 'OUTSIDE_PROJECT',
        meta: { cwd: canonicalCwd, cli: input.cli },
      });
      throw new OrknexError(
        'OUTSIDE_PROJECT',
        `An agent may start helpers only inside its own project (${projectRoot ?? 'unknown'}); ask the operator to start an agent in ${canonicalCwd}`,
      );
    }
    // A planted `.git` file (`gitdir: <other repo>`) inside the project must not move the child into another project.
    const derivedRoot = deriveProjectRoot(canonicalCwd);
    if (!isInsideDir(projectRoot, derivedRoot)) {
      writeAuditLog(ctx.db, {
        requestId,
        callerId: caller.id,
        action: 'agent_start',
        outcome: 'denied',
        errorCode: 'OUTSIDE_PROJECT',
        meta: { cwd: canonicalCwd, cli: input.cli, reason: 'derived_project_root' },
      });
      throw new OrknexError(
        'OUTSIDE_PROJECT',
        `The project of ${canonicalCwd} resolves to ${derivedRoot}, outside your own project (${projectRoot}); ask the operator to start an agent there`,
      );
    }
  }

  pruneDeadAgents(ctx, requestId);

  // idempotencyKey is scoped to the caller (the would-be parent), like messages.from_key,
  // so two callers reusing the same key never receive each other's agent.
  let parentId = caller.kind === 'agent' ? caller.id : null;
  let depth = caller.kind === 'agent' ? caller.depth + 1 : 0;
  let parentLabel: string = caller.label;
  if (resume?.parent) {
    parentId = resume.parent.id;
    depth = resume.parent.depth + 1;
    parentLabel = resume.parent.name;
  }
  const findIdempotentAgent = (key: string): AgentRow | undefined =>
    ctx.db
      .prepare(
        `SELECT *
         FROM agents
         WHERE idempotency_key = ? AND parent_id IS ? AND status NOT IN ('stopped', 'dead')
         LIMIT 1`,
      )
      .get(key, parentId) as AgentRow | undefined;

  if (input.idempotencyKey !== undefined) {
    const existing = findIdempotentAgent(input.idempotencyKey);

    if (existing) {
      writeAuditLog(ctx.db, {
        requestId,
        callerId: caller.id,
        action: 'agent_start',
        targetId: existing.id,
        outcome: 'ok',
        meta: {
          name: existing.name,
          cli: existing.cli,
          deduplicated: true,
        },
      });
      return {
        agentId: existing.id,
        name: existing.name,
        parentId: existing.parent_id,
        depth: existing.depth,
        cli: existing.cli,
        cwd: existing.cwd,
        worktreePath: existing.worktree_path,
        worktreeBranch: existing.worktree_branch,
        status: existing.status,
        tmuxAttachCmd: formatAttachCmd(ctx.config.tmuxSocket, existing.tmux_session),
        deduplicated: true,
      };
    }
  }

  if (depth > ctx.config.limits.maxDepth) {
    writeAuditLog(ctx.db, {
      requestId,
      callerId: caller.id,
      action: 'agent_start',
      outcome: 'denied',
      errorCode: 'LIMIT_EXCEEDED',
      meta: { depth, maxDepth: ctx.config.limits.maxDepth },
    });
    throw new OrknexError(
      'LIMIT_EXCEEDED',
      `Max agent depth (${ctx.config.limits.maxDepth}) exceeded at depth ${depth}`,
    );
  }

  const activeCountRow = ctx.db
    .prepare("SELECT COUNT(*) AS count FROM agents WHERE status NOT IN ('stopped', 'dead')")
    .get() as { count: number };

  if (activeCountRow.count >= ctx.config.limits.maxAgents) {
    writeAuditLog(ctx.db, {
      requestId,
      callerId: caller.id,
      action: 'agent_start',
      outcome: 'denied',
      errorCode: 'LIMIT_EXCEEDED',
      meta: { activeAgents: activeCountRow.count, maxAgents: ctx.config.limits.maxAgents },
    });
    throw new OrknexError(
      'LIMIT_EXCEEDED',
      `Max active agents (${ctx.config.limits.maxAgents}) reached`,
    );
  }

  if (input.name !== undefined) {
    const conflict = ctx.db
      .prepare("SELECT id FROM agents WHERE name = ? AND status NOT IN ('stopped', 'dead') LIMIT 1")
      .get(input.name) as { id: string } | undefined;

    if (conflict) {
      writeAuditLog(ctx.db, {
        requestId,
        callerId: caller.id,
        action: 'agent_start',
        targetId: conflict.id,
        outcome: 'denied',
        errorCode: 'NAME_CONFLICT',
        meta: { name: input.name },
      });
      throw new OrknexError('NAME_CONFLICT', `Active agent already exists with name "${input.name}"`);
    }
  }

  const agentId = generateAgentId();
  // Slot, name and idempotency key are reserved before any worktree, identity file or tmux session
  // exists, so a concurrent start can neither take the same last slot nor launch a duplicate.
  let reservation: StartReservation;
  try {
    reservation = reserveAgentStart(ctx.db, {
      agentId,
      parentId,
      idempotencyKey: input.idempotencyKey,
      name: input.name,
      cwd: canonicalCwd,
      maxAgents: ctx.config.limits.maxAgents,
      nowMs: ctx.now().getTime(),
    });
  } catch (err) {
    if (err instanceof OrknexError) {
      writeAuditLog(ctx.db, {
        requestId,
        callerId: caller.id,
        action: 'agent_start',
        outcome: 'denied',
        errorCode: err.code,
        meta: { cli: input.cli, ...(input.name !== undefined ? { name: input.name } : {}), reservation: true },
      });
    }
    throw err;
  }
  if (!reservation.reserved) {
    const ex = reservation.existing;
    writeAuditLog(ctx.db, {
      requestId,
      callerId: caller.id,
      action: 'agent_start',
      targetId: ex.id,
      outcome: 'ok',
      meta: { name: ex.name, cli: ex.cli, deduplicated: true },
    });
    return {
      agentId: ex.id,
      name: ex.name,
      parentId: ex.parent_id,
      depth: ex.depth,
      cli: ex.cli,
      cwd: ex.cwd,
      worktreePath: ex.worktree_path,
      worktreeBranch: ex.worktree_branch,
      status: ex.status,
      tmuxAttachCmd: formatAttachCmd(ctx.config.tmuxSocket, ex.tmux_session),
      deduplicated: true,
    };
  }
  try {
    return launchReserved();
  } finally {
    // Already gone after a successful insert (released in that transaction); any failure frees the slot.
    releaseStartReservation(ctx.db, agentId);
  }

  function launchReserved(): StartAgentResult {
    const rule = loadCliRule(input.cli, ctx.home);
    // A resumed agent keeps its role name even if the role was deleted since.
    const role = resume === undefined && input.role !== undefined ? requireRole(ctx, input.role, rule) : undefined;
    const roleName = resume !== undefined ? resume.role : role?.name;
    let evrenLaunch: EvrenLaunchParams | undefined;
    if (input.cli === 'evren') {
      try {
        evrenLaunch = resolveEvrenLaunch(ctx, input.model);
      } catch (err) {
        writeAuditLog(ctx.db, {
          requestId,
          callerId: caller.id,
          action: 'agent_start',
          outcome: 'denied',
          errorCode: err instanceof OrknexError ? err.code : 'VALIDATION_ERROR',
          meta: { cli: input.cli },
        });
        throw err;
      }
    }
    const name = input.name ?? agentId;
    const tmuxSession = `orknex-${agentId}`;
    const sessionToken = generateSessionToken();
    const tokenHash = hashToken(sessionToken);

    let agentCwd = canonicalCwd;
    let worktreePath: string | null = null;
    let worktreeBranch: string | null = null;
    let worktreeRepoRoot: string | null = null;
    let worktreeBaseSha: string | null = null;
    if (resume !== undefined) {
      // The worktree (reattached by the caller, who also cleans it up on failure) keeps its path.
      worktreePath = resume.from.worktree_path;
      worktreeBranch = resume.from.worktree_branch;
      worktreeBaseSha = resume.from.worktree_base_sha ?? null;
    }

    if (input.worktree !== undefined && input.worktree !== false) {
      try {
        const wt = ctx.worktree.createAgentWorktree({
          repoDir: canonicalCwd,
          agentId,
          branchName: typeof input.worktree === 'string' ? input.worktree : undefined,
          config: ctx.config,
        });
        agentCwd = wt.worktreePath;
        worktreePath = wt.worktreePath;
        worktreeBranch = wt.branchName;
        worktreeRepoRoot = wt.repoRoot;
        worktreeBaseSha = wt.baseSha ?? null;
      } catch (err) {
        const errorCode = err instanceof OrknexError ? err.code : 'VALIDATION_ERROR';
        writeAuditLog(ctx.db, {
          requestId,
          callerId: caller.id,
          action: 'agent_start',
          outcome: errorCode === 'DIR_NOT_ALLOWED' ? 'denied' : 'error',
          errorCode,
          meta: { name, cli: input.cli, cwd: canonicalCwd },
        });
        throw err;
      }
    }

    // Operator-configured setup of the fresh worktree (never read from the repo). A failure keeps the
    // worktree for inspection: it is not rolled back.
    let setupEnv: Record<string, string> = {};
    let worktreePort: number | null = null;
    if (resume !== undefined && typeof resume.from.worktree_port === 'number') {
      // The resumed agent continues in the same worktree, so it keeps the port its setup was given, unless a
      // live agent was handed that port while this one was stopped: then it gets a fresh one from the range.
      const oldPort = resume.from.worktree_port;
      const livePorts = (
        ctx.db
          .prepare(
            "SELECT worktree_port FROM agents WHERE worktree_port IS NOT NULL AND status NOT IN ('stopped', 'dead')",
          )
          .all() as Array<{ worktree_port: number }>
      ).map((r) => r.worktree_port);
      worktreePort = livePorts.includes(oldPort)
        ? allocateWorktreePort(ctx.config.worktreeSetupPortRange ?? DEFAULT_WORKTREE_SETUP_PORT_RANGE, livePorts)
        : oldPort;
      setupEnv = { ORKNEX_PORT: String(worktreePort) };
    }
    if (resume === undefined && worktreePath !== null && worktreeRepoRoot !== null) {
      const setup = findWorktreeSetup(ctx.config, worktreeRepoRoot);
      if (setup !== null) {
        try {
          const reservedPorts = (
            ctx.db
              .prepare(
                "SELECT worktree_port FROM agents WHERE worktree_port IS NOT NULL AND status NOT IN ('stopped', 'dead')",
              )
              .all() as Array<{ worktree_port: number }>
          ).map((r) => r.worktree_port);
          const result = runWorktreeSetup({
            entry: setup,
            repoRoot: worktreeRepoRoot,
            worktreePath,
            config: ctx.config,
            logger: ctx.logger,
            requestId,
            agentId,
            reservedPorts,
          });
          setupEnv = result.env;
          worktreePort = result.port;
          writeAuditLog(ctx.db, {
            requestId,
            callerId: caller.id,
            action: 'worktree_setup',
            targetId: agentId,
            outcome: 'ok',
            meta: { copied: result.copied, skipped: result.skipped.length, steps: result.steps, port: result.port },
          });
        } catch (err) {
          const errorCode = err instanceof OrknexError ? err.code : 'INTERNAL_ERROR';
          writeAuditLog(ctx.db, {
            requestId,
            callerId: caller.id,
            action: 'worktree_setup',
            targetId: agentId,
            outcome: 'error',
            errorCode,
            meta:
              err instanceof WorktreeSetupError
                ? { stage: err.stage, ...err.progress, worktreeKept: true, worktreePath, worktreeBranch }
                : { worktreeKept: true, worktreePath, worktreeBranch },
          });
          writeAuditLog(ctx.db, {
            requestId,
            callerId: caller.id,
            action: 'agent_start',
            outcome: 'error',
            errorCode,
            meta: { name, cli: input.cli, cwd: canonicalCwd, worktreeSetup: 'failed', worktreePath, worktreeBranch },
          });
          throw err;
        }
      }
    }

    // Once, here: list/status/panel never run git, they read this column.
    const projectRoot = resume?.from.project_root ?? deriveProjectRoot(agentCwd);

    const cleanupWorktreeOnFailure = (): void => {
      if (resume !== undefined) {
        return;
      }
      if (worktreePath && worktreeBranch && worktreeRepoRoot) {
        ctx.worktree.rollbackAgentWorktree({
          repoRoot: worktreeRepoRoot,
          worktreePath,
          branchName: worktreeBranch,
        });
      } else if (worktreePath) {
        ctx.worktree.cleanupAgentWorktree(worktreePath);
      }
    };

    const mcpConfigPath = writeAgentMcpConfig({
      home: ctx.home,
      agentId,
      sessionToken,
      nodePath: ctx.nodePath,
      mcpScriptPath: ctx.mcpScriptPath,
    });

    let readOnlyLaunch: ReadOnlyLaunchParams | undefined;
    if (input.readOnly === true) {
      // Outside the repo, so a read-only agent never writes into the project it analyses.
      const outDir = path.join(ctx.home, 'out', agentId);
      fs.mkdirSync(outDir, { recursive: true, mode: 0o700 });
      readOnlyLaunch = {
        cwd: agentCwd,
        outDir: fs.realpathSync(outDir),
        webDomains: (input.webDomains ?? []).map((d) => d.toLowerCase()),
        ...(input.cli === 'gemini' ? { geminiDenyMcpServers: listAgyMcpServers() } : {}),
      };
    }
    const configuredModes = ctx.config.permissions.claudeMode ?? DEFAULT_CLAUDE_MODE;
    const claudeMode =
      input.cli === 'claude' && readOnlyLaunch === undefined
        ? configuredModes[depth === 0 ? 'root' : 'child']
        : undefined;
    const cliSessionId =
      resume?.sessionId ?? (input.cli === 'claude' || input.cli === 'grok' ? crypto.randomUUID() : null);
    const launchProfile = JSON.stringify(
      LaunchProfileSchema.parse({
        v: 1,
        readOnly: readOnlyLaunch !== undefined,
        webDomains: readOnlyLaunch?.webDomains ?? [],
        ...(input.model !== undefined ? { model: input.model } : {}),
        ...(roleName !== undefined ? { role: roleName } : {}),
        ...(input.cli === 'claude' ? { claudeMode: claudeMode ?? 'manual' } : {}),
      }),
    );
    let launch: { command: string; args: string[]; env: Record<string, string> };
    try {
      launch = buildLaunchCommand(
        rule,
        {
          name,
          agentId,
          parentLabel,
          mcpConfigPath,
          mcpCommand: ctx.nodePath,
          mcpEntry: ctx.mcpScriptPath,
          orknexHome: ctx.home,
          ...(evrenLaunch !== undefined ? { evren: evrenLaunch } : {}),
          ...(input.cli === 'claude' && input.model !== undefined ? { claudeModel: input.model } : {}),
          ...(input.cli === 'gemini' && input.model !== undefined ? { geminiModel: input.model } : {}),
          ...(input.cli === 'gemini' ? { agyLogFile: prepareAgyLog(ctx.home, agentId) } : {}),
          ...(claudeMode !== undefined ? { claudeMode } : {}),
          ...(input.cli === 'claude' && ctx.config.claude?.settingSources !== undefined
            ? { claudeSettingSources: ctx.config.claude.settingSources }
            : {}),
          ...(readOnlyLaunch !== undefined ? { readOnly: readOnlyLaunch } : {}),
          ...(resume !== undefined
            ? { resumeSessionId: resume.sessionId }
            : cliSessionId !== null
              ? { sessionId: cliSessionId }
              : {}),
        },
        ctx.config.permissions.autoAllowMcpTools,
      );
    } catch (err) {
      removeAgentMcpConfig(mcpConfigPath);
      cleanupWorktreeOnFailure();
      writeAuditLog(ctx.db, {
        requestId,
        callerId: caller.id,
        action: 'agent_start',
        outcome: 'denied',
        errorCode: err instanceof OrknexError ? err.code : 'POLICY_DENIED',
        meta: { name, cli: input.cli },
      });
      throw err;
    }

    try {
      ctx.tmux.newSession({
        session: tmuxSession,
        cwd: agentCwd,
        cols: rule.tmuxSize.cols,
        rows: rule.tmuxSize.rows,
        command: launch.command,
        args: launch.args,
        ...(Object.keys(launch.env).length + Object.keys(setupEnv).length > 0
          ? { env: { ...launch.env, ...setupEnv } }
          : {}),
        statusLabel: `${name} (${input.cli})`,
      });
    } catch (err) {
      removeAgentMcpConfig(mcpConfigPath);
      cleanupWorktreeOnFailure();
      writeAuditLog(ctx.db, {
        requestId,
        callerId: caller.id,
        action: 'agent_start',
        outcome: 'error',
        errorCode: err instanceof OrknexError ? err.code : 'TMUX_ERROR',
        meta: { name, cli: input.cli, tmuxSession },
      });
      throw err;
    }

    const nowIso = ctx.now().toISOString();
    let notesMessageId: string | undefined;
    try {
      const insertOutcome = ctx.db.transaction((): { deduplicated: true; existing: AgentRow } | { deduplicated: false } => {
        releaseStartReservation(ctx.db, agentId);
        if (input.idempotencyKey !== undefined) {
          const txExisting = findIdempotentAgent(input.idempotencyKey);
          if (txExisting) {
            return { deduplicated: true, existing: txExisting };
          }
        }

        if (parentId !== null) {
          const activeParent = ctx.db
            .prepare("SELECT 1 FROM agents WHERE id = ? AND status NOT IN ('stopped', 'dead')")
            .get(parentId);
          if (!activeParent) {
            throw new OrknexError('AGENT_NOT_ACTIVE', 'The parent agent is no longer active');
          }
        }

        if (
          resume !== undefined &&
          ctx.db
            .prepare("SELECT 1 FROM agents WHERE resumed_from = ? AND status NOT IN ('stopped', 'dead')")
            .get(resume.from.id)
        ) {
          throw new OrknexError('NAME_CONFLICT', pick(`"${resume.from.name}" zaten geri getirildi`, `"${resume.from.name}" has already been resumed`));
        }

        const txCountRow = ctx.db
          .prepare("SELECT COUNT(*) AS count FROM agents WHERE status NOT IN ('stopped', 'dead')")
          .get() as { count: number };
        if (txCountRow.count >= ctx.config.limits.maxAgents) {
          throw new OrknexError(
            'LIMIT_EXCEEDED',
            `Max active agents (${ctx.config.limits.maxAgents}) reached`,
          );
        }

        ctx.db
          .prepare(
            `INSERT INTO agents (
               id,
               name,
               parent_id,
               depth,
               cli,
               cwd,
               tmux_session,
               token_hash,
               status,
               idempotency_key,
               mcp_config_path,
               max_runtime_sec,
               last_state_at,
               last_woken_at,
               last_notified_at,
               created_at,
               stopped_at,
               worktree_path,
               worktree_branch,
               cli_session_id,
               launch_profile,
               resumed_from,
               worktree_base_sha,
               project_root,
               worktree_port
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'starting', ?, ?, ?, ?, NULL, NULL, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            agentId,
            name,
            parentId,
            depth,
            input.cli,
            agentCwd,
            tmuxSession,
            tokenHash,
            input.idempotencyKey ?? null,
            mcpConfigPath,
            ctx.config.limits.maxRuntimeSec,
            nowIso,
            nowIso,
            worktreePath,
            worktreeBranch,
            cliSessionId,
            launchProfile,
            resume?.from.id ?? null,
            worktreeBaseSha,
            projectRoot,
            worktreePort,
          );
        if (role !== undefined) {
          // The agent's first message; the normal reconcile wakes it once its input box is idle.
          insertSystemMessage(ctx, agentId, roleMessage(role), roleMessageKey(agentId), nowIso);
        }
        const notes = listNotes(ctx, projectRoot);
        if (notes.length > 0 && ruleWiresOrknexMcp(rule, ctx.config).wired) {
          notesMessageId = insertNotesMessage(ctx, agentId, notes, `notes-${agentId}`);
        }
        return { deduplicated: false };
      }).immediate();

      if (insertOutcome.deduplicated) {
        try {
          ctx.tmux.killSession(tmuxSession);
        } catch {
          // Best-effort cleanup of duplicate tmux session.
        }
        removeAgentMcpConfig(mcpConfigPath);
        cleanupWorktreeOnFailure();
        const ex = insertOutcome.existing;
        writeAuditLog(ctx.db, {
          requestId,
          callerId: caller.id,
          action: 'agent_start',
          targetId: ex.id,
          outcome: 'ok',
          meta: {
            name: ex.name,
            cli: ex.cli,
            deduplicated: true,
          },
        });
        return {
          agentId: ex.id,
          name: ex.name,
          parentId: ex.parent_id,
          depth: ex.depth,
          cli: ex.cli,
          cwd: ex.cwd,
          worktreePath: ex.worktree_path,
          worktreeBranch: ex.worktree_branch,
          status: ex.status,
          tmuxAttachCmd: formatAttachCmd(ctx.config.tmuxSocket, ex.tmux_session),
          deduplicated: true,
        };
      }
    } catch (err) {
      try {
        ctx.tmux.killSession(tmuxSession);
      } catch {
        // Best-effort cleanup of newly spawned session after DB failure.
      }
      removeAgentMcpConfig(mcpConfigPath);
      cleanupWorktreeOnFailure();
      if (err instanceof OrknexError && err.code === 'LIMIT_EXCEEDED') {
        writeAuditLog(ctx.db, {
          requestId,
          callerId: caller.id,
          action: 'agent_start',
          outcome: 'denied',
          errorCode: 'LIMIT_EXCEEDED',
          meta: { maxAgents: ctx.config.limits.maxAgents },
        });
      }

      if (err instanceof OrknexError && err.code === 'AGENT_NOT_ACTIVE') {
        writeAuditLog(ctx.db, {
          requestId,
          callerId: caller.id,
          action: 'agent_start',
          outcome: 'denied',
          errorCode: err.code,
          meta: { parentId, name },
        });
      }

      if (isUniqueConstraintError(err)) {
        if (input.idempotencyKey !== undefined) {
          const raceExisting = findIdempotentAgent(input.idempotencyKey);

          if (raceExisting) {
            writeAuditLog(ctx.db, {
              requestId,
              callerId: caller.id,
              action: 'agent_start',
              targetId: raceExisting.id,
              outcome: 'ok',
              meta: {
                name: raceExisting.name,
                cli: raceExisting.cli,
                deduplicated: true,
              },
            });
            return {
              agentId: raceExisting.id,
              name: raceExisting.name,
              parentId: raceExisting.parent_id,
              depth: raceExisting.depth,
              cli: raceExisting.cli,
              cwd: raceExisting.cwd,
              worktreePath: raceExisting.worktree_path,
              worktreeBranch: raceExisting.worktree_branch,
              status: raceExisting.status,
              tmuxAttachCmd: formatAttachCmd(ctx.config.tmuxSocket, raceExisting.tmux_session),
              deduplicated: true,
            };
          }
        }

        if (input.name !== undefined) {
          const nameConflict = ctx.db
            .prepare("SELECT id FROM agents WHERE name = ? AND status NOT IN ('stopped', 'dead') LIMIT 1")
            .get(input.name) as { id: string } | undefined;
          if (nameConflict) {
            writeAuditLog(ctx.db, {
              requestId,
              callerId: caller.id,
              action: 'agent_start',
              targetId: nameConflict.id,
              outcome: 'denied',
              errorCode: 'NAME_CONFLICT',
              meta: { name: input.name },
            });
            throw new OrknexError('NAME_CONFLICT', `Active agent already exists with name "${input.name}"`);
          }
        }
      }

      throw err;
    }

    writeAuditLog(ctx.db, {
      requestId,
      callerId: caller.id,
      action: 'agent_start',
      targetId: agentId,
      outcome: 'ok',
      meta: {
        name,
        parentId,
        depth,
        cli: input.cli,
        ...(evrenLaunch !== undefined ? { model: evrenLaunch.model } : {}),
        ...(resume !== undefined ? { resumedFrom: resume.from.id } : {}),
        ...(roleName !== undefined ? { role: roleName } : {}),
        ...(readOnlyLaunch !== undefined
          ? { readOnly: true, outDir: readOnlyLaunch.outDir, webDomains: readOnlyLaunch.webDomains }
          : {}),
        cwd: agentCwd,
        worktreePath,
        worktreeBranch,
        deduplicated: false,
      },
    });

    ctx.logger.info('agent_start', {
      requestId,
      agentId,
      name,
      depth,
      cli: input.cli,
    });

    return {
      agentId,
      name,
      parentId,
      depth,
      cli: input.cli,
      cwd: agentCwd,
      worktreePath,
      worktreeBranch,
      status: 'starting',
      tmuxAttachCmd: formatAttachCmd(ctx.config.tmuxSocket, tmuxSession),
      deduplicated: false,
      ...(roleName !== undefined ? { role: roleName } : {}),
      ...(readOnlyLaunch !== undefined ? { outDir: readOnlyLaunch.outDir } : {}),
      ...(claudeMode === 'auto' ? { notice: claudeAutoModeNotice() } : {}),
      ...(notesMessageId !== undefined ? { notesMessageId } : {}),
    };
  }
}

/** Told to the operator once per start of a Claude agent in auto mode. */
export function claudeAutoModeNotice(): string {
  return pick(
    'Bu Claude ajanı otomatik onay modunda çalışır: komutlar sana sorulmadan çalışır, riskli işlemleri Claude Code güvenlik denetimi durdurur.',
    'This Claude agent runs in auto-approval mode: commands run without asking you; Claude Code\'s safety check stops risky actions.',
  );
}

// Quota is an account signal, not a reason to broaden the worker's access.
// Probe before taking SQLite's write lock. The insert rechecks eligibility under it.
function quotaTargets(ctx: OrknexContext, source: AgentRow, getRule: (cli: string) => CliRule): AgentRow[] {
  const candidates = ctx.db.prepare(`
    SELECT a.* FROM agents a
    WHERE a.id != ? AND a.parent_id IS ? AND a.project_root = ? AND a.cli != ?
      AND a.status = 'idle' AND a.limit_notice IS NULL AND a.limit_seen_at IS NULL
      AND a.resume_pending_mode IS NULL AND a.stop_retry_reason IS NULL
      AND NOT EXISTS (SELECT 1 FROM messages m WHERE m.to_agent_id = a.id AND m.status = 'pending')
      AND NOT EXISTS (SELECT 1 FROM agents child WHERE child.parent_id = a.id AND child.status NOT IN ('dead','stopped'))
    ORDER BY (a.cwd = ?) DESC, a.last_state_at, a.id LIMIT ?
  `).all(source.id, source.parent_id, source.project_root ?? null, source.cli, source.cwd, ctx.config.limits.maxAgents) as AgentRow[];
  function profile(row: AgentRow) {
    try {
      return LaunchProfileSchema.parse(JSON.parse(row.launch_profile ?? ''));
    } catch {
      return null;
    }
  }
  const original = profile(source);
  if (!original) return [];
  return candidates.filter((target) => {
    const next = profile(target);
    if (!next || next.readOnly !== original.readOnly ||
        next.webDomains.some((domain) => !original.webDomains.includes(domain))) return false;
    const rule = getRule(target.cli);
    if (!ruleWiresOrknexMcp(rule, ctx.config).wired) return false;
    const probe = probeAgentPane(ctx, target.tmux_session);
    if (!probe.readable || !probe.hasSession || detectLimitNotice(probe.paneText, rule)) return false;
    const ageSec = (ctx.now().getTime() - Date.parse(target.created_at)) / 1000;
    return ageSec <= target.max_runtime_sec &&
      classifyScreen({ paneText: probe.paneText, hasSession: true, dbStatus: target.status, rule, ageSec }) === 'idle';
  });
}

export function reconcileAndWake(ctx: OrknexContext, requestId: string): ReconcileResult {
  const activeAgents = ctx.db
    .prepare("SELECT * FROM agents WHERE status NOT IN ('stopped', 'dead') ORDER BY depth ASC, created_at ASC")
    .all() as (AgentRow & { stop_retry_reason: string | null })[];

  const ruleCache = new Map<string, CliRule>();
  const getRule = (cli: string): CliRule => {
    const cached = ruleCache.get(cli);
    if (cached) {
      return cached;
    }
    const loaded = loadCliRule(cli, ctx.home);
    ruleCache.set(cli, loaded);
    return loaded;
  };

  let reconciled = 0;
  const woken: string[] = [];
  const markedDead: string[] = [];
  const attemptedStopIds = new Set<string>();

  for (const agent of activeAgents) {
    if (attemptedStopIds.has(agent.id)) {
      continue;
    }

    if (agent.stop_retry_reason !== null) {
      stopAgentCascade(ctx, agent, 'system', requestId, agent.stop_retry_reason, attemptedStopIds);
      continue;
    }

    const rule = getRule(agent.cli);
    const probe = probeAgentPane(ctx, agent.tmux_session);
    if (!probe.readable) {
      // Unknown tmux state: never mark dead or send keys on a guess; retry on the next reconcile.
      ctx.logger.warn('reconcile_pane_unreadable', {
        requestId,
        agentId: agent.id,
        name: agent.name,
        message: probe.error,
      });
      continue;
    }
    const { hasSession, paneText } = probe;
    const now = ctx.now();
    const nowIso = now.toISOString();
    const ageSec = Math.max(0, (now.getTime() - Date.parse(agent.created_at)) / 1000);

    const nextStatus = classifyScreen({
      paneText,
      hasSession,
      dbStatus: agent.status,
      rule,
      ageSec,
    });

    let doneClaim: DoneClaim | null = null;
    if (nextStatus !== agent.status) {
      reconciled += 1;
      if (nextStatus === 'dead') {
        if (markAgentDead(ctx, agent, requestId, nowIso)) {
          markedDead.push(agent.id);
        }
        continue;
      }

      const blocked = detectLimitNotice(paneText, rule) !== null;
      const written = writeObservedStatus(ctx.db, agent, nextStatus, nowIso, doneClaimer(ctx, agent.id, now, blocked));
      if (!written.written) {
        // Stopped concurrently, or another observer (a second tracker, a screen read, a send) already
        // wrote a newer status: never resurrect it, and leave this transition's alerts to that writer.
        continue;
      }
      doneClaim = written.doneClaim;
      agent.status = nextStatus;
      agent.last_state_at = nowIso;
    }

    const limitNotice = detectLimitNotice(paneText, rule);
    syncLimitNotice(ctx, agent, limitNotice, requestId, nowIso, () => quotaTargets(ctx, agent, getRule));

    notifyDoneClaimed(ctx, agent, doneClaim);

    // A resume whose mode was not verified in time: verified now if the input box is up and the
    // footer shows no looser mode than the launch asked for. Until then nothing wakes the agent.
    if (agent.resume_pending_mode !== null && agent.resume_pending_mode !== undefined) {
      const expectedMode = agent.resume_pending_mode;
      if (
        (nextStatus === 'idle' || nextStatus === 'busy') &&
        (expectedMode === 'manual' || expectedMode === 'auto' || expectedMode === 'default') &&
        forbiddenModeOnScreen(agent.cli, expectedMode, paneText) === null
      ) {
        const cleared = ctx.db
          .prepare(
            "UPDATE agents SET resume_pending_mode = NULL WHERE id = ? AND resume_pending_mode IS NOT NULL AND status NOT IN ('stopped', 'dead')",
          )
          .run(agent.id);
        if (cleared.changes > 0) {
          agent.resume_pending_mode = null;
          writeAuditLog(ctx.db, {
            requestId,
            callerId: 'system',
            action: 'resume_verified',
            targetId: agent.id,
            outcome: 'ok',
            meta: { name: agent.name, mode: expectedMode },
          });
        }
      }
    }
    const resumePending = agent.resume_pending_mode !== null && agent.resume_pending_mode !== undefined;

    if (nextStatus === 'waiting_approval') {
      maybeNotifyApproval(ctx, agent, now);
      maybeEnqueueApproval(ctx, agent, now);
      maybeAlertParentOfApproval(ctx, agent, redactSecrets(paneText).text, requestId, now);
    }

    if (ageSec > agent.max_runtime_sec) {
      if (ctx.config.limits.onRuntimeExceeded === 'stop') {
        stopAgentCascade(ctx, agent, 'system', requestId, 'runtime_exceeded', attemptedStopIds);
        continue;
      }

      const shouldNotifyRuntime = ctx.db.transaction((): boolean => {
        const alreadyNotified = ctx.db
          .prepare(
            "SELECT 1 FROM audit_log WHERE action = 'runtime_exceeded_notified' AND target_id = ? LIMIT 1",
          )
          .get(agent.id);
        if (alreadyNotified) {
          return false;
        }
        writeAuditLog(ctx.db, {
          requestId,
          callerId: 'system',
          action: 'runtime_exceeded_notified',
          targetId: agent.id,
          outcome: 'ok',
          meta: {
            name: agent.name,
            maxRuntimeSec: agent.max_runtime_sec,
          },
        });
        return true;
      }).immediate();

      if (shouldNotifyRuntime && ctx.config.notifications.macos) {
        ctx.notifier.notify(
          pick('Orknex: süre aşıldı', 'Orknex: time limit exceeded'),
          pick(
            `${agent.name} en fazla çalışma süresini aştı (${agent.max_runtime_sec} sn)`,
            `${agent.name} exceeded its maximum run time (${agent.max_runtime_sec} s)`,
          ),
        );
      }
    }

    if (nextStatus === 'idle' && !resumePending) {
      const wakeDecision = ctx.db.transaction((): {
        hasDeferred: boolean;
        shouldNudge: boolean;
        prevLastWokenAt: string | null;
      } => {
        const current = ctx.db
          .prepare('SELECT last_woken_at, limit_notice, limit_seen_at FROM agents WHERE id = ?')
          .get(agent.id) as
          | Pick<AgentRow, 'last_woken_at' | 'limit_notice' | 'limit_seen_at'>
          | undefined;
        // A limit notice just appeared and is still being confirmed: do not type into it.
        if (current !== undefined && (current.limit_notice || current.limit_seen_at)) {
          return { hasDeferred: false, shouldNudge: false, prevLastWokenAt: null };
        }
        const deferred = ctx.db
          .prepare(
            `SELECT id
             FROM messages
             WHERE to_agent_id = ? AND status = 'pending' AND wake_status IN ${REWAKE_WAKE_STATUSES_SQL}
             LIMIT 1`,
          )
          .get(agent.id) as { id: string } | undefined;

        if (!deferred) {
          return { hasDeferred: false, shouldNudge: false, prevLastWokenAt: null };
        }

        const prevLastWokenAt = current?.last_woken_at ?? null;

        if (
          isOutsideWakeDebounce(
            prevLastWokenAt,
            ctx.config.limits.wakeDebounceSec,
            now,
          )
        ) {
          ctx.db.prepare('UPDATE agents SET last_woken_at = ? WHERE id = ?').run(nowIso, agent.id);
          return { hasDeferred: true, shouldNudge: true, prevLastWokenAt };
        }

        return { hasDeferred: true, shouldNudge: false, prevLastWokenAt };
      }).immediate();

      if (wakeDecision.hasDeferred) {
        if (wakeDecision.shouldNudge) {
          try {
            ctx.tmux.sendWakeNudge({
              session: agent.tmux_session,
              text: rule.wakeNudge,
              requestId,
              submitDelayMs: rule.submitDelayMs,
              blockIf: (paneText, stage, styled) => wakeBlockedAt(paneText, rule, stage, styled),
              isFeedbackSurvey: (paneText) => showsGeminiSurvey(paneText, rule),
              claimSurveySkip: () => claimSurveySkip(ctx, requestId, 'system', agent.id, rule.cli),
            });
            ctx.db
              .prepare(
                `UPDATE messages
                 SET wake_status = 'sent'
                 WHERE to_agent_id = ? AND status = 'pending' AND wake_status IN ${REWAKE_WAKE_STATUSES_SQL}`,
              )
              .run(agent.id);
            woken.push(agent.id);
          } catch (wakeErr) {
            if (wakeErr instanceof OrknexError && wakeErr.code === 'WAKE_BLOCKED') {
              // An approval prompt came up: the messages wait as blocked_approval (not a tmux error),
              // and last_woken_at stays so the debounce applies before the next attempt.
              ctx.db
                .prepare(
                  `UPDATE messages SET wake_status = 'blocked_approval'
                   WHERE to_agent_id = ? AND status = 'pending' AND wake_status IN ${REWAKE_WAKE_STATUSES_SQL}`,
                )
                .run(agent.id);
              continue;
            }
            // Unknown (tmux error) counts as alive: only a definitive "no session" marks dead.
            const stillAlive = safeHasSession(ctx, agent.tmux_session) !== false;
            if (!stillAlive) {
              if (markAgentDead(ctx, agent, requestId, nowIso)) {
                markedDead.push(agent.id);
              }
              ctx.db
                .prepare(
                  `UPDATE messages
                   SET wake_status = 'target_dead'
                   WHERE to_agent_id = ? AND status = 'pending' AND wake_status IN ${REWAKE_WAKE_STATUSES_SQL}`,
                )
                .run(agent.id);
            } else {
              ctx.db
                .prepare('UPDATE agents SET last_woken_at = ? WHERE id = ?')
                .run(wakeDecision.prevLastWokenAt, agent.id);
            }
            ctx.logger.warn('reconcile_wake_failed', {
              requestId,
              agentId: agent.id,
              name: agent.name,
              stillAlive,
              message: wakeErr instanceof Error ? wakeErr.message : String(wakeErr),
            });
            writeAuditLog(ctx.db, {
              requestId,
              callerId: 'system',
              action: 'reconcile_wake',
              targetId: agent.id,
              outcome: 'error',
              errorCode: wakeErr instanceof OrknexError ? wakeErr.code : 'TMUX_ERROR',
              meta: { name: agent.name, stillAlive },
            });
          }
        }
        // Debounced (no nudge sent): messages stay deferred so a later reconcile delivers the nudge.
      }
    }
  }

  return { reconciled, woken, markedDead };
}

interface AgentListQueryRow {
  id: string;
  name: string;
  parent_id: string | null;
  depth: number;
  cli: string;
  cwd: string;
  worktree_path: string | null;
  worktree_branch: string | null;
  project_root: string | null;
  status: AgentStatus;
  max_runtime_sec: number;
  created_at: string;
  last_state_at: string;
  limit_notice: string | null;
  launch_profile: string | null;
  unread_count: number;
}

export function listAgents(
  ctx: OrknexContext,
  caller: CallerContext,
  rawInput: unknown,
  requestId: string,
  options?: { skipAudit?: boolean; skipReconcile?: boolean },
): ListAgentsResult {
  const input = parseWithZod(ListAgentsInputSchema, rawInput ?? {});

  if (!options?.skipReconcile) {
    reconcileAndWake(ctx, requestId);
  }

  const conditions: string[] = [];
  const params: Array<string | number> = [];
  if (!input.includeStopped) {
    conditions.push("a.status NOT IN ('stopped', 'dead')");
  }
  if (caller.kind === 'agent') {
    // Same scope as agent_send: other projects' cwd, branches and names are not an agent's business.
    conditions.push(
      `(a.id = ?
        OR a.id = (SELECT parent_id FROM agents WHERE id = ?)
        OR COALESCE(NULLIF(a.project_root, ''), a.cwd) = (SELECT COALESCE(NULLIF(project_root, ''), cwd) FROM agents WHERE id = ?)
        OR a.id IN (
          WITH RECURSIVE tree(id) AS (
            SELECT id FROM agents WHERE parent_id = ?
            UNION ALL
            SELECT x.id FROM agents x JOIN tree t ON x.parent_id = t.id
          )
          SELECT id FROM tree))`,
    );
    params.push(caller.id, caller.id, caller.id, caller.id);
  }
  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  // LIMIT keeps active agents first, then the newest history; the page is then shown oldest-first.
  const rows = ctx.db
    .prepare(
      `SELECT *
       FROM (
       SELECT
         a.rowid AS row_seq,
         a.id,
         a.name,
         a.parent_id,
         a.depth,
         a.cli,
         a.cwd,
         a.worktree_path,
         a.worktree_branch,
         a.project_root,
         a.status,
         a.max_runtime_sec,
         a.created_at,
         a.last_state_at,
         a.limit_notice,
         a.launch_profile,
         COUNT(CASE WHEN m.status = 'pending' THEN 1 END) AS unread_count
       FROM agents a
       LEFT JOIN messages m ON m.to_agent_id = a.id AND m.status = 'pending'
       ${whereClause}
       GROUP BY a.id
       ORDER BY
         CASE WHEN a.status NOT IN ('stopped', 'dead') THEN 0 ELSE 1 END,
         a.created_at DESC,
         a.rowid DESC
       LIMIT ?
       )
       ORDER BY created_at ASC, row_seq ASC`,
    )
    .all(...params, input.limit) as AgentListQueryRow[];

  const nowMs = ctx.now().getTime();
  const agents: AgentListItem[] = rows.map((row) => {
    const isActive = row.status !== 'stopped' && row.status !== 'dead';
    const ageSec = Math.max(0, (nowMs - Date.parse(row.created_at)) / 1000);
    const projectRoot = projectRootOrCwd(row);
    return {
      id: row.id,
      name: row.name,
      parentId: row.parent_id,
      depth: row.depth,
      cli: row.cli,
      cwd: row.cwd,
      worktreePath: row.worktree_path,
      worktreeBranch: row.worktree_branch,
      project: projectLabelOf(projectRoot),
      projectRoot,
      status: row.status,
      unreadCount: Number(row.unread_count),
      runtimeExceeded: isActive && ageSec > row.max_runtime_sec,
      limitNotice: isActive ? row.limit_notice : null,
      role: roleOfProfile(row.launch_profile),
      createdAt: row.created_at,
      lastStateAt: row.last_state_at,
    };
  });

  if (!options?.skipAudit) {
    writeAuditLog(ctx.db, {
      requestId,
      callerId: caller.id,
      action: 'agent_list',
      outcome: 'ok',
      meta: {
        includeStopped: input.includeStopped,
        limit: input.limit,
        count: agents.length,
      },
    });
  }

  return { agents };
}

/** Screens show the operator's pasted output and other projects' work: self, parent and descendants only. */
function mayReadScreenOf(db: Database.Database, callerId: string, target: AgentRow): boolean {
  if (target.id === callerId || isDescendant(db, callerId, target.id)) {
    return true;
  }
  const self = db.prepare('SELECT parent_id FROM agents WHERE id = ?').get(callerId) as
    | { parent_id: string | null }
    | undefined;
  return self?.parent_id !== null && self?.parent_id !== undefined && self.parent_id === target.id;
}

export function readAgentScreen(
  ctx: OrknexContext,
  caller: CallerContext,
  rawInput: unknown,
  requestId: string,
  options?: { skipAudit?: boolean },
): ReadAgentScreenResult {
  const defaultLines = Math.min(60, ctx.config.limits.maxScreenLines);
  const ReadAgentScreenInputSchema = z.object({
    agent: z.string().min(1),
    lines: z.number().int().min(1).max(ctx.config.limits.maxScreenLines).default(defaultLines),
  });
  const input = parseWithZod(ReadAgentScreenInputSchema, rawInput);

  const target = resolveAgent(ctx.db, input.agent, false);
  if (!target) {
    throw new OrknexError('AGENT_NOT_FOUND', `Agent not found: ${input.agent}`);
  }
  if (caller.kind === 'agent' && !mayReadScreenOf(ctx.db, caller.id, target)) {
    writeAuditLog(ctx.db, {
      requestId,
      callerId: caller.id,
      action: 'agent_screen',
      targetId: target.id,
      outcome: 'denied',
      errorCode: 'POLICY_DENIED',
      meta: { targetName: target.name },
    });
    throw new OrknexError('POLICY_DENIED', 'An agent may read only its own screen, its parent\'s and its descendants\'');
  }
  if (target.status === 'stopped' || target.status === 'dead') {
    throw new OrknexError('AGENT_NOT_ACTIVE', `Agent is not active: ${target.name}`);
  }

  const now = ctx.now();
  const nowIso = now.toISOString();
  const hasSession = ctx.tmux.hasSession(target.tmux_session);
  if (!hasSession) {
    markAgentDead(ctx, target, requestId, nowIso);
    writeAuditLog(ctx.db, {
      requestId,
      callerId: caller.id,
      action: 'agent_screen',
      targetId: target.id,
      outcome: 'error',
      errorCode: 'AGENT_NOT_ACTIVE',
      meta: { name: target.name },
    });
    throw new OrknexError('AGENT_NOT_ACTIVE', `Agent session is dead: ${target.name}`);
  }

  const paneText = ctx.tmux.capturePane(target.tmux_session);
  const rule = loadCliRule(target.cli, ctx.home);
  const ageSec = Math.max(0, (now.getTime() - Date.parse(target.created_at)) / 1000);
  const status = classifyScreen({
    paneText,
    hasSession: true,
    dbStatus: target.status,
    rule,
    ageSec,
  });

  if (status !== target.status) {
    const blocked = target.limit_notice !== null || detectLimitNotice(paneText, rule) !== null;
    const written = writeObservedStatus(ctx.db, target, status, nowIso, doneClaimer(ctx, target.id, now, blocked));
    notifyDoneClaimed(ctx, target, written.doneClaim);
  }

  const rawTail = paneText
    .split(/\r?\n/)
    .filter((line) => line.trim().length > 0)
    .slice(-input.lines)
    .join('\n');
  const { text: redactedFullPane } = redactSecrets(paneText);
  const tailLines = redactedFullPane
    .split(/\r?\n/)
    .filter((line) => line.trim().length > 0)
    .slice(-input.lines);
  const text = tailLines.join('\n');
  const redacted = text !== rawTail;

  if (!options?.skipAudit) {
    writeAuditLog(ctx.db, {
      requestId,
      callerId: caller.id,
      action: 'agent_screen',
      targetId: target.id,
      outcome: 'ok',
      meta: {
        name: target.name,
        lines: tailLines.length,
        redacted,
        status,
      },
    });
  }

  return {
    agentId: target.id,
    name: target.name,
    status,
    lines: tailLines.length,
    redacted,
    text,
  };
}

/**
 * Side-effect-free screen read for the panel's HTTP request path: no status write, no audit row,
 * and a vanished pane is reported as an error without marking the agent dead (the background
 * tracker owns lifecycle writes).
 */
export function readAgentScreenReadOnly(
  ctx: OrknexContext,
  rawInput: unknown,
): ReadAgentScreenResult {
  const defaultLines = Math.min(60, ctx.config.limits.maxScreenLines);
  const input = parseWithZod(
    z.object({
      agent: z.string().min(1),
      lines: z.number().int().min(1).max(ctx.config.limits.maxScreenLines).default(defaultLines),
    }),
    rawInput,
  );
  const target = resolveAgent(ctx.db, input.agent, false);
  if (!target) {
    throw new OrknexError('AGENT_NOT_FOUND', `Agent not found: ${input.agent}`);
  }
  if (target.status === 'stopped' || target.status === 'dead') {
    throw new OrknexError('AGENT_NOT_ACTIVE', `Agent is not active: ${target.name}`);
  }
  if (!ctx.tmux.hasSession(target.tmux_session)) {
    throw new OrknexError('AGENT_NOT_ACTIVE', `Agent session is not running: ${target.name}`);
  }
  const paneText = ctx.tmux.capturePane(target.tmux_session);
  const rule = loadCliRule(target.cli, ctx.home);
  const ageSec = Math.max(0, (ctx.now().getTime() - Date.parse(target.created_at)) / 1000);
  const status = classifyScreen({ paneText, hasSession: true, dbStatus: target.status, rule, ageSec });
  const { text: redactedFullPane } = redactSecrets(paneText);
  const tailLines = redactedFullPane
    .split(/\r?\n/)
    .filter((line) => line.trim().length > 0)
    .slice(-input.lines);
  const text = tailLines.join('\n');
  const rawTail = paneText
    .split(/\r?\n/)
    .filter((line) => line.trim().length > 0)
    .slice(-input.lines)
    .join('\n');
  return {
    agentId: target.id,
    name: target.name,
    status,
    lines: tailLines.length,
    redacted: text !== rawTail,
    text,
  };
}

export function stopAgent(
  ctx: OrknexContext,
  caller: CallerContext,
  rawInput: unknown,
  requestId: string,
): StopAgentResult {
  assertNotReadOnlyCaller(ctx, caller, 'agent_stop', requestId);
  const input = parseWithZod(StopAgentInputSchema, rawInput);
  const target = resolveAgent(ctx.db, input.agent, false);

  if (!target) {
    throw new OrknexError('AGENT_NOT_FOUND', `Agent not found: ${input.agent}`);
  }

  if (caller.kind === 'agent' && !isDescendant(ctx.db, caller.id, target.id)) {
    writeAuditLog(ctx.db, {
      requestId,
      callerId: caller.id,
      action: 'agent_stop',
      targetId: target.id,
      outcome: 'denied',
      errorCode: 'POLICY_DENIED',
      meta: { targetName: target.name },
    });
    throw new OrknexError(
      'POLICY_DENIED',
      'Agents are only allowed to stop their own strict descendants',
    );
  }

  const { descendants, failures } = stopAgentCascade(ctx, target, caller.id, requestId, input.reason);
  assertStopSucceeded(failures);

  if (target.status === 'stopped' || target.status === 'dead') {
    removeAgentMcpConfig(target.mcp_config_path);
    // A resumed agent works in its predecessor's worktree: never remove it from under a live one.
    const worktreeCleanup = cleanupWorktreeUnlessInUse(ctx, target.worktree_path, target.worktree_branch);
    writeAuditLog(ctx.db, {
      requestId,
      callerId: caller.id,
      action: 'agent_stop',
      targetId: target.id,
      outcome: 'ok',
      meta: {
        name: target.name,
        alreadyStopped: true,
        previousStatus: target.status,
        ...(worktreeCleanup ? { worktreeCleanup } : {}),
        ...(input.reason ? { reason: input.reason } : {}),
      },
    });
    return {
      agentId: target.id,
      name: target.name,
      status: 'stopped',
      alreadyStopped: true,
      stoppedDescendants: descendants.map((d) => d.name),
    };
  }

  return {
    agentId: target.id,
    name: target.name,
    status: 'stopped',
    alreadyStopped: false,
    stoppedDescendants: descendants.map((d) => d.name),
  };
}

/**
 * Prune dead sessions and cascade-stop all remaining active agents (operator-only).
 */
export function stopAllAgents(
  ctx: OrknexContext,
  caller: CallerContext,
  requestId: string,
): StopAllAgentsResult {
  if (caller.kind !== 'operator') {
    writeAuditLog(ctx.db, {
      requestId,
      callerId: caller.id,
      action: 'agent_stop_all',
      outcome: 'denied',
      errorCode: 'POLICY_DENIED',
    });
    throw new OrknexError('POLICY_DENIED', 'Only operator is allowed to stop all agents');
  }

  const markedDead = pruneDeadAgents(ctx, requestId);
  const activeAgents = ctx.db
    .prepare(
      "SELECT * FROM agents WHERE status NOT IN ('stopped', 'dead') ORDER BY depth ASC, created_at ASC",
    )
    .all() as AgentRow[];

  const attemptedIds = new Set<string>();
  const failures: string[] = [];
  const stopped: StopAllAgentsResult['stopped'] = [];
  let totalStopped = 0;

  for (const agent of activeAgents) {
    if (attemptedIds.has(agent.id)) {
      continue;
    }
    const outcome = stopAgentCascade(ctx, agent, caller.id, requestId, undefined, attemptedIds);
    const { descendants } = outcome;
    failures.push(...outcome.failures);
    stopped.push({
      agentId: agent.id,
      name: agent.name,
      stoppedDescendants: descendants.map((d) => d.name),
    });
    totalStopped += 1 + descendants.length;
  }

  assertStopSucceeded(failures);
  return {
    stopped,
    markedDead,
    totalStopped,
  };
}
