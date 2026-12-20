import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { removeTestTmuxSocket } from './tmux-socket.js';
import {
  generateAgentId,
  generateMessageId,
  generateSessionToken,
  hashToken,
  initOrknexHome,
  listAuditLogs,
  openDatabase,
} from '../src/core/index.js';

interface JsonEnvelopeSuccess<T> {
  ok: true;
  requestId: string;
  data: T;
}

interface JsonEnvelopeError {
  ok: false;
  requestId: string;
  error: {
    code: string;
    message: string;
  };
}

type JsonEnvelope<T = Record<string, unknown>> = JsonEnvelopeSuccess<T> | JsonEnvelopeError;

const REPO_ROOT = path.resolve(import.meta.dirname, '..');
const CLI_PATH = path.join(REPO_ROOT, 'dist', 'cli.js');
const MCP_PATH = path.join(REPO_ROOT, 'dist', 'mcp.js');

const EXPECTED_TOOLS = [
  'agent_start',
  'agent_list',
  'agent_send',
  'inbox_read',
  'inbox_ack',
  'agent_screen',
  'agent_stop',
  'note_add',
].sort();

function extractToolText(result: Awaited<ReturnType<Client['callTool']>>): string {
  if (!('content' in result) || !Array.isArray(result.content)) {
    throw new Error('Unexpected MCP tool result shape without content array');
  }
  const first = result.content[0];
  if (!first || first.type !== 'text' || typeof first.text !== 'string') {
    throw new Error(`Expected text content block, got: ${JSON.stringify(result.content)}`);
  }
  return first.text;
}

