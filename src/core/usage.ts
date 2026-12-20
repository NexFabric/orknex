/**
 * `orknex usage`: how many tokens each agent used, from the CLI's own local session records.
 * No network, no model call, nothing written.
 *
 * Per CLI, only the file of the agent's EXACT recorded session id is ever opened (validated UUID,
 * regular file, no symlink, never a directory walk into a link), and only timestamps and token numbers
 * are kept, never conversation text:
 *   claude: `<claude config>/projects/<folder>/<session id>.jsonl` (assistant `usage`)
 *   codex:  `<codex home>/sessions/YYYY/MM/DD/rollout-<time>-<thread id>.jsonl` (`token_count` events)
 *   grok:   `~/.grok/sessions/<folder>/<session id>/usage.json` (`turns[]`)
 * Reading is incremental and asynchronous so the panel's 1.5 s loop never waits for a large file.
 * Gemini (agy) keeps no local counts; muse and evren are not measured: they are reported as such.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type Database from 'better-sqlite3';
import { getUiLanguage, pick, pickIn } from './i18n.js';
import type { MenuLanguage } from './types.js';

const SESSION_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const CHUNK_BYTES = 1024 * 1024;
const DEFAULT_MAX_FILE_BYTES = 256 * 1024 * 1024;
const MAX_LINE_BYTES = 16 * 1024 * 1024;
const MAX_AGENT_ROWS = 500;
const BAR_WIDTH = 20;
const MAX_GROK_USAGE_BYTES = 4 * 1024 * 1024;
const MAX_GROK_TURNS = 20_000;
const MAX_SCANNED_DIRS = 20_000;
export const USAGE_REFRESH_MS = 30_000;

export interface UsageAmount {
  /** New text read and written: input + cache writes + output. */
  tokens: number;
  /** Earlier conversation re-read from the cache. Counted apart: it is much larger and much cheaper. */
  reread: number;
}

export interface AgentUsage {
  name: string;
  cli: string;
  agentIds: string[];
  today: UsageAmount;
  week: UsageAmount;
}

export interface UnknownUsage {
  name: string;
  cli: string;
  agentIds: string[];
  /**
   * `not_measurable`: the tool keeps no local counts (gemini/agy). `not_measured`: no reader for it
   * (muse, evren). `no_record`: a claude/codex/grok agent without a recorded session id.
   */
  reason: 'not_measurable' | 'not_measured' | 'no_record';
}

export interface UsageReport {
  generatedAt: string;
  /** Sorted by the last 7 days, biggest first. */
  agents: AgentUsage[];
  unknown: UnknownUsage[];
  total: { today: UsageAmount; week: UsageAmount };
  /** True when a transcript was too large or unreadable, so the numbers may be low. */
  incomplete: boolean;
}

export interface UsageAgentRow {
  id: string;
  name: string;
  cli: string;
  cli_session_id: string | null;
  status: string;
}

interface MessageUsage {
  at: number;
  input: number;
  output: number;
  cacheWrite: number;
  cacheRead: number;
}

/** Running totals of a Codex rollout (cumulative `total_token_usage`). */
interface CodexTotals {
  input: number;
  cached: number;
  output: number;
}

type RecordKind = 'claude' | 'codex';

interface FileState {
  ino: number;
  /** Codex only: the last cumulative totals seen, so a repeated `token_count` event adds nothing. */
  carry?: CodexTotals;
  /** Codex only: unique key counter for events (they carry no message id). */
  seq: number;
  /** Bytes consumed, always just after a newline. */
  offset: number;
  truncated: boolean;
  messages: Map<string, MessageUsage>;
}

/** Local midnight today, and local midnight six days earlier ("last 7 days" includes today). */
export function usageWindows(now: Date): { today: number; week: number } {
  const y = now.getFullYear();
  const m = now.getMonth();
  const d = now.getDate();
  return { today: new Date(y, m, d).getTime(), week: new Date(y, m, d - 6).getTime() };
}

