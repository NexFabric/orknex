import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import process from 'node:process';
import {
  listAgents,
  readAgentScreenReadOnly,
  type AgentListItem,
  type ReadAgentScreenResult,
} from './agents.js';
import { deliveryState, loadDeliveryTargets, stuckThresholdSec, type DeliveryState } from './delivery.js';
import { listAuditLogs, writeAuditLog } from './audit.js';
import { generateRequestId } from './auth.js';
import { computeAgentDiff, findDiffTarget, type AgentDiff } from './diff.js';
import { createLogger } from './logger.js';
import { redactSecrets } from './redact.js';
import { maybePruneExpired } from './retention.js';
import type { ApprovalExplanation } from './explain.js';
import { getUiLanguage, languageFromAcceptLanguage, languageFromCookieValue, pickIn } from './i18n.js';
import { listPendingApprovals } from './operator-approval.js';
import { loadCliRule } from './rules.js';
import { createContext, type OrknexContext } from './service.js';
import { flushTelegramOutbox, type TelegramTransport } from './telegram.js';
import type { AuditLogRow, CallerContext, MenuLanguage, MessageStatus, WakeStatus } from './types.js';
import { createUsageFeed, loadUsageRows, type UsagePanelView } from './usage.js';

export interface PanelMessageItem {
  id: string;
  fromAgentId: string | null;
  from: string;
  toAgentId: string;
  toName: string;
  body: string;
  redacted: boolean;
  status: MessageStatus;
  wakeStatus: WakeStatus;
  /** Delivery state (see `deliveryState`); read-only, computed per snapshot. */
  delivery: DeliveryState;
  /** Set when the message was withdrawn before anyone read it (shown as "iptal edildi", not "okundu"). */
  cancelledAt: string | null;
  createdAt: string;
}

export type AgentRunStatus = 'running' | 'waiting_approval' | 'completed' | 'stopped' | 'dead';

export interface PanelRunItem {
  id: string;
  agentId: string;
  agentName: string;
  cli: string;
  status: AgentRunStatus;
  promptPreview: string | null;
  startedAt: string;
  endedAt: string | null;
  durationSec: number | null;
}

export interface PanelTaskReply {
  id: string;
  body: string;
  redacted: boolean;
  createdAt: string;
}

/**
 * One delegated task: a message sent to an agent, paired with the first reply that agent sent
 * back to the same sender before the sender's next task to it. Lets the panel show how the
 * orchestrator hands out work and what came back.
 */
export interface PanelTaskItem {
  id: string;
  fromAgentId: string | null;
  from: string;
  toAgentId: string;
  toName: string;
  body: string;
  redacted: boolean;
  status: MessageStatus;
  wakeStatus: WakeStatus;
  createdAt: string;
  ackedAt: string | null;
  reply: PanelTaskReply | null;
  /** Seconds from the task being sent to the reply arriving (null while unanswered). */
  answeredInSec: number | null;
  /** 'explicit' when the worker named this task in replyTo; 'guess' when paired by timing. */
  replyMatch: 'explicit' | 'guess' | null;
  /** A timing guess while an older task of the same pair is still unanswered: may be the wrong task. */
  replyUncertain: boolean;
  /** Set when orknex cancelled the task (e.g. the worker hit its usage limit). */
  cancelledAt: string | null;
  cancelReason: string | null;
}

/** One waiting prompt, with the same code `orknex approvals` shows (null when the CLI cannot answer it). */
export interface PanelPendingApproval {
  agentId: string;
  name: string;
  /** Redacted prompt box (the same text `orknex approvals` prints). */
  prompt: string;
  /** The question line inside that box, when one is present. */
  question: string | null;
  /** Plain-language advice shown above the question. */
  explanation: ApprovalExplanation;
  code: string | null;
}

export interface PanelSnapshot {
  generatedAt: string;
  tmuxSocket: string;
  agents: AgentListItem[];
  pendingApprovals: PanelPendingApproval[];
  selectedAgentId: string | null;
  selectedScreen: ReadAgentScreenResult | null;
  /** Generic reason when the selected agent's screen could not be read (null when fine). */
  selectedScreenError: string | null;
  messages: PanelMessageItem[];
  auditEntries: AuditLogRow[];
  runs: PanelRunItem[];
  tasks: PanelTaskItem[];
  /**
   * Set (ISO time of the first failure) while the server's background tracker keeps failing: reconcile,
   * wakes, limits and run tracking are not happening even though snapshots still arrive.
   */
  trackerStalledSince?: string | null;
  /** Server poll interval, added on the SSE path so the client can detect stale data. */
  pollMs?: number;
  /** Token use per agent, from a cache refreshed in the background; absent until the first read ends. */
  usage?: UsagePanelView;
}

export interface PanelServerOptions {
  /** Set only by the operator's `orknex ui`: sends queued Telegram notifications. */
  telegramTransport?: TelegramTransport;
  home?: string;
  port?: number;
  pollMs?: number;
  ctxFactory?: () => OrknexContext;
  /** Fallback page language when a browser sends neither an `orknex_lang` cookie nor a usable `Accept-Language`; default is the CLI's UI language (config, else the locale), read once at start. */
  language?: MenuLanguage;
}

export interface PanelServerHandle {
  url: string;
  /** `url` plus the per-start access token (`/?k=`): the only address that opens the panel. Never log it. */
  accessUrl: string;
  /** Ready-made `Cookie` header value of an authorised client (tests). */
  cookie: string;
  port: number;
  close(): Promise<void>;
}

const OPERATOR_CALLER: CallerContext = {
  kind: 'operator',
  id: 'operator',
  label: 'operator',
  depth: -1,
};

interface MessageQueryRow {
  id: string;
  from_agent_id: string | null;
  from_label: string;
  to_agent_id: string;
  to_name: string | null;
  body: string;
  redacted: number;
  status: MessageStatus;
  wake_status: WakeStatus;
  created_at: string;
  cancelled_at: string | null;
}

interface AgentRunQueryRow {
  id: string;
  agent_id: string;
  agent_name: string;
  cli: string;
  status: AgentRunStatus;
  prompt_preview: string | null;
  started_at: string;
  ended_at: string | null;
  duration_sec: number | null;
}

interface TaskQueryRow {
  id: string;
  from_agent_id: string | null;
  from_key: string;
  from_label: string;
  to_agent_id: string;
  to_name: string | null;
  body: string;
  redacted: number;
  status: MessageStatus;
  wake_status: WakeStatus;
  created_at: string;
  acked_at: string | null;
  reply_to: string | null;
  cancelled_at: string | null;
  cancel_reason: string | null;
}

/** One message of a two-party conversation, from either table. */
interface PairMessage {
  id: string;
  /** Sender key: an agent id, or 'operator'. */
  from: string;
  /** Recipient key: an agent id, or 'operator'. */
  to: string;
  body: string;
  redacted: number;
  status: MessageStatus;
  created_at: string;
  /** Only messages to agents have it; operator-inbox rows read as null. */
  acked_at: string | null;
  reply_to: string | null;
  /** Cancelled tasks (never delivered) cannot be answered. */
  cancelled_at: string | null;
}

interface PairOutcome {
  /** Messages that are answers (never listed as tasks). */
  replyIds: Set<string>;
  /** Task id -> its answer. */
  answers: Map<string, { reply: PairMessage; explicit: boolean; uncertain: boolean }>;
  /** Tasks (oldest first) per direction "from>to", for the uncertainty check. */
  tasksByDirection: Map<string, PairMessage[]>;
}

