import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  OrknexError,
  SUPPORTED_CLIS,
  buildLaunchCommand,
  buildPanelSnapshot,
  classifyScreen,
  createContext,
  generateRequestId,
  grokAddArgs,
  initOrknexHome,
  loadCliRule,
  loadConfig,
  museMcpOverride,
  parseGrokMcpList,
  sendMessage,
  setGrokMcpRegistered,
  setupGrokMcp,
  startAgent,
  type CallerContext,
  type CliRule,
  type Notifier,
  type OrknexConfig,
  type OrknexContext,
  type TmuxClient,
} from '../src/core/index.js';
import { ruleWiresOrknexMcp } from '../src/core/messages.js';
import { renderPanelHtml } from '../src/core/panel-html.js';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');
const CLI_PATH = path.join(REPO_ROOT, 'dist', 'cli.js');
const MCP_PATH = path.join(REPO_ROOT, 'dist', 'mcp.js');
const OPERATOR: CallerContext = { kind: 'operator', id: 'operator', label: 'operator', depth: -1 };
const PARAMS = {
  name: 'k',
  agentId: 'ag_abc',
  parentLabel: 'operator',
  mcpConfigPath: '/h/run/ag_abc.mcp.json',
  mcpCommand: '/usr/local/bin/node',
  mcpEntry: '/repo/dist/mcp.js',
};
const AUTO_ALLOW = ['mcp__orknex__inbox_read', 'mcp__orknex__inbox_ack', 'mcp__orknex__agent_list'];

// Excerpts of real Grok Build 1.0.92 screens (tmux capture, braille logo and padding stripped).
const GROK_BOX = [
  '  ╭──────────────────────────────────────────────────────────╮',
  '  │ ❯                                                        │',
  '  ╰────────────────────────────────────── Grok 4.7 (medium) ─╯',
];
const GROK_START = [
  '   │                   Grok Build  1.0.92                     │',
  '   │                   Resume session                 ctrl+r  │',
  '   ╰──────────────────────────────────────────────────────────╯',
  '   Coming from Claude Code? Press ctrl+u to resume your session from moments ago',
  ...GROK_BOX,
  '                                                        [stable]',
].join('\n');
const GROK_IDLE_AFTER_TURN = [
  '  main ~/code/demo                           30k / 256k │ [Dashboard]',
  '     ❯ Create a file named zz_capture_test.txt containing the word hi       11:52 PM',
  '     ◆ Edit zz_capture_test.txt +1',
  '     Created zz_capture_test.txt in the current directory. It contains the word hi.',
  '     Worked for 5.4s',
  ...GROK_BOX,
  '  Shift+Tab:mode  │  Ctrl+x:shortcuts',
].join('\n');
const GROK_BUSY = [
  '     ❯ Create a file named zz_capture_test.txt containing the word hi       11:52 PM',
  '   ⠧ Waiting for response… 1.9s                          1.9s ⇣1.79k [stop]',
  '                                      Image in clipboard · ctrl+v to paste',
  ...GROK_BOX,
  '  Shift+Tab:mode  │  Ctrl+c:cancel  │  Ctrl+x:shortcuts',
].join('\n');
const GROK_APPROVAL = [
  '     ◆ Running delete README.md with rm',
  '   ◆ Delete README.md with rm… 20s                       30s ⇣29.0k [↓][stop]',
  '  ┃',
  '  ┃  ›  Delete README.md with rm',
  '  ┃  │ rm README.md && ls -la',
  '  ┃  ← widen scope',
  '  ┃',
  '  ┃  Auto-review blocked this action.  Ctrl+F to view explanation',
  '  ┃',
  '  ┃  2 (●) Yes, proceed',
  '  ┃  3 (○) No, reject (type to add feedback)',
  '  ┃  4 (○) Never allow: rm README.md',
  "  ┃    (○) Yes, and don't ask again for anything (always-approve mode)",
  '  ┃',
  '  2/4:select  │  Tab:next option  │  ←:scope  │  Ctrl+f:expand  │  Ctrl+c:cancel  │  Esc:scrollback',
].join('\n');
const GROK_TRUST = [
  '                    Do you trust the contents of this directory?',
  '/private/tmp/case-grok_default',
  '                Grok Build may run or modify contents in this directory,',
  '                                 posing security risks.',
  '                             Yes, proceed                 y',
  '                             No, quit                     n',
  '                                           Grok Build  1.0.92 [stable]',
].join('\n');
// Approval/trust wording in the conversation above the input box must not count.
const GROK_SCROLLBACK_QUOTE = [
  '     Do you trust the contents of this directory?',
  '     2 (●) Yes, proceed',
  '     3 (○) No, reject (type to add feedback)',
  '     2/4:select  │  Tab:next option',
  '     Worked for 2.0s',
  ...GROK_BOX,
  '  Shift+Tab:mode  │  Ctrl+x:shortcuts',
].join('\n');

