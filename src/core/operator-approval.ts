import crypto from 'node:crypto';
import { z } from 'zod';
import { parseWithZod, resolveAgent } from './agents.js';
import { claimApprovalPress, endApprovalEpisodes, releaseApprovalClaim } from './approval-claim.js';
import { writeAuditLog } from './audit.js';
import { OrknexError } from './errors.js';
import { explainApproval, type ApprovalExplanation } from './explain.js';
import { redactSecrets } from './redact.js';
import { loadCliRule } from './rules.js';
import type { OrknexContext } from './service.js';
import { classifyScreen, showsApprovalPrompt } from './state.js';
import { APPROVAL_CHOICE_KEYS, type ApprovalChoice } from './tmux.js';
import type { AgentRow, CallerContext, ErrorCode, MenuLanguage } from './types.js';

/**
 * Operator-answered approval prompts (`orknex approvals` / `orknex approve`).
 *
 * The HUMAN decides: the CLI shows the redacted prompt with a short code derived from it, and the
 * key is pressed only when the operator passes that code back and the prompt is still byte-identical.
 * Never exposed as an MCP tool. The CLI refuses inside any managed worker session; inside the root
 * orchestrator's session (where the operator types `!` commands) launch-time deny rules keep the
 * orchestrator's own Bash tool from running it.
 */

/** Bottom non-empty lines shown to the operator and hashed into the code (the whole prompt box). */
const PROMPT_VIEW_LINES = 30;
/** Non-empty lines allowed under the option list (footer such as "Esc to cancel"). */
const MAX_FOOTER_LINES = 2;
/** Plain lines a wrapped option may span inside the menu. */
const MAX_WRAP_LINES = 2;
/** Lines above the menu searched for the question (Codex prints the command between them). */
const MAX_QUESTION_GAP = 8;
const CODE_LENGTH = 6;
const SETTLE_POLL_MS = 250;
const SLEEP_BUFFER = new Int32Array(new SharedArrayBuffer(4));

// One option row of a numbered menu, with or without the selection cursor.
const MENU_ROW_RE = /^(?:[❯›>]\s*)?(\d+)\.\s+(.+)$/;
/** Wording of an option that grants more than this one action; never accepted as row 1. */
const STANDING_GRANT_RE = /don'?t ask again|\balways\b|\bswitch to\b|\bauto(?:matically| mode)?\b|\ball\b.*\bsession\b|for this session/i;
/**
 * Allowlist of row-1 labels that mean "yes, this one action" (claude: `Yes`; codex: `Yes, proceed (y)`; the
 * Yes-first MCP/file prompts). A denylist alone missed "Yes, during this session" / "Yes, I trust this folder" /
 * "Yes, and remember this choice", so anything not matching is answered in the window (`orknex attach`).
 */
const ONE_TIME_YES_RE = /^Yes(?:, (?:proceed|allow once|allow access|allow tool call|just this once))?(?: \((?:y|enter)\))?$/i;
const STATUS_BAR_RE = /^─{5,}(?:\s+\S{1,40}\s+─+)?\s*$/;

export const OperatorApproveInputSchema = z.object({
  agent: z.string().min(1).max(128),
  decision: z.enum(['approve', 'deny']),
  code: z.string().regex(/^[0-9a-f]{6}$/, 'code is the 6-character code shown by `orknex approvals`'),
});

export interface PendingApproval {
  agentId: string;
  name: string;
  cli: string;
  /** Redacted bottom lines of the prompt, as the operator should read them. */
  prompt: string;
  /** Plain-language advice about that prompt. Never affects `code` or what can be answered. */
  explanation: ApprovalExplanation;
  /** Code to pass to `orknex approve`; null when this prompt type cannot be answered from here. */
  code: string | null;
  /** Why the prompt can only be answered in the terminal (null when answerable). */
  reason: string | null;
}

export interface OperatorApproveResult {
  agentId: string;
  name: string;
  decision: ApprovalChoice;
  key: '1' | 'Escape';
  /** true = prompt left the screen; false = still shown; null = pane unreadable, outcome unknown. */
  promptGone: boolean | null;
}