const TASK_FLOW_LIMIT = 30;
/** Window of newest messages read for the list. */
const TASK_FLOW_WINDOW = TASK_FLOW_LIMIT * 2;
const TASK_FLOW_MAX_PAGES = 10;
/** History read per conversation pair, so pairing never depends on what fell out of the window. */
const PAIR_HISTORY_LIMIT = 500;

/**
 * Walks one two-party conversation oldest-first, once:
 * - a self-note (sender = recipient) is always a task and never answered;
 * - a message whose reply_to names a message the other party sent is that message's answer;
 * - a message from a delegator (the operator, an ancestor agent, or between peers the side that
 *   opened the conversation) is always a task: orchestrators hand out work, not timing answers;
 * - a message that later gets an explicit answer is a question (a task), never a guessed answer;
 * - otherwise it answers (guessed) the OLDEST open task the other party sent this sender (not
 *   answered, not explicitly answered later), preferring tasks not acked before this message (an
 *   acked task with no answer is often an FYI note) and falling back to acked ones (workers that
 *   ack first, answer later). Several candidates = uncertain;
 * - anything else is a new task.
 */
function walkPair(history: readonly PairMessage[], inTree: (from: string, to: string) => boolean): PairOutcome {
  // Between peers (no ancestor link, e.g. an orchestrator and workers the operator started
  // separately) the side that opened the conversation is the one handing out work.
  const firstSender = history.find((m) => m.from !== m.to)?.from;
  const isDelegator = (from: string, to: string): boolean =>
    inTree(from, to) || (!inTree(to, from) && from === firstSender);
  const replyIds = new Set<string>();
  const answers = new Map<string, { reply: PairMessage; explicit: boolean; uncertain: boolean }>();
  const tasksByDirection = new Map<string, PairMessage[]>();
  const byId = new Map(history.map((m) => [m.id, m]));
  const explicitlyAnswered = new Set<string>();
  for (const m of history) {
    if (m.reply_to !== null && m.from !== m.to && byId.get(m.reply_to)?.from === m.to) {
      explicitlyAnswered.add(m.reply_to);
    }
  }

  for (const m of history) {
    if (m.from === m.to) {
      continue; // self-note: a task with no answer
    }
    if (m.reply_to !== null) {
      const original = byId.get(m.reply_to);
      replyIds.add(m.id);
      if (original && original.from === m.to && !answers.has(original.id)) {
        answers.set(original.id, { reply: m, explicit: true, uncertain: false });
      }
      continue;
    }
    // Delegators hand out tasks; a message that itself gets an explicit answer later is a question
    // (a task in the other direction), never a guessed answer to an open task.
    if (!isDelegator(m.from, m.to) && !explicitlyAnswered.has(m.id)) {
      const unanswered = (tasksByDirection.get(`${m.to}>${m.from}`) ?? []).filter(
        (t) => !answers.has(t.id) && !explicitlyAnswered.has(t.id) && t.cancelled_at === null,
      );
      // Prefer tasks not yet acked when this message came (an acked task with no answer is often
      // an FYI note); a worker that acks first and answers later still gets its answer paired.
      const notYetAcked = unanswered.filter((t) => t.acked_at === null || t.acked_at >= m.created_at);
      const pool = notYetAcked.length > 0 ? notYetAcked : unanswered;
      const oldest = pool[0];
      if (oldest) {
        replyIds.add(m.id);
        answers.set(oldest.id, { reply: m, explicit: false, uncertain: pool.length > 1 });
        continue;
      }
    }
    const dir = `${m.from}>${m.to}`;
    const list = tasksByDirection.get(dir) ?? [];
    list.push(m);
    tasksByDirection.set(dir, list);
  }
  return { replyIds, answers, tasksByDirection };
}

function buildTaskFlow(ctx: OrknexContext): PanelTaskItem[] {
  // Newest first, page by page (keyset), until enough tasks are found: a burst of answers must not
  // leave the list empty. Bounded by TASK_FLOW_MAX_PAGES.
  const pageStmt = ctx.db.prepare(
    `SELECT m.id, m.from_agent_id, m.from_key, m.from_label, m.to_agent_id, a.name AS to_name,
            m.body, m.redacted, m.status, m.wake_status, m.created_at, m.acked_at, m.reply_to,
            m.cancelled_at, m.cancel_reason
     FROM messages m
     LEFT JOIN agents a ON a.id = m.to_agent_id
     WHERE m.from_key <> 'system' AND (m.created_at < ? OR (m.created_at = ? AND m.id < ?))
     ORDER BY m.created_at DESC, m.id DESC
     LIMIT ?`,
  );
  const fetchPage = (cursor: { created_at: string; id: string }): TaskQueryRow[] =>
    pageStmt.all(cursor.created_at, cursor.created_at, cursor.id, TASK_FLOW_WINDOW) as TaskQueryRow[];

  const agentPairStmt = ctx.db.prepare(
    `SELECT id, from_key AS "from", to_agent_id AS "to", body, redacted, status, created_at, acked_at, reply_to, cancelled_at
     FROM messages
     WHERE (from_key = ? AND to_agent_id = ?) OR (from_key = ? AND to_agent_id = ?)
     ORDER BY created_at DESC, id DESC
     LIMIT ?`,
  );
  const operatorToAgentStmt = ctx.db.prepare(
    `SELECT id, 'operator' AS "from", to_agent_id AS "to", body, redacted, status, created_at, acked_at, reply_to, cancelled_at
     FROM messages WHERE from_key = 'operator' AND to_agent_id = ?
     ORDER BY created_at DESC, id DESC LIMIT ?`,
  );
  const agentToOperatorStmt = ctx.db.prepare(
    `SELECT id, from_agent_id AS "from", 'operator' AS "to", body, redacted, status, created_at,
            NULL AS acked_at, reply_to, NULL AS cancelled_at
     FROM operator_messages WHERE from_agent_id = ? AND from_key <> 'system'
     ORDER BY created_at DESC, id DESC LIMIT ?`,
  );
  const chronological = (a: PairMessage, b: PairMessage): number =>
    a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;

  // Delegation follows the agent tree: the operator and any ancestor hand out tasks.
  const parentOf = new Map(
    (ctx.db.prepare('SELECT id, parent_id FROM agents').all() as Array<{ id: string; parent_id: string | null }>).map(
      (a) => [a.id, a.parent_id],
    ),
  );
  const inTree = (from: string, to: string): boolean => {
    if (from === 'operator') {
      return true;
    }
    let cursor = parentOf.get(to) ?? null;
    for (let hop = 0; cursor !== null && hop < 16; hop += 1) {
      if (cursor === from) {
        return true;
      }
      cursor = parentOf.get(cursor) ?? null;
    }
    return false;
  };

  const outcomes = new Map<string, PairOutcome>();
  const pairKey = (x: string, y: string): string => (x < y ? `${x}|${y}` : `${y}|${x}`);
  const outcomeFor = (row: TaskQueryRow): PairOutcome => {
    const key = pairKey(row.from_key, row.to_agent_id);
    const cached = outcomes.get(key);
    if (cached) {
      return cached;
    }
    let history: PairMessage[];
    if (row.from_key === 'operator') {
      history = [
        ...(operatorToAgentStmt.all(row.to_agent_id, PAIR_HISTORY_LIMIT) as PairMessage[]),
        ...(agentToOperatorStmt.all(row.to_agent_id, PAIR_HISTORY_LIMIT) as PairMessage[]),
      ];
    } else if (row.from_key === row.to_agent_id) {
      history = agentPairStmt.all(row.from_key, row.to_agent_id, row.from_key, row.to_agent_id, PAIR_HISTORY_LIMIT) as PairMessage[];
    } else {
      history = agentPairStmt.all(
        row.from_key,
        row.to_agent_id,
        row.to_agent_id,
        row.from_key,
        PAIR_HISTORY_LIMIT * 2,
      ) as PairMessage[];
    }
    const outcome = walkPair([...history].sort(chronological), inTree);
    outcomes.set(key, outcome);
    return outcome;
  };

  const taskItemFor = (row: TaskQueryRow): PanelTaskItem | null => {
    const outcome = outcomeFor(row);
    if (outcome.replyIds.has(row.id)) {
      return null;
    }
    const answer = outcome.answers.get(row.id);
    let reply: PanelTaskReply | null = null;
    let answeredInSec: number | null = null;
    let replyUncertain = false;
    if (answer) {
      const safeReply = redactSecrets(answer.reply.body);
      reply = {
        id: answer.reply.id,
        body: safeReply.text,
        redacted: Boolean(answer.reply.redacted) || safeReply.redacted,
        createdAt: answer.reply.created_at,
      };
      const sentMs = Date.parse(row.created_at);
      const replyMs = Date.parse(answer.reply.created_at);
      answeredInSec =
        Number.isNaN(sentMs) || Number.isNaN(replyMs) ? null : Math.max(0, Math.round((replyMs - sentMs) / 1000));
      replyUncertain = answer.uncertain;
    }
    const safeBody = redactSecrets(row.body);
    return {
      id: row.id,
      fromAgentId: row.from_agent_id,
      from: redactSecrets(row.from_label).text,
      toAgentId: row.to_agent_id,
      toName: row.to_name ?? row.to_agent_id,
      body: safeBody.text,
      redacted: Boolean(row.redacted) || safeBody.redacted,
      status: row.status,
      wakeStatus: row.wake_status,
      createdAt: row.created_at,
      ackedAt: row.acked_at,
      reply,
      answeredInSec,
      replyMatch: answer ? (answer.explicit ? 'explicit' : 'guess') : null,
      replyUncertain,
      cancelledAt: row.cancelled_at,
      cancelReason: row.cancel_reason ? redactSecrets(row.cancel_reason).text : null,
    };
  };

  const items: PanelTaskItem[] = [];
  let cursor = { created_at: '9999-12-31T23:59:59.999Z', id: '' };
  for (let page = 0; page < TASK_FLOW_MAX_PAGES && items.length < TASK_FLOW_LIMIT; page += 1) {
    const batch = fetchPage(cursor);
    if (batch.length === 0) {
      break;
    }
    const last = batch[batch.length - 1] as TaskQueryRow;
    cursor = { created_at: last.created_at, id: last.id };
    for (const row of batch) {
      const item = taskItemFor(row);
      if (item) {
        items.push(item);
        if (items.length >= TASK_FLOW_LIMIT) {
          break;
        }
      }
    }
  }
  return items;
}

