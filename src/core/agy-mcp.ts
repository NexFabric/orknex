import {
  ORKNEX_GLOBAL_SERVER_NAME,
  createDefaultRunner,
  setupGlobalMcp,
  stripAnsi,
  type GlobalMcpAdapter,
  type GlobalMcpCommandRunner,
  type GlobalMcpServerEntry,
  type SetupGlobalMcpOptions,
  type SetupGlobalMcpResult,
} from './global-mcp.js';

/**
 * One-time operator integration for agy (Antigravity CLI): agy only loads MCP servers from its global
 * list (`agy mcp add/remove/list`), so orknex registers ONE static `orknex` server there. The entry holds
 * no identity: each managed agy agent is launched with ORKNEX_MCP_ENV_FILE pointing at its own 0600 run
 * file, which the MCP server checks before using it. Any other agy session gets AUTH_REQUIRED.
 * The add/verify/remove flow is shared with grok in global-mcp.ts; this module keeps agy's parser and argv.
 */

export const AGY_ORKNEX_SERVER_NAME = ORKNEX_GLOBAL_SERVER_NAME;

export type AgyMcpServerEntry = GlobalMcpServerEntry;
export type AgyCommandRunner = GlobalMcpCommandRunner;
export type SetupAgyOptions = SetupGlobalMcpOptions;
export type SetupAgyResult = SetupGlobalMcpResult;

const SERVER_LINE_RE = /^([A-Za-z0-9][A-Za-z0-9_.-]*):(?:\s+(.*))?$/;
// Field labels of a multi-line listing; never taken as server names.
const FIELD_KEYS = new Set([
  'args',
  'command',
  'cwd',
  'description',
  'env',
  'headers',
  'scope',
  'status',
  'timeout',
  'transport',
  'trust',
  'type',
  'url',
]);

/**
 * agy 1.5.x prints a column table: `NAME  TYPE  STATUS  COMMAND/URL`, columns separated by two or
 * more spaces (the command itself may contain single spaces).
 */
function parseAgyMcpTable(lines: string[]): AgyMcpServerEntry[] | null {
  const headerIdx = lines.findIndex((l) => /^\s*NAME\s{2,}TYPE\s{2,}STATUS/i.test(l));
  if (headerIdx < 0) {
    return null;
  }
  const entries: AgyMcpServerEntry[] = [];
  for (const raw of lines.slice(headerIdx + 1)) {
    if (raw.trim().length === 0) {
      continue;
    }
    const cols = raw.trim().split(/\s{2,}/);
    const name = cols[0];
    if (name === undefined || !/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(name)) {
      continue;
    }
    entries.push({ name, detail: cols.slice(3).join(' ').trim() });
  }
  return entries;
}

export function parseAgyMcpList(output: string): AgyMcpServerEntry[] {
  const tableEntries = parseAgyMcpTable(stripAnsi(output).split(/\r?\n/));
  if (tableEntries !== null) {
    return tableEntries;
  }
  const entries: AgyMcpServerEntry[] = [];
  let current: AgyMcpServerEntry | undefined;
  for (const rawLine of stripAnsi(output).split(/\r?\n/)) {
    // Leading status glyphs / bullets ("✓ ", "- ", "● ") are not part of the name.
    const line = rawLine.replace(/^[^A-Za-z0-9]+/, '').trimEnd();
    if (line.length === 0) {
      continue;
    }
    const match = SERVER_LINE_RE.exec(line);
    const name = match?.[1];
    if (name !== undefined && !FIELD_KEYS.has(name.toLowerCase())) {
      current = { name, detail: (match?.[2] ?? '').trim() };
      entries.push(current);
      continue;
    }
    if (current !== undefined && /^\s/.test(rawLine)) {
      current.detail = `${current.detail} ${rawLine.trim()}`.trim();
    }
  }
  return entries;
}

export const defaultAgyRunner: AgyCommandRunner = createDefaultRunner(
  'agy',
  'install the Antigravity CLI or put agy on PATH',
);

export function agyAddArgs(nodePath: string, mcpEntry: string): string[] {
  return ['mcp', 'add', AGY_ORKNEX_SERVER_NAME, '--', nodePath, mcpEntry];
}

export const AGY_GLOBAL_MCP_ADAPTER: GlobalMcpAdapter = {
  label: 'agy',
  ruleCli: 'gemini',
  listArgs: ['mcp', 'list'],
  parseList: parseAgyMcpList,
  addArgs: agyAddArgs,
  removeArgs: () => ['mcp', 'remove', AGY_ORKNEX_SERVER_NAME],
};

export function setupAgyMcp(opts: SetupAgyOptions): SetupAgyResult {
  return setupGlobalMcp(AGY_GLOBAL_MCP_ADAPTER, opts, defaultAgyRunner);
}
