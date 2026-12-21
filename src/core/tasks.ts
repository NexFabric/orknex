/**
 * `orknex task`: operator tasks with dependencies. A task is sent to its agent through the normal
 * inbox (`sendMessage` as the operator, never typed into a pane) once every task it depends on is done.
 * Only the operator marks a task done; no MCP tool and no notification changes a task's state.
 */
import crypto from 'node:crypto';
import type Database from 'better-sqlite3';
import { resolveAgent } from './agents.js';
import { generateMessageId } from './auth.js';
import { writeAuditLog } from './audit.js';
import { OrknexError } from './errors.js';
import { ruleWiresOrknexMcp, sendMessage, type SendMessageResult } from './messages.js';
import { redactSecrets } from './redact.js';
import { stripTerminalControls, stripTerminalControlsLine } from './terminal-text.js';
import { loadCliRule } from './rules.js';
import { activeSuccessor } from './successor.js';
import type { OrknexContext } from './service.js';
import type { CallerContext, WakeStatus } from './types.js';

export type TaskStatus = 'waiting' | 'ready' | 'sent' | 'done' | 'cancelled';

export const TASK_TITLE_MAX_CHARS = 200;
export const TASK_LIST_LIMIT = 500;
const TASK_ID_RE = /^task_[0-9a-f]{8}$/;
const MAX_DEPS = 50;

interface TaskRow {
  id: string;
  title: string;
  body: string;
  agent_id: string | null;
  status: TaskStatus;
  created_by: string;
  created_at: string;
  sent_at: string | null;
  done_at: string | null;
  message_id: string | null;
}

export interface TaskDependency {
  id: string;
  title: string;
  status: TaskStatus;
}

export interface TaskItem {
  id: string;
  title: string;
  body: string;
  agentId: string | null;
  agentName: string | null;
  /** The target agent's state: a stopped/dead agent keeps its task `ready` until it can be sent. */
  agentActive: boolean;
  status: TaskStatus;
  createdBy: string;
  createdAt: string;
  sentAt: string | null;
  doneAt: string | null;
  messageId: string | null;
  dependsOn: TaskDependency[];
  /** Why a task is not sent yet: unfinished or cancelled dependencies, or an agent that is gone. */
  blockedReason: 'dependencies' | 'cancelled_dependency' | 'agent_not_active' | null;
}

export interface TaskDelivery {
  taskId: string;
  agentName: string | null;
  outcome: 'sent' | 'kept_ready';
  messageId?: string;
  wakeStatus?: WakeStatus;
  /** Error code when the task was kept `ready` (target stopped/dead, usage limit, …). */
  reason?: string;
}

export interface AddTaskInput {
  title: string;
  to: string;
  body?: string;
  after?: readonly string[];
}

export interface AddTaskResult {
  task: TaskItem;
  deliveries: TaskDelivery[];
}

export interface FinishTaskResult {
  task: TaskItem;
  alreadyDone: boolean;
  released: string[];
  deliveries: TaskDelivery[];
}

export interface CancelTaskResult {
  task: TaskItem;
  alreadyCancelled: boolean;
  /** Tasks that now wait on a cancelled dependency (they stay `waiting`). */
  blockedDependents: string[];
  deliveries: TaskDelivery[];
}

export interface ListTasksResult {
  tasks: TaskItem[];
}

function generateTaskId(): string {
  return `task_${crypto.randomBytes(4).toString('hex')}`;
}

function assertOperator(caller: CallerContext, action: string): void {
  if (caller.kind !== 'operator') {
    throw new OrknexError('POLICY_DENIED', `task ${action} is operator-only`);
  }
}

/** The text an agent receives. Its size is checked against maxMessageBytes when the task is added. */
export function taskMessageBody(task: { id: string; title: string; body: string }): string {
  const parts = [`[orknex task ${task.id}] ${task.title}`];
  if (task.body.length > 0) {
    parts.push('', task.body);
  }
  parts.push('', 'When this task is finished, report to the operator with agent_send (to "operator", replyTo this message); the operator marks it done.');
  return parts.join('\n');
}

/**
 * Would `taskId` depending on `deps` close a loop? Walks the existing dependency edges from each new
 * dependency; reaching `taskId` (or a dependency on itself) is a cycle. Returns the path, or null.
 */
