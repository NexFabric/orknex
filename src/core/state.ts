import type { AgentStatus, CliRule } from './types.js';

export function extractChromeLines(paneText: string, chromeLines: number): string {
  if (chromeLines <= 0) {
    return '';
  }
  const nonEmpty = paneText
    .split(/\r?\n/)
    .filter((line) => line.trim().length > 0);
  return nonEmpty.slice(-chromeLines).join('\n');
}

function matchesAny(text: string, patterns: string[], flags: string): boolean {
  return patterns.some((pattern) => new RegExp(pattern, flags).test(text));
}

function matchesAll(text: string, patterns: string[], flags: string): boolean {
  return patterns.length > 0 && patterns.every((pattern) => new RegExp(pattern, flags).test(text));
}

// Claude Code's background-task panel, shown under the composer while subagents run:
//   ⏺ main
//   ◯ general-purpose  Patching campaign-generation.ts service      2m 29s · ↓ 123.5k tokens
// optionally headed by "enter to view · x to stop · …". It is navigation chrome, not a prompt;
// without stripping it the fail-safe below would report the agent as waiting_approval.
const CLAUDE_TASK_PANEL_MAIN = /^\s*(?:❯\s*)?[⏺●]\s+main\s*$/;
const CLAUDE_TASK_PANEL_ROW = /^\s*(?:❯\s*)?[⏺●◯○]\s+[\w.-]+(?:\s{2,}.*)?$/;
const CLAUDE_TASK_PANEL_HEADER = /^\s*enter to view\b.*\bx to stop\b/i;
// A narrow pane wraps a row's right-hand timer onto its own line: "10m 22s · ↓ 200.0k tokens".
// Claude may append more " · <n> <word>" segments, e.g. "· 1 queued" for a message waiting for the agent.
const CLAUDE_TASK_PANEL_WRAP = /^\s*(?:\d+[hms]\s*)+·\s*[↓↑]\s*[\d.,]+k?\s*tokens(?:\s*·\s*\d+\s+[a-z][\w -]*?)*\s*$/i;

/**
 * Remove a trailing Claude background-task panel so the composer chrome above it is classified.
 * Only strips when the trailing block holds the panel's own "main" row, so transcript lines that
 * merely start with a bullet are never removed.
 */
export function stripClaudeTaskPanel(paneText: string): string {
  return splitClaudeTaskPanel(paneText).text;
}

/** Like stripClaudeTaskPanel, but also says whether a panel was removed. */
export function splitClaudeTaskPanel(paneText: string): { text: string; stripped: boolean } {
  const lines = paneText.split(/\r?\n/);
  let end = lines.length;
  while (end > 0 && (lines[end - 1] ?? '').trim() === '') end -= 1;
  let start = end;
  while (start > 0) {
    const line = lines[start - 1] ?? '';
    if (CLAUDE_TASK_PANEL_ROW.test(line) || CLAUDE_TASK_PANEL_HEADER.test(line) || CLAUDE_TASK_PANEL_WRAP.test(line)) {
      start -= 1;
      continue;
    }
    break;
  }
  const block = lines.slice(start, end);
  if (block.length === 0 || !block.some((line) => CLAUDE_TASK_PANEL_MAIN.test(line))) {
    return { text: paneText, stripped: false };
  }
  return { text: lines.slice(0, start).join('\n'), stripped: true };
}

// Composer box with an empty-or-typed prompt row, the shape left above a focused task panel
// (Claude drops its status line while the panel has keyboard focus).
const CLAUDE_COMPOSER_BOX = /─{10,}[^\n]*\n(?:│\s*)?❯[^\n]*\n─{10,}[^\n]*$/;