/** Open agents, and ended ones that were still alive inside the last 7 days. Newest first. */
export function loadUsageRows(db: Database.Database, now: Date): UsageAgentRow[] {
  return db
    .prepare(
      `SELECT id, name, cli, cli_session_id, status FROM agents
       WHERE status NOT IN ('stopped', 'dead') OR last_state_at >= ?
       ORDER BY created_at DESC, rowid DESC
       LIMIT ?`,
    )
    .all(new Date(usageWindows(now).week).toISOString(), MAX_AGENT_ROWS) as UsageAgentRow[];
}

export function claudeProjectsRoot(): string {
  return path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'projects');
}

const count = (value: unknown): number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

/** One transcript line. Claude Code repeats a message (one line per content block), so keep the largest numbers per id. */
function addLine(line: string, since: number, messages: Map<string, MessageUsage>): void {
  if (!line.includes('"usage"')) {
    return;
  }
  let entry: unknown;
  try {
    entry = JSON.parse(line);
  } catch {
    return;
  }
  if (!isRecord(entry) || entry.type !== 'assistant' || !isRecord(entry.message)) {
    return;
  }
  const { id, usage } = entry.message;
  const at = typeof entry.timestamp === 'string' ? Date.parse(entry.timestamp) : Number.NaN;
  if (typeof id !== 'string' || !isRecord(usage) || !(at >= since)) {
    return;
  }
  const seen = messages.get(id);
  messages.set(id, {
    at: seen?.at ?? at,
    input: Math.max(seen?.input ?? 0, count(usage.input_tokens)),
    output: Math.max(seen?.output ?? 0, count(usage.output_tokens)),
    cacheWrite: Math.max(seen?.cacheWrite ?? 0, count(usage.cache_creation_input_tokens)),
    cacheRead: Math.max(seen?.cacheRead ?? 0, count(usage.cache_read_input_tokens)),
  });
}

export function codexSessionsRoot(): string {
  return path.join(process.env.CODEX_HOME || path.join(os.homedir(), '.codex'), 'sessions');
}

export function grokSessionsRoot(): string {
  return path.join(os.homedir(), '.grok', 'sessions');
}

const codexTotals = (value: unknown): CodexTotals | null =>
  isRecord(value)
    ? { input: count(value.input_tokens), cached: count(value.cached_input_tokens), output: count(value.output_tokens) }
    : null;

/**
 * One Codex rollout line. Only `token_count` events are read. The cumulative `total_token_usage` is
 * differenced against the previous event, so a repeated event adds nothing; when there is no previous
 * total (start of a partly read file) the event's own `last_token_usage` stands in. Like Claude, new
 * text = input without the cached part + output; the cached part is counted apart as re-reading.
 */
function addCodexLine(line: string, since: number, state: FileState): void {
  if (!line.includes('token_count')) {
    return;
  }
  let entry: unknown;
  try {
    entry = JSON.parse(line);
  } catch {
    return;
  }
  if (!isRecord(entry) || !isRecord(entry.payload) || entry.payload.type !== 'token_count' || !isRecord(entry.payload.info)) {
    return;
  }
  const at = typeof entry.timestamp === 'string' ? Date.parse(entry.timestamp) : Number.NaN;
  const total = codexTotals(entry.payload.info.total_token_usage);
  const last = codexTotals(entry.payload.info.last_token_usage);
  let delta: CodexTotals | null = last;
  if (total !== null) {
    delta = state.carry
      ? {
          input: Math.max(0, total.input - state.carry.input),
          cached: Math.max(0, total.cached - state.carry.cached),
          output: Math.max(0, total.output - state.carry.output),
        }
      : last ?? total;
    state.carry = total;
  }
  if (delta === null || !(at >= since)) {
    return;
  }
  const fresh = Math.max(0, delta.input - delta.cached);
  if (fresh + delta.output + delta.cached === 0) {
    return;
  }
  state.seq += 1;
  state.messages.set(`n${state.seq}`, { at, input: fresh, output: delta.output, cacheWrite: 0, cacheRead: delta.cached });
}

