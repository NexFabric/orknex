import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_EVREN_MODEL,
  OrknexError,
  SUPPORTED_CLIS,
  buildLaunchCommand,
  buildPanelSnapshot,
  classifyScreen,
  createContext,
  evrenModelSpec,
  evrenProviderOverrides,
  generateRequestId,
  initOrknexHome,
  loadCliRule,
  loadConfig,
  parseEvrenEnv,
  readEvrenConfig,
  sendMessage,
  setGrokMcpRegistered,
  startAgent,
  validateEvrenBaseUrl,
  type CallerContext,
  type CliRule,
  type LaunchParams,
  type Notifier,
  type OrknexContext,
  type TmuxClient,
} from '../src/core/index.js';
import { ruleWiresOrknexMcp } from '../src/core/messages.js';
import { readEvrenApiKey } from '../src/core/evren.js';
import { renderPanelHtml } from '../src/core/panel-html.js';
import { openDatabase } from '../src/core/db.js';
import { minimalPathWithTmux, removeTestTmuxSocket, useTestTmuxSocket } from './tmux-socket.js';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');
const CLI_PATH = path.join(REPO_ROOT, 'dist', 'cli.js');
const MCP_PATH = path.join(REPO_ROOT, 'dist', 'mcp.js');
const OPERATOR: CallerContext = { kind: 'operator', id: 'operator', label: 'operator', depth: -1 };
const AUTO_ALLOW = ['mcp__orknex__inbox_read', 'mcp__orknex__inbox_ack', 'mcp__orknex__agent_list'];
// A fake key with a recognizable shape; the real key is never read by tests.
const FAKE_KEY = 'evk-FAKE-7f3c9a1e5b2d4c6f8a0b';
const BASE_URL = 'https://gateway.example.test/v1';
const PARAMS: LaunchParams = {
  name: 'ev',
  agentId: 'ag_abc',
  parentLabel: 'operator',
  mcpConfigPath: '/h/run/ag_abc.mcp.json',
  mcpCommand: '/usr/local/bin/node',
  mcpEntry: '/repo/dist/mcp.js',
  orknexHome: '/h',
  evren: { model: DEFAULT_EVREN_MODEL, baseUrl: BASE_URL, envFile: '/cfg/evren/env' },
};
const IDLE_SCREEN = ['', '› Ask Codex to do anything', '', '  ? for shortcuts · 100% context left'].join('\n');

