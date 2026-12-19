/**
 * Line-level review feedback: the operator cites `path:line` of an agent's diff and the notes reach the agent as
 * ONE inbox message. Line numbers come from the same patch `computeAgentDiff` produces (no second git call).
 */
import type Database from 'better-sqlite3';
import { writeAuditLog } from './audit.js';
import { computeAgentDiff, findDiffTarget, type AgentDiff } from './diff.js';
import { OrknexError } from './errors.js';
import { pick } from './i18n.js';
import { sendMessage, type SendMessageResult } from './messages.js';
import { redactSecrets } from './redact.js';
import { stripTerminalControlsLine } from './terminal-text.js';
import type { CallerContext, OrknexConfig } from './types.js';
import type { OrknexContext } from './service.js';

export interface ReviewLine {
  kind: 'context' | 'add' | 'del';
  /** Line number on the old side, null for added lines. */
  oldNo: number | null;
  /** Line number on the new side, null for removed lines. */
  newNo: number | null;
  text: string;
}

export interface ReviewHunk {
  header: string;
  lines: ReviewLine[];
  /**
   * The parsed lines do not match the `@@` counts (redaction merged a multi-line secret into one marker
   * line, or the hunk structure is broken): its numbers may point at the wrong source line, so it
   * cannot be cited.
   */
  unreliable?: true;
}

export interface ReviewFile {
  path: string;
  hunks: ReviewHunk[];
}

export interface ReviewComment {
  /** `path:line` (new side) or `path:-line` (a removed line, old side). */
  ref: string;
  text: string;
}

export interface ReviewView {
  agentId: string;
  scope: AgentDiff['scope'];
  files: ReviewFile[];
  untracked: string[];
  truncated: boolean;
}

const HUNK_RE = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$/;
const MAX_CONTEXT_LINE_CHARS = 160;

function stripPathPrefix(raw: string, prefix: 'a/' | 'b/'): string {
  const noTab = raw.replace(/\t.*$/, '');
  return noTab.startsWith(prefix) ? noTab.slice(2) : noTab;
}

/** Parses a (redacted, possibly cut) unified diff. A hunk ends by its own line counts, not by what a line looks like. */
/**
 * Diff text is the agent's output: control and format characters (ESC sequences, bidi marks) would move the
 * operator's cursor or repaint the send prompt, and would travel on in a message from the operator.
 * Tabs stay; everything else in C0/C1, `\p{Cf}` and U+2028/U+2029 is dropped.
 */
export function safeLineText(text: string): string {
  return stripTerminalControlsLine(text);
}