export function findDependencyCycle(db: Database.Database, taskId: string, deps: readonly string[]): string[] | null {
  const edges = db.prepare('SELECT depends_on FROM task_deps WHERE task_id = ?');
  const seen = new Set<string>();
  const walk = (node: string, trail: string[]): string[] | null => {
    if (node === taskId) {
      return [...trail, node];
    }
    if (seen.has(node)) {
      return null;
    }
    seen.add(node);
    for (const next of edges.all(node) as Array<{ depends_on: string }>) {
      const found = walk(next.depends_on, [...trail, node]);
      if (found !== null) {
        return found;
      }
    }
    return null;
  };
  for (const dep of deps) {
    const found = walk(dep, [taskId]);
    if (found !== null) {
      return found;
    }
  }
  return null;
}

function cleanTitle(raw: string): string {
  // One line: control characters (newlines included) become spaces.
  return raw.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').replace(/\s+/g, ' ').trim();
}

function parseTaskId(raw: string): string {
  const id = raw.trim();
  if (!TASK_ID_RE.test(id)) {
    throw new OrknexError('VALIDATION_ERROR', `Invalid task id: ${raw} (expected task_ followed by 8 hex characters)`);
  }
  return id;
}

function loadTaskRow(db: Database.Database, id: string): TaskRow {
  const row = db.prepare('SELECT * FROM tasks WHERE id = ?').get(id) as TaskRow | undefined;
  if (!row) {
    throw new OrknexError('VALIDATION_ERROR', `Task not found: ${id}`);
  }
  return row;
}

function toItems(db: Database.Database, rows: readonly TaskRow[]): TaskItem[] {
  if (rows.length === 0) {
    return [];
  }
  const ids = rows.map((r) => r.id);
  const placeholders = ids.map(() => '?').join(', ');
  const deps = db
    .prepare(
      `SELECT d.task_id, t.id, t.title, t.status
       FROM task_deps d JOIN tasks t ON t.id = d.depends_on
       WHERE d.task_id IN (${placeholders})
       ORDER BY t.created_at, t.id`,
    )
    .all(...ids) as Array<{ task_id: string; id: string; title: string; status: TaskStatus }>;
  const agentIds = [...new Set(rows.map((r) => r.agent_id).filter((id): id is string => id !== null))];
  const agents =
    agentIds.length === 0
      ? []
      : (db
          .prepare(`SELECT id, name, status FROM agents WHERE id IN (${agentIds.map(() => '?').join(', ')})`)
          .all(...agentIds) as Array<{ id: string; name: string; status: string }>);
  const agentById = new Map(agents.map((a) => [a.id, a]));
  const depsByTask = new Map<string, TaskDependency[]>();
  for (const d of deps) {
    const list = depsByTask.get(d.task_id) ?? [];
    list.push({ id: d.id, title: d.title, status: d.status });
    depsByTask.set(d.task_id, list);
  }
  return rows.map((r) => {
    const dependsOn = depsByTask.get(r.id) ?? [];
    const stored = r.agent_id !== null ? agentById.get(r.agent_id) : undefined;
    const storedActive = stored !== undefined && stored.status !== 'stopped' && stored.status !== 'dead';
    // A task still to be sent goes to whoever `resume` brought back in its agent's place (same lookup
    // as delivery), so the list must not call that task blocked while the successor is running.
    const successor =
      !storedActive && r.agent_id !== null && (r.status === 'ready' || r.status === 'waiting')
        ? liveTarget(db, r.agent_id)
        : null;
    const agent = successor ?? stored;
    const agentActive = storedActive || successor !== null;
    let blockedReason: TaskItem['blockedReason'] = null;
    if (r.status === 'waiting') {
      blockedReason = dependsOn.some((d) => d.status === 'cancelled') ? 'cancelled_dependency' : 'dependencies';
    } else if (r.status === 'ready' && !agentActive) {
      blockedReason = 'agent_not_active';
    }
    return {
      id: r.id,
      title: r.title,
      body: r.body,
      agentId: r.agent_id,
      agentName: agent?.name ?? null,
      agentActive,
      status: r.status,
      createdBy: r.created_by,
      createdAt: r.created_at,
      sentAt: r.sent_at,
      doneAt: r.done_at,
      messageId: r.message_id,
      dependsOn,
      blockedReason,
    };
  });
}