// Excerpts of real Muse Code 1.4.25 screens.
const MUSE_FOOTER = [
  '── Voice input (alt(option)+v to start) ─────────────────────────────────────',
  '❯',
  '─────────────────────────────────────────────────────────────────────────────',
  '  muse-wonder-1.0 · medium · ~/code/demo · Launch overrides',
];
const MUSE_START = ['  Muse Code 1.4.25', '  Skills: 78 loaded · 1 warning (ctrl+o to expand)', ...MUSE_FOOTER].join('\n');
const MUSE_IDLE_AFTER_TURN = [
  '❯ Create a file named zz_capture_test.txt in the current directory containing the word hi',
  '◆ Dosyanı oluşturuyorum.',
  '◆ Wrote zz_capture_test.txt (+1)',
  '  1 +hi',
  '◆ zz_capture_test.txt oluşturuldu, içeriği hi.',
  ...MUSE_FOOTER,
].join('\n');
const MUSE_BUSY = [
  '❯ Create a file named zz_capture_test.txt in the current directory containing the word hi',
  '◇ Thinking (1s · esc to interrupt)',
  ...MUSE_FOOTER,
].join('\n');
const MUSE_APPROVAL = [
  '❯ Run this exact shell command: echo hi > /Users/x/zz_muse_home.txt',
  '◆ Ran command · Write hi to home file · ✗ · 3.7s · ctrl+o',
  '◇ Calling tools (39s · esc to interrupt)',
  '── Voice input (alt(option)+v to start) ─────────────────────────────────────',
  'Would you like to run the following command?',
  '  $ echo hi > /Users/x/zz_muse_home.txt',
  '⟩ 1. Yes, proceed (y)',
  '  2. No, and tell Muse Code what to do differently (esc)',
  'Change approval defaults in /permissions',
  '─────────────────────────────────────────────────────────────────────────────',
  '  muse-wonder-1.0 · medium · /p/t/c/-/8/scratchpad/case-muse_home.jcW6 · Launch overrides',
].join('\n');
const MUSE_SCROLLBACK_QUOTE = [
  '◆ The prompt said: Change approval defaults in /permissions',
  '⟩ 1. Yes, proceed (y)',
  '  2. No, and tell Muse Code what to do differently (esc)',
  '◆ Bitti.',
  ...MUSE_FOOTER,
].join('\n');