export function parseReviewPatch(patch: string): ReviewFile[] {
  const files: ReviewFile[] = [];
  let file: ReviewFile | undefined;
  let hunk: ReviewHunk | undefined;
  let oldNo = 0;
  let newNo = 0;
  let oldLeft = 0;
  let newLeft = 0;

  const markUnreliable = (): void => {
    if (hunk) {
      hunk.unreliable = true;
    }
  };
  for (const line of patch.split('\n')) {
    // A real hunk line starts with ' ', '+', '-' or '\'; a header here means the counts ran past the hunk.
    const structural = line.startsWith('@@ ') || line.startsWith('diff --git ');
    if (hunk && (oldLeft > 0 || newLeft > 0) && structural) {
      markUnreliable();
      oldLeft = 0;
      newLeft = 0;
    }
    if (hunk && oldLeft === 0 && newLeft === 0 && !structural && /^[ +-]/.test(line)) {
      // Diff lines after the counts ran out: the hunk had more lines than its header says.
      markUnreliable();
      continue;
    }
    if (hunk && (oldLeft > 0 || newLeft > 0)) {
      const mark = line[0];
      if (mark === '\\') {
        continue;
      }
      if (mark === '+') {
        hunk.lines.push({ kind: 'add', oldNo: null, newNo, text: safeLineText(line.slice(1)) });
        newNo += 1;
        newLeft -= 1;
      } else if (mark === '-') {
        hunk.lines.push({ kind: 'del', oldNo, newNo: null, text: safeLineText(line.slice(1)) });
        oldNo += 1;
        oldLeft -= 1;
      } else {
        hunk.lines.push({ kind: 'context', oldNo, newNo, text: safeLineText(line.slice(1)) });
        oldNo += 1;
        newNo += 1;
        oldLeft -= 1;
        newLeft -= 1;
      }
      continue;
    }
    if (line.startsWith('diff --git ')) {
      const names = /^diff --git a\/(.+) b\/(.+)$/.exec(line);
      // File names come from the agent's worktree too: same cleaning as the line text.
      file = { path: safeLineText(names?.[2] ?? line.slice('diff --git '.length)), hunks: [] };
      files.push(file);
      hunk = undefined;
      continue;
    }
    if (!file) {
      continue;
    }
    if (line.startsWith('+++ ') && !line.startsWith('+++ /dev/null')) {
      file.path = safeLineText(stripPathPrefix(line.slice(4), 'b/'));
    } else if (line.startsWith('--- ') && !line.startsWith('--- /dev/null') && file.hunks.length === 0) {
      // A deleted file has no `+++` path; the old path names it.
      file.path = safeLineText(stripPathPrefix(line.slice(4), 'a/'));
    }
    const match = HUNK_RE.exec(line);
    if (match) {
      // The header's trailing function context is file text the agent controls.
      hunk = { header: safeLineText(line), lines: [] };
      file.hunks.push(hunk);
      oldNo = Number(match[1]);
      oldLeft = match[2] === undefined ? 1 : Number(match[2]);
      newNo = Number(match[3]);
      newLeft = match[4] === undefined ? 1 : Number(match[4]);
    }
  }
  if (oldLeft > 0 || newLeft > 0) {
    // The patch ended inside a hunk: cut by the size cap, or lines were merged by redaction.
    markUnreliable();
  }
  return files;
}

/** The reference an operator types for a line: new-side number, or `-n` for a removed line. */
export function lineRef(line: ReviewLine): string {
  return line.kind === 'del' ? `-${line.oldNo}` : String(line.newNo);
}

/** Human view: every changed file, its hunks, and a gutter holding exactly what `--comment` accepts. */
export function renderReviewGutter(files: readonly ReviewFile[]): string {
  const out: string[] = [];
  for (const file of files) {
    out.push(`=== ${file.path}`);
    if (file.hunks.length === 0) {
      out.push(pick('  (satır değişikliği yok: ikili dosya, gizli dosya ya da yalnızca ad/izin değişikliği)', '  (no line changes: binary or hidden file, or rename/mode only)'));
    }
    const width = Math.max(4, ...file.hunks.flatMap((h) => h.lines.map((l) => lineRef(l).length)));
    for (const hunk of file.hunks) {
      out.push(hunk.header);
      if (hunk.unreliable) {
        out.push(
          pick(
            '  (not: bu bölümün satır numaraları güvenilir değil — gizli bir değer kısaltıldı ya da bölüm kesildi; buraya yorum yapılamaz)',
            '  (note: line numbers in this hunk are not reliable — a secret was masked or the hunk was cut; it cannot be commented on)',
          ),
        );
      }
      for (const line of hunk.lines) {
        const sign = line.kind === 'add' ? '+' : line.kind === 'del' ? '-' : ' ';
        out.push(`${lineRef(line).padStart(width)} | ${sign}${line.text}`);
      }
    }
    out.push('');
  }
  return out.join('\n').trimEnd();
}

export function toReviewView(diff: AgentDiff): ReviewView {
  const parsed = parseReviewPatch(diff.patch);
  // Files git listed but whose patch was hidden or cut still appear, with no lines to cite.
  const seen = new Set(parsed.map((f) => f.path));
  const listed = diff.files.map((f) => safeLineText(f.path));
  const files = [...parsed, ...listed.filter((p) => !seen.has(p)).map((p) => ({ path: p, hunks: [] }))];
  const untracked = diff.untracked.map(safeLineText);
  return { agentId: diff.agentId, scope: diff.scope, files, untracked, truncated: diff.truncated };
}

