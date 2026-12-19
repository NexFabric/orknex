import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { minimalPathWithTmux, removeTestTmuxSocket } from './tmux-socket.js';
import {
  createContext,
  findRole,
  generateRequestId,
  initOrknexHome,
  listAgents,
  listRoles,
  loadConfig,
  normalizeRoleName,
  OPERATOR_ONLY_BASH_DENY,
  reconcileAndWake,
  removeRole,
  resumeAgents,
  ROLE_MAX_BYTES,
  saveRole,
  setLanguage,
  startAgent,
  type CallerContext,
  type OrknexContext,
  type TmuxClient,
} from '../src/core/index.js';

const OPERATOR: CallerContext = { kind: 'operator', id: 'operator', label: 'operator', depth: -1 };
const CLI_PATH = path.resolve('dist/cli.js');
const MCP_PATH = path.resolve('dist/mcp.js');

describe('role files', () => {
  let home: string;

  beforeEach(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'orknex-roles-'));
  });
  afterEach(() => {
    fs.rmSync(home, { recursive: true, force: true });
  });

  it('turns any spelling into a safe name and never into a path', () => {
    expect(normalizeRoleName(' Güvenlik Uzmanı ')).toBe('guvenlik-uzmani');
    expect(normalizeRoleName('TESTÇİ')).toBe('testci');
    for (const bad of ['', '../x', 'a/b', '.hidden', 'x'.repeat(33), '-a']) {
      expect(normalizeRoleName(bad), bad).toBeNull();
    }
  });

  it('knows the ready-made roles by Turkish and English names, in both languages', () => {
    for (const [input, name] of [
      ['testçi', 'tester'], ['tester', 'tester'], ['incelemeci', 'reviewer'], ['Reviewer', 'reviewer'],
      ['kodlayıcı', 'coder'], ['coder', 'coder'], ['danışman', 'advisor'], ['Advisor', 'advisor'],
    ] as const) {
      expect(findRole(home, input, 'tr')?.name, input).toBe(name);
    }
    expect(findRole(home, 'tester', 'tr')?.instructions).toContain('testçisin');
    expect(findRole(home, 'testçi', 'en')?.instructions).toContain('You are a tester');
    expect(findRole(home, 'nobody', 'en')).toBeNull();
    expect(listRoles(home, 'en').map((r) => r.name)).toEqual(['tester', 'reviewer', 'coder', 'advisor']);
  });

  it('keeps built-in role texts within the size limit and aliases unique', () => {
    for (const lang of ['tr', 'en'] as const) {
      for (const role of listRoles(home, lang)) {
        expect(Buffer.byteLength(role.instructions, 'utf8'), `${role.name} ${lang}`).toBeLessThanOrEqual(ROLE_MAX_BYTES);
      }
    }
    for (const input of ['danışman', 'eleştirmen', 'elestirmen']) {
      expect(findRole(home, input, 'en')?.name, input).toBe('advisor');
    }
    expect(findRole(home, 'advisor', 'en')?.instructions).toContain('write no code');
    expect(findRole(home, 'tester', 'en')?.instructions).toContain('git worktree add --detach');
  });

  it('saves 0600, replaces a ready-made text and restores it', () => {
    saveRole(home, 'security', 'Look for leaked keys.\u001b[2J');
    const file = path.join(home, 'roles', 'security.md');
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    expect(findRole(home, 'Security', 'en')).toMatchObject({ instructions: 'Look for leaked keys.', builtin: false });

    saveRole(home, 'tester', 'Only test the login page.');
    expect(findRole(home, 'testçi', 'tr')).toMatchObject({ instructions: 'Only test the login page.', custom: true });
    expect(listRoles(home, 'tr').map((r) => r.name)).toEqual(['tester', 'reviewer', 'coder', 'advisor', 'security']);
    expect(removeRole(home, 'tester')).toBe(true);
    expect(findRole(home, 'tester', 'tr')?.custom).toBe(false);
    expect(removeRole(home, 'tester')).toBe(false);
  });

  it('refuses empty, oversized, symlinked and world-writable role files', () => {
    expect(() => saveRole(home, 'a', '  \n ')).toThrow();
    expect(() => saveRole(home, 'a', 'x'.repeat(ROLE_MAX_BYTES + 1))).toThrow();
    expect(() => saveRole(home, '../a', 'x')).toThrow();
    const dir = path.join(home, 'roles');
    fs.mkdirSync(dir, { recursive: true });
    const secret = path.join(home, 'secret');
    fs.writeFileSync(secret, 'top secret');
    fs.symlinkSync(secret, path.join(dir, 'link.md'));
    fs.writeFileSync(path.join(dir, 'big.md'), 'x'.repeat(ROLE_MAX_BYTES + 1));
    fs.writeFileSync(path.join(dir, 'open.md'), 'x');
    fs.chmodSync(path.join(dir, 'open.md'), 0o666);
    fs.mkdirSync(path.join(dir, 'folder.md'));
    for (const name of ['link', 'big', 'open', 'folder']) {
      expect(() => findRole(home, name, 'en'), name).toThrow();
    }
    expect(listRoles(home, 'en')).toHaveLength(4);
  });

  it('denies every role-writing command to Claude agents, and not the reading ones', () => {
    for (const action of ['add', 'edit', 'remove']) {
      expect(OPERATOR_ONLY_BASH_DENY).toContain(`Bash(ork roles ${action}:*)`);
      expect(OPERATOR_ONLY_BASH_DENY).toContain(`Bash(*orknex roles ${action}*)`);
    }
    expect(OPERATOR_ONLY_BASH_DENY.join()).not.toMatch(/roles (list|show)/);
  });
});