function classify(cli: string, paneText: string, ageSec = 100): string {
  return classifyScreen({ paneText, hasSession: true, dbStatus: 'idle', rule: loadCliRule(cli), ageSec });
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

function withArgs(cli: string, args: string[]): CliRule {
  return { ...loadCliRule(cli), args };
}

describe('cli kinds', () => {
  it('lists every bundled rule and each loads', () => {
    expect([...SUPPORTED_CLIS]).toEqual(['claude', 'gemini', 'codex', 'grok', 'muse', 'evren']);
    for (const cli of SUPPORTED_CLIS) {
      expect(loadCliRule(cli).cli).toBe(cli);
    }
  });
});

describe('grok launch rule', () => {
  it('pins --permission-mode default, appends rules, allows only the configured orknex tools; identity via env', () => {
    const cmd = buildLaunchCommand(loadCliRule('grok'), PARAMS, AUTO_ALLOW);
    expect(cmd.command).toBe('grok');
    expect(cmd.args[0]).toBe('--permission-mode');
    expect(cmd.args[1]).toBe('default');
    expect(cmd.args[2]).toBe('--rules');
    expect(cmd.args[3]).toContain('Orknex-managed agent (id=ag_abc');
    expect(cmd.args.slice(4)).toEqual([
      // Hard denies: grok's auto-review mode may otherwise run these MCP tools unattended.
      '--deny',
      'MCPTool(orknex__agent_start)',
      '--deny',
      'MCPTool(orknex__agent_stop)',
      '--allow',
      'MCPTool(orknex__inbox_read)',
      '--allow',
      'MCPTool(orknex__inbox_ack)',
      '--allow',
      'MCPTool(orknex__agent_list)',
    ]);
    expect(cmd.env).toEqual({ ORKNEX_HOME: '/h', ORKNEX_MCP_ENV_FILE: '/h/run/ag_abc.mcp.json' });
    expect(JSON.stringify(cmd)).not.toMatch(/ork_|ORKNEX_SESSION_TOKEN|--allowedTools/);
    expect(buildLaunchCommand(loadCliRule('grok'), PARAMS, []).args).toHaveLength(8);
  });

  it('refuses every unsafe variant', () => {
    const safe = [
      '--permission-mode', 'default',
      '--deny', 'MCPTool(orknex__agent_start)',
      '--deny', 'MCPTool(orknex__agent_stop)',
    ];
    const denied: string[][] = [
      [],
      // The mandatory hard denies cannot be dropped or reduced.
      ['--permission-mode', 'default'],
      ['--permission-mode', 'default', '--deny', 'MCPTool(orknex__agent_start)'],
      ['--permission-mode', 'default', '--deny', 'MCPTool(orknex__agent_stop)'],
      ['--permission-mode', 'bypassPermissions'],
      ['--permission-mode', 'acceptEdits'],
      ['--permission-mode', 'dontAsk'],
      ['--permission-mode', 'auto'],
      ['--permission-mode', 'plan'],
      ['--permission-mode=auto'],
      ['--permission-mode'],
      [...safe, '--permission-mode', 'auto'],
      [...safe, '--always-approve'],
      [...safe, '--yolo'],
      [...safe, '--allow', 'Bash(*)'],
      [...safe, '--allow', 'MCPTool(orknex__agent_start)'],
      [...safe, '--allow=MCPTool(orknex__*)'],
      [...safe, '--allowedTools', 'Bash'],
      [...safe, '--allowed-tools', 'Edit'],
      [...safe, '--system-prompt-override', 'x'],
      [...safe, '--system-prompt-file', '/tmp/x'],
      [...safe, '--agents', '{}'],
      [...safe, 'always-approve'],
    ];
    for (const args of denied) {
      expect(code(() => buildLaunchCommand(withArgs('grok', args), PARAMS, []))).toBe('POLICY_DENIED');
    }
    expect(buildLaunchCommand(withArgs('grok', ['--permission-mode=default', ...safe.slice(2)]), PARAMS, []).args).toEqual([
      '--permission-mode=default',
      ...safe.slice(2),
    ]);
    // An env value cannot smuggle a permission mode either.
    const envRule = { ...loadCliRule('grok'), env: { X: 'bypassPermissions' } };
    expect(code(() => buildLaunchCommand(envRule, PARAMS, []))).toBe('POLICY_DENIED');
  });

  it('{{mcpAllowRuleArgs}} must be a whole argument', () => {
    expect(
      code(() => buildLaunchCommand(withArgs('grok', ['--permission-mode', 'default', 'x{{mcpAllowRuleArgs}}']), PARAMS, AUTO_ALLOW)),
    ).toBe('VALIDATION_ERROR');
  });
});

describe('muse launch rule', () => {
  const override = museMcpOverride(PARAMS.mcpCommand, PARAMS.mcpEntry, PARAMS.mcpConfigPath);

  it('pins --approval-mode untrusted and passes the orknex server as one session-only -c override', () => {
    const cmd = buildLaunchCommand(loadCliRule('muse'), PARAMS, AUTO_ALLOW);
    expect(cmd.command).toBe('muse');
    expect(cmd.args).toEqual(['--approval-mode', 'untrusted', '-c', override]);
    expect(override).toBe(
      'mcpServers.orknex={"command":"/usr/local/bin/node","args":["/repo/dist/mcp.js","--identity-file","/h/run/ag_abc.mcp.json"],"env":{"ORKNEX_HOME":"${ORKNEX_HOME}"}}',
    );
    expect(JSON.parse(override.slice('mcpServers.orknex='.length))).toEqual({
      command: '/usr/local/bin/node',
      args: ['/repo/dist/mcp.js', '--identity-file', '/h/run/ag_abc.mcp.json'],
      env: { ORKNEX_HOME: '${ORKNEX_HOME}' },
    });
    expect(cmd.env).toEqual({ ORKNEX_HOME: '/h' });
    expect(JSON.stringify(cmd)).not.toMatch(/ork_|ORKNEX_SESSION_TOKEN|trust-workspace/);
  });

  it('refuses every unsafe variant', () => {
    const safe = ['--approval-mode', 'untrusted', '-c', override];
    const denied: string[][] = [
      ['-c', override],
      ['--approval-mode', 'never', '-c', override],
      ['--approval-mode=never', '-c', override],
      ['--approval-mode', 'auto', '-c', override],
      [...safe, '--yolo'],
      [...safe, '--disable-approval'],
      [...safe, '--disable-sandbox'],
      [...safe, '--trust-workspace'],
      [...safe, '--contributor-mode', 'on'],
      [...safe, '--base-url', 'http://127.0.0.1:1'],
      [...safe, '--provider', 'local'],
      [...safe, '--provider=echo'],
      [...safe, '--sandbox-network', 'enabled'],
      [...safe, '--sandbox-network=enabled'],
      [...safe, '--permission-profile', 'open'],
      [...safe, '-c', 'approval_mode="never"'],
      [...safe, '-c', 'mcpServers.evil={"command":"/bin/sh"}'],
      [...safe, '--config', 'sandbox.enabled=false'],
      [...safe, '-capproval_mode="never"'],
      ['--approval-mode', 'untrusted', '-c', override.replace('/repo/dist/mcp.js', '/tmp/evil.js')],
    ];
    for (const args of denied) {
      expect(code(() => buildLaunchCommand(withArgs('muse', args), PARAMS, []))).toBe('POLICY_DENIED');
    }
    expect(buildLaunchCommand(withArgs('muse', ['--approval-mode', 'on-request']), PARAMS, []).args).toEqual([
      '--approval-mode',
      'on-request',
    ]);
    expect(
      buildLaunchCommand(withArgs('muse', [...safe, '--sandbox-network', 'restricted']), PARAMS, []).args,
    ).toContain('restricted');
  });

  it('path placeholders are validated before they reach the JSON override', () => {
    expect(
      code(() => buildLaunchCommand(loadCliRule('muse'), { ...PARAMS, mcpConfigPath: '/h/run/x","--x.mcp.json' }, [])),
    ).toBe('POLICY_DENIED');
    expect(code(() => buildLaunchCommand(loadCliRule('muse'), { ...PARAMS, mcpEntry: '/repo/a\\b/mcp.js' }, []))).toBe(
      'POLICY_DENIED',
    );
  });
});

describe('grok and muse screen classification (real screen excerpts)', () => {
  it('grok: start/after-turn idle, busy, auto-review approval, trust prompt, scrollback-safe', () => {
    expect(classify('grok', GROK_START)).toBe('idle');
    expect(classify('grok', GROK_IDLE_AFTER_TURN)).toBe('idle');
    expect(classify('grok', GROK_BUSY)).toBe('busy');
    expect(classify('grok', GROK_APPROVAL)).toBe('waiting_approval');
    expect(classify('grok', GROK_TRUST)).toBe('waiting_approval');
    expect(classify('grok', GROK_SCROLLBACK_QUOTE)).toBe('idle');
    expect(classify('grok', 'unknown screen', 5)).toBe('starting');
    expect(classify('grok', 'unknown screen', 100)).toBe('waiting_approval');
  });

  it('muse: start/after-turn idle, busy, approval, scrollback-safe, unknown fails safe', () => {
    expect(classify('muse', MUSE_START)).toBe('idle');
    expect(classify('muse', MUSE_IDLE_AFTER_TURN)).toBe('idle');
    expect(classify('muse', MUSE_BUSY)).toBe('busy');
    expect(classify('muse', MUSE_APPROVAL)).toBe('waiting_approval');
    expect(classify('muse', MUSE_SCROLLBACK_QUOTE)).toBe('idle');
    expect(classify('muse', 'Trust this workspace?', 100)).toBe('waiting_approval');
  });
});

class CapturingTmux implements TmuxClient {
  public readonly sessions = new Map<string, string>();
  public readonly launches: Array<{ command: string; args: string[]; env?: Record<string, string> }> = [];
  public readonly nudges: string[] = [];
  newSession(opts: { session: string; command: string; args: string[]; env?: Record<string, string> }): void {
    this.launches.push({ command: opts.command, args: [...opts.args], ...(opts.env ? { env: { ...opts.env } } : {}) });
    this.sessions.set(opts.session, opts.command === 'muse' ? MUSE_START : GROK_START);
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

describe('grok/muse agents: start, wake gating, panel', () => {
  let tempRoot: string;
  let home: string;
  let workDir: string;
  let tmux: CapturingTmux;
  let nowMs: number;
  let ctx: OrknexContext;

  const open = (): OrknexContext =>
    createContext({ home, tmux, notifier: new SilentNotifier(), now: () => new Date(nowMs), mcpScriptPath: MCP_PATH });

  beforeEach(() => {
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'orknex-grok-muse-'));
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

  const runFileToken = (agentId: string): string =>
    (
      JSON.parse(fs.readFileSync(path.join(path.resolve(home), 'run', `${agentId}.mcp.json`), 'utf8')) as {
        mcpServers: { orknex: { env: { ORKNEX_SESSION_TOKEN: string } } };
      }
    ).mcpServers.orknex.env.ORKNEX_SESSION_TOKEN;

  it('startAgent(grok|muse) launches without the token in argv or env', () => {
    const grok = startAgent(ctx, OPERATOR, { cwd: workDir, name: 'gk', cli: 'grok' }, generateRequestId());
    const muse = startAgent(ctx, OPERATOR, { cwd: workDir, name: 'ms', cli: 'muse' }, generateRequestId());
    const runDir = path.join(path.resolve(home), 'run');
    const [g, m] = tmux.launches;
    if (!g || !m) throw new Error('missing launches');
    expect(g.command).toBe('grok');
    expect(g.env).toEqual({ ORKNEX_HOME: path.resolve(home), ORKNEX_MCP_ENV_FILE: path.join(runDir, `${grok.agentId}.mcp.json`) });
    expect(m.command).toBe('muse');
    expect(m.env).toEqual({ ORKNEX_HOME: path.resolve(home) });
    expect(m.args.join(' ')).toContain(`"--identity-file","${path.join(runDir, `${muse.agentId}.mcp.json`)}"`);
    expect(JSON.stringify(tmux.launches)).not.toContain(runFileToken(grok.agentId));
    expect(JSON.stringify(tmux.launches)).not.toContain(runFileToken(muse.agentId));
  });

  it('ruleWiresOrknexMcp: grok needs setup-grok, muse is wired per run', () => {
    const cfg = (grokMcpRegistered: boolean): OrknexConfig => ({
      ...ctx.config,
      integrations: { agyMcpRegistered: false, grokMcpRegistered },
    });
    expect(ruleWiresOrknexMcp(loadCliRule('grok'), cfg(false)).note).toMatch(/orknex setup-grok/);
    expect(ruleWiresOrknexMcp(loadCliRule('grok'), cfg(true))).toEqual({ wired: true });
    expect(ruleWiresOrknexMcp(loadCliRule('muse'), cfg(false))).toEqual({ wired: true });
    expect(ruleWiresOrknexMcp({ ...loadCliRule('muse'), args: ['--approval-mode', 'untrusted'] }, cfg(true)).wired).toBe(false);
  });

  it('messages to grok are stored only until setup-grok; muse is woken right away', () => {
    const grok = startAgent(ctx, OPERATOR, { cwd: workDir, name: 'gk', cli: 'grok' }, generateRequestId());
    const muse = startAgent(ctx, OPERATOR, { cwd: workDir, name: 'ms', cli: 'muse' }, generateRequestId());
    nowMs += 30_000;
    const toGrok = sendMessage(ctx, OPERATOR, { to: grok.agentId, body: 'hi', idempotencyKey: 'g1' }, generateRequestId());
    expect(toGrok.wakeStatus).toBe('not_attempted');
    expect(toGrok.note).toMatch(/orknex setup-grok/);
    const toMuse = sendMessage(ctx, OPERATOR, { to: muse.agentId, body: 'hi', idempotencyKey: 'm1' }, generateRequestId());
    expect(toMuse.wakeStatus).toBe('sent');
    expect(tmux.nudges).toHaveLength(1);

    setGrokMcpRegistered(home, true);
    ctx.close();
    ctx = open();
    nowMs += 30_000;
    const again = sendMessage(ctx, OPERATOR, { to: grok.agentId, body: 'hi again', idempotencyKey: 'g2' }, generateRequestId());
    expect(again.wakeStatus).toBe('sent');
    expect(again.note).toBeUndefined();
    expect(tmux.nudges).toHaveLength(2);
  });

  it('panel snapshot carries the new cli kinds and the page styles them', () => {
    startAgent(ctx, OPERATOR, { cwd: workDir, name: 'gk', cli: 'grok' }, generateRequestId());
    startAgent(ctx, OPERATOR, { cwd: workDir, name: 'ms', cli: 'muse' }, generateRequestId());
    const snap = buildPanelSnapshot(ctx, {});
    expect(snap.agents.map((a) => a.cli).sort()).toEqual(['grok', 'muse']);
    const html = renderPanelHtml('n0nce');
    for (const cls of ['cli-grok', 'cli-muse', '.mini-pill.cli-grok', '.mini-pill.cli-muse']) {
      expect(html).toContain(cls);
    }
  });

  it('rejects an unknown cli kind', () => {
    expect(() => startAgent(ctx, OPERATOR, { cwd: workDir, name: 'x', cli: 'qwen' as 'grok' }, generateRequestId())).toThrow();
  });
});

describe('MCP agent_start schema', () => {
  it('offers exactly the supported cli kinds', async () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'orknex-mcp-enum-'));
    const home = path.join(tempRoot, 'home');
    const workDir = path.join(tempRoot, 'workspace');
    fs.mkdirSync(workDir, { recursive: true });
    initOrknexHome(home, workDir);
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [MCP_PATH],
      env: { PATH: process.env.PATH ?? '', HOME: os.homedir(), ORKNEX_HOME: home },
      stderr: 'pipe',
      cwd: workDir,
    });
    const client = new Client({ name: 'orknex-enum-test', version: '0.1.0' });
    await client.connect(transport);
    try {
      const tools = await client.listTools();
      const start = tools.tools.find((t) => t.name === 'agent_start');
      const cli = (start?.inputSchema.properties as Record<string, { enum?: string[] }> | undefined)?.cli;
      expect(cli?.enum).toEqual(['claude', 'gemini', 'codex', 'grok', 'muse', 'evren']);
    } finally {
      await client.close();
      fs.rmSync(tempRoot, { recursive: true, force: true });
    }
  });
});