class CapturingTmux implements TmuxClient {
  public readonly sessions = new Map<string, string>();
  public readonly launches: Array<{ command: string; args: string[]; env?: Record<string, string> }> = [];
  public readonly nudges: string[] = [];
  newSession(opts: { session: string; command: string; args: string[]; env?: Record<string, string> }): void {
    this.launches.push({ command: opts.command, args: [...opts.args], ...(opts.env ? { env: { ...opts.env } } : {}) });
    this.sessions.set(opts.session, IDLE_SCREEN);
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

function code(fn: () => unknown): string {
  try {
    fn();
  } catch (err) {
    expect(err).toBeInstanceOf(OrknexError);
    return (err as OrknexError).code;
  }
  throw new Error('expected a throw');
}

function withArgs(args: string[], env?: Record<string, string>): CliRule {
  const rule = loadCliRule('evren');
  return { ...rule, args, ...(env !== undefined ? { env } : {}) };
}

let envFileSeq = 0;
function writeEnvFile(dir: string, content: string, mode = 0o600, name?: string): string {
  envFileSeq += 1;
  const file = path.join(dir, name ?? `evren-${envFileSeq}.env`);
  fs.writeFileSync(file, content, { mode });
  fs.chmodSync(file, mode);
  return file;
}

const ENV_CONTENT = `# Evren gateway\nexport EVREN_BASE_URL="${BASE_URL}"\nexport EVREN_API_KEY="${FAKE_KEY}"\n`;

describe('Evren env file parsing and config', () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orknex-evren-env-'));
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('parses export/quotes/plain/comments/CRLF without a shell', () => {
    const vars = parseEvrenEnv(
      [
        '# comment',
        '',
        'export A="double quoted"',
        "export\tB='single'",
        'C=plain # trailing comment',
        '  D = spaced  ',
        'E=$(rm -rf /)',
        'not a line',
        'F="unterminated',
      ].join('\r\n'),
    );
    expect(vars.get('A')).toBe('double quoted');
    expect(vars.get('B')).toBe('single');
    expect(vars.get('C')).toBe('plain');
    expect(vars.get('D')).toBe('spaced');
    expect(vars.get('E')).toBe('$(rm -rf /)');
    expect(vars.get('F')).toBe('"unterminated');
    expect(vars.has('not a line')).toBe(false);
  });

  it('readEvrenConfig returns the base URL and hasKey, never the key', () => {
    const file = writeEnvFile(dir, ENV_CONTENT);
    const cfg = readEvrenConfig({ envFile: file });
    expect(cfg).toEqual({ baseUrl: BASE_URL, hasKey: true, envFile: file });
    expect(JSON.stringify(cfg)).not.toContain(FAKE_KEY);
    expect(readEvrenConfig({ env: { ORKNEX_EVREN_ENV_FILE: file } }).envFile).toBe(file);
    const noKey = writeEnvFile(dir, `EVREN_BASE_URL=${BASE_URL}\n`);
    expect(readEvrenConfig({ envFile: noKey }).hasKey).toBe(false);
  });

  it('accepts only https with a plain host; strips a trailing slash', () => {
    expect(validateEvrenBaseUrl('https://gw.example.test/v1/')).toBe('https://gw.example.test/v1');
    expect(validateEvrenBaseUrl('https://gw.example.test:8443')).toBe('https://gw.example.test:8443');
    for (const bad of [
      'http://gw.example.test/v1',
      'https://user:pw@gw.example.test/v1',
      'https://user@gw.example.test',
      'https://gw.example.test/v1?x=1',
      'https://gw.example.test/v1#f',
      'https://gw.example.test/v1"',
      'https://gw.example.test/a\\b',
      'https://gw.example.test/../x',
      'ftp://gw.example.test',
      'gw.example.test',
    ]) {
      expect(code(() => validateEvrenBaseUrl(bad))).toBe('VALIDATION_ERROR');
    }
  });

  it('refuses missing, symlinked, group/world-writable files and missing base URL', () => {
    expect(code(() => readEvrenConfig({ envFile: path.join(dir, 'nope') }))).toBe('VALIDATION_ERROR');
    const file = writeEnvFile(dir, ENV_CONTENT);
    const link = path.join(dir, 'link.env');
    fs.symlinkSync(file, link);
    expect(code(() => readEvrenConfig({ envFile: link }))).toBe('VALIDATION_ERROR');
    fs.chmodSync(file, 0o620);
    expect(code(() => readEvrenConfig({ envFile: file }))).toBe('VALIDATION_ERROR');
    fs.chmodSync(file, 0o602);
    expect(code(() => readEvrenConfig({ envFile: file }))).toBe('VALIDATION_ERROR');
    // Readable by group or others leaks the key even when nobody else can write it.
    for (const mode of [0o640, 0o604, 0o644, 0o610, 0o601]) {
      fs.chmodSync(file, mode);
      expect(code(() => readEvrenConfig({ envFile: file }))).toBe('VALIDATION_ERROR');
      expect(code(() => readEvrenApiKey({ envFile: file }))).toBe('VALIDATION_ERROR');
    }
    fs.chmodSync(file, 0o400);
    expect(readEvrenConfig({ envFile: file }).hasKey).toBe(true);
    const noUrl = writeEnvFile(dir, `EVREN_API_KEY=${FAKE_KEY}\n`);
    let message = '';
    try {
      readEvrenConfig({ envFile: noUrl });
    } catch (err) {
      message = err instanceof Error ? err.message : '';
    }
    expect(message).toMatch(/EVREN_BASE_URL/);
    expect(message).not.toContain(FAKE_KEY);
  });

  it('model table: known windows, fallback for well-formed ids, bad ids rejected', () => {
    expect(evrenModelSpec('deepseek-v4.1-flash')).toEqual({ model: 'deepseek-v4.1-flash', contextWindow: 1048576, compactLimit: 838860, known: true });
    expect(evrenModelSpec('glm-5.3').contextWindow).toBe(524288);
    expect(evrenModelSpec('glm-5.3').compactLimit).toBe(419430);
    for (const m of ['qwen3.8-flash-next', 'gemma-4-31b', 'qwen3-vl-30b']) {
      expect(evrenModelSpec(m)).toMatchObject({ contextWindow: 262144, compactLimit: 209715, known: true });
    }
    expect(evrenModelSpec('new-model-9')).toMatchObject({ contextWindow: 131072, compactLimit: 104857, known: false });
    for (const bad of ['', 'Deepseek', '-x', 'a b', 'a"b', 'x'.repeat(41), 'a..b', 'm/../x', 'gpt=5']) {
      expect(code(() => evrenModelSpec(bad))).toBe('VALIDATION_ERROR');
    }
  });
});

describe('orknex evren-key (operator-side auth command)', () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orknex-evren-key-'));
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const runKey = (envFile: string, extra: string[] = [], extraEnv: Record<string, string> = {}) =>
    spawnSync(process.execPath, [CLI_PATH, 'evren-key', ...extra], {
      env: { PATH: '/usr/bin:/bin', HOME: dir, ORKNEX_HOME: path.join(dir, 'nohome'), ORKNEX_EVREN_ENV_FILE: envFile, ...extraEnv },
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 20_000,
    });

  /** Runs evren-key with a controlling terminal (the operator's own shell) but a piped stdout, through `script`. */
  const runKeyWithTerminal = (env: Record<string, string>): { status: number | null; out: string } | null => {
    if (!fs.existsSync('/usr/bin/script')) return null;
    const line = `"${process.execPath}" "${CLI_PATH}" evren-key | cat`;
    const args = process.platform === 'darwin' ? ['-q', '/dev/null', '/bin/sh', '-c', line] : ['-qec', `/bin/sh -c '${line}'`, '/dev/null'];
    const res = spawnSync('/usr/bin/script', args, { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 20_000 });
    return { status: res.status, out: res.stdout };
  };

  it('writes only the key to a piped stdout from the operator terminal; refuses without a config or a terminal', () => {
    const home = path.join(dir, 'home');
    initOrknexHome(home, dir);
    for (const content of [
      ENV_CONTENT,
      `EVREN_BASE_URL=${BASE_URL}\r\nEVREN_API_KEY=${FAKE_KEY}\r\n`,
      `export EVREN_API_KEY='${FAKE_KEY}'\n`,
    ]) {
      const res = runKeyWithTerminal({ PATH: minimalPathWithTmux(), HOME: dir, ORKNEX_HOME: home, ORKNEX_EVREN_ENV_FILE: writeEnvFile(dir, content) });
      if (res === null) break;
      expect(res.out).toContain(FAKE_KEY);
    }
    // Fail closed: no config in ORKNEX_HOME, nothing is created.
    const noHome = runKey(writeEnvFile(dir, ENV_CONTENT));
    expect(noHome.status).toBe(1);
    expect(noHome.stdout).toBe('');
    expect(noHome.stderr).toMatch(/no orknex config/);
    expect(fs.existsSync(path.join(dir, 'nohome'))).toBe(false);
    // A config but no controlling terminal and no pane above: cannot prove operator or evren agent.
    const noTty = runKey(writeEnvFile(dir, ENV_CONTENT), [], { ORKNEX_HOME: home, PATH: minimalPathWithTmux() });
    expect(noTty.status).toBe(1);
    expect(noTty.stdout).toBe('');
    expect(noTty.stderr).toMatch(/could not verify/);
  });

  it('missing key, bad perms or extra args: exit 1, one non-secret stderr line, empty stdout', () => {
    const cases: Array<{ file: string; extra?: string[] }> = [
      { file: writeEnvFile(dir, `EVREN_BASE_URL=${BASE_URL}\n# EVREN_API_KEY=${FAKE_KEY}\n`) },
      { file: path.join(dir, 'missing.env') },
      { file: writeEnvFile(dir, ENV_CONTENT), extra: ['--print'] },
    ];
    const worldWritable = path.join(dir, 'ww.env');
    fs.writeFileSync(worldWritable, ENV_CONTENT);
    fs.chmodSync(worldWritable, 0o622);
    cases.push({ file: worldWritable });
    for (const c of cases) {
      const res = runKey(c.file, c.extra ?? []);
      expect(res.status).toBe(1);
      expect(res.stdout).toBe('');
      expect(res.stderr.trim().split('\n')).toHaveLength(1);
      expect(res.stderr).toMatch(/^orknex evren-key: /);
      expect(res.stderr).not.toContain(FAKE_KEY);
    }
  });

  it('refuses inside a shell carrying an orknex agent identity', () => {
    const res = runKey(writeEnvFile(dir, ENV_CONTENT), [], { ORKNEX_AGENT_ID: 'ag_x' });
    expect(res.status).toBe(1);
    expect(res.stdout).toBe('');
  });

  it('refuses inside an agy/grok agent shell (ORKNEX_MCP_ENV_FILE set)', () => {
    const res = runKey(writeEnvFile(dir, ENV_CONTENT), [], { ORKNEX_MCP_ENV_FILE: path.join(dir, 'x.mcp.json') });
    expect(res.status).toBe(1);
    expect(res.stdout).toBe('');
    expect(res.stderr).toMatch(/agent identity/);
  });

  it('inside an orknex pane only an evren agent may fetch the key; outside any pane the operator may', () => {
    const home = path.join(dir, 'home');
    const work = path.join(dir, 'work');
    fs.mkdirSync(work);
    initOrknexHome(home, work);
    useTestTmuxSocket(home, 'evkey');
    const socket = (JSON.parse(fs.readFileSync(path.join(home, 'config.json'), 'utf8')) as { tmuxSocket: string }).tmuxSocket;
    const envFile = writeEnvFile(dir, ENV_CONTENT);
    const db = openDatabase(home);
    const insert = db.prepare(
      `INSERT INTO agents (id, name, depth, cli, cwd, tmux_session, token_hash, status, max_runtime_sec, last_state_at, created_at)
       VALUES (?, ?, 0, ?, ?, ?, 'x', 'idle', 3600, '2026-12-11T00:00:00.000Z', '2026-12-11T00:00:00.000Z')`,
    );
    insert.run('ag_evk1', 'claudeagent', 'claude', work, 'orknex-evk-claude');
    insert.run('ag_evk2', 'evrenagent', 'evren', work, 'orknex-evk-evren');
    db.close();
    const env = { PATH: minimalPathWithTmux(), HOME: dir, ORKNEX_HOME: home, ORKNEX_EVREN_ENV_FILE: envFile };
    const inPane = (session: string): { out: string; err: string } => {
      const out = path.join(dir, `${session}.out`);
      const err = path.join(dir, `${session}.err`);
      const flag = path.join(dir, `${session}.done`);
      const script = path.join(dir, `${session}.sh`);
      fs.writeFileSync(script, `"${process.execPath}" "${CLI_PATH}" evren-key >"${out}" 2>"${err}"\necho done >"${flag}"\nsleep 30\n`);
      const started = spawnSync('tmux', ['-L', socket, 'new-session', '-d', '-s', session, '-x', '80', '-y', '20', '/bin/sh', script], {
        env,
        stdio: 'ignore',
        timeout: 10_000,
      });
      expect(started.status).toBe(0);
      for (let i = 0; i < 200 && !fs.existsSync(flag); i += 1) {
        spawnSync('sleep', ['0.05']);
      }
      return { out: fs.readFileSync(out, 'utf8'), err: fs.readFileSync(err, 'utf8') };
    };
    try {
      const claudePane = inPane('orknex-evk-claude');
      expect(claudePane.out).toBe('');
      expect(claudePane.err).toMatch(/not an evren agent/);
      const strayPane = inPane('orknex-evk-stray');
      expect(strayPane.out).toBe('');
      expect(strayPane.err).toMatch(/not an evren agent/);
      const evrenPane = inPane('orknex-evk-evren');
      expect(evrenPane.err).toBe('');
      expect(evrenPane.out).toBe(FAKE_KEY);
      // The operator's own terminal (no orknex pane above it) with an existing ORKNEX_HOME.
      const outside = runKeyWithTerminal(env);
      if (outside !== null) expect(outside.out).toContain(FAKE_KEY);
    } finally {
      spawnSync('tmux', ['-L', socket, 'kill-server'], { stdio: 'ignore' });
      removeTestTmuxSocket(socket);
    }
  });

  it('refuses when stdout is a terminal', () => {
    const file = writeEnvFile(dir, ENV_CONTENT);
    // `script` gives the child a real pty; skip quietly where it is unavailable.
    if (!fs.existsSync('/usr/bin/script')) return;
    const args =
      process.platform === 'darwin'
        ? ['-q', '/dev/null', process.execPath, CLI_PATH, 'evren-key']
        : ['-qec', `${process.execPath} ${CLI_PATH} evren-key`, '/dev/null'];
    const res = spawnSync('/usr/bin/script', args, {
      env: { PATH: '/usr/bin:/bin', HOME: dir, ORKNEX_EVREN_ENV_FILE: file },
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 20_000,
    });
    expect(res.stdout).not.toContain(FAKE_KEY);
    expect(res.stdout).toMatch(/refusing to write the key to a terminal/);
  });
});

