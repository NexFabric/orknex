import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type Database from 'better-sqlite3';
import { OrknexError } from './errors.js';
import type { AgentStatus, CallerContext } from './types.js';

export function generateAgentId(): string {
  return `ag_${crypto.randomBytes(6).toString('hex')}`;
}

export function generateRequestId(): string {
  return `req_${crypto.randomBytes(8).toString('hex')}`;
}

export function generateMessageId(): string {
  return `msg_${crypto.randomBytes(8).toString('hex')}`;
}

export function generateSessionToken(): string {
  return `ork_${crypto.randomBytes(32).toString('base64url')}`;
}

export function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token, 'utf8').digest('hex');
}

export function verifyTokenHash(token: string, expectedHash: string): boolean {
  if (!/^[0-9a-f]{64}$/i.test(expectedHash)) {
    return false;
  }

  const actualBuf = Buffer.from(hashToken(token), 'hex');
  const expectedBuf = Buffer.from(expectedHash, 'hex');
  if (actualBuf.length !== expectedBuf.length) {
    return false;
  }

  return crypto.timingSafeEqual(actualBuf, expectedBuf);
}

interface AgentAuthRow {
  id: string;
  name: string;
  depth: number;
  token_hash: string;
  status: AgentStatus;
}

export function authenticateAgent(
  db: Database.Database,
  agentId: string | undefined,
  token: string | undefined,
): CallerContext {
  if (!agentId || agentId.trim().length === 0 || !token || token.trim().length === 0) {
    throw new OrknexError('AUTH_REQUIRED', 'Missing ORKNEX_AGENT_ID or ORKNEX_SESSION_TOKEN');
  }

  const row = db
    .prepare(
      `SELECT id, name, depth, token_hash, status
       FROM agents
       WHERE id = ? AND status NOT IN ('stopped', 'dead')`,
    )
    .get(agentId) as AgentAuthRow | undefined;

  if (!row || !verifyTokenHash(token, row.token_hash)) {
    throw new OrknexError('AUTH_INVALID', 'Invalid or inactive agent credentials');
  }

  return {
    kind: 'agent',
    id: row.id,
    label: row.name,
    depth: row.depth,
  };
}

/**
 * Absolute path of the compiled MCP entry (dist/mcp.js). Shared by the claude per-agent MCP config
 * and the codex `-c mcp_servers.orknex.args` launch override so both point at the same server.
 */
export function resolveDefaultMcpScriptPath(): string {
  const currentFile = fileURLToPath(import.meta.url);
  const currentDir = path.dirname(currentFile);
  // Under Vitest/tsx we run from src/core/*.ts; compiled output runs from dist/core/*.js.
  if (path.extname(currentFile) === '.ts' || path.basename(path.dirname(currentDir)) === 'src') {
    return path.resolve(currentDir, '..', '..', 'dist', 'mcp.js');
  }
  return path.resolve(currentDir, '..', 'mcp.js');
}

export interface WriteAgentMcpConfigInput {
  home: string;
  agentId: string;
  sessionToken: string;
  nodePath: string;
  mcpScriptPath: string;
}

export function writeAgentMcpConfig(input: WriteAgentMcpConfigInput): string {
  const runDir = path.join(path.resolve(input.home), 'run');
  fs.mkdirSync(runDir, { recursive: true, mode: 0o700 });
  fs.chmodSync(runDir, 0o700);

  const mcpConfigPath = path.join(runDir, `${input.agentId}.mcp.json`);
  const payload = {
    mcpServers: {
      orknex: {
        command: input.nodePath,
        args: [input.mcpScriptPath],
        env: {
          ORKNEX_HOME: path.resolve(input.home),
          ORKNEX_AGENT_ID: input.agentId,
          ORKNEX_SESSION_TOKEN: input.sessionToken,
        },
      },
    },
  };

  fs.writeFileSync(mcpConfigPath, `${JSON.stringify(payload, null, 2)}\n`, {
    encoding: 'utf8',
    mode: 0o600,
  });
  fs.chmodSync(mcpConfigPath, 0o600);

  return mcpConfigPath;
}

export function removeAgentMcpConfig(mcpConfigPath: string | null): void {
  if (!mcpConfigPath) {
    return;
  }

  try {
    fs.unlinkSync(mcpConfigPath);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code !== 'ENOENT') {
      throw err;
    }
  }
}