const idleScreen = ['─'.repeat(40), '❯ ', '─'.repeat(40), '  ⏸ manual mode on · ? for shortcuts'].join('\n');

class FakeTmux implements TmuxClient {
  readonly sessions = new Set<string>();
  readonly launches: string[][] = [];
  readonly nudged: string[] = [];
  newSession(opts: { session: string; args: string[] }): void {
    this.sessions.add(opts.session);
    this.launches.push(opts.args);
  }
  hasSession(session: string): boolean {
    return this.sessions.has(session);
  }
  capturePane(): string {
    return idleScreen;
  }
  sendWakeNudge(opts: { session: string }): void {
    this.nudged.push(opts.session);
  }
  sendApprovalChoice(): void {
    throw new Error('a role must never press a key');
  }
  killSession(session: string): void {
    this.sessions.delete(session);
  }
  attachSession(): number {
    return 0;
  }
}

describe('starting an agent with a role', () => {
  let tempRoot: string;
  let home: string;
  let tmux: FakeTmux;
  let ctx: OrknexContext;

  const start = (input: Record<string, unknown>) =>
    startAgent(ctx, OPERATOR, { cwd: tempRoot, ...input }, generateRequestId());
  const inbox = (agentId: string) =>
    ctx.db.prepare('SELECT from_label, body, wake_status FROM messages WHERE to_agent_id = ?').all(agentId) as Array<{
      from_label: string;
      body: string;
      wake_status: string;
    }>;

  beforeEach(() => {
    tempRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'orknex-roles-start-')));
    home = path.join(tempRoot, 'home');
    initOrknexHome(home, tempRoot);
    process.env.CLAUDE_CONFIG_DIR = path.join(tempRoot, 'claude');
    tmux = new FakeTmux();
    ctx = createContext({ home, tmux, notifier: { notify: () => {} } });
  });
  afterEach(() => {
    ctx.close();
    delete process.env.CLAUDE_CONFIG_DIR;
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  it('delivers the role as the first inbox message, never in the launch arguments', () => {
    const a = start({ name: 't1', role: 'testçi' });
    expect(a.role).toBe('tester');
    expect(inbox(a.agentId)).toEqual([
      { from_label: 'orknex', body: expect.stringContaining('role "tester"'), wake_status: 'deferred_busy' },
    ]);
    expect(tmux.launches[0]!.join(' ')).not.toContain('testçisin');
    reconcileAndWake(ctx, generateRequestId());
    expect(tmux.nudged).toHaveLength(1);
    expect(listAgents(ctx, OPERATOR, {}, generateRequestId()).agents[0]?.role).toBe('tester');
  });

  it('adds nothing without a role', () => {
    const a = start({ name: 'plain' });
    expect(a.role).toBeUndefined();
    expect(inbox(a.agentId)).toEqual([]);
  });

  it('refuses an unknown role and a CLI without a connected inbox, starting nothing', () => {
    expect(() => start({ role: 'nobody' })).toThrow(/Var olan roller|Available roles/);
    expect(() => start({ role: 'tester', cli: 'gemini' })).toThrow(/setup-agy/);
    expect(tmux.launches).toHaveLength(0);
  });

  it('keeps the role on resume, even after the role was deleted', () => {
    saveRole(home, 'security', 'Look for leaked keys.');
    start({ name: 's1', role: 'security' });
    const resume = () => {
      tmux.sessions.clear();
      reconcileAndWake(ctx, generateRequestId());
      return resumeAgents(ctx, OPERATOR, { agent: 's1' }, generateRequestId(), { verifyTimeoutMs: 20, pollMs: 1 })
        .resumed[0]!;
    };
    const first = resume();
    expect(first.unfinishedTasks).toBe(0);
    expect(inbox(first.agentId)[0]?.body).toContain('Look for leaked keys.');
    removeRole(home, 'security');
    const second = resume();
    expect(inbox(second.agentId)[0]?.body).toContain('You still have the role "security"');
    expect(listAgents(ctx, OPERATOR, {}, generateRequestId()).agents[0]?.role).toBe('security');
  });
});

