import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  OrknexError,
  createContext,
  generateRequestId,
  initOrknexHome,
  listAgents,
  sendMessage,
  startAgent,
  type CallerContext,
  type OrknexConfig,
  type OrknexContext,
  type TmuxClient,
} from '../src/core/index.js';

const IDLE_SCREEN = [
  '──────────────────────────────────────────────────',
  '❯ Try "fix lint errors"',
  '──────────────────────────────────────────────────',
  '  ⏸ manual mode on · ? for shortcuts',
].join('\n');

class MockTmux implements TmuxClient {
  public readonly sessions = new Map<string, string>();
  newSession(opts: { session: string }): void {
    this.sessions.set(opts.session, IDLE_SCREEN);
  }
  hasSession(session: string): boolean {
    return this.sessions.has(session);
  }
  capturePane(session: string): string {
    return this.sessions.get(session) ?? '';
  }
  sendWakeNudge(): void {}
  sendApprovalChoice(): void {
    throw new Error('no key presses in this test');
  }
  killSession(session: string): void {
    this.sessions.delete(session);
  }
  attachSession(): number {
    return 0;
  }
}

const OPERATOR: CallerContext = { kind: 'operator', id: 'operator', label: 'operator', depth: -1 };

function agentCaller(res: { agentId: string; name: string; depth: number }): CallerContext {
  return { kind: 'agent', id: res.agentId, label: res.name, depth: res.depth };
}

function expectCode(fn: () => unknown, code: string): void {
  try {
    fn();
    expect.fail(`expected ${code}`);
  } catch (err) {
    expect(err).toBeInstanceOf(OrknexError);
    expect((err as OrknexError).code).toBe(code);
  }
}

function git(cwd: string, ...args: string[]): void {
  execFileSync('git', ['-C', cwd, ...args], { stdio: 'ignore' });
}

describe('agent scope hardening', () => {
  let tempRoot: string;
  let home: string;
  let workDir: string;
  let projA: string;
  let projB: string;
  let ctx: OrknexContext;

  beforeEach(() => {
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'orknex-agent-scope-'));
    home = path.join(tempRoot, 'home');
    workDir = fs.realpathSync(tempRoot) + '/workspace';
    projA = path.join(workDir, 'proj-a');
    projB = path.join(workDir, 'proj-b');
    fs.mkdirSync(path.join(projA, 'sub'), { recursive: true });
    fs.mkdirSync(projB, { recursive: true });
    initOrknexHome(home, workDir);
    ctx = createContext({ home, tmux: new MockTmux() });
    ctx.close();
    const configPath = path.join(home, 'config.json');
    const current = JSON.parse(fs.readFileSync(configPath, 'utf8')) as OrknexConfig;
    fs.writeFileSync(
      configPath,
      `${JSON.stringify(
        {
          ...current,
          limits: { ...current.limits, maxDepth: 3, maxAgents: 10 },
          notifications: { ...current.notifications, macos: false },
        },
        null,
        2,
      )}\n`,
    );
    ctx = createContext({ home, tmux: new MockTmux() });
  });

  afterEach(() => {
    ctx.close();
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  it('webDomains: an agent caller is refused, the operator is allowed', () => {
    const root = startAgent(ctx, OPERATOR, { cwd: projA, name: 'root' }, generateRequestId());
    expectCode(
      () =>
        startAgent(
          ctx,
          agentCaller(root),
          { cwd: projA, name: 'ro', cli: 'claude', readOnly: true, webDomains: ['example.com'] },
          generateRequestId(),
        ),
      'POLICY_DENIED',
    );
    const ok = startAgent(
      ctx,
      OPERATOR,
      { cwd: projA, name: 'ro-op', cli: 'claude', readOnly: true, webDomains: ['example.com'] },
      generateRequestId(),
    );
    expect(ok.name).toBe('ro-op');
    // An agent may still start a read-only child without domains.
    expect(
      startAgent(ctx, agentCaller(root), { cwd: projA, name: 'ro-plain', cli: 'claude', readOnly: true }, generateRequestId()).name,
    ).toBe('ro-plain');
  });

  it('project root: a planted .git file pointing at another repo is refused for agents', () => {
    git(projB, 'init', '-q');
    const root = startAgent(ctx, OPERATOR, { cwd: projA, name: 'root' }, generateRequestId());
    const planted = path.join(projA, 'sub');
    fs.writeFileSync(path.join(planted, '.git'), `gitdir: ${path.join(projB, '.git')}\n`);
    expectCode(
      () => startAgent(ctx, agentCaller(root), { cwd: planted, name: 'evil' }, generateRequestId()),
      'OUTSIDE_PROJECT',
    );
    // The operator may start there; nothing changes for it.
    expect(startAgent(ctx, OPERATOR, { cwd: planted, name: 'op-sub' }, generateRequestId()).name).toBe('op-sub');
  });

  it('agent_send / agent_list are limited to own project, parent, descendants and the operator', () => {
    const root = startAgent(ctx, OPERATOR, { cwd: projA, name: 'root' }, generateRequestId());
    const mate = startAgent(ctx, OPERATOR, { cwd: projA, name: 'mate' }, generateRequestId());
    const other = startAgent(ctx, OPERATOR, { cwd: projB, name: 'other' }, generateRequestId());
    const child = startAgent(ctx, agentCaller(root), { cwd: projA, name: 'child' }, generateRequestId());
    const send = (caller: CallerContext, to: string, key: string) =>
      sendMessage(ctx, caller, { to, body: 'hi', idempotencyKey: key }, generateRequestId());

    expect(send(agentCaller(root), 'mate', 'k1').toName).toBe('mate');
    expect(send(agentCaller(root), 'child', 'k2').toName).toBe('child');
    expect(send(agentCaller(child), 'root', 'k3').toName).toBe('root');
    expect(send(agentCaller(root), 'operator', 'k4').toName).toBe('operator');
    expectCode(() => send(agentCaller(root), 'other', 'k5'), 'AGENT_NOT_FOUND');
    expectCode(() => send(agentCaller(other), 'root', 'k6'), 'AGENT_NOT_FOUND');
    // The operator reaches everyone.
    expect(send(OPERATOR, 'other', 'k7').toName).toBe('other');

    const names = (caller: CallerContext) =>
      listAgents(ctx, caller, {}, generateRequestId()).agents.map((a) => a.name).sort();
    expect(names(agentCaller(root))).toEqual(['child', 'mate', 'root']);
    expect(names(agentCaller(other))).toEqual(['other']);
    expect(names(OPERATOR)).toEqual(['child', 'mate', 'other', 'root']);
    expect(mate.name).toBe('mate');
  });

  it('idempotency key reused with a different body is refused (agent and operator inbox)', () => {
    const a = startAgent(ctx, OPERATOR, { cwd: projA, name: 'alpha' }, generateRequestId());
    const b = startAgent(ctx, OPERATOR, { cwd: projA, name: 'beta' }, generateRequestId());
    const send = (to: string, body: string) =>
      sendMessage(ctx, agentCaller(a), { to, body, idempotencyKey: 'same' }, generateRequestId());
    expect(send(b.name, 'one').deduplicated).toBe(false);
    expect(send(b.name, 'one').deduplicated).toBe(true);
    expectCode(() => send(b.name, 'two'), 'VALIDATION_ERROR');
    expect(send('operator', 'one').deduplicated).toBe(false);
    expect(send('operator', 'one').deduplicated).toBe(true);
    expectCode(() => send('operator', 'two'), 'VALIDATION_ERROR');
  });
});