interface OpenRunJoinRow {
  id: string;
  agent_id: string;
  status: AgentRunStatus;
  started_at: string;
  live_agent_status: string | null;
}

function extractPromptPreview(paneText: string): string | null {
  const lines = paneText.split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const raw = lines[i]?.trim() ?? '';
    const match = /^[›❯]\s+(.+)$/.exec(raw);
    if (!match?.[1]) {
      continue;
    }
    const candidate = match[1].trim();
    if (
      candidate.length === 0 ||
      candidate.startsWith('Ask Codex to do anything') ||
      candidate.startsWith('Try "') ||
      candidate.startsWith('[Image #') ||
      /^\d+\.\s/.test(candidate)
    ) {
      continue;
    }
    const clean = redactSecrets(candidate).text.trim();
    if (clean.length === 0) {
      continue;
    }
    return clean.length > 140 ? `${clean.slice(0, 137)}...` : clean;
  }
  return null;
}

function truncatePreview(text: string): string {
  const clean = text.replace(/[\u0000-\u001f\u007f\s]+/g, ' ').trim();
  return clean.length > 140 ? `${clean.slice(0, 137)}...` : clean;
}

// Prefer the real pending inbox message over the pane: a woken agent's last `❯` line is only the
// fixed wake nudge. Bodies are already redacted at write; redact again defensively.
function runPromptPreview(ctx: OrknexContext, agent: AgentListItem, paneText: string): string | null {
  const row = ctx.db
    .prepare(
      "SELECT from_label, body FROM messages WHERE to_agent_id = ? AND status = 'pending' ORDER BY created_at DESC LIMIT 1",
    )
    .get(agent.id) as { from_label: string; body: string } | undefined;
  if (row) {
    const text = truncatePreview(redactSecrets(`${row.from_label}: ${row.body}`).text);
    if (text.length > 0) {
      return text;
    }
  }
  const pane = extractPromptPreview(paneText);
  if (pane === null) {
    return null;
  }
  try {
    const nudge = truncatePreview(loadCliRule(agent.cli).wakeNudge);
    const head = nudge.slice(0, 40);
    if (head.length > 0 && (pane.startsWith(head) || nudge.startsWith(pane))) {
      return null;
    }
  } catch {
    // unknown cli rule: keep the pane preview
  }
  return pane;
}

// A run opens only after the state persisted for this long (wall clock, so the number of open
// tabs polling the snapshot does not change it); typing in an attached session creates no runs.
const BUSY_MS_TO_OPEN_RUN = 2500;
// "busy" inferred only from pane changes (no classifier busy marker) also fires for startup banners,
// terminal resizes on attach and typing, so it needs a much longer streak before it counts as real work.
const ACTIVITY_BUSY_MS_TO_OPEN_RUN = 8000;
// Closing is debounced too: a slow model (e.g. a gateway answering in 30 s) can leave the CLI's chrome
// looking idle between two turns of the SAME task. A run closes only after idle persisted this long AND
// the agent has no unacknowledged inbox message (workers ack the task when they are done) ...
const IDLE_MS_TO_CLOSE_RUN = 5000;
// ... or, for an agent that never acks, after idle persisted this long. Either way the run's end time is
// the first idle observation, so the grace period never inflates the reported duration.
const IDLE_MS_TO_FORCE_CLOSE_RUN = 90_000;

export interface RunStreaks {
  /** First wall-clock ms an agent without an open run was seen busy/waiting. */
  busySince: Map<string, number>;
  /** First wall-clock ms an agent with an open run was seen idle. */
  idleSince: Map<string, number>;
}