const isMeasured = (cli: string): cli is 'claude' | 'codex' | 'grok' =>
  cli === 'claude' || cli === 'codex' || cli === 'grok';

export class UsageReader {
  private readonly files = new Map<string, FileState>();

  constructor(
    private readonly options: {
      projectsRoot?: string;
      codexRoot?: string;
      grokRoot?: string;
      maxFileBytes?: number;
    } = {},
  ) {}

  /** Codex rollouts of the wanted thread ids: `sessions/YYYY/MM/DD/rollout-<time>-<id>.jsonl`, newest day first. */
  private async locateCodex(threadIds: ReadonlySet<string>): Promise<Map<string, string[]>> {
    const found = new Map<string, string[]>();
    if (threadIds.size === 0) {
      return found;
    }
    const root = this.options.codexRoot ?? codexSessionsRoot();
    let visited = 0;
    const list = async (dir: string): Promise<fs.Dirent[]> => {
      visited += 1;
      if (visited > MAX_SCANNED_DIRS) {
        return [];
      }
      try {
        return await fs.promises.readdir(dir, { withFileTypes: true });
      } catch {
        return [];
      }
    };
    const take = (dir: string, entries: fs.Dirent[]): void => {
      for (const entry of entries) {
        const name = entry.name;
        if (!entry.isFile() || !name.startsWith('rollout-') || !name.endsWith('.jsonl')) {
          continue;
        }
        const id = name.slice(-'.jsonl'.length - 36, -'.jsonl'.length);
        if (name.charAt(name.length - '.jsonl'.length - 37) === '-' && threadIds.has(id)) {
          found.set(id, [...(found.get(id) ?? []), path.join(dir, name)]);
        }
      }
    };
    const numbered = (entries: fs.Dirent[], width: number): string[] =>
      entries
        .filter((e) => e.isDirectory() && new RegExp(`^\\d{${width}}$`).test(e.name))
        .map((e) => e.name)
        .sort()
        .reverse();
    take(root, await list(root));
    for (const year of numbered(await list(root), 4)) {
      for (const month of numbered(await list(path.join(root, year)), 2)) {
        for (const day of numbered(await list(path.join(root, year, month)), 2)) {
          const dir = path.join(root, year, month, day);
          take(dir, await list(dir));
        }
      }
    }
    return found;
  }

