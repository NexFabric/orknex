import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  CliRuleSchema,
  OrknexError,
  RealTmuxClient,
  buildLaunchCommand,
  createContext,
  generateRequestId,
  initOrknexHome,
  loadCliRule,
  loadConfig,
  parseAgyMcpList,
  sendMessage,
  setAgyMcpRegistered,
  startAgent,
  tmuxSpawnEnv,
  type CallerContext,
  type CliRule,
  type Notifier,
  type OrknexConfig,
  type OrknexContext,
  type TmuxClient,
} from '../src/core/index.js';
import { ruleWiresOrknexMcp } from '../src/core/messages.js';

const OPERATOR: CallerContext = { kind: 'operator', id: 'operator', label: 'operator', depth: -1 };
const MCP_PATH = path.resolve(import.meta.dirname, '..', 'dist', 'mcp.js');
const GEMINI_IDLE = [
  '  Gemini / Agy ready',
  '────────────────────────────────────────────────────────────────────────────────',
  '> ',
  '────────────────────────────────────────────────────────────────────────────────',
  '  ? for shortcuts',
].join('\n');
const IDENTITY_KEYS = ['ORKNEX_SESSION_TOKEN', 'ORKNEX_AGENT_ID', 'ORKNEX_MCP_ENV_FILE'];

interface Launch {
  command: string;
  args: string[];
  env?: Record<string, string>;
}

class CapturingTmux implements TmuxClient {
  public readonly sessions = new Map<string, string>();
  public readonly launches: Launch[] = [];
  public readonly nudges: string[] = [];
  newSession(opts: { session: string; command: string; args: string[]; env?: Record<string, string> }): void {
    this.launches.push({ command: opts.command, args: [...opts.args], ...(opts.env ? { env: { ...opts.env } } : {}) });
    this.sessions.set(opts.session, GEMINI_IDLE);
  }
  hasSession(session: string): boolean {
    return this.sessions.has(session);
  }
  capturePane(session: string): string {
    return this.sessions.get(session) ?? '';
  }
  sendWakeNudge(opts: { session: string }): void {
    this.nudges.push(opts.session);
  }
  sendApprovalChoice(_session: string, _choice: 'approve' | 'deny'): void {
    throw new Error('sendApprovalChoice must not be called in this test');
  }

  killSession(session: string): void {
    this.sessions.delete(session);
  }
  attachSession(): number {
    return 0;
  }
}

class SilentNotifier implements Notifier {
  notify(): void {}
}

function geminiRule(env: Record<string, string>): CliRule {
  return { ...loadCliRule('gemini'), env };
}

function code(fn: () => unknown): string {
  try {
    fn();
  } catch (err) {
    expect(err).toBeInstanceOf(OrknexError);
    return (err as OrknexError).code;
  }
  throw new Error('expected a throw');
}

const PARAMS = { name: 'g', agentId: 'ag_abc', parentLabel: 'operator', mcpConfigPath: '/h/run/ag_abc.mcp.json' };