/** The diff of one agent's own worktree, or a clear (Turkish + English) error. */
export async function loadReviewView(db: Database.Database, config: OrknexConfig, agent: string): Promise<ReviewView> {
  const target = findDiffTarget(db, agent);
  if (!target) {
    throw new OrknexError('AGENT_NOT_FOUND', pick(`Ajan bulunamadı: ${agent}`, `Agent not found: ${agent}`));
  }
  if (!target.worktreePath) {
    throw new OrknexError(
      'VALIDATION_ERROR',
      pick(
        'Bu ajanın kendi çalışma klasörü (worktree) yok; satır yorumu sadece worktree ile açılmış ajanlar için. Ajanı --worktree ile başlat.',
        'This agent has no worktree of its own; line comments only work for agents started with a worktree (use --worktree).',
      ),
    );
  }
  const diff = await computeAgentDiff(target, config);
  if (!diff.available) {
    throw new OrknexError('VALIDATION_ERROR', diff.reason ?? pick('Değişiklikler okunamadı.', 'The changes could not be read.'));
  }
  return toReviewView(diff);
}

export interface ResolvedComment extends ReviewComment {
  file: ReviewFile;
  hunk: ReviewHunk;
  /** Index of the cited line inside `hunk.lines`. */
  index: number;
}

export function parseCommentRef(ref: string): { path: string; line: number; removed: boolean } | null {
  const match = /^(.+):(-?)(\d+)$/.exec(ref);
  const line = match ? Number(match[3]) : 0;
  return match && line > 0 ? { path: match[1] ?? '', line, removed: match[2] === '-' } : null;
}

/** Checks every reference against the current diff; one bad reference rejects all, so nothing half-arrives. */
export function resolveComments(files: readonly ReviewFile[], comments: readonly ReviewComment[]): ResolvedComment[] {
  if (comments.length === 0) {
    throw new OrknexError('VALIDATION_ERROR', pick('En az bir yorum gerekli.', 'At least one comment is required.'));
  }
  const problems: string[] = [];
  const resolved: ResolvedComment[] = [];
  for (const comment of comments) {
    const text = comment.text.trim();
    const parsed = parseCommentRef(comment.ref);
    if (!parsed) {
      problems.push(pick(`"${comment.ref}" geçersiz; biçim: dosya:satır (silinen satır için dosya:-satır).`, `"${comment.ref}" is invalid; format: path:line (path:-line for a removed line).`));
      continue;
    }
    if (text.length === 0) {
      problems.push(pick(`"${comment.ref}" için yorum metni boş.`, `The comment text for "${comment.ref}" is empty.`));
      continue;
    }
    const file = files.find((f) => f.path === parsed.path);
    if (!file) {
      problems.push(pick(`"${parsed.path}" değişen dosyalar arasında yok.`, `"${parsed.path}" is not among the changed files.`));
      continue;
    }
    let found: ResolvedComment | undefined;
    for (const hunk of file.hunks) {
      const index = hunk.lines.findIndex((l) => (parsed.removed ? l.kind === 'del' && l.oldNo === parsed.line : l.newNo === parsed.line));
      if (index >= 0) {
        found = { ref: comment.ref, text, file, hunk, index };
        break;
      }
    }
    if (found?.hunk.unreliable) {
      problems.push(
        pick(
          `${comment.ref}: bu bölümün satır numaraları güvenilir değil (gizli bir değer kısaltıldı ya da bölüm kesildi); yorum yanlış satıra gidebilir.`,
          `${comment.ref}: line numbers in this hunk are not reliable (a secret was masked or the hunk was cut); the comment could land on the wrong line.`,
        ),
      );
      continue;
    }
    if (!found) {
      problems.push(
        pick(
          `${comment.ref}: bu satır değişikliğin (hunk) içinde değil. Sadece değişen satırlar ve çevresi yorumlanabilir; ork review ile numaralara bak.`,
          `${comment.ref}: this line is not inside a changed hunk. Only changed lines and their surroundings can be commented; see the numbers in ork review.`,
        ),
      );
      continue;
    }
    resolved.push(found);
  }
  if (problems.length > 0) {
    throw new OrknexError('VALIDATION_ERROR', `${pick('Yorumlar gönderilmedi', 'Nothing was sent')}:\n${problems.map((p) => `- ${p}`).join('\n')}`, { problems });
  }
  return resolved;
}