function syncAgentRuns(
  ctx: OrknexContext,
  agents: readonly AgentListItem[],
  paneByAgentId: ReadonlyMap<string, string>,
  streaks: RunStreaks,
  activityBusyIds: ReadonlySet<string>,
  nowMs: number,
  nowIso: string,
): void {
  const activeById = new Map(agents.map((a) => [a.id, a]));
  const busyStreaks = streaks.busySince;
  const idleStreaks = streaks.idleSince;

  ctx.db.transaction(() => {
    const openRows = ctx.db
      .prepare(
        `SELECT r.id, r.agent_id, r.status, r.started_at, a.status AS live_agent_status
         FROM agent_runs r
         LEFT JOIN agents a ON a.id = r.agent_id
         WHERE r.ended_at IS NULL`,
      )
      .all() as OpenRunJoinRow[];

    const openByAgentId = new Map<string, OpenRunJoinRow>();
    for (const row of openRows) {
      openByAgentId.set(row.agent_id, row);
    }

    const insertRunStmt = ctx.db.prepare(
      `INSERT INTO agent_runs (
         id, agent_id, agent_name, cli, status, prompt_preview, started_at, ended_at, duration_sec
       ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, NULL)`,
    );
    const updateRunStatusStmt = ctx.db.prepare(
      'UPDATE agent_runs SET status = ? WHERE id = ?',
    );
    const closeRunStmt = ctx.db.prepare(
      'UPDATE agent_runs SET status = ?, ended_at = ?, duration_sec = ? WHERE id = ?',
    );

    const pendingInboxStmt = ctx.db.prepare(
      // Only tasks that were already waiting when idle began: a NEW task arriving during the grace
      // period starts its own run instead of extending the finished one.
      "SELECT 1 AS one FROM messages WHERE to_agent_id = ? AND status = 'pending' AND created_at <= ? LIMIT 1",
    );

    const newTaskStmt = ctx.db.prepare(
      'SELECT 1 AS one FROM messages WHERE to_agent_id = ? AND created_at > ? LIMIT 1',
    );

    const computeDuration = (startedAt: string, endMs: number = nowMs): number => {
      const startMs = Date.parse(startedAt);
      if (Number.isNaN(startMs)) {
        return 0;
      }
      return Math.max(0, Math.round((endMs - startMs) / 1000));
    };

    for (const agent of agents) {
      const openRun = openByAgentId.get(agent.id);
      // Time based (not per call): several tabs/SSE connections poll the same map.
      const tracksStreak =
        !openRun && (agent.status === 'busy' || agent.status === 'waiting_approval');
      let firstSeenMs = nowMs;
      if (tracksStreak) {
        firstSeenMs = busyStreaks.get(agent.id) ?? nowMs;
        busyStreaks.set(agent.id, firstSeenMs);
      } else {
        busyStreaks.delete(agent.id);
      }
      const graceIdleFromMs = idleStreaks.get(agent.id);
      if (agent.status !== 'idle' || !openRun) {
        idleStreaks.delete(agent.id);
      }
      if (
        openRun &&
        graceIdleFromMs !== undefined &&
        (agent.status === 'busy' || agent.status === 'waiting_approval')
      ) {
        // Work resumed inside the idle grace. If that is because a NEW task arrived after the
        // previous one finished (nothing older is still unacked), the finished run ends at its
        // first idle observation and the new task gets its own run.
        const graceIdleIso = new Date(graceIdleFromMs).toISOString();
        const newTaskArrived = newTaskStmt.get(agent.id, graceIdleIso) !== undefined;
        const olderTaskPending = pendingInboxStmt.get(agent.id, graceIdleIso) !== undefined;
        if (newTaskArrived && !olderTaskPending) {
          closeRunStmt.run(
            'completed',
            graceIdleIso,
            computeDuration(openRun.started_at, graceIdleFromMs),
            openRun.id,
          );
          const runId = `run_${crypto.randomBytes(8).toString('hex')}`;
          const preview = runPromptPreview(ctx, agent, paneByAgentId.get(agent.id) ?? '');
          insertRunStmt.run(
            runId,
            agent.id,
            agent.name,
            agent.cli,
            agent.status === 'busy' ? 'running' : 'waiting_approval',
            preview,
            nowIso,
          );
          continue;
        }
      }
      if (agent.status === 'busy') {
        if (!openRun) {
          const needed = activityBusyIds.has(agent.id)
            ? ACTIVITY_BUSY_MS_TO_OPEN_RUN
            : BUSY_MS_TO_OPEN_RUN;
          if (nowMs - firstSeenMs < needed) {
            continue;
          }
          const runId = `run_${crypto.randomBytes(8).toString('hex')}`;
          const preview = runPromptPreview(ctx, agent, paneByAgentId.get(agent.id) ?? '');
          // The run began when the streak began, not when it became long enough to count.
          const startedIso = new Date(firstSeenMs).toISOString();
          insertRunStmt.run(runId, agent.id, agent.name, agent.cli, 'running', preview, startedIso);
        } else if (openRun.status === 'waiting_approval') {
          updateRunStatusStmt.run('running', openRun.id);
        }
      } else if (agent.status === 'waiting_approval') {
        if (!openRun) {
          // Unknown screens (e.g. a login prompt) classify as waiting_approval; require persistence.
          if (nowMs - firstSeenMs < BUSY_MS_TO_OPEN_RUN) {
            continue;
          }
          const runId = `run_${crypto.randomBytes(8).toString('hex')}`;
          const preview = runPromptPreview(ctx, agent, paneByAgentId.get(agent.id) ?? '');
          insertRunStmt.run(
            runId,
            agent.id,
            agent.name,
            agent.cli,
            'waiting_approval',
            preview,
            new Date(firstSeenMs).toISOString(),
          );
        } else if (openRun.status === 'running') {
          updateRunStatusStmt.run('waiting_approval', openRun.id);
        }
      } else if (agent.status === 'idle') {
        if (openRun) {
          const idleFromMs = idleStreaks.get(agent.id) ?? nowMs;
          idleStreaks.set(agent.id, idleFromMs);
          const idleForMs = nowMs - idleFromMs;
          const hasPendingInbox =
            pendingInboxStmt.get(agent.id, new Date(idleFromMs).toISOString()) !== undefined;
          if (
            (idleForMs >= IDLE_MS_TO_CLOSE_RUN && !hasPendingInbox) ||
            idleForMs >= IDLE_MS_TO_FORCE_CLOSE_RUN
          ) {
            closeRunStmt.run(
              'completed',
              new Date(idleFromMs).toISOString(),
              computeDuration(openRun.started_at, idleFromMs),
              openRun.id,
            );
            idleStreaks.delete(agent.id);
          }
        }
      }
    }

    for (const streak of [busyStreaks, idleStreaks]) {
      for (const id of streak.keys()) {
        if (!activeById.has(id)) {
          streak.delete(id);
        }
      }
    }

    for (const openRun of openRows) {
      const active = activeById.get(openRun.agent_id);
      // Absence from the (limited) active list alone is not proof: an agent the DB still lists
      // as active keeps its run open.
      const dbSaysGone =
        openRun.live_agent_status === null ||
        openRun.live_agent_status === 'stopped' ||
        openRun.live_agent_status === 'dead';
      if (
        (!active && dbSaysGone) ||
        active?.status === 'stopped' ||
        active?.status === 'dead' ||
        openRun.live_agent_status === 'stopped' ||
        openRun.live_agent_status === 'dead'
      ) {
        const terminalStatus: AgentRunStatus =
          active?.status === 'dead' || openRun.live_agent_status === 'dead' ? 'dead' : 'stopped';
        closeRunStmt.run(terminalStatus, nowIso, computeDuration(openRun.started_at), openRun.id);
      }
    }
  }).immediate();
}

export interface PaneActivityEntry {
  hash: string;
  changedAt: number;
  /** Whether the classifier said idle when this hash was recorded. */
  wasIdle?: boolean;
}

export type PaneActivityMap = Map<string, PaneActivityEntry>;

// Busy/idle streak counters live next to the caller-owned activity map (same lifetime).
const runStreaksByActivityMap = new WeakMap<PaneActivityMap, RunStreaks>();

