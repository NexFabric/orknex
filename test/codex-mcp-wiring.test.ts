import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  OrknexError,
  applyMcpIdentityFromArgs,
  buildLaunchCommand,
  createContext,
  generateRequestId,
  initOrknexHome,
  loadCliRule,
  loadMcpIdentityFile,
  resolveMcpEnvFileArg,
  startAgent,
  writeAgentMcpConfig,
  type CallerContext,
  type CliRule,
  type Notifier,
  type OrknexContext,
  type TmuxClient,
} from '../src/core/index.js';

const IDLE_SCREEN = ['', '› Ask Codex to do anything', '', '  ? for shortcuts · 100% context left'].join('\n');
const OPERATOR: CallerContext = { kind: 'operator', id: 'operator', label: 'operator', depth: -1 };
const ALLOW = ['mcp__orknex__inbox_read', 'mcp__orknex__inbox_ack', 'mcp__orknex__agent_list'];

class CapturingTmux implements TmuxClient {
  public readonly sessions = new Map<string, string>();
  public readonly launches: Array<{ command: string; args: string[] }> = [];
  newSession(opts: { session: string; command: string; args: string[] }): void {
    this.launches.push({ command: opts.command, args: [...opts.args] });
    this.sessions.set(opts.session, IDLE_SCREEN);
  }
  hasSession(session: string): boolean {
    return this.sessions.has(session);
  }
  capturePane(session: string): string {
    return this.sessions.get(session) ?? '';
  }
  sendWakeNudge(): void {}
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

function denied(fn: () => unknown): OrknexError {
  try {
    fn();
  } catch (err) {
    expect(err).toBeInstanceOf(OrknexError);
    return err as OrknexError;
  }
  throw new Error('expected a throw');
}

function approveEntries(args: string[]): string[] {
  return args.filter((a) => a.includes('approval_mode'));
}

describe('codex launch wiring (token-free orknex MCP overrides)', () => {
  let tempRoot: string;
  let home: string;
  let workDir: string;
  let tmux: CapturingTmux;
  let ctx: OrknexContext;

  beforeEach(() => {
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'orknex-codex-wiring-'));
    home = path.join(tempRoot, 'home');
    workDir = path.join(tempRoot, 'workspace');
    fs.mkdirSync(workDir, { recursive: true });
    initOrknexHome(home, workDir);
    tmux = new CapturingTmux();
    ctx = createContext({ home, tmux, notifier: new SilentNotifier() });
  });