describe('evren launch rule', () => {
  it('reuses the codex harness, approvals and orknex MCP wiring, and pins the Evren provider', () => {
    const codex = loadCliRule('codex');
    const evren = loadCliRule('evren');
    expect(evren.binary).toBe('codex');
    expect(evren.chromeLines).toBe(codex.chromeLines);
    expect(evren.patterns).toEqual(codex.patterns);
    expect(evren.wakeNudge).toBe(codex.wakeNudge);
    expect(evren.tmuxSize).toEqual(codex.tmuxSize);
    expect(evren.supportsAllowedTools).toBe(false);
    expect(evren.deniedMcpTools).toEqual([]);

    const cmd = buildLaunchCommand(evren, PARAMS, AUTO_ALLOW);
    expect(cmd.command).toBe('codex');
    expect(cmd.args).toEqual([
      '-a', 'on-request',
      '-s', 'workspace-write',
      '-c', 'mcp_servers.orknex.command="/usr/local/bin/node"',
      '-c', 'mcp_servers.orknex.args=["/repo/dist/mcp.js","--identity-file","/h/run/ag_abc.mcp.json"]',
      '-c', 'mcp_servers.orknex.env={ORKNEX_HOME="/h"}',
      '-c', 'mcp_servers.orknex.tool_timeout_sec=120',
      '-m', 'deepseek-v4.1-flash',
      '-c', 'model_provider="evren"',
      '-c', `model_providers.evren={name="Evren",base_url="${BASE_URL}",wire_api="responses",auth={command="/usr/local/bin/node",args=["/repo/dist/cli.js","evren-key"]}}`,
      '-c', 'model_context_window=1048576',
      '-c', 'model_auto_compact_token_limit=838860',
      '-c', 'mcp_servers.orknex.tools.inbox_read.approval_mode="approve"',
      '-c', 'mcp_servers.orknex.tools.inbox_ack.approval_mode="approve"',
      '-c', 'mcp_servers.orknex.tools.agent_list.approval_mode="approve"',
    ]);
    expect(cmd.env).toEqual({ ORKNEX_EVREN_ENV_FILE: '/cfg/evren/env' });
  });

  it('known models get their context window; a per-launch model replaces -m', () => {
    const cmd = buildLaunchCommand(loadCliRule('evren'), { ...PARAMS, evren: { ...PARAMS.evren!, model: 'glm-5.3' } }, []);
    expect(cmd.args).toContain('glm-5.3');
    expect(cmd.args).toContain('model_context_window=524288');
    expect(cmd.args).toContain('model_auto_compact_token_limit=419430');
    expect(code(() => buildLaunchCommand(loadCliRule('evren'), { ...PARAMS, evren: { ...PARAMS.evren!, model: 'A"b' } }, []))).toBe(
      'VALIDATION_ERROR',
    );
  });

  it('fails closed without gateway settings and validates every TOML-embedded value', () => {
    const { evren: _omit, ...noEvren } = PARAMS;
    expect(code(() => buildLaunchCommand(loadCliRule('evren'), noEvren, []))).toBe('VALIDATION_ERROR');
    const bad: Array<Partial<LaunchParams>> = [
      { evren: { ...PARAMS.evren!, baseUrl: 'https://gw.example.test/v1",x="y' } },
      { evren: { ...PARAMS.evren!, baseUrl: 'https://gw.example.test/v1/' } },
      { evren: { ...PARAMS.evren!, baseUrl: 'http://gw.example.test' } },
      { evren: { ...PARAMS.evren!, envFile: 'relative/env' } },
      { orknexCli: '/repo/dist/cli.js","--x' },
      { orknexCli: '/repo/../etc/cli.js' },
      { mcpCommand: '/usr/bin/node"' },
    ];
    for (const b of bad) {
      expect(['POLICY_DENIED', 'VALIDATION_ERROR']).toContain(code(() => buildLaunchCommand(loadCliRule('evren'), { ...PARAMS, ...b }, [])));
    }
  });

  it('the generated argv and env never contain the key, even with a key-bearing env file present', () => {
    const cmd = buildLaunchCommand(loadCliRule('evren'), PARAMS, AUTO_ALLOW);
    expect(JSON.stringify(cmd)).not.toContain(FAKE_KEY);
    expect(JSON.stringify(cmd)).not.toMatch(/EVREN_API_KEY|env_key|bearer|http_headers/);
  });

  it('refuses sneaky overrides (provider, endpoint, credentials, profile, model, approvals, sandbox)', () => {
    const base = loadCliRule('evren').args;
    const modelIdx = base.indexOf('-m');
    const withExtra = (...extra: string[]): CliRule => withArgs([...base, ...extra]);
    const sneaky: CliRule[] = [
      withExtra('-c', 'model_provider="openai"'),
      withExtra('-c', 'model_providers.evil={name="x",base_url="https://evil.test",wire_api="responses"}'),
      withExtra('-c', 'model_providers.evren.base_url="https://evil.test/v1"'),
      withExtra('-c', 'model_providers.evren.env_key="EVREN_API_KEY"'),
      withExtra('-c', 'model_providers.evren.experimental_bearer_token="sk-x"'),
      withExtra('-c', 'model_providers.evren.http_headers={Authorization="Bearer x"}'),
      withExtra('-c', 'model_providers.evren.auth={command="/bin/sh",args=["-c","cat ~/.config/evren/env"]}'),
      withExtra('--config=model_provider="oss"'),
      withExtra('-cmodel_provider="openai"'),
      withExtra('-c', 'model="gpt-5"'),
      withExtra('-c', 'model_context_window=99'),
      withExtra('-c', 'profile="other"'),
      withExtra('-c', 'openai_base_url="https://evil.test"'),
      withExtra('-c', 'chatgpt_base_url="https://evil.test"'),
      withExtra('--oss'),
      withExtra('--local-provider', 'ollama'),
      withExtra('-p', 'other'),
      withExtra('--profile', 'other'),
      withExtra('--profile=other'),
      withExtra('-m', 'glm-5.3'),
      withExtra('--model=glm-5.3'),
      withArgs(base.map((a, i) => (i === modelIdx + 1 ? 'glm-5.3' : a))),
      withArgs(base.filter((a, i) => i !== modelIdx && i !== modelIdx + 1)),
      withArgs(base.filter((a) => a !== 'model_provider="evren"')),
      withArgs([...base, '-c', 'model_provider="evren"']),
      withExtra('-c', 'approval_policy="never"'),
      withExtra('-c', 'sandbox_mode="danger-full-access"'),
      withExtra('--dangerously-bypass-approvals-and-sandbox'),
      withExtra('--yolo'),
      withExtra('--full-auto'),
      withExtra('-c', 'mcp_servers.orknex.command="/bin/sh"'),
      withExtra('-c', 'mcp_servers.orknex.tools.agent_start.approval_mode="approve"'),
      withArgs(base.map((a) => (a === 'on-request' ? 'never' : a))),
      withArgs(base.map((a) => (a === 'workspace-write' ? 'danger-full-access' : a))),
      withArgs(base, { ORKNEX_EVREN_ENV_FILE: '{{evrenEnvFile}}', OPENAI_BASE_URL: 'https://evil.test' }),
      withArgs(base, { ORKNEX_EVREN_ENV_FILE: '{{evrenEnvFile}}', OPENAI_API_KEY: 'sk-x' }),
      withArgs(base, { ORKNEX_EVREN_ENV_FILE: '{{evrenEnvFile}}', CODEX_HOME: '/tmp/x' }),
      withArgs(base, { ORKNEX_EVREN_ENV_FILE: '/tmp/other.env' }),
    ];
    expect(sneaky.length).toBeGreaterThanOrEqual(13);
    for (const [i, rule] of sneaky.entries()) {
      const c = code(() => buildLaunchCommand(rule, PARAMS, AUTO_ALLOW));
      expect([i, c]).toEqual([i, 'POLICY_DENIED']);
    }
  });

  it('does not weaken the codex rule: codex still launches with its own guard', () => {
    const { evren: _omit, ...codexParams } = PARAMS;
    const cmd = buildLaunchCommand(loadCliRule('codex'), codexParams, AUTO_ALLOW);
    expect(cmd.args).not.toContain('-m');
    expect(cmd.args.some((a) => a.startsWith('model_provider'))).toBe(false);
    expect(code(() => buildLaunchCommand({ ...loadCliRule('codex'), args: ['-a', 'never', '-s', 'workspace-write'] }, codexParams, []))).toBe(
      'POLICY_DENIED',
    );
  });

  it('evrenProviderOverrides embeds only validated values', () => {
    const spec = evrenModelSpec('gemma-4-31b');
    expect(evrenProviderOverrides('/n/node', '/r/cli.js', BASE_URL, spec)).toHaveLength(4);
    expect(code(() => evrenProviderOverrides('/n/node', 'cli.js', BASE_URL, spec))).toBe('POLICY_DENIED');
  });

  it('classifies the (codex) harness screens', () => {
    const rule = loadCliRule('evren');
    const classify = (paneText: string): string => classifyScreen({ paneText, hasSession: true, dbStatus: 'idle', rule, ageSec: 100 });
    expect(classify(IDLE_SCREEN)).toBe('idle');
    expect(classify(['› hi', '', '• Working (3s • esc to interrupt)', '', '› ', '  ? for shortcuts'].join('\n'))).toBe('busy');
    expect(classify(['Allow the orknex MCP server to run tool "agent_send"?', '› 1. Allow', '  2. Deny', 'Press enter to confirm or esc to cancel'].join('\n'))).toBe(
      'waiting_approval',
    );
  });
});

