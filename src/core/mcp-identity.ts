import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { z } from 'zod';
import { resolveOrknexHome } from './config.js';
import { OrknexError } from './errors.js';

/**
 * Identity loader for MCP hosts that cannot be handed a secret env (codex): the host passes only the
 * path of the agent's 0600 run file (`--identity-file <path>` or ORKNEX_MCP_ENV_FILE), never the token,
 * so the token stays out of every argv and process environment listing.
 * The flag is not called `--env-file`: Node 20 parses its own `--env-file` option even after the script
 * path and aborts (exit 9) or loads the file as dotenv.
 */

const RUN_FILE_NAME_RE = /^ag_[a-z0-9]{1,64}\.mcp\.json$/;
const AGENT_ID_RE = /^ag_[a-z0-9]{1,64}$/;

const RunFileSchema = z.object({
  mcpServers: z.object({
    orknex: z.object({
      env: z.object({
        ORKNEX_HOME: z.string().min(1),
        ORKNEX_AGENT_ID: z.string().regex(AGENT_ID_RE),
        ORKNEX_SESSION_TOKEN: z.string().min(1),
      }),
    }),
  }),
});

export interface McpIdentity {
  home: string;
  agentId: string;
  sessionToken: string;
}

export interface LoadMcpIdentityOptions {
  /** Defaults to process.getuid(). */
  uid?: number;
  /** Home whose run/ directory must contain the file; defaults to ORKNEX_HOME or ~/.orknex. */
  home?: string;
}

function deny(message: string): never {
  throw new OrknexError('AUTH_INVALID', message);
}

/** Returns the env-file path from `--identity-file <path>` / `--identity-file=<path>` or ORKNEX_MCP_ENV_FILE. */
export function resolveMcpEnvFileArg(
  argv: readonly string[],
  env: NodeJS.ProcessEnv,
): string | undefined {
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i] ?? '';
    if (arg === '--identity-file') {
      const value = argv[i + 1];
      if (value === undefined || value.length === 0) {
        deny('--identity-file requires a path');
      }
      return value;
    }
    if (arg.startsWith('--identity-file=')) {
      const value = arg.slice('--identity-file='.length);
      if (value.length === 0) {
        deny('--identity-file requires a path');
      }
      return value;
    }
  }
  const fromEnv = env.ORKNEX_MCP_ENV_FILE;
  return fromEnv !== undefined && fromEnv.length > 0 ? fromEnv : undefined;
}

export function loadMcpIdentityFile(filePath: string, opts?: LoadMcpIdentityOptions): McpIdentity {
  if (!path.isAbsolute(filePath)) {
    deny('MCP env file path must be absolute');
  }
  if (!RUN_FILE_NAME_RE.test(path.basename(filePath))) {
    deny('MCP env file must be named ag_<id>.mcp.json');
  }

  let lst: fs.Stats;
  try {
    lst = fs.lstatSync(filePath);
  } catch {
    deny('MCP env file is not readable');
  }
  if (lst.isSymbolicLink() || !lst.isFile()) {
    deny('MCP env file must be a regular file (no symlinks)');
  }
  const uid = opts?.uid ?? (typeof process.getuid === 'function' ? process.getuid() : -1);
  if (lst.uid !== uid) {
    deny('MCP env file must be owned by the current user');
  }
  if ((lst.mode & 0o077) !== 0) {
    deny('MCP env file must not be accessible by group or others (expected 0600)');
  }

  const expectedHome = path.resolve(opts?.home ?? resolveOrknexHome());
  let runDirReal: string;
  let fileReal: string;
  try {
    runDirReal = fs.realpathSync(path.join(expectedHome, 'run'));
    fileReal = fs.realpathSync(filePath);
  } catch {
    deny('MCP env file or run directory cannot be resolved');
  }
  if (path.dirname(fileReal) !== runDirReal || !RUN_FILE_NAME_RE.test(path.basename(fileReal))) {
    deny('MCP env file must live directly in the orknex run directory');
  }

  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(fileReal, 'utf8'));
  } catch {
    deny('MCP env file is not valid JSON');
  }
  const parsed = RunFileSchema.safeParse(raw);
  if (!parsed.success) {
    deny('MCP env file is missing ORKNEX_HOME, ORKNEX_AGENT_ID or ORKNEX_SESSION_TOKEN');
  }
  const env = parsed.data.mcpServers.orknex.env;

  let fileHomeReal: string;
  try {
    fileHomeReal = fs.realpathSync(path.resolve(env.ORKNEX_HOME));
  } catch {
    deny('ORKNEX_HOME in the MCP env file cannot be resolved');
  }
  if (fileHomeReal !== path.dirname(runDirReal)) {
    deny('ORKNEX_HOME in the MCP env file does not match the run directory');
  }
  if (path.basename(fileReal) !== `${env.ORKNEX_AGENT_ID}.mcp.json`) {
    deny('ORKNEX_AGENT_ID in the MCP env file does not match its file name');
  }

  return {
    home: path.resolve(env.ORKNEX_HOME),
    agentId: env.ORKNEX_AGENT_ID,
    sessionToken: env.ORKNEX_SESSION_TOKEN,
  };
}

/**
 * Applies the identity-file identity to process.env when one is requested. Returns false when no env file
 * was requested, so the existing env-based identity (claude) is used unchanged.
 */
export function applyMcpIdentityFromArgs(
  argv: readonly string[],
  env: NodeJS.ProcessEnv,
  opts?: LoadMcpIdentityOptions,
): boolean {
  const filePath = resolveMcpEnvFileArg(argv, env);
  if (filePath === undefined) {
    return false;
  }
  const envHome = env.ORKNEX_HOME?.trim();
  const identity = loadMcpIdentityFile(filePath, {
    ...opts,
    home: opts?.home ?? resolveOrknexHome(envHome !== undefined && envHome.length > 0 ? envHome : undefined),
  });
  env.ORKNEX_HOME = identity.home;
  env.ORKNEX_AGENT_ID = identity.agentId;
  env.ORKNEX_SESSION_TOKEN = identity.sessionToken;
  return true;
}