export function buildPanelSnapshot(
  ctx: OrknexContext,
  opts: {
    selectedAgent?: string;
    includeStopped?: boolean;
    lines?: number;
    requestId?: string;
    paneActivity?: PaneActivityMap;
    activityWindowMs?: number;
    /** Read-only request path: no reconcile (no wake keys, no stop/limit writes) — the tracker does it. */
    skipReconcile?: boolean;
    /** Language of the approval explanations; default is the process UI language. */
    language?: MenuLanguage;
    /** Statuses the tracker derived from pane activity (streaming output while the chrome says idle). */
    statusOverlay?: ReadonlyMap<string, { status: AgentListItem['status']; lastStateAt: string }>;
  } = {},
): PanelSnapshot {
  const requestId = opts.requestId ?? generateRequestId();
  const includeStopped = opts.includeStopped ?? false;
  const rawLines = opts.lines;
  const screenLines =
    typeof rawLines === 'number' && Number.isFinite(rawLines)
      ? Math.max(15, Math.min(120, Math.floor(rawLines)))
      : 50;
  const clampedScreenLines = Math.min(screenLines, ctx.config.limits.maxScreenLines);
  const activityWindowMs = opts.activityWindowMs ?? 3500;

  // Active agents are fetched independently of the (possibly truncated) display list so run
  // tracking and the approval strip never treat a missing row as a stopped agent.
  const activeRes = listAgents(
    ctx,
    OPERATOR_CALLER,
    { includeStopped: false, limit: 100 },
    requestId,
    { skipAudit: true, skipReconcile: opts.skipReconcile === true },
  );
  if (opts.statusOverlay) {
    for (const agent of activeRes.agents) {
      const over = opts.statusOverlay.get(agent.id);
      if (over && agent.status === 'idle') {
        agent.status = over.status;
        agent.lastStateAt = over.lastStateAt;
      }
    }
  }
  // The second query is DB-only: the first already reconciled tmux this poll.
  const listRes = includeStopped
    ? listAgents(ctx, OPERATOR_CALLER, { includeStopped: true, limit: 50 }, requestId, {
        skipAudit: true,
        skipReconcile: true,
      })
    : activeRes;
  if (includeStopped) {
    for (const agent of listRes.agents) {
      const live = activeRes.agents.find((a) => a.id === agent.id);
      if (live) {
        agent.status = live.status;
        agent.lastStateAt = live.lastStateAt;
      }
    }
  }

  const requestedId = opts.selectedAgent?.trim();
  const selectedFromRequested = requestedId
    ? listRes.agents.find((a) => a.id === requestedId || a.name === requestedId)
    : undefined;
  const fallbackActive = listRes.agents.find(
    (a) => a.status !== 'stopped' && a.status !== 'dead',
  );
  const selectedAgent = selectedFromRequested ?? fallbackActive ?? listRes.agents[0] ?? null;

  let selectedScreen: ReadAgentScreenResult | null = null;
  let selectedScreenError: string | null = null;
  if (selectedAgent && selectedAgent.status !== 'stopped' && selectedAgent.status !== 'dead') {
    try {
      selectedScreen = readAgentScreenReadOnly(ctx, {
        agent: selectedAgent.id,
        lines: clampedScreenLines,
      });
    } catch (err) {
      selectedScreen = null;
      selectedScreenError = 'Screen read failed';
      createLogger('orknex-ui').warn('panel_screen_error', {
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }

  if (opts.paneActivity) {
    const activeRows = ctx.db
      .prepare("SELECT id, tmux_session FROM agents WHERE status NOT IN ('stopped', 'dead')")
      .all() as Array<{ id: string; tmux_session: string }>;
    const sessionById = new Map(activeRows.map((r) => [r.id, r.tmux_session]));
    const paneByAgentId = new Map<string, string>();
    const activityBusyIds = new Set<string>();
    const nowDate = ctx.now();
    const nowMs = nowDate.getTime();
    const nowIso = nowDate.toISOString();

    for (const existingId of opts.paneActivity.keys()) {
      if (!sessionById.has(existingId)) {
        opts.paneActivity.delete(existingId);
      }
    }

    for (const agent of activeRes.agents) {
      if (agent.status === 'stopped' || agent.status === 'dead') {
        continue;
      }
      const tmuxSession = sessionById.get(agent.id);
      if (!tmuxSession) {
        continue;
      }
      let paneText: string;
      try {
        paneText = ctx.tmux.capturePane(tmuxSession).trimEnd();
      } catch {
        continue;
      }
      paneByAgentId.set(agent.id, paneText);

      const hash = crypto.createHash('sha256').update(paneText).digest('hex');
      const prev = opts.paneActivity.get(agent.id);
      if (agent.status !== 'idle') {
        // Track the pane while busy too, so the screen change of a run ending is not mistaken
        // for fresh activity on the first idle poll (that faked ~3.5 s of extra work per run).
        opts.paneActivity.set(agent.id, { hash, changedAt: 0, wasIdle: false });
        continue;
      }

      let changedAt: number;
      if (!prev || prev.wasIdle === false) {
        // First idle observation (new agent or just finished): this screen is the baseline.
        changedAt = 0;
        opts.paneActivity.set(agent.id, { hash, changedAt, wasIdle: true });
      } else if (prev.hash !== hash) {
        changedAt = nowMs;
        opts.paneActivity.set(agent.id, { hash, changedAt, wasIdle: true });
      } else {
        changedAt = prev.changedAt;
      }

      if (changedAt > 0 && nowMs - changedAt < activityWindowMs) {
        agent.status = 'busy';
        activityBusyIds.add(agent.id);
        agent.lastStateAt = new Date(changedAt).toISOString();
        const displayed = listRes.agents.find((a) => a.id === agent.id);
        if (displayed && displayed !== agent) {
          displayed.status = agent.status;
          displayed.lastStateAt = agent.lastStateAt;
        }
        if (selectedScreen && selectedScreen.agentId === agent.id) {
          selectedScreen.status = 'busy';
        }
      }
    }

    let streaks = runStreaksByActivityMap.get(opts.paneActivity);
    if (!streaks) {
      streaks = { busySince: new Map(), idleSince: new Map() };
      runStreaksByActivityMap.set(opts.paneActivity, streaks);
    }
    syncAgentRuns(ctx, activeRes.agents, paneByAgentId, streaks, activityBusyIds, nowMs, nowIso);
  }

  const rawMessages = ctx.db
    .prepare(
      `SELECT
         m.id,
         m.from_agent_id,
         m.from_label,
         m.to_agent_id,
         a.name AS to_name,
         m.body,
         m.redacted,
         m.status,
         m.wake_status,
         m.created_at,
         m.cancelled_at
       FROM messages m
       LEFT JOIN agents a ON a.id = m.to_agent_id
       ORDER BY m.created_at DESC
       LIMIT 30`,
    )
    .all() as MessageQueryRow[];

  const rawOperatorMessages = ctx.db
    .prepare(
      `SELECT
         id,
         from_agent_id,
         from_label,
         'operator' AS to_agent_id,
         'operator' AS to_name,
         body,
         redacted,
         status,
         'not_attempted' AS wake_status,
         created_at,
         NULL AS cancelled_at
       FROM operator_messages
       ORDER BY created_at DESC
       LIMIT 30`,
    )
    .all() as MessageQueryRow[];

  const deliveryNowMs = ctx.now().getTime();
  const deliveryStuckSec = stuckThresholdSec(ctx);
  const deliveryTargets = loadDeliveryTargets(
    ctx,
    rawMessages.map((r) => r.to_agent_id),
  );
  const combinedMessages: PanelMessageItem[] = [...rawMessages, ...rawOperatorMessages]
    .sort((a, b) => (a.created_at < b.created_at ? 1 : a.created_at > b.created_at ? -1 : 0))
    .slice(0, 30)
    .map((row) => {
      const safeBody = redactSecrets(row.body);
      const safeFrom = redactSecrets(row.from_label).text;
      return {
        id: row.id,
        fromAgentId: row.from_agent_id,
        from: safeFrom,
        toAgentId: row.to_agent_id,
        toName: row.to_name ?? row.to_agent_id,
        body: safeBody.text,
        redacted: Boolean(row.redacted) || safeBody.redacted,
        status: row.status,
        wakeStatus: row.wake_status,
        delivery: deliveryState(
          row,
          row.to_agent_id === 'operator' ? null : (deliveryTargets.get(row.to_agent_id) ?? null),
          deliveryNowMs,
          deliveryStuckSec,
        ),
        cancelledAt: row.cancelled_at,
        createdAt: row.created_at,
      };
    });

  const auditEntries = listAuditLogs(ctx.db, 40);

  const rawRuns = ctx.db
    .prepare(
      `SELECT id, agent_id, agent_name, cli, status, prompt_preview, started_at, ended_at, duration_sec
       FROM agent_runs
       ORDER BY started_at DESC
       LIMIT 40`,
    )
    .all() as AgentRunQueryRow[];

  const pendingApprovals: PanelPendingApproval[] = listPendingApprovals(ctx, opts.language).map((pending) => ({
    agentId: pending.agentId,
    name: pending.name,
    prompt: pending.prompt,
    question: approvalQuestion(pending.prompt),
    explanation: pending.explanation,
    code: pending.code,
  }));

  const runs: PanelRunItem[] = rawRuns.map((row) => ({
    id: row.id,
    agentId: row.agent_id,
    agentName: row.agent_name,
    cli: row.cli,
    status: row.status,
    promptPreview: row.prompt_preview ? redactSecrets(row.prompt_preview).text : null,
    startedAt: row.started_at,
    endedAt: row.ended_at,
    durationSec: row.duration_sec,
  }));

  return {
    generatedAt: ctx.now().toISOString(),
    tmuxSocket: ctx.config.tmuxSocket,
    agents: listRes.agents,
    pendingApprovals,
    selectedAgentId: selectedAgent?.id ?? null,
    selectedScreen,
    selectedScreenError,
    messages: combinedMessages,
    auditEntries,
    runs,
    tasks: buildTaskFlow(ctx),
  };
}

/** Last question line of an already-redacted prompt box. The code itself comes from listPendingApprovals. */
function approvalQuestion(prompt: string): string | null {
  const lines = prompt.split('\n');
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = (lines[i] ?? '').trim().replace(/^│\s*/, '');
    if (line.endsWith('?')) {
      return line;
    }
  }
  return null;
}

function parseScreenLinesParam(raw: string | null): number | undefined {
  if (!raw) {
    return undefined;
  }
  const n = Number(raw);
  if (!Number.isFinite(n)) {
    return undefined;
  }
  return Math.max(15, Math.min(120, Math.floor(n)));
}

function isAllowedHostHeader(hostHeader: string | undefined, boundPort: number): boolean {
  if (!hostHeader) {
    return false;
  }
  const normalized = hostHeader.trim().toLowerCase();
  const allowedHosts = new Set([
    `127.0.0.1:${boundPort}`,
    `localhost:${boundPort}`,
    '127.0.0.1',
    'localhost',
  ]);
  return allowedHosts.has(normalized);
}

// Browsers attach Sec-Fetch-Site / Origin; a page on another site must not read the panel API.
function isTopLevelPageNavigation(req: IncomingMessage): boolean {
  // A user clicking a link (chat, docs, terminal) into the static page is harmless: it has no
  // side effects and cannot be framed. Only the HTML shell at "/" is exempt, never /api/*.
  const pathname = (req.url ?? '').split('?')[0];
  const mode = req.headers['sec-fetch-mode'];
  const dest = req.headers['sec-fetch-dest'];
  return /^\/(?:p\/[0-9a-f]{32}\/)?$/.test(pathname ?? '') && mode === 'navigate' && dest === 'document';
}

function isCrossSiteRequest(req: IncomingMessage, boundPort: number): boolean {
  if (isTopLevelPageNavigation(req)) {
    return false;
  }
  const fetchSite = req.headers['sec-fetch-site'];
  if (typeof fetchSite === 'string') {
    // Ports do not separate sites: a page on another localhost port is "same-site". Only the panel's
    // own page (same-origin) or a direct request (none) may call the API.
    const site = fetchSite.trim().toLowerCase();
    if (site !== 'same-origin' && site !== 'none') {
      return true;
    }
  }
  const origin = req.headers.origin;
  if (typeof origin === 'string') {
    const normalized = origin.trim().toLowerCase();
    return (
      normalized !== `http://127.0.0.1:${boundPort}` &&
      normalized !== `http://localhost:${boundPort}`
    );
  }
  return false;
}

function applyCommonSecurityHeaders(res: ServerResponse): void {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'camera=(), geolocation=(), microphone=()');
  res.setHeader('Cache-Control', 'no-store');
}

const PANEL_COOKIE = 'orknex_panel';

/**
 * Secret folder the panel is served from. Cookies ignore ports, so with `Path=/` any other server on
 * 127.0.0.1 would be sent the token; it cannot guess this path.
 */
function panelBasePath(accessToken: string): string {
  return `/p/${crypto.createHash('sha256').update(`path:${accessToken}`).digest('hex').slice(0, 32)}/`;
}
/** Browser-only language choice, set by the page's TR | EN switch; never stored by the server. */
const LANGUAGE_COOKIE = 'orknex_lang';
/** Longest `Cookie` header looked at, so a hostile header costs nothing. */
const MAX_COOKIE_HEADER_CHARS = 8192;

/** Constant-time compare of two secrets of any length (hashed first so lengths never leak). */
function tokenMatches(candidate: string | null | undefined, token: string): boolean {
  if (typeof candidate !== 'string' || candidate.length === 0) {
    return false;
  }
  const a = crypto.createHash('sha256').update(candidate).digest();
  const b = crypto.createHash('sha256').update(token).digest();
  return crypto.timingSafeEqual(a, b);
}

function cookieValue(header: string | undefined, name: string): string | null {
  for (const part of (header ?? '').split(';')) {
    const eq = part.indexOf('=');
    if (eq > 0 && part.slice(0, eq).trim() === name) {
      return part.slice(eq + 1).trim();
    }
  }
  return null;
}

/** Per request: valid `orknex_lang` cookie, else the first supported `Accept-Language`, else the fallback. */
function resolveRequestLanguage(req: IncomingMessage, fallback: MenuLanguage): MenuLanguage {
  const cookieHeader = req.headers.cookie;
  const fromCookie = languageFromCookieValue(
    cookieValue(cookieHeader === undefined ? undefined : cookieHeader.slice(0, MAX_COOKIE_HEADER_CHARS), LANGUAGE_COOKIE),
  );
  if (fromCookie !== null) {
    return fromCookie;
  }
  const accept = req.headers['accept-language'];
  return languageFromAcceptLanguage(typeof accept === 'string' ? accept : undefined) ?? fallback;
}

function renderUnauthorizedPage(): string {
  return (
    '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<title>Orknex</title><body style="font-family:system-ui;background:#111;color:#eee;padding:2rem">' +
    '<p>Paneli <code>ork ui</code> komutuyla aç.</p><p>Open the panel with <code>ork ui</code>.</p></body>'
  );
}

function sendJson(res: ServerResponse, statusCode: number, body: unknown): void {
  const payload = JSON.stringify(body);
  applyCommonSecurityHeaders(res);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload, 'utf8'),
  });
  res.end(payload);
}

