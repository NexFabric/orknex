import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { OrknexError } from './errors.js';
import { redactSecrets } from './redact.js';
import { tmuxSpawnEnv } from './tmux.js';

/**
 * One-time operator integrations for CLIs that only load MCP servers from their GLOBAL config
 * (agy: `agy mcp add/remove/list`; grok: `grok mcp add/remove/list`, user scope ~/.grok/config.toml).
 * orknex registers ONE static `orknex` server there. The entry holds no identity: each managed agent is
 * launched with ORKNEX_MCP_ENV_FILE pointing at its own 0600 run file, which the MCP server checks
 * before using it. Any other session of that CLI gets AUTH_REQUIRED from the orknex tools.
 */

export const ORKNEX_GLOBAL_SERVER_NAME = 'orknex';

export interface GlobalMcpServerEntry {
  name: string;
  /** The rest of the server's line(s) as printed by `<cli> mcp list` (command, transport, status). */
  detail: string;
}

export type GlobalMcpCommandRunner = (binary: string, args: string[]) => string;

export interface GlobalMcpAdapter {
  /** Binary family shown in messages (`agy`, `grok`). */
  label: string;
  /** Bundled CLI rule whose `binary` is used for the integration. */
  ruleCli: string;
  listArgs: readonly string[];
  parseList(output: string): GlobalMcpServerEntry[];
  addArgs(nodePath: string, mcpEntry: string): string[];
  removeArgs(): string[];
}

export interface SetupGlobalMcpOptions {
  binary: string;
  nodePath: string;
  mcpEntry: string;
  remove: boolean;
  runner?: GlobalMcpCommandRunner;
}

export interface SetupGlobalMcpResult {
  action: 'added' | 'updated' | 'unchanged' | 'removed' | 'absent';
  server: typeof ORKNEX_GLOBAL_SERVER_NAME;
  registered: boolean;
  /** Exact argv after the binary of the add/remove call, or null when nothing was changed. */
  ranArgs: string[] | null;
  /** What `<cli> mcp list` printed for the orknex server before the change (null when absent). */
  previousDetail: string | null;
  /** Names of the other servers, untouched. */
  otherServers: string[];
}