function promptView(redactedPane: string): string[] {
  const lines = redactedPane
    .split(/\r?\n/)
    .map((line) => line.trimEnd())
    .filter((line) => line.trim().length > 0);
  while (lines.length > 0 && STATUS_BAR_RE.test((lines[lines.length - 1] ?? '').trim())) {
    lines.pop();
  }
  return lines.slice(-PROMPT_VIEW_LINES);
}

/**
 * Prompt identity shared by both key-pressing paths (operator approve): the same
 * digest the operator's code is cut from, computed from an unredacted capture.
 */
export function approvalEpisodeKey(agentId: string, rawPane: string): string {
  return approvalDigest(agentId, promptView(rawPane));
}

/** Full digest of one agent's prompt box: bound to the agent so equal prompts elsewhere differ. */
export function approvalDigest(agentId: string, viewLines: readonly string[]): string {
  return crypto
    .createHash('sha256')
    .update(`${agentId}\n${viewLines.join('\n')}`, 'utf8')
    .digest('hex');
}

export function approvalCode(agentId: string, viewLines: readonly string[]): string {
  return approvalDigest(agentId, viewLines).slice(0, CODE_LENGTH);
}

/**
 * Why a prompt cannot be answered with the fixed keys, or null when it can. The menu must be ONE
 * contiguous numbered list at the very bottom (only a short footer below it), numbered 1..n, whose
 * row 1 is "Yes" and which has a "No" row, directly under a question line ending in "?". Then `1`
 * means yes for THIS box; anything else (an older menu above a different modal, an unknown
 * layout) stays with `orknex attach`.
 */
export function unanswerableReason(viewLines: readonly string[], explicitPrompt: boolean): string | null {
  if (!explicitPrompt) {
    return 'unknown_prompt';
  }
  const rows = viewLines.map((line) => line.trim().replace(/^│\s*/, ''));
  let last = -1;
  for (let i = rows.length - 1; i >= 0; i -= 1) {
    if (MENU_ROW_RE.test(rows[i] ?? '')) {
      last = i;
      break;
    }
  }
  if (last < 0 || rows.length - 1 - last > MAX_FOOTER_LINES) {
    return 'no_bottom_menu';
  }
  // Walk up from the last option. A long option may wrap onto at most MAX_WRAP_LINES plain lines (Codex
  // "2. Yes, and don't ask again for commands that start with …"); numbers must count down to 1.
  const menu: RegExpExecArray[] = [];
  let first = last;
  let wrapped = 0;
  for (let i = last; i >= 0; i -= 1) {
    const m = MENU_ROW_RE.exec(rows[i] ?? '');
    if (m) {
      if (Number(m[1]) !== (menu.length === 0 ? Number(m[1]) : Number(menu[0]?.[1]) - 1)) {
        return 'no_numbered_yes_no';
      }
      menu.unshift(m);
      first = i;
      wrapped = 0;
      if (Number(m[1]) === 1) {
        break;
      }
      continue;
    }
    wrapped += 1;
    if (wrapped > MAX_WRAP_LINES) {
      return 'no_numbered_yes_no';
    }
  }
  const numbersOk = menu.length >= 2 && menu.every((m, idx) => Number(m[1]) === idx + 1);
  // Row 1 must be a one-time Yes: a first row that grants standing permission ("Yes, and don't ask again",
  // "Yes, and switch to auto mode", "Yes, always …") would turn the operator's single `1` into a lasting grant.
  const firstLabel = menu[0]?.[2] ?? '';
  const yesFirst = ONE_TIME_YES_RE.test(firstLabel.trim()) && !STANDING_GRANT_RE.test(firstLabel);
  const hasNo = menu.some((m) => /^No\b/.test(m[2] ?? ''));
  // The question sits right above the menu (Claude) or a few lines higher, above the command (Codex).
  const questionAbove = rows.slice(Math.max(0, first - MAX_QUESTION_GAP), first).some((row) => row.endsWith('?'));
  if (!numbersOk || !yesFirst || !hasNo || !questionAbove) {
    return 'no_numbered_yes_no';
  }
  return null;
}