describe('rule env (gemini identity via ORKNEX_MCP_ENV_FILE)', () => {
  it('bundled gemini rule renders the run-file path and home into env, nothing into argv', () => {
    const cmd = buildLaunchCommand(loadCliRule('gemini'), PARAMS, []);
    expect(cmd.command).toBe('agy');
    expect(cmd.args).toEqual(
      ['--settings', '{"agentMode":"","toolPermission":"strict","allowNonWorkspaceAccess":false}'],
    );
    expect(cmd.env).toEqual({ ORKNEX_HOME: '/h', ORKNEX_MCP_ENV_FILE: '/h/run/ag_abc.mcp.json' });
  });

  it('claude disables IDE auto-connect so edit diffs stay in the pane (supervised approvals)', () => {
    expect(buildLaunchCommand(loadCliRule('claude'), PARAMS, []).env).toEqual({
      CLAUDE_CODE_AUTO_CONNECT_IDE: 'false',
    });
  });

  it('schema rejects identity, TERM and malformed env keys', () => {
    const base = JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, '..', 'rules', 'gemini.json'), 'utf8')) as Record<string, unknown>;
    for (const key of ['ORKNEX_SESSION_TOKEN', 'ORKNEX_SESSION_TOKEN_X', 'ORKNEX_AGENT_ID', 'TERM', 'lower', '1BAD', 'A-B']) {
      expect(CliRuleSchema.safeParse({ ...base, env: { [key]: 'x' } }).success).toBe(false);
    }
    expect(CliRuleSchema.safeParse({ ...base, env: { GOOD_KEY: 'x' } }).success).toBe(true);
  });

  it('buildLaunchCommand re-validates keys and values of code-built rules', () => {
    expect(code(() => buildLaunchCommand(geminiRule({ ORKNEX_SESSION_TOKEN: 'x' }), PARAMS, []))).toBe('POLICY_DENIED');
    expect(code(() => buildLaunchCommand(geminiRule({ ORKNEX_AGENT_ID: '{{agentId}}' }), PARAMS, []))).toBe('POLICY_DENIED');
    expect(code(() => buildLaunchCommand(geminiRule({ X: 'a\nb' }), PARAMS, []))).toBe('POLICY_DENIED');
    expect(code(() => buildLaunchCommand(geminiRule({ X: '{{mcpAutoApproveArgs}}' }), PARAMS, []))).toBe('POLICY_DENIED');
    expect(code(() => buildLaunchCommand(geminiRule({ X: 'a{{mcpAutoApproveArgs}}' }), PARAMS, []))).toBe('VALIDATION_ERROR');
    expect(code(() => buildLaunchCommand(geminiRule({ X: 'yolo' }), PARAMS, []))).toBe('POLICY_DENIED');
    expect(code(() => buildLaunchCommand(geminiRule({ X: '--approval-mode=yolo' }), PARAMS, []))).toBe('POLICY_DENIED');
  });

  it('path placeholders in env are validated like args', () => {
    expect(
      code(() => buildLaunchCommand(loadCliRule('gemini'), { ...PARAMS, mcpConfigPath: '/h/run/x";rm.mcp.json' }, [])),
    ).toBe('POLICY_DENIED');
  });
});