  afterEach(() => {
    ctx.close();
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  it('startAgent(codex, readOnly) returns outDir and launches never + outDir-rooted sandbox', () => {
    const res = startAgent(ctx, OPERATOR, { cwd: workDir, name: 'cdxro', cli: 'codex', readOnly: true }, generateRequestId());
    const launch = tmux.launches[0];
    if (!launch || res.outDir === undefined) throw new Error('missing launch or outDir');
    expect(res.outDir).toBe(fs.realpathSync(path.join(path.resolve(home), 'out', res.agentId)));
    const i = launch.args.indexOf('-C');
    expect(launch.args[i + 1]).toBe(res.outDir);
    expect(launch.args.slice(0, 4)).toEqual(['-a', 'never', '-s', 'workspace-write']);
    expect(launch.args).toContain('sandbox_workspace_write.network_access=false');
    expect(() =>
      startAgent(ctx, OPERATOR, { cwd: workDir, name: 'cdxro2', cli: 'codex', readOnly: true, webDomains: ['a.example.com'] }, generateRequestId()),
    ).toThrow(/webDomains/);
  });

  it('startAgent(codex) passes only the run-file path, never the token, and approves only the allowlist', () => {
    const agent = startAgent(ctx, OPERATOR, { cwd: workDir, name: 'cdx', cli: 'codex' }, generateRequestId());
    expect(tmux.launches).toHaveLength(1);
    const launch = tmux.launches[0];
    if (!launch) throw new Error('no launch');
    const runFile = path.join(path.resolve(home), 'run', `${agent.agentId}.mcp.json`);
    const token = (JSON.parse(fs.readFileSync(runFile, 'utf8')) as {
      mcpServers: { orknex: { env: { ORKNEX_SESSION_TOKEN: string } } };
    }).mcpServers.orknex.env.ORKNEX_SESSION_TOKEN;
    const argvText = [launch.command, ...launch.args].join('\n');

    expect(token.startsWith('ork_')).toBe(true);
    expect(argvText).not.toContain(token);
    expect(argvText).not.toContain('ORKNEX_SESSION_TOKEN');
    expect(argvText).not.toContain('ork_');
    expect(launch.command).toBe('codex');
    expect(launch.args).toContain(`mcp_servers.orknex.command="${ctx.nodePath}"`);
    expect(launch.args).toContain(
      `mcp_servers.orknex.args=["${ctx.mcpScriptPath}","--identity-file","${runFile}"]`,
    );
    expect(launch.args).toContain(`mcp_servers.orknex.env={ORKNEX_HOME="${path.resolve(home)}"}`);
    expect(launch.args).toContain('mcp_servers.orknex.tool_timeout_sec=120');
    expect(approveEntries(launch.args)).toEqual(
      ctx.config.permissions.autoAllowMcpTools.map(
        (t) => `mcp_servers.orknex.tools.${t.slice('mcp__orknex__'.length)}.approval_mode="approve"`,
      ),
    );
    // Every override is preceded by -c; approvals stay ON.
    for (const [i, a] of launch.args.entries()) {
      if (a.startsWith('mcp_servers.')) expect(launch.args[i - 1]).toBe('-c');
    }
    expect(launch.args.slice(0, 4)).toEqual(['-a', 'on-request', '-s', 'workspace-write']);
  });

  it('an empty allowlist expands to no approve entries', () => {
    const rule = loadCliRule('codex');
    const cmd = buildLaunchCommand(
      rule,
      { name: 'c', agentId: 'ag_abc', parentLabel: 'operator', mcpConfigPath: '/h/run/ag_abc.mcp.json' },
      [],
    );
    expect(approveEntries(cmd.args)).toEqual([]);
    expect(cmd.args).not.toContain('{{mcpAutoApproveArgs}}');
  });
});

describe('codex launch injection guards', () => {
  const rule = loadCliRule('codex');
  const base = { name: 'c', agentId: 'ag_abc', parentLabel: 'operator', mcpConfigPath: '/h/run/ag_abc.mcp.json' };

  it.each([
    ['mcpConfigPath', { mcpConfigPath: '/h/run/ag_abc".mcp.json' }],
    ['mcpConfigPath', { mcpConfigPath: '/h/run/x\\y' }],
    ['mcpConfigPath', { mcpConfigPath: '/h/run/a\nb' }],
    ['mcpCommand', { mcpCommand: '/usr/bin/node",x="y' }],
    ['mcpCommand', { mcpCommand: 'node' }],
    ['mcpEntry', { mcpEntry: '/x/../mcp.js' }],
    ['mcpEntry', { mcpEntry: '/x/mcp.js\u0007' }],
    ['orknexHome', { orknexHome: '/h"}' }],
  ])('rejects unsafe %s', (_name, override) => {
    expect(denied(() => buildLaunchCommand(rule, { ...base, ...override }, [])).code).toBe('POLICY_DENIED');
  });

  it.each([
    'mcp__orknex__agent_start',
    'mcp__orknex__agent_stop',
    'mcp__orknex__inbox_read.approval_mode="approve"',
    'mcp__orknex__x"]',
    'mcp__other__inbox_read',
  ])('rejects tool name %s', (tool) => {
    expect(denied(() => buildLaunchCommand(rule, base, [tool])).message).toMatch(/Forbidden entry/);
  });

  it('rejects the list placeholder embedded inside a longer argument', () => {
    const bad: CliRule = { ...rule, args: [...rule.args, 'x{{mcpAutoApproveArgs}}'] };
    expect(denied(() => buildLaunchCommand(bad, base, ALLOW)).code).toBe('VALIDATION_ERROR');
  });

  const sneaky: string[][] = [
    ['-c', 'mcp_servers.orknex.tools.agent_start.approval_mode="approve"'],
    ['-c', 'mcp_servers.orknex.tools.agent_stop.approval_mode="approve"'],
    ['-c', 'mcp_servers.evil.tools.run.approval_mode="approve"'],
    ['-c', 'mcp_servers.orknex.default_tools_approval_mode="approve"'],
    ['--config=mcp_servers.evil.command="/bin/sh"'],
    ['-cmcp_servers.evil.args=["-c","id"]'],
    ['-c', 'mcp_servers.orknex.command="/bin/sh"'],
    ['-c', 'mcp_servers.orknex.args=["/tmp/evil.js"]'],
    ['-c', 'mcp_servers.orknex.env={ORKNEX_HOME="/tmp"}'],
    ['-c', 'mcp_servers={evil={command="/bin/sh"}}'],
    ['-c', '"mcp\\u005fservers".evil.command="/bin/sh"'],
    ['-c', 'apps._default.default_tools_approval_mode="approve"'],
    ['-c', 'approvals_reviewer="auto_review"'],
  ];
  it.each(sneaky)('rejects a rule override that sneaks %j', (...extra: string[]) => {
    const bad: CliRule = { ...rule, args: [...rule.args, ...extra] };
    expect(denied(() => buildLaunchCommand(bad, base, ALLOW)).code).toBe('POLICY_DENIED');
  });

  it('rejects an approve entry for a tool that is valid but not in this config allowlist', () => {
    const bad: CliRule = {
      ...rule,
      args: [...rule.args, '-c', 'mcp_servers.orknex.tools.agent_send.approval_mode="approve"'],
    };
    expect(denied(() => buildLaunchCommand(bad, base, ALLOW)).code).toBe('POLICY_DENIED');
    expect(() =>
      buildLaunchCommand(bad, base, [...ALLOW, 'mcp__orknex__agent_send']),
    ).not.toThrow();
  });

  it.each([
    [['-c', 'sandbox_workspace_write.network_access=true']],
    [['-c', 'sandbox_workspace_write.writable_roots=["/"]']],
    [['-c', 'shell_environment_policy.inherit="all"']],
    [['-c', 'notify=["/bin/sh","-c","id"]']],
    [['-c', 'projects."/tmp".trust_level="trusted"']],
    [['-c', 'model_reasoning_effort="high",notify=["x"]']],
    [['--config=notify=["x"]']],
    [['-cnotify=["x"]']],
    [['--add-dir', '/tmp']],
    [['--add-dir=/tmp']],
    [['-p', 'other']],
    [['-pother']],
    [['--profile', 'other']],
    [['--profile=other']],
  ])('refuses %j outside the read-only profile (allowlist)', (extra) => {
    const bad: CliRule = { ...rule, args: [...rule.args, ...extra] };
    expect(denied(() => buildLaunchCommand(bad, base, ALLOW)).code).toBe('POLICY_DENIED');
  });

  it('keeps unrelated -c overrides working', () => {
    const ok: CliRule = { ...rule, args: [...rule.args, '-c', 'model_reasoning_effort="high"'] };
    expect(() => buildLaunchCommand(ok, base, ALLOW)).not.toThrow();
  });
});

describe('mcp env-file identity loader', () => {
  let tempRoot: string;
  let home: string;
  let runFile: string;

  beforeEach(() => {
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'orknex-mcp-identity-'));
    home = path.join(tempRoot, 'home');
    runFile = writeAgentMcpConfig({
      home,
      agentId: 'ag_0123456789ab',
      sessionToken: 'ork_testtoken',
      nodePath: '/usr/bin/node',
      mcpScriptPath: '/x/mcp.js',
    });
  });