function clip(text: string): string {
  const chars = Array.from(text);
  return chars.length > MAX_CONTEXT_LINE_CHARS ? `${chars.slice(0, MAX_CONTEXT_LINE_CHARS).join('')}…` : text;
}

function renderBody(items: readonly ResolvedComment[], contextLines: number): string {
  const head = [
    'Değişikliklerin için inceleme notları / Review notes on your changes',
    `${items.length} not / ${items.length} note(s). Her not: dosya:satır, kod, yorum / Each: path:line, code, comment.`,
    '',
  ];
  const blocks = items.map((item, i) => {
    const first = Math.max(0, item.index - (contextLines - 1));
    const code = item.hunk.lines.slice(first, item.index + 1).map((l) => {
      const sign = l.kind === 'add' ? '+' : l.kind === 'del' ? '-' : ' ';
      return `    ${lineRef(l).padStart(5)} | ${sign}${clip(l.text)}`;
    });
    const comment = item.text.split('\n').map((l) => `    ${l}`);
    return [`${i + 1}) ${safeLineText(item.ref)}`, ...code, '  Yorum / Comment:', ...comment, ''].join('\n');
  });
  return [...head, ...blocks].join('\n').trimEnd();
}

/**
 * One message for all comments: 3 lines of code context per comment, 1 if that is what fits. Redacted, and
 * refused (never cut) when it still exceeds `maxBytes`, so no UTF-8 sequence or comment is ever cut in half.
 */
export function buildReviewMessage(items: readonly ResolvedComment[], maxBytes: number): string {
  for (const contextLines of [3, 1]) {
    const body = redactSecrets(renderBody(items, contextLines)).text;
    if (Buffer.byteLength(body, 'utf8') <= maxBytes) {
      return body;
    }
  }
  throw new OrknexError(
    'LIMIT_EXCEEDED',
    pick(
      `Notlar çok uzun (en fazla ${maxBytes} bayt). Yorumları kısalt ya da birkaç mesaja böl.`,
      `The notes are too long (limit ${maxBytes} bytes). Shorten the comments or split them over several messages.`,
    ),
  );
}

export interface SendReviewResult {
  agentId: string;
  comments: number;
  send: SendMessageResult;
}

const REVIEW_OPERATOR: CallerContext = { kind: 'operator', id: 'operator', label: 'operator', depth: -1 };

/** Validates, builds ONE message and puts it in the agent's inbox (never typed into its pane). */
export async function sendReviewFeedback(
  ctx: OrknexContext,
  agent: string,
  comments: readonly ReviewComment[],
  requestId: string,
  /** The view the operator was shown: comments resolve against it, so a later save cannot shift a line. */
  shownView?: ReviewView,
): Promise<SendReviewResult> {
  const view = shownView ?? (await loadReviewView(ctx.db, ctx.config, agent));
  const body = buildReviewMessage(resolveComments(view.files, comments), ctx.config.limits.maxMessageBytes);
  const send = sendMessage(ctx, REVIEW_OPERATOR, { to: view.agentId, body, idempotencyKey: `review-${requestId}` }, requestId);
  // Comment text stays out of the log: it can quote code.
  writeAuditLog(ctx.db, {
    requestId,
    callerId: REVIEW_OPERATOR.id,
    action: 'review_feedback',
    targetId: view.agentId,
    outcome: 'ok',
    meta: { agentId: view.agentId, comments: comments.length },
  });
  return { agentId: view.agentId, comments: comments.length, send };
}