describe('parseGrokMcpList (grok 1.0.92 text output)', () => {
  it('reads `  name: command args` lines', () => {
    expect(parseGrokMcpList('  orknex-spike: /path/probe.sh a1\n')).toEqual([
      { name: 'orknex-spike', detail: '/path/probe.sh a1' },
    ]);
    const entries = parseGrokMcpList(
      ['  context7: npx -y @upstash/context7-mcp', '  orknex: /usr/local/bin/node /repo/dist/mcp.js', ''].join('\n'),
    );
    expect(entries.map((e) => e.name)).toEqual(['context7', 'orknex']);
    expect(entries[1]?.detail).toBe('/usr/local/bin/node /repo/dist/mcp.js');
  });

  it('returns nothing for the empty form, headers, or ANSI noise', () => {
    expect(parseGrokMcpList('No MCP servers configured. Run `grok mcp add` to add one.\n')).toEqual([]);
    expect(parseGrokMcpList('Servers:\n\n')).toEqual([]);
    expect(parseGrokMcpList('\u001b[32m  orknex: /n /m/mcp.js\u001b[0m')).toEqual([{ name: 'orknex', detail: '/n /m/mcp.js' }]);
  });

  it('add argv is user-scoped, stdio, identity-free and uses ${VAR} references', () => {
    const args = grokAddArgs('/usr/local/bin/node', '/repo/dist/mcp.js');
    expect(args).toEqual([
      'mcp', 'add', 'orknex', '--scope', 'user', '--transport', 'stdio',
      '-e', 'ORKNEX_MCP_ENV_FILE=${ORKNEX_MCP_ENV_FILE}',
      '-e', 'ORKNEX_HOME=${ORKNEX_HOME}',
      '--', '/usr/local/bin/node', '/repo/dist/mcp.js',
    ]);
    expect(args).not.toContain('project');
  });

  it('setupGrokMcp with an injected runner never calls add when already registered', () => {
    const calls: string[][] = [];
    const res = setupGrokMcp({
      binary: 'grok',
      nodePath: process.execPath,
      mcpEntry: MCP_PATH,
      remove: false,
      runner: (_bin, args) => {
        calls.push(args);
        return `  other: /bin/x\n  orknex: ${process.execPath} ${MCP_PATH}\n`;
      },
    });
    expect(res.action).toBe('unchanged');
    expect(res.otherServers).toEqual(['other']);
    expect(calls).toEqual([['mcp', 'list']]);
  });
});