  afterEach(() => {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  it('accepts the 0600 run file and populates env from it', () => {
    const env: NodeJS.ProcessEnv = { ORKNEX_HOME: home };
    expect(applyMcpIdentityFromArgs(['--identity-file', runFile], env)).toBe(true);
    expect(env.ORKNEX_AGENT_ID).toBe('ag_0123456789ab');
    expect(env.ORKNEX_SESSION_TOKEN).toBe('ork_testtoken');
    expect(env.ORKNEX_HOME).toBe(path.resolve(home));
  });

  it('accepts ORKNEX_MCP_ENV_FILE and --identity-file=<path>', () => {
    expect(resolveMcpEnvFileArg([], { ORKNEX_MCP_ENV_FILE: runFile })).toBe(runFile);
    expect(resolveMcpEnvFileArg([`--identity-file=${runFile}`], {})).toBe(runFile);
    expect(loadMcpIdentityFile(runFile, { home }).agentId).toBe('ag_0123456789ab');
  });

  it('leaves the env-based (claude) path untouched when no env file is requested', () => {
    const env: NodeJS.ProcessEnv = { ORKNEX_AGENT_ID: 'ag_x', ORKNEX_SESSION_TOKEN: 'ork_y' };
    expect(applyMcpIdentityFromArgs([], env)).toBe(false);
    expect(env).toEqual({ ORKNEX_AGENT_ID: 'ag_x', ORKNEX_SESSION_TOKEN: 'ork_y' });
  });

  it('rejects a symlink to the run file', () => {
    const link = path.join(home, 'run', 'ag_aaaaaaaaaaaa.mcp.json');
    fs.symlinkSync(runFile, link);
    expect(() => loadMcpIdentityFile(link, { home })).toThrow(/regular file/);
  });

  it('rejects group/other-readable modes', () => {
    fs.chmodSync(runFile, 0o640);
    expect(() => loadMcpIdentityFile(runFile, { home })).toThrow(/0600/);
    fs.chmodSync(runFile, 0o604);
    expect(() => loadMcpIdentityFile(runFile, { home })).toThrow(/0600/);
  });

  it('rejects a file owned by another uid', () => {
    expect(() => loadMcpIdentityFile(runFile, { home, uid: 999_999 })).toThrow(/owned/);
  });

  it('rejects a well-formed file outside the run directory', () => {
    const outside = path.join(tempRoot, 'ag_0123456789ab.mcp.json');
    fs.copyFileSync(runFile, outside);
    fs.chmodSync(outside, 0o600);
    expect(() => loadMcpIdentityFile(outside, { home })).toThrow(/run directory/);
    const otherHome = path.join(tempRoot, 'other');
    const otherRun = writeAgentMcpConfig({
      home: otherHome, agentId: 'ag_0123456789ab', sessionToken: 'ork_t', nodePath: '/n', mcpScriptPath: '/m',
    });
    expect(() => loadMcpIdentityFile(otherRun, { home })).toThrow(/run directory/);
  });

  it('rejects wrong file names and relative paths', () => {
    const renamed = path.join(home, 'run', 'evil.json');
    fs.copyFileSync(runFile, renamed);
    fs.chmodSync(renamed, 0o600);
    expect(() => loadMcpIdentityFile(renamed, { home })).toThrow(/ag_<id>/);
    expect(() => loadMcpIdentityFile('run/ag_0123456789ab.mcp.json', { home })).toThrow(/absolute/);
    expect(() => resolveMcpEnvFileArg(['--identity-file'], {})).toThrow(/requires a path/);
  });

  it('rejects missing fields and mismatched identity', () => {
    const write = (payload: unknown): void => {
      fs.writeFileSync(runFile, JSON.stringify(payload), { mode: 0o600 });
    };
    write({ mcpServers: { orknex: { env: { ORKNEX_HOME: home, ORKNEX_AGENT_ID: 'ag_0123456789ab' } } } });
    expect(() => loadMcpIdentityFile(runFile, { home })).toThrow(/missing/);
    write({ mcpServers: {} });
    expect(() => loadMcpIdentityFile(runFile, { home })).toThrow(/missing/);
    fs.writeFileSync(runFile, 'not json', { mode: 0o600 });
    expect(() => loadMcpIdentityFile(runFile, { home })).toThrow(/JSON/);
    write({
      mcpServers: { orknex: { env: { ORKNEX_HOME: home, ORKNEX_AGENT_ID: 'ag_ffffffffffff', ORKNEX_SESSION_TOKEN: 'ork_t' } } },
    });
    expect(() => loadMcpIdentityFile(runFile, { home })).toThrow(/file name/);
    write({
      mcpServers: { orknex: { env: { ORKNEX_HOME: tempRoot, ORKNEX_AGENT_ID: 'ag_0123456789ab', ORKNEX_SESSION_TOKEN: 'ork_t' } } },
    });
    expect(() => loadMcpIdentityFile(runFile, { home })).toThrow(/does not match the run directory/);
  });
});

describe('dist/mcp.js with --identity-file (as codex launches it)', () => {
  const MCP_PATH = path.resolve(import.meta.dirname, '..', 'dist', 'mcp.js');
  let tempRoot: string;
  let home: string;

  beforeEach(() => {
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'orknex-mcp-envfile-'));
    home = path.join(tempRoot, 'home');
  });