export function openUrlInBrowser(url: string): void {
  const cmd = process.platform === 'darwin' ? 'open' : 'xdg-open';
  execFile(cmd, [url], () => {
    // Non-blocking best-effort browser launch.
  });
}

/** Open live panel tabs served at once; more get 503 (each tab is one SSE stream). */
const MAX_SSE_CONNECTIONS = 8;
/** A stream whose reader has not drained for this long is closed. */
const SSE_STALL_MS = 30_000;

/**
 * SSE writes with backpressure: while the socket buffer is full (`write` returned false) callers skip
 * their snapshot (`backpressured()` is true), and the first tick after 'drain' sends a fresh one. A
 * reader that has not drained for `stallMs` is disconnected, so a stopped tab or proxy cannot grow
 * the panel process's memory with queued snapshots.
 */
export function sseSender(
  res: Pick<ServerResponse, 'write' | 'on' | 'destroy'>,
  stallMs: number,
  onStalled: () => void,
  now: () => number = Date.now,
): { send: (chunk: string) => void; backpressured: () => boolean } {
  let stalledSince: number | null = null;
  res.on('drain', () => {
    stalledSince = null;
  });
  return {
    send: (chunk) => {
      if (!res.write(chunk)) {
        stalledSince = now();
      }
    },
    backpressured: () => {
      if (stalledSince === null) {
        return false;
      }
      if (now() - stalledSince >= stallMs) {
        onStalled();
        res.destroy();
      }
      return true;
    },
  };
}
/** A diff is shared by every tab asking within this window. */
const DIFF_CACHE_MS = 4000;