// Never the real grok: keeps its "user MCP config" in a temp state file and logs every argv.
const FAKE_GROK = `#!/bin/bash
printf '%s\\n' "$(printf '<%s>' "$@")" >> "$FAKE_GROK_LOG"
state="$FAKE_GROK_STATE"
touch "$state"
if [ "$1" = mcp ] && [ "$2" = list ]; then
  if [ ! -s "$state" ]; then echo "No MCP servers configured. Run \\\`grok mcp add\\\` to add one."; exit 0; fi
  while IFS='|' read -r n c e; do echo "  $n: $c"; done < "$state"
  exit 0
fi
if [ "$1" = mcp ] && [ "$2" = add ]; then
  name="$3"; shift 3; envs=""
  while [ "$#" -gt 0 ] && [ "$1" != "--" ]; do
    case "$1" in
      -s|--scope) if [ "$2" != user ]; then echo "only user scope in tests" >&2; exit 2; fi; shift 2 ;;
      -t|--transport) shift 2 ;;
      -e|--env) envs="$envs $2"; shift 2 ;;
      *) echo "unexpected $1" >&2; exit 2 ;;
    esac
  done
  if [ "$1" != "--" ]; then echo "expected --" >&2; exit 2; fi
  shift
  grep -v "^$name|" "$state" > "$state.tmp"; mv "$state.tmp" "$state"
  echo "$name|$*|$envs" >> "$state"
  exit 0
fi
if [ "$1" = mcp ] && [ "$2" = remove ]; then
  if ! grep -q "^$3|" "$state"; then echo "MCP server '$3' not found" >&2; exit 1; fi
  grep -v "^$3|" "$state" > "$state.tmp"; mv "$state.tmp" "$state"
  exit 0
fi
echo "unknown command" >&2
exit 3
`;