// Box tops no command text can draw: the command is always indented inside its box.
const BOX_TOP_RE = /^(?:─{20,}|\s?╭─)/;
const CODEX_HEADING_RE = /^ {0,2}Would you like to [^\n]*\?\s*$/;

/**
 * Why the view cannot stand for the whole prompt, or null. The operator may only answer what they were
 * shown in full: the top of the box must be in the view, and redaction must not have replaced anything.
 */
function incompleteViewReason(cli: string, view: readonly string[], idView: readonly string[], fullText: string): string | null {
  if (view.join('\n') !== idView.join('\n')) {
    return 'redacted_prompt';
  }
  if (view.some((line) => BOX_TOP_RE.test(line))) {
    return null;
  }
  // Codex draws no rule: its heading counts only when it is the only one on the whole capture, so a
  // copy printed inside a long command cannot pose as the real one.
  if (
    (cli === 'codex' || cli === 'evren') &&
    view.some((line) => CODEX_HEADING_RE.test(line)) &&
    fullText.split(/\r?\n/).filter((line) => CODEX_HEADING_RE.test(line.trimEnd())).length === 1
  ) {
    return null;
  }
  return 'prompt_too_long';
}

interface Inspection {
  /** Why the view is not the whole prompt (no code is issued then). */
  incomplete: string | null;
  agent: AgentRow;
  view: string[];
  /** Unredacted lines: identity of the prompt only (hashed, never shown), so a changed secret changes the code. */
  idView: string[];
  waiting: boolean;
  explicit: boolean;
}

function inspect(ctx: OrknexContext, agent: AgentRow): Inspection | null {
  let raw: string;
  try {
    if (!ctx.tmux.hasSession(agent.tmux_session)) {
      return null;
    }
    raw = ctx.tmux.capturePane(agent.tmux_session);
  } catch {
    return null;
  }
  // Invariant 6: redact the whole capture before slicing, hashing or printing.
  const { text } = redactSecrets(raw);
  const rule = loadCliRule(agent.cli, ctx.home);
  const ageSec = Math.max(0, (ctx.now().getTime() - Date.parse(agent.created_at)) / 1000);
  const status = classifyScreen({ paneText: text, hasSession: true, dbStatus: agent.status, rule, ageSec });
  const view = promptView(text);
  const idView = promptView(raw);
  return {
    agent,
    view,
    idView,
    incomplete: incompleteViewReason(agent.cli, view, idView, raw),
    waiting: status === 'waiting_approval',
    explicit: showsApprovalPrompt(text, rule),
  };
}

export function listPendingApprovals(ctx: OrknexContext, language?: MenuLanguage): PendingApproval[] {
  const rows = ctx.db
    .prepare("SELECT * FROM agents WHERE status NOT IN ('stopped', 'dead') ORDER BY created_at ASC LIMIT 100")
    .all() as AgentRow[];
  const pending: PendingApproval[] = [];
  for (const row of rows) {
    const seen = inspect(ctx, row);
    if (seen === null || !seen.waiting) {
      continue;
    }
    const reason = unanswerableReason(seen.view, seen.explicit) ?? seen.incomplete;
    pending.push({
      agentId: row.id,
      name: row.name,
      cli: row.cli,
      prompt: seen.view.join('\n'),
      explanation: explainApproval({ cli: row.cli, prompt: seen.view.join('\n'), cwd: row.cwd, language }),
      code: reason === null ? approvalCode(row.id, seen.idView) : null,
      reason,
    });
  }
  return pending;
}