describe('RealTmuxClient env handling (fake tmux on PATH)', () => {
  let tempRoot: string;
  let dump: string;
  let savedPath: string | undefined;
  const savedIdentity: Record<string, string | undefined> = {};

  beforeEach(() => {
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'orknex-agy-tmux-'));
    const bin = path.join(tempRoot, 'bin');
    fs.mkdirSync(bin);
    dump = path.join(tempRoot, 'dump.txt');
    // Never a real tmux: this script only records its argv and environment.
    fs.writeFileSync(
      path.join(bin, 'tmux'),
      `#!/bin/bash\n{ printf 'ARGV'; printf ' <%s>' "$@"; printf '\\n'; env; echo '---'; } >> "${dump}"\nexit 0\n`,
      { mode: 0o755 },
    );
    // The agent command must exist for newSession to accept it; a stand-in is enough, tmux is fake anyway.
    fs.writeFileSync(path.join(bin, 'agy'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    savedPath = process.env.PATH;
    process.env.PATH = `${bin}:/usr/bin:/bin`;
    for (const key of IDENTITY_KEYS) {
      savedIdentity[key] = process.env[key];
    }
    process.env.ORKNEX_SESSION_TOKEN = 'ork_parentsecret';
    process.env.ORKNEX_AGENT_ID = 'ag_parent';
    process.env.ORKNEX_MCP_ENV_FILE = '/x/run/ag_parent.mcp.json';
  });

  afterEach(() => {
    process.env.PATH = savedPath;
    for (const key of IDENTITY_KEYS) {
      const v = savedIdentity[key];
      if (v === undefined) delete process.env[key];
      else process.env[key] = v;
    }
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  it('strips agent identity from every tmux spawn and appends session env after TERM', () => {
    const client = new RealTmuxClient('orknex-test-agyenv');
    client.newSession({
      session: 's1',
      cwd: tempRoot,
      cols: 80,
      rows: 24,
      command: 'agy',
      args: [],
      env: { ORKNEX_HOME: '/h', ORKNEX_MCP_ENV_FILE: '/h/run/ag_abc.mcp.json' },
    });
    expect(client.hasSession('s1')).toBe(true);
    client.capturePane('s1');
    const out = fs.readFileSync(dump, 'utf8');
    expect(out).not.toContain('ork_parentsecret');
    expect(out).not.toContain('ORKNEX_AGENT_ID=');
    expect(out).not.toContain('ag_parent');
    expect(out).toContain(
      '<-L> <orknex-test-agyenv> <new-session> <-d> <-s> <s1> <-x> <80> <-y> <24>',
    );
    expect(out).toContain(
      '<--> <env> <TERM=xterm-256color> <ORKNEX_HOME=/h> <ORKNEX_MCP_ENV_FILE=/h/run/ag_abc.mcp.json> <agy>',
    );
    // Plus at most one version probe (`tmux -V`, cached per process), which gets only PATH/HOME/LANG.
    expect(out.match(/^ARGV(?! <-V>)/gm)?.length).toBe(6);
  });

  it('rejects invalid session env keys and values before spawning tmux', () => {
    const client = new RealTmuxClient('orknex-test-agyenv');
    const base = { session: 's', cwd: tempRoot, cols: 80, rows: 24, command: 'agy', args: [] };
    expect(code(() => client.newSession({ ...base, env: { 'bad-key': 'x' } }))).toBe('VALIDATION_ERROR');
    expect(code(() => client.newSession({ ...base, env: { TERM: 'dumb' } }))).toBe('VALIDATION_ERROR');
    expect(code(() => client.newSession({ ...base, env: { OK: 'a\nb' } }))).toBe('VALIDATION_ERROR');
    expect(code(() => client.newSession({ ...base, env: { OK: 'a\0b' } }))).toBe('VALIDATION_ERROR');
    expect(fs.existsSync(dump)).toBe(false);
  });

  it('tmuxSpawnEnv copies without mutating the source', () => {
    const src: NodeJS.ProcessEnv = { A: '1', ORKNEX_SESSION_TOKEN: 't', ORKNEX_AGENT_ID: 'a', ORKNEX_MCP_ENV_FILE: 'f' };
    expect(tmuxSpawnEnv(src)).toEqual({ A: '1' });
    expect(src.ORKNEX_SESSION_TOKEN).toBe('t');
  });
});

describe('gemini agents: start, wake gating and config flag', () => {
  let tempRoot: string;
  let home: string;
  let workDir: string;
  let tmux: CapturingTmux;
  let nowMs: number;
  let ctx: OrknexContext;

  const open = (): OrknexContext =>
    createContext({ home, tmux, notifier: new SilentNotifier(), now: () => new Date(nowMs) });

  beforeEach(() => {
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'orknex-agy-wiring-'));
    home = path.join(tempRoot, 'home');
    workDir = path.join(tempRoot, 'workspace');
    fs.mkdirSync(workDir, { recursive: true });
    initOrknexHome(home, workDir);
    tmux = new CapturingTmux();
    nowMs = Date.now();
    ctx = open();
  });

  afterEach(() => {
    ctx.close();
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  it('startAgent(gemini) creates the 0600 run file and passes only its path via env', () => {
    const agent = startAgent(ctx, OPERATOR, { cwd: workDir, name: 'gem', cli: 'gemini' }, generateRequestId());
    const runFile = path.join(path.resolve(home), 'run', `${agent.agentId}.mcp.json`);
    expect(fs.statSync(runFile).mode & 0o777).toBe(0o600);
    const token = (JSON.parse(fs.readFileSync(runFile, 'utf8')) as {
      mcpServers: { orknex: { env: { ORKNEX_SESSION_TOKEN: string } } };
    }).mcpServers.orknex.env.ORKNEX_SESSION_TOKEN;
    const launch = tmux.launches[0];
    if (!launch) throw new Error('no launch');
    expect(launch.command).toBe('agy');
    expect(launch.env).toEqual({ ORKNEX_HOME: path.resolve(home), ORKNEX_MCP_ENV_FILE: runFile });
    expect(JSON.stringify(launch)).not.toContain(token);
  });

  it('a config.json without integrations loads with both integration flags false', () => {
    const raw = JSON.parse(fs.readFileSync(path.join(home, 'config.json'), 'utf8')) as Record<string, unknown>;
    expect(raw.integrations).toBeUndefined();
    expect(loadConfig(home).integrations).toEqual({ agyMcpRegistered: false, grokMcpRegistered: false });
  });

  it('setAgyMcpRegistered writes atomically with 0600 and round-trips', () => {
    setAgyMcpRegistered(home, true);
    const configPath = path.join(home, 'config.json');
    expect(fs.statSync(configPath).mode & 0o777).toBe(0o600);
    expect(loadConfig(home).integrations?.agyMcpRegistered).toBe(true);
    expect(fs.readdirSync(home).filter((f) => f.includes('.tmp.'))).toEqual([]);
    setAgyMcpRegistered(home, false);
    expect(loadConfig(home).integrations?.agyMcpRegistered).toBe(false);
  });

  it('ruleWiresOrknexMcp: gemini needs the env placeholder AND the registration flag', () => {
    const cfg = (registered: boolean): OrknexConfig => ({ ...ctx.config, integrations: { agyMcpRegistered: registered, grokMcpRegistered: false } });
    const gemini = loadCliRule('gemini');
    expect(ruleWiresOrknexMcp(gemini, cfg(false)).wired).toBe(false);
    expect(ruleWiresOrknexMcp(gemini, cfg(false)).note).toMatch(/orknex setup-agy/);
    expect(ruleWiresOrknexMcp(gemini, cfg(true))).toEqual({ wired: true });
    expect(ruleWiresOrknexMcp({ ...gemini, env: {} }, cfg(true)).wired).toBe(false);
    expect(ruleWiresOrknexMcp(loadCliRule('claude'), cfg(false))).toEqual({ wired: true });
  });

  it('messages to gemini are only stored until setup-agy, then woken like other peers', () => {
    const agent = startAgent(ctx, OPERATOR, { cwd: workDir, name: 'gem', cli: 'gemini' }, generateRequestId());
    nowMs += 30_000;
    const before = sendMessage(ctx, OPERATOR, { to: agent.agentId, body: 'hi', idempotencyKey: 'k1' }, generateRequestId());
    expect(before.wakeStatus).toBe('not_attempted');
    expect(before.note).toMatch(/orknex setup-agy/);
    expect(tmux.nudges).toHaveLength(0);

    setAgyMcpRegistered(home, true);
    ctx.close();
    ctx = open();
    nowMs += 30_000;
    const after = sendMessage(ctx, OPERATOR, { to: agent.agentId, body: 'hi again', idempotencyKey: 'k2' }, generateRequestId());
    expect(after.wakeStatus).toBe('sent');
    expect(after.note).toBeUndefined();
    expect(tmux.nudges).toHaveLength(1);
  });
});

describe('static global orknex server (how agy runs it)', () => {
  let tempRoot: string;
  let home: string;
  let workDir: string;

  beforeEach(() => {
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'orknex-agy-mcp-'));
    home = path.join(tempRoot, 'home');
    workDir = path.join(tempRoot, 'workspace');
    fs.mkdirSync(workDir, { recursive: true });
    initOrknexHome(home, workDir);
  });

  afterEach(() => {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  async function callInboxRead(env: Record<string, string>): Promise<{ ok: boolean; code?: string }> {
    const transport = new StdioClientTransport({ command: process.execPath, args: [MCP_PATH], env, stderr: 'pipe', cwd: workDir });
    const client = new Client({ name: 'orknex-agy-test', version: '0.1.0' });
    await client.connect(transport);
    try {
      const res = await client.callTool({ name: 'inbox_read', arguments: {} });
      const content = (res as { content: Array<{ type: string; text: string }> }).content;
      const envelope = JSON.parse(content[0]?.text ?? '{}') as { ok: boolean; error?: { code: string } };
      // The server must still answer after a failed call.
      const again = await client.callTool({ name: 'agent_list', arguments: {} });
      expect((again as { content: unknown[] }).content.length).toBeGreaterThan(0);
      return { ok: envelope.ok, ...(envelope.error ? { code: envelope.error.code } : {}) };
    } finally {
      await client.close();
    }
  }

  it('a non-orknex agy session (no identity env) gets AUTH_REQUIRED, not a crash', async () => {
    const res = await callInboxRead({ PATH: process.env.PATH ?? '', HOME: os.homedir(), ORKNEX_HOME: path.resolve(home) });
    expect(res).toEqual({ ok: false, code: 'AUTH_REQUIRED' });
  });

  it('a managed agy agent authenticates through ORKNEX_MCP_ENV_FILE inherited from agy', async () => {
    const tmux = new CapturingTmux();
    const ctx = createContext({ home, tmux, notifier: new SilentNotifier(), mcpScriptPath: MCP_PATH });
    let launchEnv: Record<string, string>;
    try {
      startAgent(ctx, OPERATOR, { cwd: workDir, name: 'gem', cli: 'gemini' }, generateRequestId());
      launchEnv = tmux.launches[0]?.env ?? {};
    } finally {
      ctx.close();
    }
    const res = await callInboxRead({ PATH: process.env.PATH ?? '', HOME: os.homedir(), ...launchEnv });
    expect(res).toEqual({ ok: true });
  });

  it('a bad ORKNEX_MCP_ENV_FILE fails closed on stderr with empty stdout', () => {
    const res = spawnSync(process.execPath, [MCP_PATH], {
      env: { PATH: process.env.PATH ?? '', HOME: os.homedir(), ORKNEX_HOME: home, ORKNEX_MCP_ENV_FILE: '/tmp/nope.json' },
      input: '',
      encoding: 'utf8',
      timeout: 10_000,
    });
    expect(res.status).toBe(1);
    expect(res.stdout).toBe('');
    expect(res.stderr).toContain('AUTH_INVALID');
  });
});

describe('parseAgyMcpList', () => {
  it('parses status glyphs, ANSI colors and multi-line details; skips headers and field labels', () => {
    const out = [
      'Configured MCP servers:',
      '',
      '\u001b[32m✓\u001b[0m chrome-devtools: npx chrome-devtools-mcp@latest (stdio) - Connected',
      '✗ context: /usr/bin/ctx serve (stdio) - Disconnected',
      '- orknex:',
      '    command: /usr/local/bin/node',
      '    args: /opt/orknex/dist/mcp.js',
    ].join('\n');
    const entries = parseAgyMcpList(out);
    expect(entries.map((e) => e.name)).toEqual(['chrome-devtools', 'context', 'orknex']);
    expect(entries[2]?.detail).toContain('/usr/local/bin/node');
    expect(entries[2]?.detail).toContain('/opt/orknex/dist/mcp.js');
    expect(parseAgyMcpList('No MCP servers configured.')).toEqual([]);
  });
});

describe('parseAgyMcpList against the real agy 1.5.x table output', () => {
  const real = [
    'NAME              TYPE   STATUS   COMMAND/URL',
    'example-mcp       stdio  enabled  /usr/local/bin/node /opt/mcp/example-server.js --no-usage-statistics',
    'second-mcp        stdio  enabled  /usr/local/bin/example-mcp --example-flag',
    'orknex            stdio  enabled  /usr/local/bin/node /repo/dist/mcp.js',
    '',
  ].join('\n');

  it('reads names and the full command (with spaces) from the column table', async () => {
    const { parseAgyMcpList } = await import('../src/core/agy-mcp.js');
    const entries = parseAgyMcpList(real);
    expect(entries.map((e) => e.name)).toEqual(['example-mcp', 'second-mcp', 'orknex']);
    expect(entries[2]?.detail).toBe('/usr/local/bin/node /repo/dist/mcp.js');
    expect(entries[0]?.detail).toContain('--no-usage-statistics');
  });

  it('returns no entries for an empty table', async () => {
    const { parseAgyMcpList } = await import('../src/core/agy-mcp.js');
    expect(parseAgyMcpList('NAME  TYPE  STATUS  COMMAND/URL\n')).toEqual([]);
  });
});