// The agy (Gemini) CLI's feedback survey replaces the composer at the bottom once a turn is done:
//   How's the CLI experience so far? Help us improve:
//    [1] Good  [2] Fine  [3] Bad  [0] Skip
//
//   ? for shortcuts                                       Orchestrator · Gemini 4 Neon · high
// (a narrow pane can wrap the trailing effort word onto its own line). Not an approval prompt; all
// three parts must be present, in order, at the very bottom.
const GEMINI_SURVEY_TITLE = /^\s*How['’]s the CLI experience so far\? Help us improve:\s*$/;
const GEMINI_SURVEY_OPTIONS = /^\s*\[1\] Good\s+\[2\] Fine\s+\[3\] Bad\s+\[0\] Skip\s*$/;
const GEMINI_SURVEY_FOOTER = /^\s*\? for shortcuts\b/;
const GEMINI_SURVEY_FOOTER_WRAP = /^\s*(?:minimal|low|medium|high|xhigh|max)\s*$/i;

/** Pane text without the Gemini survey block, or null when the screen does not end in it. */
export function stripGeminiSurvey(paneText: string): string | null {
  const lines = paneText.split(/\r?\n/);
  let end = lines.length;
  const skipBlank = (): void => {
    while (end > 0 && (lines[end - 1] ?? '').trim().length === 0) {
      end -= 1;
    }
  };
  skipBlank();
  if (end > 0 && GEMINI_SURVEY_FOOTER_WRAP.test(lines[end - 1] ?? '')) {
    end -= 1;
    skipBlank();
  }
  if (end === 0 || !GEMINI_SURVEY_FOOTER.test(lines[end - 1] ?? '')) {
    return null;
  }
  end -= 1;
  skipBlank();
  if (end === 0 || !GEMINI_SURVEY_OPTIONS.test(lines[end - 1] ?? '')) {
    return null;
  }
  end -= 1;
  if (end === 0 || !GEMINI_SURVEY_TITLE.test(lines[end - 1] ?? '')) {
    return null;
  }
  return lines.slice(0, end - 1).join('\n');
}

/**
 * True only when a gemini pane ends in the feedback survey AND nothing above it is an approval prompt
 * or a busy spinner: the one screen on which the wake path may press the survey's Skip key.
 */
export function showsGeminiSurvey(paneText: string, rule: CliRule): boolean {
  if (rule.cli !== 'gemini') {
    return false;
  }
  const rest = stripGeminiSurvey(paneText);
  if (rest === null) {
    return false;
  }
  const above = extractChromeLines(rest, rule.chromeLines);
  return !matchesAny(above, rule.patterns.waitingApproval, 'i') && !matchesAny(above, rule.patterns.busy, 'i');
}

export function classifyScreen(input: {
  paneText: string;
  hasSession: boolean;
  dbStatus: AgentStatus;
  rule: CliRule;
  ageSec: number;
}): AgentStatus {
  if (!input.hasSession) {
    return input.dbStatus === 'stopped' ? 'stopped' : 'dead';
  }

  const split = input.rule.cli === 'claude'
    ? splitClaudeTaskPanel(input.paneText)
    : { text: input.paneText, stripped: false };
  const chrome = extractChromeLines(split.text, input.rule.chromeLines);

  if (matchesAny(chrome, input.rule.patterns.waitingApproval, 'i')) {
    return 'waiting_approval';
  }

  // Survey footer: whatever sits above it is classified as usual (an approval prompt or spinner
  // still wins); an otherwise quiet screen is idle, not the unknown-screen fail-safe.
  const surveyRest = input.rule.cli === 'gemini' ? stripGeminiSurvey(split.text) : null;
  if (surveyRest !== null) {
    const above = extractChromeLines(surveyRest, input.rule.chromeLines);
    if (matchesAny(above, input.rule.patterns.waitingApproval, 'i')) {
      return 'waiting_approval';
    }
    return matchesAny(above, input.rule.patterns.busy, 'i') ? 'busy' : 'idle';
  }

  if (matchesAny(chrome, input.rule.patterns.busy, 'i')) {
    return 'busy';
  }

  if (matchesAll(chrome, input.rule.patterns.idleAll, '')) {
    return 'idle';
  }

  // The task panel had focus and replaced the status line: the composer box is still there and
  // no prompt or spinner matched above, so the agent is waiting for its operator, not for approval.
  if (split.stripped && CLAUDE_COMPOSER_BOX.test(chrome)) {
    return 'idle';
  }

  if (input.ageSec <= input.rule.startupGraceSec) {
    return 'starting';
  }

  return 'waiting_approval';
}

/**
 * True only when the bottom chrome matches one of the rule's explicit approval-prompt patterns
 * (not the unknown-screen fail-safe): used to withhold a wake nudge's paste/Enter, where a typed
 * prompt in the composer must not count as a reason to block.
 */
export function showsApprovalPrompt(paneText: string, rule: CliRule): boolean {
  const text = rule.cli === 'claude' ? stripClaudeTaskPanel(paneText) : paneText;
  const chrome = extractChromeLines(text, rule.chromeLines);
  if (matchesAny(chrome, rule.patterns.waitingApproval, 'i')) {
    return true;
  }
  // The agy survey footer can sit below a real approval prompt and push it out of the chrome window.
  const surveyRest = rule.cli === 'gemini' ? stripGeminiSurvey(text) : null;
  return surveyRest !== null && matchesAny(extractChromeLines(surveyRest, rule.chromeLines), rule.patterns.waitingApproval, 'i');
}

export type WakeStage = 'before_paste' | 'before_enter';

const collapseSpace = (text: string): string => text.replace(/[\s\u00a0]+/g, ' ').trim();

/**
 * The text in the CLI's input box, read with the rule's `composer` patterns: the last prompt line
 * directly under a top border, plus its continuation lines up to the bottom border, whitespace
 * collapsed. `''` for an empty box (or one showing only a placeholder); `null` when the rule has no
 * composer patterns or no complete box is on screen.
 */
export function readComposerText(paneText: string, rule: CliRule): string | null {
  const composer = rule.composer;
  if (composer === undefined) {
    return null;
  }
  const text = rule.cli === 'claude' ? stripClaudeTaskPanel(paneText) : paneText;
  const lines = text.split(/\r?\n/).map((line) => line.trimEnd());
  const top = new RegExp(composer.top);
  const prompt = new RegExp(composer.prompt);
  const bottom = new RegExp(composer.bottom);
  for (let i = lines.length - 1; i >= 1; i -= 1) {
    const line = lines[i] ?? '';
    if (!prompt.test(line) || !top.test(lines[i - 1] ?? '')) {
      continue;
    }
    const parts = [line.replace(prompt, '')];
    for (let j = i + 1; j < lines.length; j += 1) {
      const next = lines[j] ?? '';
      if (bottom.test(next)) {
        const content = collapseSpace(parts.join(' '));
        return composer.placeholder.some((p) => new RegExp(p).test(content)) ? '' : content;
      }
      parts.push(next);
    }
    return null;
  }
  return null;
}

/**
 * Whether a wake nudge must be withheld at this stage. Before the paste only a screen classified as
 * idle with (where the rule can read it) an empty input box permits a paste. Before Enter the nudge
 * itself sits in the composer and can hide the idle hint, so an explicit approval prompt blocks, and
 * so does a readable box holding anything other than the nudge.
 */
export function wakeBlockedAt(paneText: string, rule: CliRule, stage: WakeStage, styledPaneText?: string): boolean {
  // The agy survey replaces the composer: a paste or Enter would land in the survey, not the prompt.
  // It is only ever dismissed by the survey Skip key; if it is still there, the wake waits for a retry.
  if (rule.cli === 'gemini' && stripGeminiSurvey(paneText) !== null) {
    return true;
  }
  if (stage === 'before_enter') {
    if (showsApprovalPrompt(paneText, rule)) {
      return true;
    }
    // The box must hold exactly the nudge (or show nothing, when the paste is not drawn there):
    // anything else is someone's typing, which Enter would submit.
    const content = readComposerText(paneText, rule);
    return content !== null && content !== '' && content !== collapseSpace(rule.wakeNudge);
  }
  if (classifyScreen({ paneText, hasSession: true, dbStatus: 'idle', rule, ageSec: Infinity }) !== 'idle') {
    return true;
  }
  // Paste only into a recognisably EMPTY box: an operator's unsent draft would be merged and submitted.
  if (rule.composer === undefined || readComposerText(paneText, rule) === '') {
    return false;
  }
  // Text the CLI draws dimmed (its own suggestion for the next prompt) is not the operator's typing.
  return styledPaneText === undefined || !composerIsDim(styledPaneText, rule);
}

/**
 * Whether everything in the input box is drawn dimmed (SGR 2), as Claude does for its placeholder and
 * for the next-prompt suggestion it shows after a turn. `styledPaneText` is a capture that keeps the
 * escape sequences (`capture-pane -e`). Typed text is never dimmed. False when no box is readable.
 */
export function composerIsDim(styledPaneText: string, rule: CliRule): boolean {
  const composer = rule.composer;
  if (composer === undefined) {
    return false;
  }
  const lines = styledPaneText.split(/\r?\n/).map((line) => parseStyledLine(line));
  const top = new RegExp(composer.top);
  const prompt = new RegExp(composer.prompt);
  const bottom = new RegExp(composer.bottom);
  for (let i = lines.length - 1; i >= 1; i -= 1) {
    const line = lines[i]!;
    const promptMatch = prompt.exec(line.text);
    if (promptMatch === null || !top.test(lines[i - 1]!.text)) {
      continue;
    }
    let seen = false;
    for (let j = i; j < lines.length; j += 1) {
      const current = lines[j]!;
      if (j > i && bottom.test(current.text)) {
        return seen;
      }
      for (let c = j === i ? promptMatch[0].length : 0; c < current.text.length; c += 1) {
        if (/\s/.test(current.text[c]!)) {
          continue;
        }
        if (!current.dim[c]) {
          return false;
        }
        seen = true;
      }
    }
    return false;
  }
  return false;
}

/** A captured line without its escape sequences, and per character whether SGR 2 (dim) was on. */
function parseStyledLine(line: string): { text: string; dim: boolean[] } {
  let text = '';
  const dim: boolean[] = [];
  let on = false;
  // Any CSI sequence is dropped from the text; only `m` (SGR) can change the dim state.
  const csi = /\u001b\[([0-9;:?]*)([A-Za-z])/y;
  for (let i = 0; i < line.length; ) {
    csi.lastIndex = i;
    const m = csi.exec(line);
    if (m !== null) {
      if (m[2] === 'm') {
        on = applySgr(m[1] ?? '', on);
      }
      i += m[0].length;
      continue;
    }
    text += line[i]!;
    dim.push(on);
    i += 1;
  }
  return { text: text.trimEnd(), dim };
}

/**
 * The dim state after one SGR sequence. A `2` is "dim" only as a code of its own: inside `38;5;n` and
 * `38;2;r;g;b` (and the 48/58 twins) it is a colour parameter, so those parameters are skipped.
 */
function applySgr(params: string, dim: boolean): boolean {
  const codes = params.split(';');
  let on = dim;
  for (let k = 0; k < codes.length; k += 1) {
    const code = codes[k] ?? '';
    if (code === '38' || code === '48' || code === '58') {
      k += codes[k + 1] === '5' ? 2 : codes[k + 1] === '2' ? 4 : 0;
    } else if (code === '2') {
      on = true;
    } else if (code === '' || code === '0' || code === '22') {
      on = false;
    }
  }
  return on;
}

// A model-switch dialog can replace the Codex composer after a quota error.
const CODEX_MODEL_SWITCH_FOOTER = [
  /^Approaching rate limits$/i,
  /^Switch to .+ for lower credit usage\?$/i,
  /^(?:[›❯]\s*)?1\. Switch to .+/i,
  /^(?:[›❯]\s*)?2\. Keep current model$/i,
  /^(?:[›❯]\s*)?3\. Keep current model \(never show again\)/i,
  /^enter select · esc back$/i,
];

// Anchor notices to the CLI's own line format. The filled square is Codex's error marker.
const LIMIT_NOTICE_PATTERNS: readonly RegExp[] = [
  /^(?:■\s+)?You(?:['’]ve| have) (?:hit|reached) your (?:usage|5-hour|five-hour|weekly|daily|session) limit\b/i,
  /^(?:Claude )?usage limit reached\b/i,
  /^(?:5-hour|five-hour|weekly|daily|session) limit (?:reached|hit)\b/i,
  /^(?:■\s+)?You(?:['’]ve| have) exhausted your (?:daily |weekly )?quota\b/i,
  /^Individual quota reached\b/i,
];

const BOX_TOP = /^(?:─{10,}|╭─{3,}╮|── Voice input .+ ─+)$/;
const BOX_BOTTOM = /^(?:─{10,}|╰─{3,}.*╯)$/;
const BOX_PROMPT = /^(?:│\s*)?[❯>](?:\s|$)/;
const BOX_STATUS = /(?:\? for shortcuts|manual mode on|auto mode on|shift\+tab to cycle|· \/effort|Ctrl\+x:shortcuts|^\[stable\]$|^[\w.-]+ · [^·]+ · )/i;
const CODEX_PROMPT = /^›(?:\s|$)/;
const CODEX_STATUS = /^(?:\? for shortcuts\b|.*\bcontext left\b|[\w.-]+(?: +[\w.-]+)* · (?:~?\/|[A-Za-z]:\\))/i;
const CODEX_LIMIT_CONTINUATION = /^(?:usage\b|to purchase more credits\b|(?:or )?try again at\b)/i;

// agy can render a live subagent list inside the composer, below its input row.
// Peel only that exact footer and the optional error id, never scan transcript prose.
function geminiQuota(tail: string[]): string | null {
  let end = tail.length;
  if (GEMINI_SURVEY_FOOTER_WRAP.test(tail[end - 1] ?? '')) end--;
  if (GEMINI_SURVEY_FOOTER.test(tail[end - 1] ?? '')) end--;
  if (BOX_BOTTOM.test(tail[end - 1] ?? '')) {
    end--;
    while (/^[●◯○]\s+Agent\(.+\)\s+·\s+.+$/.test(tail[end - 1] ?? '')) end--;
    if (!/^>(?:\s|$)/.test(tail[end - 1] ?? '') || !BOX_TOP.test(tail[end - 2] ?? '')) return null;
    end -= 2;
  }
  if (/^Error ID:\s*[\da-f-]{8,80}$/i.test(tail[end - 1] ?? '')) end--;
  for (let n = 1; n <= Math.min(3, end); n++) {
    const text = tail.slice(end - n, end).join(' ');
    const match = /^(?:⚠\uFE0F?\s*)?Individual quota reached\.?(?: Please upgrade your subscription to increase your limits\.)?(?: Resets in ((?:\d{1,3}h)?(?:\d{1,2}m)?(?:\d{1,2}s)?)[.]?)?$/i.exec(text);
    if (match) return match[1] ? `usage limit (resets in ${match[1].toLowerCase()})` : 'usage limit';
  }
  return null;
}

/** Return a fixed label and optional reset time from the banner next to the current composer. */
export function detectLimitNotice(paneText: string, rule: Pick<CliRule, 'cli' | 'chromeLines'>): string | null {
  const codex = rule.cli === 'codex' || rule.cli === 'evren';
  if (rule.cli === 'gemini') {
    const banner = geminiQuota(extractChromeLines(paneText, 24).split('\n').map((line) => line.trim()));
    if (banner) return banner;
  }
  const footerSize = CODEX_MODEL_SWITCH_FOOTER.length;
  const tail = extractChromeLines(paneText, rule.chromeLines + 2 + (codex ? footerSize : 0))
    .split('\n').map((line) => line.trim());
  const footer = tail.slice(-footerSize);
  const hasFooter = codex && CODEX_MODEL_SWITCH_FOOTER.every((pattern, i) => pattern.test(footer[i] ?? ''));
  const end = tail.length - (hasFooter ? footerSize : 0);
  let bannerEnd = end;
  let aboveCodexComposer = false;
  for (let i = end - 1; !hasFooter && i >= Math.max(0, end - rule.chromeLines); i -= 1) {
    const line = tail[i] ?? '';
    if (codex && CODEX_PROMPT.test(line) && tail.slice(i + 1, end).every((row) => CODEX_STATUS.test(row))) {
      bannerEnd = i;
      aboveCodexComposer = true;
      break;
    }
    if (
      !codex
      && BOX_PROMPT.test(line)
      && BOX_TOP.test(tail[i - 1] ?? '')
      && BOX_BOTTOM.test(tail[i + 1] ?? '')
      && tail.slice(i + 2, end).every((row) => BOX_STATUS.test(row))
    ) {
      bannerEnd = i - 1;
      break;
    }
  }

  // The last transcript row bounds the search. Codex may wrap its marked error over two rows.
  let line = tail[bannerEnd - 1] ?? '';
  let continuation = '';
  if (codex && CODEX_LIMIT_CONTINUATION.test(line) && /^■\s/.test(tail[bannerEnd - 2] ?? '')) {
    continuation = line;
    line = tail[bannerEnd - 2] ?? '';
  }
  if ((aboveCodexComposer && !/^■\s/.test(line)) || !LIMIT_NOTICE_PATTERNS.some((pattern) => pattern.test(line))) {
    return null;
  }
  const reset = /\b(try again at|resets?(?: at)?)\s+(\d{1,2}(?::\d{2})?\s*(?:[ap]\.?m\.?)?)/i.exec(`${line} ${continuation}`);
  return reset ? `usage limit (${reset[1]?.toLowerCase()} ${reset[2]?.trim()})` : 'usage limit';
}