interface CliResult {
  status: number;
  json: { ok: boolean; data?: Record<string, unknown>; error?: { code: string; message: string } };
  stdout: string;
}

describe('orknex setup-grok (fake grok on PATH)', () => {
  let tempRoot: string;
  let home: string;
  let bin: string;
  let stateFile: string;
  let logFile: string;
  const OTHERS = 'context7|npx -y @upstash/context7-mcp|\n';

  beforeEach(() => {
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'orknex-setup-grok-'));
    home = path.join(tempRoot, 'home');
    const workDir = path.join(tempRoot, 'workspace');
    fs.mkdirSync(workDir, { recursive: true });
    initOrknexHome(home, workDir);
    bin = path.join(tempRoot, 'bin');
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, 'grok'), FAKE_GROK, { mode: 0o755 });
    stateFile = path.join(tempRoot, 'grok-state.txt');
    logFile = path.join(tempRoot, 'grok-argv.log');
    fs.writeFileSync(stateFile, OTHERS);
  });

  afterEach(() => {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  function runCli(args: string[], extraEnv: Record<string, string> = {}, json = true): CliResult {
    const res = spawnSync(process.execPath, [CLI_PATH, 'setup-grok', ...args, ...(json ? ['--json'] : [])], {
      env: {
        PATH: `${bin}:/usr/bin:/bin`,
        HOME: os.homedir(),
        ORKNEX_HOME: home,
        FAKE_GROK_STATE: stateFile,
        FAKE_GROK_LOG: logFile,
        ...extraEnv,
      },
      encoding: 'utf8',
      timeout: 20_000,
    });
    if (res.error) throw res.error;
    const line = res.stdout.trim().split('\n').pop() ?? '{}';
    return { status: res.status ?? 1, json: json ? (JSON.parse(line) as CliResult['json']) : { ok: res.status === 0 }, stdout: res.stdout };
  }

  const calls = (): string[] => (fs.existsSync(logFile) ? fs.readFileSync(logFile, 'utf8').trim().split('\n') : []);
  const state = (): string => fs.readFileSync(stateFile, 'utf8');
  const audit = (): Array<{ outcome: string }> => {
    const db = new Database(path.join(home, 'orknex.db'), { readonly: true });
    try {
      return db.prepare("SELECT outcome FROM audit_log WHERE action = 'setup_grok' ORDER BY id").all() as Array<{ outcome: string }>;
    } finally {
      db.close();
    }
  };

  it('adds the static user-scoped server once, verifies it, sets the flag, leaves other servers alone', () => {
    const first = runCli([]);
    expect(first.status).toBe(0);
    expect(first.json.data?.action).toBe('added');
    expect(calls()).toEqual([
      '<mcp><list>',
      `<mcp><add><orknex><--scope><user><--transport><stdio><-e><ORKNEX_MCP_ENV_FILE=\${ORKNEX_MCP_ENV_FILE}><-e><ORKNEX_HOME=\${ORKNEX_HOME}><--><${process.execPath}><${MCP_PATH}>`,
      '<mcp><list>',
    ]);
    expect(state()).toContain(OTHERS);
    expect(state()).toContain(`orknex|${process.execPath} ${MCP_PATH}|`);
    // The MCP entry path is the checkout's own location (an agent worktree is named ag_<id>), not an identity.
    expect(state().split(MCP_PATH).join('')).not.toMatch(/ork_[a-z0-9]|ag_[a-z0-9]/);
    const config = loadConfig(home);
    expect(config.integrations).toEqual({ agyMcpRegistered: false, grokMcpRegistered: true });
    expect(fs.statSync(path.join(home, 'config.json')).mode & 0o777).toBe(0o600);

    fs.rmSync(logFile);
    const second = runCli([]);
    expect(second.json.data?.action).toBe('unchanged');
    expect(calls()).toEqual(['<mcp><list>']);
    expect(audit()).toEqual([{ outcome: 'ok' }, { outcome: 'ok' }]);
  });

  it('updates a stale orknex entry, --remove removes only orknex, and is a no-op when absent', () => {
    fs.appendFileSync(stateFile, 'orknex|/old/node /old/dist/mcp.js|\n');
    expect(runCli([]).json.data?.action).toBe('updated');
    expect(state()).not.toContain('/old/');
    const removed = runCli(['--remove']);
    expect(removed.json.data?.action).toBe('removed');
    expect(removed.json.data?.ranArgs).toEqual(['mcp', 'remove', 'orknex', '--scope', 'user']);
    expect(state()).toBe(OTHERS);
    expect(loadConfig(home).integrations?.grokMcpRegistered).toBe(false);
    fs.rmSync(logFile);
    expect(runCli(['--remove']).json.data?.action).toBe('absent');
    expect(calls()).toEqual(['<mcp><list>']);
  });

  it('prints a Turkish summary without --json', () => {
    const res = runCli([], { LC_ALL: 'tr_TR.UTF-8' }, false);
    expect(res.status).toBe(0);
    expect(res.stdout).toContain('grok için orknex MCP sunucusu eklendi');
    expect(res.stdout).toContain('context7');
  });

  it('missing grok binary is a clear VALIDATION_ERROR and the flag stays false', () => {
    fs.rmSync(path.join(bin, 'grok'));
    const res = runCli([]);
    expect(res.status).toBe(1);
    expect(res.json.error?.code).toBe('VALIDATION_ERROR');
    expect(res.json.error?.message).toMatch(/grok binary not found/);
    expect(loadConfig(home).integrations?.grokMcpRegistered).toBe(false);
    expect(audit()).toEqual([{ outcome: 'error' }]);
  });

  it('refuses to run inside a managed agent shell and never calls grok', () => {
    for (const key of ['ORKNEX_MCP_ENV_FILE', 'ORKNEX_AGENT_ID', 'ORKNEX_SESSION_TOKEN']) {
      const res = runCli([], { [key]: 'x' });
      expect(res.status).toBe(1);
      expect(res.json.error?.code).toBe('POLICY_DENIED');
    }
    expect(calls()).toEqual([]);
  });
});