export function operatorAnswerPrompt(
  ctx: OrknexContext,
  caller: CallerContext,
  rawInput: unknown,
  requestId: string,
  settleTimeoutMs = 1500,
): OperatorApproveResult {
  const input = parseWithZod(OperatorApproveInputSchema, rawInput);
  const meta: Record<string, unknown> = { decision: input.decision, code: input.code };
  let targetId: string = input.agent;
  const audit = (outcome: 'ok' | 'denied' | 'error', errorCode: ErrorCode | null, reason?: string): void => {
    writeAuditLog(ctx.db, {
      requestId,
      callerId: caller.id,
      action: 'operator_approve',
      targetId,
      outcome,
      errorCode,
      meta: reason !== undefined ? { ...meta, reason } : meta,
    });
  };
  const refuse = (code: ErrorCode, reason: string, message: string): never => {
    audit('denied', code, reason);
    throw new OrknexError(code, message, { reason });
  };

  if (caller.kind !== 'operator') {
    refuse('POLICY_DENIED', 'caller_not_operator', 'Only the human operator answers prompts with `orknex approve`');
  }
  const target = resolveAgent(ctx.db, input.agent, false);
  if (target === undefined) {
    refuse('AGENT_NOT_FOUND', 'target_not_found', `Agent not found: ${input.agent}`);
  }
  const agent = target as AgentRow;
  targetId = agent.id;
  meta.cli = agent.cli;

  const first = inspect(ctx, agent);
  if (first === null) {
    refuse('AGENT_NOT_ACTIVE', 'pane_unreadable', `Agent pane cannot be read: ${agent.name}`);
  }
  const firstSeen = first as Inspection;
  if (!firstSeen.waiting) {
    endApprovalEpisodes(ctx.db, agent.id);
    refuse('POLICY_DENIED', 'not_waiting_approval', `${agent.name} is not waiting for an approval any more`);
  }
  const reason = unanswerableReason(firstSeen.view, firstSeen.explicit) ?? firstSeen.incomplete;
  if (reason !== null) {
    refuse('POLICY_DENIED', reason, `This prompt cannot be answered from here; use: orknex attach ${agent.name}`);
  }
  const digest = approvalDigest(agent.id, firstSeen.idView);
  const code = digest.slice(0, CODE_LENGTH);
  if (code !== input.code) {
    refuse(
      'POLICY_DENIED',
      'code_mismatch',
      `The prompt on screen changed since you saw it (code now ${code}); run \`orknex approvals\` and read it again`,
    );
  }

  // One press per prompt across processes: another approve may hold this prompt.
  const claim = claimApprovalPress(ctx.db, agent.id, digest, requestId, ctx.now().getTime());
  if (!claim.ok) {
    refuse('POLICY_DENIED', claim.reason, 'This prompt is already being answered or was just answered; nothing was sent');
  }

  // TOCTOU, under the claim: unchanged right before the single key press.
  const second = inspect(ctx, agent);
  // Full digest (not the short code) must match between the two captures.
  if (second === null || !second.waiting || approvalDigest(agent.id, second.idView) !== digest) {
    releaseApprovalClaim(ctx.db, agent.id, digest, ctx.now().getTime(), { forget: true });
    refuse('POLICY_DENIED', 'prompt_changed', 'The prompt changed before it could be answered; nothing was sent');
  }

  const key = APPROVAL_CHOICE_KEYS[input.decision];
  meta.key = key;
  try {
    ctx.tmux.sendApprovalChoice(agent.tmux_session, input.decision);
  } catch (err) {
    // Whether the key left is unknown: the prompt stays consumed (never retried).
    releaseApprovalClaim(ctx.db, agent.id, digest, ctx.now().getTime(), { forget: false });
    audit('error', err instanceof OrknexError ? err.code : 'TMUX_ERROR', 'send_failed');
    throw err;
  }

  // The CLI redraws a moment after the key: wait briefly (bounded, no retry) before reporting.
  let promptGone: boolean | null = false;
  for (let waited = 0; ; waited += SETTLE_POLL_MS) {
    const after = inspect(ctx, agent);
    if (after === null) {
      promptGone = null;
      break;
    }
    if (approvalDigest(agent.id, after.idView) !== digest) {
      promptGone = true;
      break;
    }
    if (waited >= settleTimeoutMs) {
      break;
    }
    Atomics.wait(SLEEP_BUFFER, 0, 0, SETTLE_POLL_MS);
  }
  meta.promptGone = promptGone;
  releaseApprovalClaim(ctx.db, agent.id, digest, ctx.now().getTime(), { forget: promptGone === true });
  audit('ok', null);
  return { agentId: agent.id, name: agent.name, decision: input.decision, key, promptGone };
}