describe('roles from the menu to a running agent (fake claude)', () => {
  const suffix = `${process.pid}-${Date.now().toString(36)}`;
  const agentsSocket = `orknex-test-roles-a-${suffix}`;
  const driveSocket = `orknex-test-roles-d-${suffix}`;
  const tempRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'orknex-roles-pty-')));
  const home = path.join(tempRoot, 'home');
  const bin = path.join(tempRoot, 'bin');
  const typed = path.join(tempRoot, 'typed.log');
  initOrknexHome(home, tempRoot);
  const config = loadConfig(home);
  fs.writeFileSync(
    path.join(home, 'config.json'),
    JSON.stringify({ ...config, tmuxSocket: agentsSocket, notifications: { ...config.notifications, macos: false } }),
  );
  setLanguage(home, 'tr');
  fs.mkdirSync(bin);
  // Draws Claude's idle input box and records whatever is typed into it.
  fs.writeFileSync(
    path.join(bin, 'claude'),
    `#!/bin/sh\nprintf '%s\\n' '${'─'.repeat(40)}' '❯ ' '${'─'.repeat(40)}' '  manual mode on · ? for shortcuts'\nstty -echo\nexec cat >> '${typed}'\n`,
    { mode: 0o755 },
  );

  const tmux = (...args: string[]): string => execFileSync('tmux', ['-L', driveSocket, ...args], { encoding: 'utf8' });
  const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  async function until<T>(what: string, probe: () => T | undefined): Promise<T> {
    for (let i = 0; i < 150; i += 1) {
      const value = probe();
      if (value !== undefined) {
        return value;
      }
      await sleep(100);
    }
    throw new Error(`${what} never happened:\n${tmux('capture-pane', '-p', '-t', 'menu:')}`);
  }
  const waitFor = (expected: string) =>
    until(`"${expected}"`, () => {
      const screen = tmux('capture-pane', '-p', '-t', 'menu:');
      return screen.includes(expected) ? screen : undefined;
    });
  async function press(...keys: string[]): Promise<void> {
    for (const key of keys) {
      tmux('send-keys', '-t', 'menu:', key);
      await sleep(200);
    }
  }
  const query = <T>(sql: string, ...params: string[]): T[] => {
    const ctx = createContext({ home });
    try {
      return ctx.db.prepare(sql).all(...params) as T[];
    } finally {
      ctx.close();
    }
  };

  afterAll(() => {
    for (const socket of [driveSocket, agentsSocket]) {
      spawnSync('tmux', ['-L', socket, 'kill-server'], { stdio: 'ignore' });
      removeTestTmuxSocket(socket);
    }
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  it('adds a role, starts an agent with it, wakes it, and lets that agent start a tester', async () => {
    tmux(
      'new-session', '-d', '-s', 'menu', '-x', '100', '-y', '45', '-c', tempRoot,
      'env', `ORKNEX_HOME=${home}`, `PATH=${bin}:${process.env.PATH}`, 'bash', '--norc', '--noprofile',
    );
    tmux('send-keys', '-t', 'menu:', `clear; env -u TMUX '${process.execPath}' '${CLI_PATH}'`, 'Enter');
    await waitFor('Diğer: roller');
    // "Diğer" is the fifth row with no agent running (new, approvals, usage, panel, more).
    await press('5');
    await waitFor('Rollerim');
    await press('1');
    await waitFor('Yeni rol ekle');
    await press('5');
    await waitFor('Rolün adı ne olsun?');
    await press('Güvenlikçi', 'Enter');
    await waitFor('Kendi cümlelerinle yaz');
    await press('Kodda unutulmus parola ara.', 'Enter', 'Bulursan dosyasini yaz.', 'Enter', 'Enter');
    await waitFor('"guvenlikci" rolü kaydedildi');
    expect(fs.readFileSync(path.join(home, 'roles', 'guvenlikci.md'), 'utf8')).toBe(
      'Kodda unutulmus parola ara.\nBulursan dosyasini yaz.\n',
    );
    await press('Enter');
    await waitFor('guvenlikci');
    await press('Escape');
    await waitFor('Rollerim');
    await press('Escape');
    await waitFor('Yeni ajan başlat');
    await press('1');
    // No orchestrator yet: the chosen AI starts as one at once, with no further question.
    await waitFor('Claude (Anthropic)');
    await press('1');
    await waitFor('[orknex] orchestrator');
    await press('C-b', 'd');
    await waitFor('Yeni ajan başlat');
    // With one running, the same item asks as usual.
    await press('1');
    await waitFor('Claude (Anthropic)');
    await press('1');
    await waitFor('Rolsüz (sıradan ajan)');
    await press('6');
    await waitFor('Rolü: guvenlikci');
    await press('1');

    // The operator is now attached; the background delivery wakes the agent.
    await until('wake nudge', () =>
      fs.existsSync(typed) && fs.readFileSync(typed, 'utf8').includes('unread orknex messages') ? true : undefined,
    );
    expect(fs.readFileSync(typed, 'utf8')).not.toContain('parola');
    const [boss] = query<{ id: string }>("SELECT id FROM agents WHERE status NOT IN ('stopped','dead') AND name <> 'orchestrator'");
    const [note] = query<{ body: string }>('SELECT body FROM messages WHERE to_agent_id = ?', boss!.id);
    expect(note?.body).toContain('Kodda unutulmus parola ara.');

    const client = new Client({ name: 'roles-test', version: '0' });
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [MCP_PATH, '--identity-file', path.join(home, 'run', `${boss!.id}.mcp.json`)],
        env: { PATH: `${bin}:${process.env.PATH}`, HOME: os.homedir(), ORKNEX_HOME: home },
      }),
    );
    try {
      const call = async (name: string, args: Record<string, unknown>) => {
        const res = (await client.callTool({ name, arguments: args })) as { content: Array<{ text: string }> };
        return JSON.parse(res.content[0]!.text) as { ok: boolean; data: Record<string, unknown> };
      };
      expect((await call('agent_list', {})).data.availableRoles).toEqual(['tester', 'reviewer', 'coder', 'advisor', 'guvenlikci']);
      const child = await call('agent_start', { cwd: tempRoot, name: 'testim', role: 'testçi' });
      expect(child.data).toMatchObject({ role: 'tester', parentId: boss!.id });
      await until('child wake', () =>
        query("SELECT 1 FROM messages WHERE to_agent_id = ? AND wake_status = 'sent'", child.data.agentId as string)
          .length > 0
          ? true
          : undefined,
      );
    } finally {
      await client.close();
    }

    const status = spawnSync(process.execPath, [CLI_PATH, 'status'], {
      env: { ...process.env, ORKNEX_HOME: home },
      encoding: 'utf8',
    }).stdout;
    expect(status).toContain('rol: guvenlikci');
    expect(status).toContain('rol: tester');
  }, 60_000);

  // `script` gives the command a terminal, so only the guard under test can refuse it.
  it('refuses to write roles from inside an agent shell, but lets it read them', () => {
    const run = (args: string[], extra: Record<string, string>) => {
      const argv = [process.execPath, CLI_PATH, 'roles', ...args];
      const quoted = argv.map((a) => `'${a.replace(/'/g, `'\\''`)}'`).join(' ');
      const [cmd, cmdArgs] =
        process.platform === 'darwin' ? ['script', ['-q', '/dev/null', ...argv]] : ['script', ['-qec', quoted, '/dev/null']];
      return spawnSync(cmd as string, cmdArgs as string[], {
        env: { PATH: minimalPathWithTmux(), HOME: os.homedir(), ORKNEX_HOME: home, ...extra },
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: 10_000,
      });
    };
    saveRole(home, 'keep', 'Stay.');
    for (const env of [{ ORKNEX_AGENT_ID: 'agt_x' }, { TMUX: `/tmp/tmux-0/${agentsSocket},1,0` }]) {
      for (const args of [['add', 'evil'], ['edit', 'keep'], ['remove', 'keep']]) {
        const res = run(args, env as Record<string, string>);
        expect(res.status, args.join(' ')).toBe(1);
        expect(res.stdout).toContain('POLICY_DENIED');
      }
      expect(run(['show', 'keep'], env as Record<string, string>).stdout).toContain('Stay.');
    }
    expect(findRole(home, 'keep', 'en')?.instructions).toBe('Stay.');
    expect(findRole(home, 'evil', 'en')).toBeNull();
    expect(run(['remove', 'keep'], {}).status).toBe(0);
    expect(findRole(home, 'keep', 'en')).toBeNull();
  });
});