const ANSI_RE = /\u001b\[[0-9;?]*[A-Za-z]/g;
// Absolute path with a conservative charset: these values are handed to the CLI as argv elements.
const SAFE_PATH_RE = /^\/[A-Za-z0-9_./@+:,~ -]*$/;

export function stripAnsi(text: string): string {
  return text.replace(ANSI_RE, '');
}

function describeExecError(err: unknown): string {
  if (err && typeof err === 'object') {
    const e = err as { stderr?: string | Buffer; message?: string };
    const stderr = Buffer.isBuffer(e.stderr) ? e.stderr.toString('utf8') : (e.stderr ?? '');
    const text = stderr.trim().length > 0 ? stderr.trim() : (e.message ?? '');
    return redactSecrets(text.slice(0, 500)).text;
  }
  return 'unknown error';
}

export function createDefaultRunner(label: string, installHint: string): GlobalMcpCommandRunner {
  return (binary, args) => {
    try {
      return execFileSync(binary, args, {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        // No agent identity may reach the CLI (or the global entry it writes).
        env: tmuxSpawnEnv(),
        // Never a workspace: a project-scoped config could otherwise be read or written there.
        cwd: os.homedir(),
        timeout: 30_000,
      });
    } catch (err) {
      if ((err as NodeJS.ErrnoException | null)?.code === 'ENOENT') {
        throw new OrknexError('VALIDATION_ERROR', `${label} binary not found ("${binary}"): ${installHint}`);
      }
      throw new OrknexError('VALIDATION_ERROR', `${label} ${args.slice(0, 2).join(' ')} failed: ${describeExecError(err)}`);
    }
  };
}

function assertSafePath(label: string, which: string, value: string): void {
  if (!SAFE_PATH_RE.test(value) || value.split('/').includes('..')) {
    throw new OrknexError('VALIDATION_ERROR', `Unsafe ${which} path for the ${label} MCP entry: ${value}`);
  }
}

function entryMatches(entry: GlobalMcpServerEntry, nodePath: string, mcpEntry: string): boolean {
  return entry.detail.includes(nodePath) && entry.detail.includes(mcpEntry);
}

/** Add-or-verify (or remove) the static orknex server; never touches any other server. */
export function setupGlobalMcp(
  adapter: GlobalMcpAdapter,
  opts: SetupGlobalMcpOptions,
  defaultRunner: GlobalMcpCommandRunner,
): SetupGlobalMcpResult {
  const run = opts.runner ?? defaultRunner;
  const server = ORKNEX_GLOBAL_SERVER_NAME;
  const list = (): GlobalMcpServerEntry[] => adapter.parseList(run(opts.binary, [...adapter.listArgs]));
  const findOrknex = (entries: GlobalMcpServerEntry[]): GlobalMcpServerEntry | undefined =>
    entries.find((e) => e.name === server);

  const before = list();
  const existing = findOrknex(before);
  const otherServers = before.filter((e) => e.name !== server).map((e) => e.name);
  const previousDetail = existing?.detail ?? null;

  if (opts.remove) {
    if (existing === undefined) {
      return { action: 'absent', server, registered: false, ranArgs: null, previousDetail, otherServers };
    }
    const ranArgs = adapter.removeArgs();
    run(opts.binary, ranArgs);
    if (findOrknex(list()) !== undefined) {
      throw new OrknexError('VALIDATION_ERROR', `${adapter.label} still lists the orknex MCP server after removal`);
    }
    return { action: 'removed', server, registered: false, ranArgs, previousDetail, otherServers };
  }

  assertSafePath(adapter.label, 'node', opts.nodePath);
  assertSafePath(adapter.label, 'mcp.js', opts.mcpEntry);
  if (!fs.existsSync(opts.mcpEntry) || path.basename(opts.mcpEntry) !== 'mcp.js') {
    throw new OrknexError('VALIDATION_ERROR', `orknex MCP entry not found: ${opts.mcpEntry} (run npm run build)`);
  }

  if (existing !== undefined && entryMatches(existing, opts.nodePath, opts.mcpEntry)) {
    return { action: 'unchanged', server, registered: true, ranArgs: null, previousDetail, otherServers };
  }

  // `<cli> mcp add` with an existing name replaces that entry (add-or-update).
  const ranArgs = adapter.addArgs(opts.nodePath, opts.mcpEntry);
  run(opts.binary, ranArgs);
  const after = findOrknex(list());
  if (after === undefined || !entryMatches(after, opts.nodePath, opts.mcpEntry)) {
    throw new OrknexError(
      'VALIDATION_ERROR',
      `${adapter.label} mcp list does not show the orknex server with the expected command after registration`,
    );
  }
  return {
    action: existing === undefined ? 'added' : 'updated',
    server,
    registered: true,
    ranArgs,
    previousDetail,
    otherServers,
  };
}

// ---------------------------------------------------------------------------------------------------
// grok (xAI Grok Build TUI)
// ---------------------------------------------------------------------------------------------------

// `grok mcp list` prints `  <name>: <command> <args>` per server, or `No MCP servers configured. ...`.
// A detail is required, so headers such as `Servers:` are never taken as a server; a leading status
// glyph is tolerated in case later versions add one.
const GROK_SERVER_LINE_RE = /^\s*(?:[^\sA-Za-z0-9]+\s+)?([A-Za-z0-9][A-Za-z0-9_.-]*):\s+(\S.*)$/;

export function parseGrokMcpList(output: string): GlobalMcpServerEntry[] {
  const entries: GlobalMcpServerEntry[] = [];
  for (const raw of stripAnsi(output).split(/\r?\n/)) {
    const match = GROK_SERVER_LINE_RE.exec(raw.trimEnd());
    const name = match?.[1];
    const detail = match?.[2];
    if (name === undefined || detail === undefined) {
      continue;
    }
    entries.push({ name, detail: detail.trim() });
  }
  return entries;
}

/**
 * The env values are literal `${VAR}` references (grok expands them at launch from its own environment,
 * which carries the managed agent's ORKNEX_MCP_ENV_FILE / ORKNEX_HOME). `--scope user` is explicit:
 * `--scope project` would write `.grok/config.toml` into a workspace.
 */
export function grokAddArgs(nodePath: string, mcpEntry: string): string[] {
  return [
    'mcp',
    'add',
    ORKNEX_GLOBAL_SERVER_NAME,
    '--scope',
    'user',
    '--transport',
    'stdio',
    '-e',
    'ORKNEX_MCP_ENV_FILE=${ORKNEX_MCP_ENV_FILE}',
    '-e',
    'ORKNEX_HOME=${ORKNEX_HOME}',
    '--',
    nodePath,
    mcpEntry,
  ];
}

export const GROK_GLOBAL_MCP_ADAPTER: GlobalMcpAdapter = {
  label: 'grok',
  ruleCli: 'grok',
  listArgs: ['mcp', 'list'],
  parseList: parseGrokMcpList,
  addArgs: grokAddArgs,
  removeArgs: () => ['mcp', 'remove', ORKNEX_GLOBAL_SERVER_NAME, '--scope', 'user'],
};

export const defaultGrokRunner: GlobalMcpCommandRunner = createDefaultRunner(
  'grok',
  'install Grok Build or put grok on PATH',
);

export type SetupGrokOptions = SetupGlobalMcpOptions;
export type SetupGrokResult = SetupGlobalMcpResult;

export function setupGrokMcp(opts: SetupGrokOptions): SetupGrokResult {
  return setupGlobalMcp(GROK_GLOBAL_MCP_ADAPTER, opts, defaultGrokRunner);
}