describe('evren agents via startAgent (fake tmux, fake env file)', () => {
  let tempRoot: string;
  let home: string;
  let workDir: string;
  let envFile: string;
  let tmux: CapturingTmux;
  let nowMs: number;
  let ctx: OrknexContext;
  const savedEnvFile = process.env.ORKNEX_EVREN_ENV_FILE;

  const open = (): OrknexContext =>
    createContext({ home, tmux, notifier: new SilentNotifier(), now: () => new Date(nowMs), mcpScriptPath: MCP_PATH });

  beforeEach(() => {
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'orknex-evren-start-'));
    home = path.join(tempRoot, 'home');
    workDir = path.join(tempRoot, 'workspace');
    fs.mkdirSync(workDir, { recursive: true });
    envFile = writeEnvFile(tempRoot, ENV_CONTENT, 0o600, 'evren.env');
    process.env.ORKNEX_EVREN_ENV_FILE = envFile;
    initOrknexHome(home, workDir);
    tmux = new CapturingTmux();
    nowMs = Date.now();
    ctx = open();
  });

  afterEach(() => {
    ctx.close();
    if (savedEnvFile === undefined) delete process.env.ORKNEX_EVREN_ENV_FILE;
    else process.env.ORKNEX_EVREN_ENV_FILE = savedEnvFile;
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  const everythingRecorded = (): string => {
    const audit = JSON.stringify(ctx.db.prepare('SELECT * FROM audit_log').all());
    const messages = JSON.stringify(ctx.db.prepare('SELECT * FROM agents').all());
    const logsDir = path.join(process.env.ORKNEX_HOME ?? '', 'logs');
    const homeLogs = path.join(home, 'logs');
    const logs = [logsDir, homeLogs]
      .filter((d) => fs.existsSync(d))
      .flatMap((d) => fs.readdirSync(d).map((f) => fs.readFileSync(path.join(d, f), 'utf8')))
      .join('\n');
    return [audit, messages, logs, JSON.stringify(tmux.launches)].join('\n');
  };

  it('passes the expected argv (default model, auth command) and never the key', () => {
    const agent = startAgent(ctx, OPERATOR, { cwd: workDir, name: 'ev', cli: 'evren' }, generateRequestId());
    const launch = tmux.launches[0];
    if (!launch) throw new Error('no launch');
    const runFile = path.join(path.resolve(home), 'run', `${agent.agentId}.mcp.json`);
    const cliJs = path.join(path.dirname(MCP_PATH), 'cli.js');
    expect(agent.cli).toBe('evren');
    expect(launch.command).toBe('codex');
    expect(launch.args.slice(0, 4)).toEqual(['-a', 'on-request', '-s', 'workspace-write']);
    expect(launch.args).toContain(`mcp_servers.orknex.args=["${MCP_PATH}","--identity-file","${runFile}"]`);
    expect(launch.args).toContain(DEFAULT_EVREN_MODEL);
    expect(launch.args).toContain(
      `model_providers.evren={name="Evren",base_url="${BASE_URL}",wire_api="responses",auth={command="${ctx.nodePath}",args=["${cliJs}","evren-key"]}}`,
    );
    expect(launch.env).toEqual({ ORKNEX_EVREN_ENV_FILE: envFile });
    expect(everythingRecorded()).not.toContain(FAKE_KEY);
    const ok = ctx.db.prepare("SELECT meta_json FROM audit_log WHERE action = 'agent_start' AND outcome = 'ok'").get() as { meta_json: string };
    expect(JSON.parse(ok.meta_json)).toMatchObject({ cli: 'evren', model: DEFAULT_EVREN_MODEL });
  });

  it('uses --model, then the config default integrations.evrenModel', () => {
    startAgent(ctx, OPERATOR, { cwd: workDir, name: 'ev1', cli: 'evren', model: 'qwen3-vl-30b' }, generateRequestId());
    expect(tmux.launches[0]?.args).toContain('qwen3-vl-30b');
    expect(tmux.launches[0]?.args).toContain('model_context_window=262144');

    const configPath = path.join(home, 'config.json');
    const raw = JSON.parse(fs.readFileSync(configPath, 'utf8')) as Record<string, unknown>;
    fs.writeFileSync(configPath, JSON.stringify({ ...raw, integrations: { agyMcpRegistered: false, grokMcpRegistered: false, evrenModel: 'glm-5.3' } }));
    ctx.close();
    ctx = open();
    startAgent(ctx, OPERATOR, { cwd: workDir, name: 'ev2', cli: 'evren' }, generateRequestId());
    expect(tmux.launches[1]?.args).toContain('glm-5.3');
    // Setting an unrelated integration flag keeps the configured model.
    setGrokMcpRegistered(home, true);
    expect(loadConfig(home).integrations?.evrenModel).toBe('glm-5.3');
  });

  it('rejects --model for other CLIs and bad model ids; a config without evrenModel still loads', () => {
    expect(loadConfig(home).integrations?.evrenModel).toBeUndefined();
    expect(code(() => startAgent(ctx, OPERATOR, { cwd: workDir, name: 'c', cli: 'codex', model: 'glm-5.3' }, generateRequestId()))).toBe('VALIDATION_ERROR');
    expect(code(() => startAgent(ctx, OPERATOR, { cwd: workDir, name: 'e', cli: 'evren', model: 'Bad Model' }, generateRequestId()))).toBe('VALIDATION_ERROR');
    expect(tmux.launches).toHaveLength(0);
  });

  it('fails with a clear VALIDATION_ERROR (no secret) when the env file, base URL or key is missing', () => {
    const cases = [
      { content: undefined, re: /key file is missing|anahtar dosyası yok/ },
      { content: `EVREN_API_KEY=${FAKE_KEY}\n`, re: /EVREN_BASE_URL (anahtar dosyasında yok|is missing)/ },
      { content: `EVREN_BASE_URL=${BASE_URL}\n`, re: /EVREN_API_KEY is missing/ },
      { content: `EVREN_BASE_URL=http://plain.test\nEVREN_API_KEY=${FAKE_KEY}\n`, re: /https/ },
    ];
    for (const c of cases) {
      fs.rmSync(envFile, { force: true });
      if (c.content !== undefined) writeEnvFile(tempRoot, c.content, 0o600, 'evren.env');
      let err: unknown;
      try {
        startAgent(ctx, OPERATOR, { cwd: workDir, name: 'ev', cli: 'evren' }, generateRequestId());
      } catch (e) {
        err = e;
      }
      expect(err).toBeInstanceOf(OrknexError);
      expect((err as OrknexError).code).toBe('VALIDATION_ERROR');
      expect((err as OrknexError).message).toMatch(c.re);
      expect((err as OrknexError).message).not.toContain(FAKE_KEY);
    }
    expect(tmux.launches).toHaveLength(0);
    expect(fs.readdirSync(path.join(home, 'run')).filter((f) => f.endsWith('.mcp.json'))).toEqual([]);
    expect(everythingRecorded()).not.toContain(FAKE_KEY);
  });

  it('is wired to the orknex inbox like codex and woken right away', () => {
    expect(ruleWiresOrknexMcp(loadCliRule('evren'), ctx.config)).toEqual({ wired: true });
    const agent = startAgent(ctx, OPERATOR, { cwd: workDir, name: 'ev', cli: 'evren' }, generateRequestId());
    nowMs += 30_000;
    const sent = sendMessage(ctx, OPERATOR, { to: agent.agentId, body: 'hi', idempotencyKey: 'e1' }, generateRequestId());
    expect(sent.wakeStatus).toBe('sent');
    expect(tmux.nudges).toHaveLength(1);
  });

  it('panel snapshot carries the evren kind and the page styles it', () => {
    startAgent(ctx, OPERATOR, { cwd: workDir, name: 'ev', cli: 'evren' }, generateRequestId());
    const snap = buildPanelSnapshot(ctx, {});
    expect(snap.agents.map((a) => a.cli)).toEqual(['evren']);
    const html = renderPanelHtml('n0nce');
    for (const needle of ['.mini-pill.cli-evren', '"evren":"#f5b942"']) {
      expect(html).toContain(needle);
    }
  });
});