describe('CLI and stdio MCP integration', () => {
  let tempRoot: string;
  let orknexHome: string;
  let workspaceDir: string;
  let tmuxSocket: string;
  let fakeBin: string;

  beforeAll(() => {
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'orknex-cli-mcp-test-'));
    orknexHome = path.join(tempRoot, 'orknex-home');
    workspaceDir = path.join(tempRoot, 'workspace');
    fs.mkdirSync(workspaceDir, { recursive: true });
    tmuxSocket = `orknex-test-cli-mcp-${process.pid}`;
    // Stand-in agent CLIs that just stay open: the test checks orknex, not the real claude/codex (which a
    // CI machine does not have, and which the operator's own machine should not start here).
    fakeBin = path.join(tempRoot, 'bin');
    fs.mkdirSync(fakeBin);
    for (const cli of ['claude', 'codex', 'gemini', 'agy']) {
      fs.writeFileSync(path.join(fakeBin, cli), '#!/bin/sh\nexec sleep 3600\n', { mode: 0o755 });
    }
  });

  afterAll(() => {
    try {
      execFileSync('tmux', ['-L', tmuxSocket, 'kill-server'], { stdio: 'ignore' });
    } catch {
      // Ignore if test tmux server was never started or already exited.
    }
    removeTestTmuxSocket(tmuxSocket);
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  function runCli(args: string[]): { status: number; stdout: string; stderr: string } {
    const res = spawnSync(process.execPath, [CLI_PATH, ...args], {
      env: {
        ...process.env,
        PATH: `${fakeBin}${path.delimiter}${process.env.PATH ?? ''}`,
        ORKNEX_HOME: orknexHome,
      },
      encoding: 'utf8',
    });
    if (res.error) {
      throw res.error;
    }
    return {
      status: res.status ?? 1,
      stdout: res.stdout,
      stderr: res.stderr,
    };
  }

  async function withMcpClient(
    envOverrides: Record<string, string | undefined>,
    fn: (client: Client) => Promise<void>,
  ): Promise<void> {
    const env: Record<string, string> = {};
    for (const [key, val] of Object.entries(process.env)) {
      if (val !== undefined) {
        env[key] = val;
      }
    }
    env.ORKNEX_HOME = orknexHome;
    env.PATH = `${fakeBin}${path.delimiter}${env.PATH ?? ""}`;
    for (const [key, val] of Object.entries(envOverrides)) {
      if (val === undefined) {
        delete env[key];
      } else {
        env[key] = val;
      }
    }

    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [MCP_PATH],
      env,
      stderr: 'pipe',
    });
    const client = new Client({ name: 'orknex-test-client', version: '0.1.0' });

    await client.connect(transport);
    try {
      await fn(client);
    } finally {
      await client.close();
    }
  }

  it('prints help and exits 0 on --help', () => {
    const res = runCli(['--help']);
    expect(res.status).toBe(0);
    expect(res.stdout).toMatch(/Usage:|Kullanım:/);
    expect(res.stdout).toMatch(/orknex <command>|orknex <komut>/);
  });

  it('runs init, list, and audit with pure JSON Envelopes on stdout', () => {
    const initRes = runCli(['init', '--cwd', workspaceDir, '--json']);
    expect(initRes.status).toBe(0);
    const initParsed = JSON.parse(initRes.stdout) as JsonEnvelope<{
      home: string;
      configPath: string;
      dbPath: string;
      created: boolean;
    }>;
    expect(initParsed.ok).toBe(true);
    if (!initParsed.ok) {
      throw new Error('Expected ok=true');
    }
    expect(initParsed.requestId).toMatch(/^req_/);
    expect(initParsed.data.home).toBe(path.resolve(orknexHome));
    expect(initParsed.data.created).toBe(true);

    // Point test config at an isolated tmux socket so personal/default tmux is never touched.
    const configPath = path.join(orknexHome, 'config.json');
    const config = JSON.parse(fs.readFileSync(configPath, 'utf8')) as Record<string, unknown>;
    config.tmuxSocket = tmuxSocket;
    fs.writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`, 'utf8');

    const listRes = runCli(['list', '--json']);
    expect(listRes.status).toBe(0);
    const listParsed = JSON.parse(listRes.stdout) as JsonEnvelope<{ agents: unknown[] }>;
    expect(listParsed.ok).toBe(true);
    if (!listParsed.ok) {
      throw new Error('Expected ok=true');
    }
    expect(listParsed.requestId).toMatch(/^req_/);
    expect(listParsed.data.agents).toEqual([]);

    const statusRes = runCli(['status', '--json']);
    expect(statusRes.status).toBe(0);
    const statusParsed = JSON.parse(statusRes.stdout) as JsonEnvelope<{ agents: unknown[] }>;
    expect(statusParsed.ok).toBe(true);
    if (!statusParsed.ok) {
      throw new Error('Expected ok=true');
    }
    expect(statusParsed.data.agents).toEqual([]);

    const auditRes = runCli(['audit', '--json']);
    expect(auditRes.status).toBe(0);
    const auditParsed = JSON.parse(auditRes.stdout) as JsonEnvelope<{
      entries: Array<{ action: string }>;
    }>;
    expect(auditParsed.ok).toBe(true);
    if (!auditParsed.ok) {
      throw new Error('Expected ok=true');
    }
    expect(auditParsed.data.entries.some((entry) => entry.action === 'agent_list')).toBe(true);
  });

  it('outputs structured error Envelope and non-zero exit code on CLI errors', () => {
    const errRes = runCli(['screen', 'nonexistent', '--json']);
    expect(errRes.status).not.toBe(0);
    const parsed = JSON.parse(errRes.stdout) as JsonEnvelope;
    expect(parsed.ok).toBe(false);
    if (parsed.ok) {
      throw new Error('Expected ok=false');
    }
    expect(parsed.requestId).toMatch(/^req_/);
    expect(parsed.error.code).toBe('AGENT_NOT_FOUND');
  });

  it('exposes every tool over stdio MCP and enforces auth', async () => {
    initOrknexHome(orknexHome, workspaceDir);
    const configPath = path.join(orknexHome, 'config.json');
    const config = JSON.parse(fs.readFileSync(configPath, 'utf8')) as Record<string, unknown>;
    config.tmuxSocket = tmuxSocket;
    fs.writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`, 'utf8');

    // 1. Missing ORKNEX_SESSION_TOKEN -> AUTH_REQUIRED
    await withMcpClient(
      {
        ORKNEX_AGENT_ID: undefined,
        ORKNEX_SESSION_TOKEN: undefined,
      },
      async (client) => {
        const listed = await client.listTools();
        const names = listed.tools.map((t) => t.name).sort();
        expect(names).toEqual(EXPECTED_TOOLS);

        const res = await client.callTool({ name: 'agent_list', arguments: {} });
        expect(res.isError).toBe(true);
        const envelope = JSON.parse(extractToolText(res)) as JsonEnvelope;
        expect(envelope.ok).toBe(false);
        if (envelope.ok) {
          throw new Error('Expected error envelope');
        }
        expect(envelope.error.code).toBe('AUTH_REQUIRED');
      },
    );

    // 2. Invalid ORKNEX_SESSION_TOKEN -> AUTH_INVALID + audit_log entry
    await withMcpClient(
      {
        ORKNEX_AGENT_ID: 'ag_deadbeef1234',
        ORKNEX_SESSION_TOKEN: 'ork_invalid_token_value_1234567890',
      },
      async (client) => {
        const res = await client.callTool({ name: 'agent_list', arguments: {} });
        expect(res.isError).toBe(true);
        const envelope = JSON.parse(extractToolText(res)) as JsonEnvelope;
        expect(envelope.ok).toBe(false);
        if (envelope.ok) {
          throw new Error('Expected error envelope');
        }
        expect(envelope.error.code).toBe('AUTH_INVALID');
      },
    );

    const dbCheck = openDatabase(orknexHome);
    try {
      const audits = listAuditLogs(dbCheck, 20);
      const invalidAudit = audits.find(
        (row) =>
          row.action === 'auth_failed' &&
          row.outcome === 'denied' &&
          row.error_code === 'AUTH_INVALID' &&
          row.caller_id === 'ag_deadbeef1234',
      );
      expect(invalidAudit).toBeDefined();
    } finally {
      dbCheck.close();
    }

    // 3. Valid active agent token -> agent_list & inbox_read succeed with zero stdout corruption
    const agentId = generateAgentId();
    const token = generateSessionToken();
    const tokenHash = hashToken(token);
    const tmuxSession = `orknex-${agentId}`;
    const nowIso = new Date().toISOString();
    const messageId = generateMessageId();

    execFileSync(
      'tmux',
      ['-L', tmuxSocket, 'new-session', '-d', '-s', tmuxSession, 'sleep', '30'],
      { stdio: 'ignore' },
    );

    const db = openDatabase(orknexHome);
    try {
      db.prepare(
        `INSERT INTO agents (
           id, name, parent_id, depth, cli, cwd, tmux_session, token_hash, status,
           idempotency_key, mcp_config_path, max_runtime_sec, last_state_at,
           last_woken_at, last_notified_at, created_at, stopped_at
         ) VALUES (?, ?, NULL, 0, 'claude', ?, ?, ?, 'idle', NULL, NULL, 3600, ?, NULL, NULL, ?, NULL)`,
      ).run(agentId, 'mcp-tester', fs.realpathSync(workspaceDir), tmuxSession, tokenHash, nowIso, nowIso);

      db.prepare(
        `INSERT INTO messages (
           id, from_agent_id, from_key, from_label, to_agent_id, body, redacted,
           status, idempotency_key, wake_status, created_at, acked_at
         ) VALUES (?, NULL, 'operator', 'operator', ?, 'hello via mcp', 0, 'pending', 'idem-mcp-1', 'sent', ?, NULL)`,
      ).run(messageId, agentId, nowIso);
    } finally {
      db.close();
    }

    await withMcpClient(
      {
        ORKNEX_AGENT_ID: agentId,
        ORKNEX_SESSION_TOKEN: token,
      },
      async (client) => {
        const listRes = await client.callTool({ name: 'agent_list', arguments: {} });
        expect(listRes.isError).not.toBe(true);
        const listEnvelope = JSON.parse(extractToolText(listRes)) as JsonEnvelope<{
          agents: Array<{ id: string; name: string; unreadCount: number }>;
        }>;
        expect(listEnvelope.ok).toBe(true);
        if (!listEnvelope.ok) {
          throw new Error('Expected ok=true');
        }
        expect(listEnvelope.data.agents).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ id: agentId, unreadCount: 1 }),
          ]),
        );

        const inboxRes = await client.callTool({ name: 'inbox_read', arguments: {} });
        expect(inboxRes.isError).not.toBe(true);
        const inboxEnvelope = JSON.parse(extractToolText(inboxRes)) as JsonEnvelope<{
          agentId: string;
          messages: Array<{ messageId: string; body: string }>;
        }>;
        expect(inboxEnvelope.ok).toBe(true);
        if (!inboxEnvelope.ok) {
          throw new Error('Expected ok=true');
        }
        expect(inboxEnvelope.data.agentId).toBe(agentId);
        expect(inboxEnvelope.data.messages).toHaveLength(1);
        expect(inboxEnvelope.data.messages[0]?.messageId).toBe(messageId);
        expect(inboxEnvelope.data.messages[0]?.body).toBe('hello via mcp');
      },
    );
  });

  it('supports go quick-launch with automatic directory allowlist and orkagentN auto-naming', () => {
    const extraProjectDir = fs.mkdtempSync(path.join(tempRoot, 'auto-proj-'));

    const goClaude = runCli([
      'go',
      'claude',
      '--cwd',
      extraProjectDir,
      '--no-attach',
      '--json',
    ]);
    expect(goClaude.status).toBe(0);
    const parsedClaude = JSON.parse(goClaude.stdout) as JsonEnvelope<{
      name: string;
      cli: string;
      cwd: string;
    }>;
    expect(parsedClaude.ok).toBe(true);
    if (!parsedClaude.ok) {
      throw new Error('Expected ok=true for go claude');
    }
    expect(parsedClaude.data.name).toBe('orkagent1');
    expect(parsedClaude.data.cli).toBe('claude');
    expect(parsedClaude.data.cwd).toBe(fs.realpathSync(extraProjectDir));

    const goCodex = runCli([
      'go',
      'codex',
      '--cwd',
      extraProjectDir,
      '--no-attach',
      '--json',
    ]);
    expect(goCodex.status).toBe(0);
    const parsedCodex = JSON.parse(goCodex.stdout) as JsonEnvelope<{
      name: string;
      cli: string;
    }>;
    expect(parsedCodex.ok).toBe(true);
    if (!parsedCodex.ok) {
      throw new Error('Expected ok=true for go codex');
    }
    expect(parsedCodex.data.name).toBe('orkagent2');
    expect(parsedCodex.data.cli).toBe('codex');

    expect(runCli(['stop', 'orkagent1', '--json']).status).toBe(0);
    expect(runCli(['stop', 'orkagent2', '--json']).status).toBe(0);
  });

  it('prunes dead tmux sessions so go restarts at orkagent1 and supports stop --all', () => {
    const projDir = fs.mkdtempSync(path.join(tempRoot, 'prune-proj-'));

    const start1 = runCli(['go', 'claude', '--cwd', projDir, '--no-attach', '--json']);
    expect(start1.status).toBe(0);
    const parsed1 = JSON.parse(start1.stdout) as JsonEnvelope<{ agentId: string; name: string }>;
    if (!parsed1.ok) {
      throw new Error('Expected ok=true for first go');
    }
    expect(parsed1.data.name).toBe('orkagent1');

    const start2 = runCli(['go', 'codex', '--cwd', projDir, '--no-attach', '--json']);
    expect(start2.status).toBe(0);
    const parsed2 = JSON.parse(start2.stdout) as JsonEnvelope<{ agentId: string; name: string }>;
    if (!parsed2.ok) {
      throw new Error('Expected ok=true for second go');
    }
    expect(parsed2.data.name).toBe('orkagent2');

    // Simulate orkagent1 exiting in tmux without running `ork stop`.
    execFileSync(
      'tmux',
      ['-L', tmuxSocket, 'kill-session', '-t', `=orknex-${parsed1.data.agentId}`],
      { stdio: 'ignore' },
    );

    const restart1 = runCli(['go', 'claude', '--cwd', projDir, '--no-attach', '--json']);
    expect(restart1.status).toBe(0);
    const parsedRestart1 = JSON.parse(restart1.stdout) as JsonEnvelope<{ name: string }>;
    if (!parsedRestart1.ok) {
      throw new Error('Expected ok=true for restarted go');
    }
    expect(parsedRestart1.data.name).toBe('orkagent1');

    // Reject combining positional target with --all.
    const invalidStop = runCli(['stop', 'orkagent1', '--all', '--json']);
    expect(invalidStop.status).toBe(1);
    const invalidParsed = JSON.parse(invalidStop.stdout) as JsonEnvelope;
    expect(invalidParsed.ok).toBe(false);
    if (!invalidParsed.ok) {
      expect(invalidParsed.error.code).toBe('VALIDATION_ERROR');
    }

    const stopAllRes = runCli(['stop', '--all', '--json']);
    expect(stopAllRes.status).toBe(0);
    const stopAllParsed = JSON.parse(stopAllRes.stdout) as JsonEnvelope<{
      totalStopped: number;
      stopped: Array<{ name: string }>;
    }>;
    if (!stopAllParsed.ok) {
      throw new Error('Expected ok=true for stop --all');
    }
    expect(stopAllParsed.data.totalStopped).toBeGreaterThanOrEqual(2);
    expect(stopAllParsed.data.stopped.map((s) => s.name)).toEqual(
      expect.arrayContaining(['orkagent1', 'orkagent2']),
    );

    const listAfterStopAll = runCli(['list', '--json']);
    expect(listAfterStopAll.status).toBe(0);
    const listParsed = JSON.parse(listAfterStopAll.stdout) as JsonEnvelope<{ agents: unknown[] }>;
    if (!listParsed.ok) {
      throw new Error('Expected ok=true for list');
    }
    expect(listParsed.data.agents).toEqual([]);

    const fresh1 = runCli(['go', 'claude', '--cwd', projDir, '--no-attach', '--json']);
    expect(fresh1.status).toBe(0);
    const parsedFresh1 = JSON.parse(fresh1.stdout) as JsonEnvelope<{ name: string }>;
    if (!parsedFresh1.ok) {
      throw new Error('Expected ok=true for fresh go');
    }
    expect(parsedFresh1.data.name).toBe('orkagent1');

    expect(runCli(['stop', '--all', '--json']).status).toBe(0);
  });
  it('screen --passive never marks a vanished agent dead (read-only inspection path)', () => {
    const agentId = generateAgentId();
    const nowIso = new Date().toISOString();
    const db = openDatabase(orknexHome);
    try {
      db.prepare(
        `INSERT INTO agents (id, name, depth, cli, cwd, tmux_session, token_hash, status, max_runtime_sec, last_state_at, created_at)
         VALUES (?, 'passive-probe', 0, 'claude', ?, 'orknex-no-such-session-passive', ?, 'idle', 3600, ?, ?)`,
      ).run(agentId, fs.realpathSync(workspaceDir), hashToken(generateSessionToken()), nowIso, nowIso);
    } finally {
      db.close();
    }

    const passive = runCli(['screen', '--passive', '--json', '--', 'passive-probe']);
    expect(passive.status).not.toBe(0);
    const parsed = JSON.parse(passive.stdout) as JsonEnvelope;
    expect(parsed.ok).toBe(false);
    if (parsed.ok) {
      throw new Error('Expected ok=false');
    }
    expect(parsed.error.code).toBe('AGENT_NOT_ACTIVE');

    const check = openDatabase(orknexHome);
    try {
      const row = check.prepare('SELECT status FROM agents WHERE id = ?').get(agentId) as { status: string };
      expect(row.status).toBe('idle');
    } finally {
      check.close();
    }

    // The ordinary operator screen still performs the lifecycle transition.
    runCli(['screen', '--json', '--', 'passive-probe']);
    const after = openDatabase(orknexHome);
    try {
      const row = after.prepare('SELECT status FROM agents WHERE id = ?').get(agentId) as { status: string };
      expect(row.status).toBe('dead');
    } finally {
      after.close();
    }
  });
});