function taskItem(db: Database.Database, id: string): TaskItem {
  const [item] = toItems(db, [loadTaskRow(db, id)]);
  if (!item) {
    throw new OrknexError('INTERNAL_ERROR', `Task disappeared: ${id}`);
  }
  return item;
}

/** Read-only: newest first, with dependencies and why a task is not sent yet. */
export function listTasks(ctx: OrknexContext, limit = TASK_LIST_LIMIT): ListTasksResult {
  const safeLimit = Math.max(1, Math.min(Math.trunc(limit), TASK_LIST_LIMIT));
  const rows = ctx.db
    .prepare('SELECT * FROM tasks ORDER BY created_at DESC, id DESC LIMIT ?')
    .all(safeLimit) as TaskRow[];
  return { tasks: toItems(ctx.db, rows) };
}

export function addTask(
  ctx: OrknexContext,
  caller: CallerContext,
  input: AddTaskInput,
  requestId: string,
): AddTaskResult {
  assertOperator(caller, 'add');
  const title = cleanTitle(input.title);
  if (title.length === 0) {
    throw new OrknexError('VALIDATION_ERROR', 'Task title is required');
  }
  if (title.length > TASK_TITLE_MAX_CHARS) {
    throw new OrknexError('VALIDATION_ERROR', `Task title is longer than ${TASK_TITLE_MAX_CHARS} characters`);
  }
  const rawBody = (input.body ?? '').replace(/\r\n/g, '\n').trim();
  const deps = [...new Set((input.after ?? []).map(parseTaskId))];
  if (deps.length > MAX_DEPS) {
    throw new OrknexError('VALIDATION_ERROR', `A task may depend on at most ${MAX_DEPS} tasks`);
  }
  const agent = resolveAgent(ctx.db, input.to, true);
  if (!agent) {
    throw new OrknexError('AGENT_NOT_FOUND', `No running agent named ${input.to}`);
  }

  const { text: safeTitle } = redactSecrets(stripTerminalControlsLine(title));
  const { text: safeBody } = redactSecrets(stripTerminalControls(rawBody));
  const id = generateTaskId();
  const message = taskMessageBody({ id, title: safeTitle, body: safeBody });
  if (Buffer.byteLength(message, 'utf8') > ctx.config.limits.maxMessageBytes) {
    throw new OrknexError(
      'LIMIT_EXCEEDED',
      `Task message exceeds maxMessageBytes (${ctx.config.limits.maxMessageBytes})`,
    );
  }

  const nowIso = ctx.now().toISOString();
  const status = ctx.db.transaction((): TaskStatus => {
    let unfinished = 0;
    for (const dep of deps) {
      const row = ctx.db.prepare('SELECT status FROM tasks WHERE id = ?').get(dep) as { status: TaskStatus } | undefined;
      if (!row) {
        throw new OrknexError('VALIDATION_ERROR', `Unknown dependency: ${dep}`);
      }
      if (row.status === 'cancelled') {
        throw new OrknexError('VALIDATION_ERROR', `Dependency ${dep} is cancelled; a task after it would never start`);
      }
      if (row.status !== 'done') {
        unfinished += 1;
      }
    }
    const cycle = findDependencyCycle(ctx.db, id, deps);
    if (cycle !== null) {
      throw new OrknexError('VALIDATION_ERROR', `Task dependencies would form a cycle: ${cycle.join(' -> ')}`);
    }
    const initial: TaskStatus = unfinished > 0 ? 'waiting' : 'ready';
    ctx.db
      .prepare(
        `INSERT INTO tasks (id, title, body, agent_id, status, created_by, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(id, safeTitle, safeBody, agent.id, initial, caller.id, nowIso);
    const insertDep = ctx.db.prepare('INSERT INTO task_deps (task_id, depends_on) VALUES (?, ?)');
    for (const dep of deps) {
      insertDep.run(id, dep);
    }
    writeAuditLog(ctx.db, {
      requestId,
      callerId: caller.id,
      action: 'task_add',
      targetId: id,
      outcome: 'ok',
      meta: { agentId: agent.id, dependsOn: deps, status: initial },
    });
    return initial;
  }).immediate();

  const deliveries = status === 'ready' ? deliverReadyTasks(ctx, caller, requestId) : [];
  return { task: taskItem(ctx.db, id), deliveries };
}

export function finishTask(
  ctx: OrknexContext,
  caller: CallerContext,
  rawId: string,
  requestId: string,
): FinishTaskResult {
  assertOperator(caller, 'done');
  const id = parseTaskId(rawId);
  const nowIso = ctx.now().toISOString();
  const outcome = ctx.db.transaction((): { alreadyDone: boolean; released: string[] } => {
    const row = loadTaskRow(ctx.db, id);
    if (row.status === 'done') {
      return { alreadyDone: true, released: [] };
    }
    if (row.status === 'cancelled') {
      throw new OrknexError('VALIDATION_ERROR', `Task ${id} is cancelled and cannot be marked done`);
    }
    ctx.db
      .prepare("UPDATE tasks SET status = 'done', done_at = ? WHERE id = ? AND status IN ('waiting', 'ready', 'sent')")
      .run(nowIso, id);
    // Dependents of this task whose every dependency is now done become ready, in the same transaction.
    const released = ctx.db
      .prepare(
        `SELECT t.id FROM tasks t
         WHERE t.status = 'waiting'
           AND EXISTS (SELECT 1 FROM task_deps d WHERE d.task_id = t.id AND d.depends_on = ?)
           AND NOT EXISTS (
             SELECT 1 FROM task_deps d JOIN tasks dep ON dep.id = d.depends_on
             WHERE d.task_id = t.id AND dep.status <> 'done'
           )
         ORDER BY t.created_at, t.id`,
      )
      .all(id) as Array<{ id: string }>;
    const markReady = ctx.db.prepare("UPDATE tasks SET status = 'ready' WHERE id = ? AND status = 'waiting'");
    for (const r of released) {
      markReady.run(r.id);
    }
    writeAuditLog(ctx.db, {
      requestId,
      callerId: caller.id,
      action: 'task_done',
      targetId: id,
      outcome: 'ok',
      meta: { previousStatus: row.status, released: released.map((r) => r.id) },
    });
    return { alreadyDone: false, released: released.map((r) => r.id) };
  }).immediate();

  const deliveries = deliverReadyTasks(ctx, caller, requestId);
  return { task: taskItem(ctx.db, id), ...outcome, deliveries };
}

export function cancelTask(
  ctx: OrknexContext,
  caller: CallerContext,
  rawId: string,
  requestId: string,
): CancelTaskResult {
  assertOperator(caller, 'cancel');
  const id = parseTaskId(rawId);
  const nowIso = ctx.now().toISOString();
  let noticeTo: string | null = null;
  const outcome = ctx.db.transaction((): { alreadyCancelled: boolean; blockedDependents: string[] } => {
    const row = loadTaskRow(ctx.db, id);
    if (row.status === 'cancelled') {
      // A repeat cancel retries the wake of a notice that is still waiting (e.g. the first command died).
      noticeTo = pendingCancelNoticeTarget(ctx.db, caller, id);
      return { alreadyCancelled: true, blockedDependents: [] };
    }
    if (row.status === 'done') {
      throw new OrknexError('VALIDATION_ERROR', `Task ${id} is already done and cannot be cancelled`);
    }
    if (row.status === 'sent' && row.message_id !== null && row.agent_id !== null) {
      // Pull the task back from the inbox if it is still unacked. `inbox_read` hands out bodies
      // without acking, so "pending" does not prove the agent never saw it: always send the note too.
      // The note is stored here, in the cancel transaction, so a crash or a failed wake cannot lose it.
      withdrawTaskMessage(ctx.db, row.message_id, nowIso);
      noticeTo = storeCancelNotice(ctx, caller, id, row.agent_id, nowIso);
    }
    ctx.db
      .prepare("UPDATE tasks SET status = 'cancelled', done_at = ? WHERE id = ? AND status IN ('waiting', 'ready', 'sent')")
      .run(nowIso, id);
    const dependents = ctx.db
      .prepare(
        `SELECT t.id FROM tasks t JOIN task_deps d ON d.task_id = t.id
         WHERE d.depends_on = ? AND t.status = 'waiting'
         ORDER BY t.created_at, t.id`,
      )
      .all(id) as Array<{ id: string }>;
    writeAuditLog(ctx.db, {
      requestId,
      callerId: caller.id,
      action: 'task_cancel',
      targetId: id,
      outcome: 'ok',
      meta: { previousStatus: row.status, blockedDependents: dependents.map((d) => d.id) },
    });
    return { alreadyCancelled: false, blockedDependents: dependents.map((d) => d.id) };
  }).immediate();

  if (noticeTo !== null) {
    sendCancelNotice(ctx, caller, id, noticeTo, requestId);
  }
  const deliveries = deliverReadyTasks(ctx, caller, requestId);
  return { task: taskItem(ctx.db, id), ...outcome, deliveries };
}

/** Marks a still-unread task message as cancelled (same columns a usage-limit cancel uses). True if it was unread. */
function withdrawTaskMessage(db: Database.Database, messageId: string, nowIso: string): boolean {
  const res = db
    .prepare(
      `UPDATE messages SET status = 'acked', acked_at = ?, cancelled_at = ?, cancel_reason = 'task_cancelled'
       WHERE id = ? AND status = 'pending'`,
    )
    .run(nowIso, nowIso, messageId);
  return res.changes > 0;
}

const cancelNoticeBody = (taskId: string): string =>
  `Task ${taskId} was cancelled. Stop working on it, leave your files as they are and tell the operator what state they are in.`;
const cancelNoticeKey = (taskId: string): string => `task-cancel:${taskId}`;

/**
 * Inside the cancel transaction: stores the stop note for the task's live agent (or its resumed
 * successor) as an ordinary pending message from the caller, with the same idempotency key the
 * follow-up send uses, so that send deduplicates onto it and only wakes. Waits as `deferred_busy`
 * (the next reconcile wakes it) unless the CLI cannot read its inbox. Returns the target id or null.
 */
function storeCancelNotice(
  ctx: OrknexContext,
  caller: CallerContext,
  taskId: string,
  agentId: string,
  nowIso: string,
): string | null {
  const target = liveTarget(ctx.db, agentId);
  if (target === null) {
    return null;
  }
  const fromKey = caller.kind === 'operator' ? 'operator' : caller.id;
  const wired = ruleWiresOrknexMcp(loadCliRule(target.cli, ctx.home), ctx.config).wired;
  const safe = redactSecrets(stripTerminalControls(cancelNoticeBody(taskId)));
  ctx.db
    .prepare(
      `INSERT OR IGNORE INTO messages (
         id, from_agent_id, from_key, from_label, to_agent_id, body, redacted, status,
         idempotency_key, wake_status, created_at, acked_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, NULL)`,
    )
    .run(
      generateMessageId(),
      caller.kind === 'agent' ? caller.id : null,
      fromKey,
      caller.label,
      target.id,
      safe.text,
      safe.redacted ? 1 : 0,
      cancelNoticeKey(taskId),
      wired ? 'deferred_busy' : 'not_attempted',
      nowIso,
    );
  return target.id;
}

/** The agent of a stored stop note that is still unread and not yet woken, or null. */
function pendingCancelNoticeTarget(db: Database.Database, caller: CallerContext, taskId: string): string | null {
  const row = db
    .prepare(
      `SELECT m.to_agent_id FROM messages m JOIN agents a ON a.id = m.to_agent_id
       WHERE m.from_key = ? AND m.idempotency_key = ? AND m.status = 'pending'
         AND m.wake_status IN ('deferred_busy', 'blocked_approval')
         AND a.status NOT IN ('stopped', 'dead')
       LIMIT 1`,
    )
    .get(caller.kind === 'operator' ? 'operator' : caller.id, cancelNoticeKey(taskId)) as
    | { to_agent_id: string }
    | undefined;
  return row?.to_agent_id ?? null;
}

/**
 * After the commit: wakes the agent for the stored stop note (the send deduplicates onto it). A
 * failed wake is audited, never thrown: the cancel and the note stand, and reconcile retries.
 */
function sendCancelNotice(
  ctx: OrknexContext,
  caller: CallerContext,
  taskId: string,
  agentId: string,
  requestId: string,
): void {
  const target = ctx.db.prepare('SELECT id FROM agents WHERE id = ?').get(agentId) as { id: string } | undefined;
  if (target === undefined) {
    return;
  }
  try {
    sendMessage(
      ctx,
      caller,
      { to: target.id, body: cancelNoticeBody(taskId), idempotencyKey: cancelNoticeKey(taskId) },
      requestId,
    );
  } catch (err) {
    writeAuditLog(ctx.db, {
      requestId,
      callerId: caller.id,
      action: 'task_cancel',
      targetId: taskId,
      outcome: 'error',
      errorCode: err instanceof OrknexError ? err.code : 'INTERNAL_ERROR',
      meta: { notice: 'not_sent', agentId: target.id },
    });
  }
}

/** Thrown from the send transaction when the task stopped being `ready`; rolls the message back. */
class TaskNoLongerReady extends Error {}

/**
 * The live agent a task should go to: its own agent, or the agent `orknex resume` brought back in
 * its place (following `resumed_from`). Null when nobody can receive it now.
 */
export function liveTarget(
  db: Database.Database,
  agentId: string,
): { id: string; name: string; cli: string } | null {
  const own = db.prepare('SELECT id, name, cli, status FROM agents WHERE id = ?').get(agentId) as
    | { id: string; name: string; cli: string; status: string }
    | undefined;
  if (own === undefined) {
    return null;
  }
  // The same chain walk resume uses (no hop cap, cycle-safe), so a task never stays `ready` for an
  // agent that resume considers brought back.
  const live = own.status !== 'stopped' && own.status !== 'dead' ? own : activeSuccessor(db, own.id);
  return live === undefined ? null : { id: live.id, name: live.name, cli: live.cli };
}

/**
 * The message idempotency key of a task's current delivery attempt. A usage-limit or stop/dead cancel
 * puts a `sent` task back to `ready` and marks its message cancelled; the next attempt must get a new
 * key, or the dedupe (per sender, target and key) would hand back the cancelled message and the task
 * would be "sent" into nothing again. The attempt number counts the task's cancelled messages, so it
 * only changes with a cancel and a crash retry of the same attempt still deduplicates.
 */
export function taskIdempotencyKey(db: Database.Database, taskId: string): string {
  const base = `task:${taskId}`;
  const rows = db
    .prepare(
      `SELECT idempotency_key AS k, cancelled_at FROM messages
       WHERE from_key = 'operator' AND (idempotency_key = ? OR idempotency_key GLOB ?)`,
    )
    .all(base, `${base}:r*`) as Array<{ k: string; cancelled_at: string | null }>;
  // The highest attempt still on record decides, not the row count: history clean-up may have removed earlier ones.
  let latest = -1;
  let cancelled = false;
  for (const row of rows) {
    const attempt = row.k === base ? 0 : Number(row.k.slice(base.length + 2));
    if (attempt > latest) {
      latest = attempt;
      cancelled = row.cancelled_at !== null;
    }
  }
  const next = latest < 0 ? 0 : latest + (cancelled ? 1 : 0);
  return next === 0 ? base : `${base}:r${next}`;
}

/**
 * Sends every `ready` task through the inbox and marks it `sent`. A task whose agent is stopped/dead
 * (or cannot take work now) stays `ready` and is reported; the next task command tries again. The
 * message idempotency key is the task id plus its attempt (`taskIdempotencyKey`), so a retry after a
 * crash never delivers it twice.
 */
/** Upper bound of ready rows one delivery pass looks at. */
const DELIVERY_SCAN_BUDGET = 10_000;

/**
 * Every `ready` task, oldest first, in keyset pages of TASK_LIST_LIMIT. Tasks that stay ready (agent
 * gone, not wired, unverified resume) no longer hide newer deliverable ones behind a fixed first page.
 */
function* readyTasksInOrder(db: Database.Database, onlyAgentId: string | null): Generator<TaskRow> {
  const page = db.prepare(
    `SELECT * FROM tasks WHERE status = 'ready' AND (created_at > ? OR (created_at = ? AND id > ?))
       AND (? IS NULL OR agent_id = ?)
     ORDER BY created_at, id LIMIT ?`,
  );
  let afterCreated = '';
  let afterId = '';
  for (let scanned = 0; scanned < DELIVERY_SCAN_BUDGET; ) {
    const rows = page.all(afterCreated, afterCreated, afterId, onlyAgentId, onlyAgentId, TASK_LIST_LIMIT) as TaskRow[];
    yield* rows;
    const last = rows.at(-1);
    if (last === undefined || rows.length < TASK_LIST_LIMIT) {
      return;
    }
    scanned += rows.length;
    afterCreated = last.created_at;
    afterId = last.id;
  }
}

export function deliverReadyTasks(ctx: OrknexContext, caller: CallerContext, requestId: string): TaskDelivery[] {
  assertOperator(caller, 'deliver');
  return deliverReadyTasksCore(ctx, caller, caller.id, requestId, null);
}

/**
 * Internal, system-triggered delivery for ONE agent: used only when that agent's usage limit clears,
 * so the tasks the limit put back to `ready` are not left waiting for a manual task command. The
 * trigger carries no agent-controlled input (the agent id comes from reconcile's own row); there is
 * no MCP tool or CLI command for it. Messages still go out as the operator (the operator created the
 * task and the attempt key counts operator messages); audit rows say `system` and hold no task text.
 */
export function deliverReadyTasksForAgent(
  ctx: OrknexContext,
  agentId: string,
  requestId: string,
): TaskDelivery[] {
  const operator: CallerContext = { kind: 'operator', id: 'operator', label: 'operator', depth: -1 };
  return deliverReadyTasksCore(ctx, operator, 'system', requestId, agentId);
}

function deliverReadyTasksCore(
  ctx: OrknexContext,
  caller: CallerContext,
  auditCaller: string,
  requestId: string,
  onlyAgentId: string | null,
): TaskDelivery[] {
  const deliveries: TaskDelivery[] = [];
  for (const task of readyTasksInOrder(ctx.db, onlyAgentId)) {
    const target = task.agent_id !== null ? liveTarget(ctx.db, task.agent_id) : null;
    if (target === null) {
      const name =
        task.agent_id !== null
          ? ((ctx.db.prepare('SELECT name FROM agents WHERE id = ?').get(task.agent_id) as { name: string } | undefined)
              ?.name ?? null)
          : null;
      deliveries.push({ taskId: task.id, agentName: name, outcome: 'kept_ready', reason: 'AGENT_NOT_ACTIVE' });
      writeAuditLog(ctx.db, {
        requestId,
        callerId: auditCaller,
        action: 'task_sent',
        targetId: task.id,
        outcome: 'error',
        errorCode: 'AGENT_NOT_ACTIVE',
        meta: { agentId: task.agent_id },
      });
      continue;
    }
    const pendingResume = ctx.db
      .prepare('SELECT resume_pending_mode FROM agents WHERE id = ?')
      .get(target.id) as { resume_pending_mode: string | null } | undefined;
    if (pendingResume?.resume_pending_mode) {
      // A resumed agent whose permission mode is not verified yet is not handed work (same rule as its
      // resume note); reconcile clears the hold once the mode is seen, and the next delivery sends it.
      deliveries.push({ taskId: task.id, agentName: target.name, outcome: 'kept_ready', reason: 'RESUME_UNVERIFIED' });
      writeAuditLog(ctx.db, {
        requestId,
        callerId: auditCaller,
        action: 'task_sent',
        targetId: task.id,
        outcome: 'error',
        errorCode: 'RESUME_UNVERIFIED',
        meta: { agentId: target.id },
      });
      continue;
    }
    let wired: boolean;
    try {
      wired = ruleWiresOrknexMcp(loadCliRule(target.cli, ctx.home), ctx.config).wired;
    } catch {
      wired = false;
    }
    if (!wired) {
      // Stored-only would mark it `sent` to an agent with no inbox tool: keep it ready instead.
      deliveries.push({ taskId: task.id, agentName: target.name, outcome: 'kept_ready', reason: 'AGENT_NOT_WIRED' });
      writeAuditLog(ctx.db, {
        requestId,
        callerId: auditCaller,
        action: 'task_sent',
        targetId: task.id,
        outcome: 'error',
        errorCode: 'AGENT_NOT_WIRED',
        meta: { agentId: target.id, cli: target.cli },
      });
      continue;
    }
    const nowIso = ctx.now().toISOString();
    let sent: SendMessageResult;
    try {
      sent = sendMessage(
        ctx,
        caller,
        { to: target.id, body: taskMessageBody(task), idempotencyKey: taskIdempotencyKey(ctx.db, task.id) },
        requestId,
        {
          // Link task and message in the insert transaction, before any wake: a concurrent cancel
          // then sees either a `ready` task with no message or a `sent` task with its message.
          onStored: (messageId, targetId) => {
            const res = ctx.db
              .prepare(
                `UPDATE tasks SET status = 'sent', sent_at = ?, message_id = ?, agent_id = ?
                 WHERE id = ? AND status = 'ready'`,
              )
              .run(nowIso, messageId, targetId, task.id);
            if (res.changes === 0) {
              throw new TaskNoLongerReady();
            }
          },
        },
      );
    } catch (err) {
      if (err instanceof TaskNoLongerReady) {
        // Cancelled or sent by another run meanwhile; the message was rolled back with the link.
        continue;
      }
      const reason = err instanceof OrknexError ? err.code : 'INTERNAL_ERROR';
      deliveries.push({ taskId: task.id, agentName: target.name, outcome: 'kept_ready', reason });
      writeAuditLog(ctx.db, {
        requestId,
        callerId: auditCaller,
        action: 'task_sent',
        targetId: task.id,
        outcome: 'error',
        errorCode: reason,
        meta: { agentId: target.id },
      });
      continue;
    }
    let cancelledMeanwhile = false;
    const marked = ctx.db.transaction((): boolean => {
      // A new message was linked by `onStored` already; a deduplicated one (a retry after a crash
      // between an old send and its link) is linked here.
      const linked = ctx.db
        .prepare("SELECT 1 FROM tasks WHERE id = ? AND status = 'sent' AND message_id = ?")
        .get(task.id, sent.messageId);
      if (
        linked === undefined &&
        ctx.db.prepare('SELECT 1 FROM messages WHERE id = ? AND cancelled_at IS NOT NULL').get(sent.messageId) !==
          undefined
      ) {
        // A cancel landed between choosing the attempt key and the send, so the dedupe returned the
        // cancelled message: never mark the task sent to it. It stays `ready` for the next attempt.
        return false;
      }
      const res =
        linked !== undefined
          ? { changes: 1 }
          : ctx.db
              .prepare(
                `UPDATE tasks SET status = 'sent', sent_at = ?, message_id = ?, agent_id = ?
                 WHERE id = ? AND status = 'ready'`,
              )
              .run(nowIso, sent.messageId, target.id, task.id);
      if (res.changes === 0) {
        // Cancelled (or handled by another run) between the send and this update. A cancelled task must
        // not stay in the agent's inbox; a task another run marked sent has the same message (same key).
        const now = ctx.db.prepare('SELECT status FROM tasks WHERE id = ?').get(task.id) as
          | { status: string }
          | undefined;
        if (now?.status === 'cancelled') {
          withdrawTaskMessage(ctx.db, sent.messageId, nowIso);
          cancelledMeanwhile = true;
        }
        return false;
      }
      writeAuditLog(ctx.db, {
        requestId,
        callerId: auditCaller,
        action: 'task_sent',
        targetId: task.id,
        outcome: 'ok',
        meta: { agentId: target.id, messageId: sent.messageId, wakeStatus: sent.wakeStatus },
      });
      return true;
    }).immediate();
    if (cancelledMeanwhile) {
      // The message may already have been read (and the agent woken): tell it the task is off.
      sendCancelNotice(ctx, caller, task.id, target.id, requestId);
    }
    if (marked) {
      deliveries.push({
        taskId: task.id,
        agentName: target.name,
        outcome: 'sent',
        messageId: sent.messageId,
        wakeStatus: sent.wakeStatus,
      });
    }
  }
  return deliveries;
}