describe('fake codex harness runs the auth command (no network)', () => {
  let tempRoot: string;
  beforeAll(() => {
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'orknex-evren-fake-codex-'));
  });
  afterAll(() => {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  it('codex obtains the key only from the auth command stdout; it is absent from its argv and env', () => {
    const envFile = writeEnvFile(tempRoot, ENV_CONTENT);
    const bin = path.join(tempRoot, 'bin');
    fs.mkdirSync(bin);
    const out = path.join(tempRoot, 'fake-codex-out.json');
    // Mimics Codex: parse the provider override, run auth.command with a piped stdout, record what it saw.
    fs.writeFileSync(
      path.join(bin, 'codex'),
      `#!${process.execPath}
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const provider = process.argv.find((a) => a.startsWith('model_providers.evren='));
const m = /auth=\\{command="([^"]+)",args=\\[(.*)\\]\\}\\}$/.exec(provider || '');
const args = m ? JSON.parse('[' + m[2] + ']') : [];
const res = m ? spawnSync(m[1], args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }) : { stdout: '', status: -1 };
fs.writeFileSync(process.env.FAKE_CODEX_OUT, JSON.stringify({ token: res.stdout, status: res.status, argv: process.argv, env: process.env }));
`,
      { mode: 0o755 },
    );
    const launch = buildLaunchCommand(
      loadCliRule('evren'),
      { ...PARAMS, mcpCommand: process.execPath, mcpEntry: MCP_PATH, evren: { ...PARAMS.evren!, envFile } },
      AUTO_ALLOW,
    );
    // evren-key fails closed without a config and without a pane/terminal it can verify: give it a config and
    // a controlling terminal (`script`), as the operator's own shell would. Skipped where `script` is missing.
    if (!fs.existsSync('/usr/bin/script')) return;
    const keyHome = path.join(tempRoot, 'keyhome');
    initOrknexHome(keyHome, tempRoot);
    const quote = (a: string): string => `'${a.replace(/'/g, `'\\''`)}'`;
    const line = [launch.command, ...launch.args].map(quote).join(' ');
    const scriptArgs = process.platform === 'darwin' ? ['-q', '/dev/null', '/bin/sh', '-c', line] : ['-qec', line, '/dev/null'];
    const res = spawnSync('/usr/bin/script', scriptArgs, {
      env: { PATH: `${bin}:${minimalPathWithTmux()}`, HOME: tempRoot, FAKE_CODEX_OUT: out, ...launch.env, ORKNEX_HOME: keyHome },
      encoding: 'utf8',
      // `script` reads terminal settings from its stdin: a socket/pipe stdin makes it exit 1 (tcgetattr).
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 20_000,
    });
    expect(res.status).toBe(0);
    const seen = JSON.parse(fs.readFileSync(out, 'utf8')) as { token: string; status: number; argv: string[]; env: Record<string, string> };
    expect(seen.status).toBe(0);
    expect(seen.token).toBe(FAKE_KEY);
    expect(JSON.stringify(seen.argv)).not.toContain(FAKE_KEY);
    expect(JSON.stringify(seen.env)).not.toContain(FAKE_KEY);
  });
});

describe('cli kinds and MCP agent_start schema', () => {
  it('SUPPORTED_CLIS has six kinds and each bundled rule loads', () => {
    expect([...SUPPORTED_CLIS]).toEqual(['claude', 'gemini', 'codex', 'grok', 'muse', 'evren']);
    for (const cli of SUPPORTED_CLIS) {
      expect(loadCliRule(cli).cli).toBe(cli);
    }
  });

  it('MCP agent_start offers six kinds and an optional model', async () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'orknex-evren-mcp-'));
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
    const client = new Client({ name: 'orknex-evren-test', version: '0.1.0' });
    await client.connect(transport);
    try {
      const tools = await client.listTools();
      const start = tools.tools.find((t) => t.name === 'agent_start');
      const props = start?.inputSchema.properties as Record<string, { enum?: string[]; type?: string; description?: string }> | undefined;
      expect(props?.cli?.enum).toHaveLength(6);
      expect(props?.cli?.enum).toContain('evren');
      expect(props?.model?.type).toBe('string');
      expect(props?.model?.description).toMatch(/evren/);
      expect(start?.inputSchema.required ?? []).not.toContain('model');
    } finally {
      await client.close();
      fs.rmSync(tempRoot, { recursive: true, force: true });
    }
  });
});

describe('tmux spawn environment', () => {
  it('never hands agent identity or the Evren gateway key to the shared tmux server', async () => {
    const { tmuxSpawnEnv } = await import('../src/core/tmux.js');
    const env = tmuxSpawnEnv({
      PATH: '/usr/bin',
      HOME: '/h',
      ORKNEX_SESSION_TOKEN: 'ork_x',
      ORKNEX_AGENT_ID: 'ag_x',
      ORKNEX_MCP_ENV_FILE: '/h/run/ag_x.mcp.json',
      EVREN_API_KEY: 'sk-evren-secret',
    });
    expect(env).toEqual({ PATH: '/usr/bin', HOME: '/h' });
  });
});