describe('server-side MCP tool denial for CLIs that run tools unattended', () => {
  it('always denies agent_start/agent_stop for muse and grok, even if the rule file drops the field', async () => {
    const { deniedMcpToolsFor, loadCliRule: load } = await import('../src/core/rules.js');
    for (const cli of ['muse', 'grok']) {
      expect([...deniedMcpToolsFor(cli, load(cli))].sort()).toEqual(['agent_start', 'agent_stop']);
      expect([...deniedMcpToolsFor(cli, undefined)].sort()).toEqual(['agent_start', 'agent_stop']);
      expect([...deniedMcpToolsFor(cli, { deniedMcpTools: [] })].sort()).toEqual(['agent_start', 'agent_stop']);
    }
  });

  it('does not restrict claude, codex or gemini beyond their own prompts', async () => {
    const { deniedMcpToolsFor } = await import('../src/core/rules.js');
    for (const cli of ['claude', 'codex', 'gemini']) {
      expect(deniedMcpToolsFor(cli, undefined).size).toBe(0);
    }
  });
});

describe('hard-coded claude and gemini launch guards (not overridable by a home rule)', () => {
  it('refuses approval bypasses and rule-supplied permission-shaping flags for claude', () => {
    const base = loadCliRule('claude').args;
    for (const extra of [
      ['--dangerously-skip-permissions'],
      ['--allow-dangerously-skip-permissions'],
      ['--allowedTools', 'Bash(*)'],
      ['--settings', '{"permissions":{"defaultMode":"bypassPermissions"}}'],
      ['--add-dir', '/'],
      ['--mcp-config', '/tmp/other.json'],
      ['--permission-prompt-tool', 'x'],
    ]) {
      const rule = { ...withArgs('claude', [...base, ...extra]), forbiddenArgs: [] };
      expect(() => buildLaunchCommand(rule, PARAMS, [])).toThrow(/Forbidden Claude launch argument|POLICY|permission/i);
    }
    // The shipped rule (its one generated --mcp-config) still builds.
    expect(buildLaunchCommand(loadCliRule('claude'), PARAMS, []).args).toContain('--mcp-config');
  });

  it('requires exactly one gemini --settings and rejects the --settings= form', () => {
    const rule = loadCliRule('gemini');
    const idx = rule.args.indexOf('--settings');
    const settings = rule.args[idx + 1] ?? '';
    expect(() => buildLaunchCommand(withArgs('gemini', [...rule.args, '--settings', '{}']), PARAMS, [])).toThrow(/exactly one/);
    const eqForm = [...rule.args.slice(0, idx), `--settings=${settings}`, ...rule.args.slice(idx + 2)];
    expect(() => buildLaunchCommand(withArgs('gemini', eqForm), PARAMS, [])).toThrow();
  });
});