  /** Grok `usage.json` of the wanted session ids: `<root>/<folder>/<session id>/usage.json`. */
  private async locateGrok(sessionIds: ReadonlySet<string>): Promise<Map<string, string[]>> {
    const found = new Map<string, string[]>();
    if (sessionIds.size === 0) {
      return found;
    }
    const root = this.options.grokRoot ?? grokSessionsRoot();
    let folders: fs.Dirent[];
    try {
      folders = await fs.promises.readdir(root, { withFileTypes: true });
    } catch {
      return found;
    }
    for (const folder of folders.slice(0, MAX_SCANNED_DIRS)) {
      if (!folder.isDirectory()) {
        continue;
      }
      const dir = path.join(root, folder.name);
      let entries: fs.Dirent[];
      try {
        entries = await fs.promises.readdir(dir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const entry of entries) {
        if (entry.isDirectory() && sessionIds.has(entry.name)) {
          found.set(entry.name, [...(found.get(entry.name) ?? []), path.join(dir, entry.name, 'usage.json')]);
        }
      }
    }
    return found;
  }

  /** One Grok `usage.json` (small, read whole): turns with an end time and token numbers only. */
  private async readGrokUsage(file: string, since: number, sessionId: string): Promise<FileState | null> {
    let handle: fs.promises.FileHandle | undefined;
    try {
      handle = await fs.promises.open(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
      const stat = await handle.stat();
      if (!stat.isFile()) {
        return null;
      }
      const state: FileState = { ino: stat.ino, seq: 0, offset: stat.size, truncated: stat.size > MAX_GROK_USAGE_BYTES, messages: new Map() };
      if (state.truncated) {
        return state;
      }
      const data = JSON.parse((await handle.readFile()).toString('utf8')) as unknown;
      const turns = isRecord(data) && Array.isArray(data.turns) ? (data.turns as unknown[]) : [];
      state.truncated = turns.length > MAX_GROK_TURNS;
      turns.slice(0, MAX_GROK_TURNS).forEach((turn, index) => {
        if (!isRecord(turn)) {
          return;
        }
        const at = typeof turn.endedAt === 'string' ? Date.parse(turn.endedAt) : Number.NaN;
        if (!(at >= since)) {
          return;
        }
        // Grok's input includes its cached part (total = input + output), as Codex's does.
        const input = count(turn.inputTokens);
        const cached = Math.min(input, count(turn.cachedReadTokens));
        state.messages.set(`grok:${sessionId}:${index}`, {
          at, input: input - cached, output: count(turn.outputTokens), cacheWrite: 0, cacheRead: cached,
        });
      });
      return state;
    } catch {
      return null;
    } finally {
      await handle?.close();
    }
  }

  /** Transcript paths of the wanted session ids. `Dirent.isFile`/`isDirectory` are false for symlinks. */
  private async locate(sessionIds: ReadonlySet<string>): Promise<Map<string, string[]>> {
    const found = new Map<string, string[]>();
    if (sessionIds.size === 0) {
      return found;
    }
    const root = this.options.projectsRoot ?? claudeProjectsRoot();
    let folders: fs.Dirent[];
    try {
      folders = await fs.promises.readdir(root, { withFileTypes: true });
    } catch {
      return found;
    }
    for (const folder of folders) {
      if (!folder.isDirectory()) {
        continue;
      }
      const dir = path.join(root, folder.name);
      let entries: fs.Dirent[];
      try {
        entries = await fs.promises.readdir(dir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const entry of entries) {
        const id = entry.name.endsWith('.jsonl') ? entry.name.slice(0, -'.jsonl'.length) : '';
        if (sessionIds.has(id) && entry.isFile()) {
          found.set(id, [...(found.get(id) ?? []), path.join(dir, entry.name)]);
        }
      }
    }
    return found;
  }

  /** Reads only what was appended since the last call. Returns null when the file cannot be read. */
  private async readTranscript(file: string, since: number, kind: RecordKind): Promise<FileState | null> {
    let handle: fs.promises.FileHandle | undefined;
    try {
      handle = await fs.promises.open(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
      const stat = await handle.stat();
      if (!stat.isFile()) {
        return null;
      }
      let state = this.files.get(file);
      let skipFirstLine = false;
      if (!state || state.ino !== stat.ino || stat.size < state.offset) {
        const max = this.options.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES;
        // Nothing written inside the window: no need to read it at all.
        const offset = stat.mtimeMs < since ? stat.size : Math.max(0, stat.size - max);
        skipFirstLine = offset > 0 && offset < stat.size;
        state = { ino: stat.ino, seq: 0, offset, truncated: skipFirstLine, messages: new Map() };
      }
      const chunk = Buffer.alloc(CHUNK_BYTES);
      let parts: Buffer[] = [];
      let partBytes = 0;
      let position = state.offset;
      while (position < stat.size) {
        const { bytesRead } = await handle.read(chunk, 0, Math.min(CHUNK_BYTES, stat.size - position), position);
        if (bytesRead === 0) {
          break;
        }
        const data = chunk.subarray(0, bytesRead);
        let start = 0;
        for (let end = data.indexOf(10); end !== -1; end = data.indexOf(10, start)) {
          const tail = data.subarray(start, end);
          if (skipFirstLine) {
            skipFirstLine = false;
          } else if (partBytes + tail.length <= MAX_LINE_BYTES) {
            const text = Buffer.concat([...parts, tail]).toString('utf8');
            if (kind === 'codex') {
              addCodexLine(text, since, state);
            } else {
              addLine(text, since, state.messages);
            }
          } else {
            state.truncated = true;
          }
          parts = [];
          partBytes = 0;
          start = end + 1;
          state.offset = position + start;
        }
        const rest = data.subarray(start);
        partBytes += rest.length;
        // An over-long line is only measured, never held in memory.
        if (partBytes <= MAX_LINE_BYTES) {
          parts.push(Buffer.from(rest));
        } else {
          parts = [];
        }
        position += bytesRead;
      }
      // An unfinished last line stays unread until its newline arrives.
      for (const [id, message] of state.messages) {
        if (message.at < since) {
          state.messages.delete(id);
        }
      }
      this.files.set(file, state);
      return state;
    } catch {
      return null;
    } finally {
      await handle?.close();
    }
  }

  async read(rows: readonly UsageAgentRow[], now: Date): Promise<UsageReport> {
    const windows = usageWindows(now);
    const groups = new Map<string, { name: string; cli: string; ids: string[]; sessions: string[]; active: boolean }>();
    const claimed: Record<'claude' | 'codex' | 'grok', Set<string>> = { claude: new Set(), codex: new Set(), grok: new Set() };
    // A resumed agent is a new row with the same name and session id: one line, counted once.
    for (const row of rows) {
      const key = `${row.cli}\n${row.name}`;
      const group = groups.get(key) ?? { name: row.name, cli: row.cli, ids: [], sessions: [], active: false };
      groups.set(key, group);
      group.ids.push(row.id);
      group.active ||= row.status !== 'stopped' && row.status !== 'dead';
      const session = row.cli_session_id ?? '';
      if (isMeasured(row.cli) && SESSION_UUID_RE.test(session) && !claimed[row.cli].has(session)) {
        claimed[row.cli].add(session);
        group.sessions.push(session);
      }
    }

    const paths = {
      claude: await this.locate(claimed.claude),
      codex: await this.locateCodex(claimed.codex),
      grok: await this.locateGrok(claimed.grok),
    };
    const counted = new Set<string>();
    const agents: AgentUsage[] = [];
    const unknown: UnknownUsage[] = [];
    let incomplete = false;
    for (const group of groups.values()) {
      const base = { name: group.name, cli: group.cli, agentIds: group.ids };
      if (!isMeasured(group.cli)) {
        unknown.push({ ...base, reason: group.cli === 'gemini' ? 'not_measurable' : 'not_measured' });
        continue;
      }
      if (group.sessions.length === 0) {
        unknown.push({ ...base, reason: 'no_record' });
        continue;
      }
      const cli = group.cli;
      const today: UsageAmount = { tokens: 0, reread: 0 };
      const week: UsageAmount = { tokens: 0, reread: 0 };
      const located = group.sessions.flatMap((session) => (paths[cli].get(session) ?? []).map((file) => ({ session, file })));
      for (const { session, file } of located) {
        const state =
          cli === 'grok'
            ? await this.readGrokUsage(file, windows.week, session)
            : await this.readTranscript(file, windows.week, cli);
        if (state === null) {
          incomplete = true;
          continue;
        }
        incomplete ||= state.truncated;
        for (const [key, message] of state.messages) {
          // A copied conversation repeats message ids in a second file (Codex events have no id: per file).
          const id = cli === 'codex' ? `${file}\n${key}` : key;
          if (counted.has(id) || message.at < windows.week) {
            continue;
          }
          counted.add(id);
          const tokens = message.input + message.output + message.cacheWrite;
          week.tokens += tokens;
          week.reread += message.cacheRead;
          if (message.at >= windows.today) {
            today.tokens += tokens;
            today.reread += message.cacheRead;
          }
        }
      }
      if (group.active || week.tokens > 0) {
        agents.push({ ...base, today, week });
      }
    }
    agents.sort((a, b) => b.week.tokens - a.week.tokens || a.name.localeCompare(b.name));
    const sum = (key: 'today' | 'week'): UsageAmount => ({
      tokens: agents.reduce((n, a) => n + a[key].tokens, 0),
      reread: agents.reduce((n, a) => n + a[key].reread, 0),
    });
    return {
      generatedAt: now.toISOString(),
      agents,
      unknown,
      total: { today: sum('today'), week: sum('week') },
      incomplete,
    };
  }
}

/** 850 · 12 bin · 1,2 milyon */
export function formatTokens(value: number, language: MenuLanguage = getUiLanguage()): string {
  if (value < 1000) {
    return String(value);
  }
  if (value < 999_500) {
    return `${Math.round(value / 1000)} ${pickIn(language, 'bin', 'thousand')}`;
  }
  const billion = value >= 999_950_000;
  const scaled = (value / (billion ? 1e9 : 1e6)).toFixed(1).replace(/\.0$/, '');
  const unit = billion ? pickIn(language, 'milyar', 'billion') : pickIn(language, 'milyon', 'million');
  return `${pickIn(language, scaled.replace('.', ','), scaled)} ${unit}`;
}

function bar(value: number, max: number): string {
  const filled = value > 0 ? Math.max(1, Math.round((value / max) * BAR_WIDTH)) : 0;
  return '█'.repeat(filled) + '░'.repeat(BAR_WIDTH - filled);
}

const unknownText = (reason: UnknownUsage['reason'], language: MenuLanguage = getUiLanguage()): string =>
  reason === 'not_measurable'
    ? pickIn(language, 'ölçülemiyor (araç yerelde sayı tutmuyor)', 'not measurable (the tool keeps no local counts)')
    : reason === 'not_measured'
      ? pickIn(language, 'ölçülmüyor', 'not measured')
      : pickIn(language, 'oturum kaydı yok, bilinmiyor', 'no session record, unknown');

export function formatUsageHuman(report: UsageReport): string {
  const lines = [pick('Kim ne kadar kullandı (token: yapay zekânın okuduğu ve yazdığı metin parçası)', 'Who used how much (token: a piece of text the AI read or wrote)')];
  const width = Math.max(0, ...report.agents.map((a) => a.name.length));
  const section = (title: string, key: 'today' | 'week'): void => {
    lines.push('', `${title}: ${pick('toplam', 'total')} ${formatTokens(report.total[key].tokens)}`);
    const sorted = [...report.agents].sort((a, b) => b[key].tokens - a[key].tokens);
    const max = sorted[0]?.[key].tokens ?? 0;
    for (const agent of sorted) {
      lines.push(`  ${agent.name.padEnd(width)}  ${bar(agent[key].tokens, max)}  ${formatTokens(agent[key].tokens)}`);
    }
  };
  if (report.agents.length === 0) {
    lines.push('', pick('Son 7 günde ölçülebilen bir kullanım yok.', 'Nothing measurable was used in the last 7 days.'));
  } else {
    section(pick('Bugün', 'Today'), 'today');
    section(pick('Son 7 gün', 'Last 7 days'), 'week');
  }
  if (report.unknown.length > 0) {
    // One line, not one per agent: old and unmeasurable agents would bury the numbers.
    const old = report.unknown.filter((u) => u.reason === 'no_record').length;
    if (old > 0) {
      lines.push('', pick(`${old} eski ajanın kaydı bulunamadığı için sayılmadı.`, `${old} old agent(s) are not counted: their records were not found.`));
    }
    for (const reason of ['not_measurable', 'not_measured'] as const) {
      const names = report.unknown.filter((u) => u.reason === reason).map((u) => u.name);
      if (names.length > 0) {
        const shown = names.slice(0, 3).join(', ') + (names.length > 3 ? ` +${names.length - 3}` : '');
        lines.push(`${shown}: ${unknownText(reason)}`);
      }
    }
  }
  lines.push(
    '',
    pick(
      'Bunlar para tutarı ya da fatura değil, yalnızca kullanım miktarı.',
      'These are not money or a bill, only how much was used.',
    ),
    pick('Sayıya dahil değil:', 'Not included:'),
    pick(
      `  · eski konuşmanın tekrar okunması (7 günde ${formatTokens(report.total.week.reread)})`,
      `  · re-reading the earlier conversation (${formatTokens(report.total.week.reread)} in 7 days)`,
    ),
    pick('  · ajanın kendi içinde çalıştırdığı yardımcılar', '  · helpers an agent runs inside itself'),
    pick('  · /clear sonrası yeni konuşmalar', '  · new conversations after /clear'),
  );
  if (report.incomplete) {
    lines.push(pick('Bazı kayıtlar tam okunamadı; gerçek kullanım daha yüksek olabilir.', 'Some records could not be read in full; real use may be higher.'));
  }
  return lines.join('\n');
}

/** What the web panel shows: ready-made sentences, keyed by agent id. */
export interface UsagePanelView {
  summary: string;
  /** `share` (0..1) is this agent's last 7 days against the biggest user; null when unknown. */
  agents: Record<string, { line: string; share: number | null }>;
}

export function usagePanelView(report: UsageReport, language: MenuLanguage = getUiLanguage()): UsagePanelView {
  const max = report.agents[0]?.week.tokens ?? 0;
  const agents: UsagePanelView['agents'] = {};
  for (const agent of report.agents) {
    const entry = {
      line: pickIn(
        language,
        `Bugün ${formatTokens(agent.today.tokens, language)} · 7 günde ${formatTokens(agent.week.tokens, language)} token`,
        `Today ${formatTokens(agent.today.tokens, language)} · 7 days ${formatTokens(agent.week.tokens, language)} tokens`,
      ),
      share: max > 0 ? agent.week.tokens / max : 0,
    };
    for (const id of agent.agentIds) {
      agents[id] = entry;
    }
  }
  for (const item of report.unknown) {
    for (const id of item.agentIds) {
      agents[id] = { line: `${pickIn(language, 'Kullanım', 'Usage')}: ${unknownText(item.reason, language)}`, share: null };
    }
  }
  const today = formatTokens(report.total.today.tokens, language);
  const week = formatTokens(report.total.week.tokens, language);
  return {
    summary: pickIn(language, `Toplam kullanım: bugün ${today} · son 7 günde ${week} token`, `Total use: today ${today} · last 7 days ${week} tokens`),
    agents,
  };
}

/**
 * The panel's cache: returns the last result at once and, when it is old, starts one background
 * refresh. `loadRows` must be quick (one query); the file reading is asynchronous.
 */
export function createUsageFeed(
  loadRows: (now: Date) => UsageAgentRow[],
  onError: (err: unknown) => void,
  refreshMs = USAGE_REFRESH_MS,
): (language?: MenuLanguage) => UsagePanelView | undefined {
  const reader = new UsageReader();
  // The report is kept, not a rendered view, so every request renders the text in its own language.
  let lastReport: UsageReport | undefined;
  let startedAt = Number.NEGATIVE_INFINITY;
  let running = false;
  return (language) => {
    if (!running && Date.now() - startedAt >= refreshMs) {
      running = true;
      startedAt = Date.now();
      const now = new Date();
      void Promise.resolve()
        .then(() => reader.read(loadRows(now), now))
        .then((report) => {
          lastReport = report;
        })
        .catch(onError)
        .finally(() => {
          running = false;
        });
    }
    return lastReport ? usagePanelView(lastReport, language) : undefined;
  };
}