export async function startPanelServer(
  options: PanelServerOptions = {},
): Promise<PanelServerHandle> {
  const { renderPanelHtml } = await import('./panel-html.js');
  const logger = createLogger('orknex-ui');
  const fallbackLanguage = options.language ?? getUiLanguage();
  const port = options.port ?? 4321;
  const pollMs = Math.max(500, options.pollMs ?? 1500);
  const openCtx = options.ctxFactory ?? (() => createContext({ home: options.home }));

  // Verify config/DB eagerly and audit UI startup once.
  const initCtx = openCtx();
  try {
    writeAuditLog(initCtx.db, {
      requestId: generateRequestId(),
      callerId: 'operator',
      action: 'ui_panel_start',
      outcome: 'ok',
      meta: { port },
    });
  } finally {
    initCtx.close();
  }

  const sseTimers = new Set<ReturnType<typeof setInterval>>();
  const sseResponses = new Set<ServerResponse>();
  const paneActivity: PaneActivityMap = new Map();
  // The tracker is the only writer (reconcile, wakes, run tracking, limits); requests only read.
  let statusOverlay = new Map<string, { status: AgentListItem['status']; lastStateAt: string }>();
  // Consecutive tracker failures: surfaced to every page instead of a silent "Canlı".
  let trackerFailedSince: string | null = null;
  let trackerFailures = 0;
  const readUsage = createUsageFeed(
    (now) => {
      const ctx = openCtx();
      try {
        return loadUsageRows(ctx.db, now);
      } finally {
        ctx.close();
      }
    },
    (err) => {
      logger.warn('panel_usage_error', {
        message: redactSecrets(err instanceof Error ? err.message : String(err)).text,
      });
    },
  );
  // One snapshot per (agent, lines, includeStopped) per poll, shared by every open tab.
  const snapshotCache = new Map<string, { at: number; snapshot: PanelSnapshot }>();
  const readSnapshot = (
    selectedAgent: string | undefined,
    includeStopped: boolean,
    lines: number | undefined,
    language: MenuLanguage,
  ): PanelSnapshot => {
    const key = `${selectedAgent ?? ''}|${includeStopped ? 1 : 0}|${lines ?? ''}|${language}`;
    const hit = snapshotCache.get(key);
    const now = Date.now();
    if (hit && now - hit.at < pollMs / 2) {
      return { ...hit.snapshot, usage: readUsage(language), trackerStalledSince: trackerFailures >= 2 ? trackerFailedSince : null };
    }
    const ctx = openCtx();
    try {
      const snapshot = buildPanelSnapshot(ctx, { selectedAgent, includeStopped, lines, skipReconcile: true, statusOverlay, language });
      snapshotCache.set(key, { at: now, snapshot });
      for (const [k, v] of snapshotCache) {
        if (now - v.at > pollMs * 4) {
          snapshotCache.delete(k);
        }
      }
      return { ...snapshot, usage: readUsage(language), trackerStalledSince: trackerFailures >= 2 ? trackerFailedSince : null };
    } finally {
      ctx.close();
    }
  };
  // Diffs run only on request (the tab is open), never in the tracker or the event stream.
  const diffCache = new Map<string, { at: number; diff: Promise<AgentDiff> }>();
  const readDiff = (agent: string, language: MenuLanguage): Promise<AgentDiff> | null => {
    const ctx = openCtx();
    try {
      const target = findDiffTarget(ctx.db, agent);
      if (!target) {
        return null;
      }
      const now = Date.now();
      for (const [id, entry] of diffCache) {
        if (now - entry.at >= DIFF_CACHE_MS) {
          diffCache.delete(id);
        }
      }
      // The cached text carries a reason in one language, so the language is part of the key.
      const cacheKey = `${target.agentId}|${language}`;
      let entry = diffCache.get(cacheKey);
      if (!entry) {
        entry = { at: now, diff: computeAgentDiff(target, ctx.config, language) };
        diffCache.set(cacheKey, entry);
      }
      return entry.diff;
    } finally {
      ctx.close();
    }
  };
  let boundPort = port;
  // Per-start secret, memory only: never logged, audited or written to config.
  const accessToken = crypto.randomBytes(32).toString('hex');

  const handleRequestUnsafe = (req: IncomingMessage, res: ServerResponse): void => {
    if (!isAllowedHostHeader(req.headers.host, boundPort)) {
      applyCommonSecurityHeaders(res);
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Forbidden host');
      return;
    }

    if (isCrossSiteRequest(req, boundPort)) {
      applyCommonSecurityHeaders(res);
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Forbidden origin');
      return;
    }

    const method = req.method ?? 'GET';
    if (method !== 'GET' && method !== 'HEAD') {
      applyCommonSecurityHeaders(res);
      res.setHeader('Allow', 'GET, HEAD');
      res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Method Not Allowed');
      return;
    }

    const parsedUrl = new URL(req.url ?? '/', `http://127.0.0.1:${boundPort}`);
    const basePath = panelBasePath(accessToken);
    const pathname = parsedUrl.pathname.startsWith(basePath)
      ? `/${parsedUrl.pathname.slice(basePath.length)}`
      : parsedUrl.pathname;

    const authorised = tokenMatches(cookieValue(req.headers.cookie, PANEL_COOKIE), accessToken);

    if (pathname === '/' && (!authorised || parsedUrl.searchParams.has('k'))) {
      applyCommonSecurityHeaders(res);
      if (tokenMatches(parsedUrl.searchParams.get('k'), accessToken)) {
        // The token leaves the address bar and history; the cookie is not readable by page scripts.
        res.writeHead(303, {
          'Set-Cookie': `${PANEL_COOKIE}=${accessToken}; HttpOnly; SameSite=Strict; Path=${basePath}`,
          Location: basePath,
        });
        res.end();
        return;
      }
      if (authorised) {
        res.writeHead(303, { Location: basePath });
        res.end();
        return;
      }
      const page = renderUnauthorizedPage();
      res.writeHead(401, {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Length': Buffer.byteLength(page, 'utf8'),
      });
      res.end(method === 'HEAD' ? undefined : page);
      return;
    }

    if (pathname.startsWith('/api/') && !authorised) {
      sendJson(res, 401, { error: 'Unauthorized' });
      return;
    }

    if (pathname === '/') {
      const nonce = crypto.randomBytes(16).toString('base64');
      const html = renderPanelHtml(nonce, resolveRequestLanguage(req, fallbackLanguage));
      applyCommonSecurityHeaders(res);
      res.setHeader(
        'Content-Security-Policy',
        `default-src 'self'; script-src 'nonce-${nonce}' 'strict-dynamic'; style-src 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'`,
      );
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Length': Buffer.byteLength(html, 'utf8'),
      });
      if (method === 'HEAD') {
        res.end();
      } else {
        res.end(html);
      }
      return;
    }

    if (pathname === '/health') {
      let dbStatus = 'ok';
      let ctx: OrknexContext | undefined;
      try {
        ctx = openCtx();
        ctx.db.prepare('SELECT 1').get();
      } catch {
        dbStatus = 'error';
      } finally {
        ctx?.close();
      }
      sendJson(res, dbStatus === 'ok' ? 200 : 503, {
        status: dbStatus === 'ok' ? 'ok' : 'degraded',
        timestamp: new Date().toISOString(),
        checks: { db: dbStatus },
      });
      return;
    }

    if (pathname === '/api/snapshot') {
      const selectedAgent = parsedUrl.searchParams.get('agent') ?? undefined;
      const includeStopped = parsedUrl.searchParams.get('includeStopped') === '1';
      const lines = parseScreenLinesParam(parsedUrl.searchParams.get('lines'));
      try {
        sendJson(res, 200, readSnapshot(selectedAgent, includeStopped, lines, resolveRequestLanguage(req, fallbackLanguage)));
      } catch (err) {
        logger.warn('panel_snapshot_error', {
          message: err instanceof Error ? err.message : String(err),
        });
        sendJson(res, 500, { error: 'Snapshot failed' });
      }
      return;
    }

    if (pathname === '/api/diff') {
      const failed = (err: unknown): void => {
        logger.warn('panel_diff_error', {
          message: redactSecrets(err instanceof Error ? err.message : String(err)).text,
        });
        sendJson(res, 500, { error: 'Diff failed' });
      };
      try {
        const pending = readDiff(parsedUrl.searchParams.get('agent') ?? '', resolveRequestLanguage(req, fallbackLanguage));
        if (!pending) {
          sendJson(res, 404, { error: 'Unknown agent' });
          return;
        }
        pending.then((diff) => sendJson(res, 200, diff)).catch(failed);
      } catch (err) {
        failed(err);
      }
      return;
    }

    if (pathname === '/api/events') {
      const selectedAgent = parsedUrl.searchParams.get('agent') ?? undefined;
      const includeStopped = parsedUrl.searchParams.get('includeStopped') === '1';
      const lines = parseScreenLinesParam(parsedUrl.searchParams.get('lines'));

      applyCommonSecurityHeaders(res);
      if (method === 'HEAD') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
        res.end();
        return;
      }
      const language = resolveRequestLanguage(req, fallbackLanguage);
      const tooManyTabs = sseResponses.size >= MAX_SSE_CONNECTIONS;
      if (parsedUrl.searchParams.get('check') === '1') {
        res.writeHead(tooManyTabs ? 503 : 204, { 'Retry-After': '5' });
        res.end();
        return;
      }
      if (tooManyTabs) {
        res.writeHead(503, { 'Content-Type': 'text/plain; charset=utf-8', 'Retry-After': '5' });
        res.end(pickIn(language, 'Çok fazla sekme açık olabilir (en fazla 8)', 'Too many tabs may be open (at most 8)'));
        return;
      }
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        Connection: 'keep-alive',
      });
      sseResponses.add(res);

      const { send, backpressured } = sseSender(res, SSE_STALL_MS, () => logger.warn('panel_sse_stalled', {}));
      const pushSnapshot = (): void => {
        if (res.writableEnded || res.destroyed || backpressured()) {
          return;
        }
        try {
          const snapshot = readSnapshot(selectedAgent, includeStopped, lines, language);
          send(`event: snapshot\ndata: ${JSON.stringify({ ...snapshot, pollMs })}\n\n`);
        } catch (err) {
          logger.warn('panel_sse_error', {
            message: err instanceof Error ? err.message : String(err),
          });
          // Generic payload only: no stack or internal detail reaches the browser.
          send(`event: snapshot_error\ndata: ${JSON.stringify({ message: 'Snapshot failed' })}\n\n`);
        }
      };

      pushSnapshot();
      const timer = setInterval(pushSnapshot, pollMs);
      sseTimers.add(timer);

      req.on('close', () => {
        clearInterval(timer);
        sseTimers.delete(timer);
        sseResponses.delete(res);
        if (!res.writableEnded) {
          res.end();
        }
      });
      return;
    }

    applyCommonSecurityHeaders(res);
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not Found');
  };

  // A malformed request target (new URL throws) or any handler bug must answer 400/500, never kill the server.
  const handleRequest = (req: IncomingMessage, res: ServerResponse): void => {
    try {
      handleRequestUnsafe(req, res);
    } catch (err) {
      logger.warn('panel_request_error', {
        message: redactSecrets(err instanceof Error ? err.message : String(err)).text,
      });
      if (!res.headersSent) {
        applyCommonSecurityHeaders(res);
        res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
      }
      res.end('Bad Request');
    }
  };

  const server = http.createServer(handleRequest);

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      server.off('error', reject);
      const addr = server.address() as AddressInfo | null;
      boundPort = addr?.port ?? port;
      resolve();
    });
  });

  const url = `http://127.0.0.1:${boundPort}`;
  logger.info('panel_started', { url });
  const accessUrl = `${url}/?k=${accessToken}`;

  // The single tracker tick: reconcile (wakes, dead/limit handling), pane activity and run tracking,
  // once per poll whatever the number of open tabs. Requests never trigger these writes.
  const track = (): void => {
    let ctx: OrknexContext | undefined;
    try {
      ctx = openCtx();
      const tracked = buildPanelSnapshot(ctx, { paneActivity });
      // The operator's history clean-up, if one is set (at most once a day; off by default).
      maybePruneExpired(ctx.db, ctx.config, ctx.now(), generateRequestId());
      const next = new Map<string, { status: AgentListItem['status']; lastStateAt: string }>();
      for (const agent of tracked.agents) {
        next.set(agent.id, { status: agent.status, lastStateAt: agent.lastStateAt });
      }
      statusOverlay = next;
      snapshotCache.clear();
      trackerFailures = 0;
      trackerFailedSince = null;
    } catch (err) {
      trackerFailures += 1;
      trackerFailedSince = trackerFailedSince ?? new Date().toISOString();
      logger.warn('panel_tracker_error', {
        failures: trackerFailures,
        message: redactSecrets(err instanceof Error ? err.message : String(err)).text,
      });
      if (trackerFailures >= 3) {
        // Do not keep painting activity-derived statuses from a tracker that no longer runs.
        statusOverlay = new Map();
      }
    } finally {
      ctx?.close();
    }
  };
  // Sends queued phone notifications, one flush at a time; a no-op unless a transport was given.
  let flushing: Promise<void> | null = null;
  const flush = (): void => {
    const transport = options.telegramTransport;
    if (transport === undefined || flushing !== null) {
      return;
    }
    flushing = (async () => {
      let ctx: OrknexContext | undefined;
      try {
        ctx = openCtx();
        await flushTelegramOutbox(ctx, transport);
      } catch (err) {
        logger.warn('panel_notify_error', {
          message: redactSecrets(err instanceof Error ? err.message : String(err)).text,
        });
      } finally {
        ctx?.close();
      }
    })().finally(() => {
      flushing = null;
    });
  };
  const tick = (): void => {
    track();
    flush();
  };
  tick();
  const bgTrackerTimer = setInterval(tick, pollMs);

  return {
    url,
    accessUrl,
    cookie: `${PANEL_COOKIE}=${accessToken}`,
    port: boundPort,
    close: async () => {
      clearInterval(bgTrackerTimer);
      await flushing;
      for (const timer of sseTimers) {
        clearInterval(timer);
      }
      sseTimers.clear();
      for (const stream of sseResponses) {
        if (!stream.writableEnded) {
          stream.end();
        }
      }
      sseResponses.clear();
      await new Promise<void>((resolve, reject) => {
        server.close((err) => {
          if (err) {
            reject(err);
            return;
          }
          resolve();
        });
      });
    },
  };
}