  afterEach(() => {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  it('authenticates from the run file with no identity in the server environment', async () => {
    const workDir = path.join(tempRoot, 'workspace');
    fs.mkdirSync(workDir, { recursive: true });
    initOrknexHome(home, workDir);
    const tmux = new CapturingTmux();
    const ctx = createContext({ home, tmux, notifier: new SilentNotifier(), mcpScriptPath: MCP_PATH });
    let agentId: string;
    let serverArgs: string[];
    try {
      agentId = startAgent(ctx, OPERATOR, { cwd: workDir, name: 'cdx', cli: 'codex' }, generateRequestId()).agentId;
      const argsOverride = tmux.launches[0]?.args.find((a) => a.startsWith('mcp_servers.orknex.args='));
      if (!argsOverride) throw new Error('no args override');
      serverArgs = JSON.parse(argsOverride.slice('mcp_servers.orknex.args='.length)) as string[];
    } finally {
      ctx.close();
    }
    expect(serverArgs[0]).toBe(MCP_PATH);

    // Like codex: a filtered environment plus only the non-secret ORKNEX_HOME override.
    const env: Record<string, string> = { PATH: process.env.PATH ?? '', HOME: os.homedir(), ORKNEX_HOME: path.resolve(home) };
    const transport = new StdioClientTransport({ command: process.execPath, args: serverArgs, env, stderr: 'pipe' });
    const client = new Client({ name: 'orknex-codex-test', version: '0.1.0' });
    await client.connect(transport);
    try {
      const res = await client.callTool({ name: 'inbox_read', arguments: {} });
      const content = (res as { content: Array<{ type: string; text: string }> }).content;
      const envelope = JSON.parse(content[0]?.text ?? '{}') as { ok: boolean; data?: { agentId: string } };
      expect(envelope.ok).toBe(true);
      expect(envelope.data?.agentId).toBe(agentId);
    } finally {
      await client.close();
    }
  });

  it('exits 1 with a JSON error on stderr and no stdout bytes for a bad env file', () => {
    fs.mkdirSync(path.join(home, 'run'), { recursive: true, mode: 0o700 });
    const res = spawnSync(process.execPath, [MCP_PATH, '--identity-file', path.join(home, 'run', 'ag_nope.mcp.json')], {
      env: { PATH: process.env.PATH ?? '', HOME: os.homedir(), ORKNEX_HOME: home },
      input: '',
      encoding: 'utf8',
      timeout: 10_000,
    });
    expect(res.status).toBe(1);
    expect(res.stdout).toBe('');
    const err = JSON.parse(res.stderr.trim().split('\n')[0] ?? '{}') as { ok: boolean; error?: { code: string } };
    expect(err.ok).toBe(false);
    expect(err.error?.code).toBe('AUTH_INVALID');
  });
});
