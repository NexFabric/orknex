import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { formatInboxHuman } from '../src/cli.js';
import {
  OrknexError,
  buildLaunchCommand,
  createContext,
  generateRequestId,
  inboxRead,
  initOrknexHome,
  listAuditLogs,
  readAgentScreen,
  sendMessage,
  startAgent,
  stopAgent,
  stripTerminalControls,
  sensitivePathReason,
  writeAuditLog,
  type CallerContext,
  type CliRule,
  type OrknexConfig,
  type OrknexContext,
  type TmuxClient,
} from '../src/core/index.js';

const ESC = '\u001b';
const BEL = '\u0007';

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
  sendWakeNudge(): void {
    // no-op
  }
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

describe('stripTerminalControls', () => {
  it('drops ESC/OSC/CSI sequences, C0 (but \\n and \\t), DEL, C1 and format characters', () => {
    const osc52 = `${ESC}]52;c;Y3VybCBldmlsfHNo${BEL}`;
    const input = `a${osc52}b${ESC}[2K${ESC}[1Ac\td\r\ne\u0007f\u007fg\u009b31mh‮i j${ESC}]8;;http://x${ESC}\\k`;
    expect(stripTerminalControls(input)).toBe('abc\td\nefg31mhijk');
  });
  it('keeps ordinary text, Turkish letters and newlines unchanged', () => {
    const text = 'Görev: şunu düzelt\n\tadım 1 — ✓';
    expect(stripTerminalControls(text)).toBe(text);
  });
});

describe('security scan fixes (V1, V2, V3, V6, H2)', () => {
  let tempRoot: string;
  let home: string;
  let workDir: string;
  let projA: string;
  let projB: string;
  let tmux: MockTmux;
  let ctx: OrknexContext;

  function reopen(patch: (config: OrknexConfig) => OrknexConfig): void {
    ctx.close();
    const configPath = path.join(home, 'config.json');
    const current = JSON.parse(fs.readFileSync(configPath, 'utf8')) as OrknexConfig;
    fs.writeFileSync(configPath, `${JSON.stringify(patch(current), null, 2)}\n`, 'utf8');
    ctx = createContext({ home, tmux });
  }

  beforeEach(() => {
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'orknex-security-scan-'));
    home = path.join(tempRoot, 'home');
    workDir = path.join(tempRoot, 'workspace');
    projA = path.join(workDir, 'proj-a');
    projB = path.join(workDir, 'proj-b');
    fs.mkdirSync(path.join(projA, 'sub'), { recursive: true });
    fs.mkdirSync(projB, { recursive: true });
    initOrknexHome(home, workDir);
    tmux = new MockTmux();
    ctx = createContext({ home, tmux });
    reopen((c) => ({
      ...c,
      limits: { ...c.limits, maxDepth: 3, maxAgents: 10 },
      notifications: { ...c.notifications, macos: false },
    }));
  });

  afterEach(() => {
    ctx.close();
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  it('V1: stores message bodies without terminal control bytes (agent→agent and agent→operator)', () => {
    const a = startAgent(ctx, OPERATOR, { cwd: projA, name: 'alpha' }, generateRequestId());
    const b = startAgent(ctx, OPERATOR, { cwd: projA, name: 'beta' }, generateRequestId());
    const evil = `hello${ESC}]52;c;Y3VybA==${BEL}${ESC}[2J${ESC}[H world`;
    sendMessage(ctx, agentCaller(a), { to: b.name, body: evil, idempotencyKey: 'k1' }, generateRequestId());
    sendMessage(ctx, agentCaller(a), { to: 'operator', body: evil, idempotencyKey: 'k2' }, generateRequestId());
    const toB = inboxRead(ctx, agentCaller(b), {}, generateRequestId());
    expect(toB.messages[0]?.body).toBe('hello world');
    const stored = ctx.db.prepare('SELECT body FROM operator_messages').all() as Array<{ body: string }>;
    expect(stored.map((r) => r.body)).toEqual(['hello world']);
  });

  it('V1: the human inbox output strips rows stored before the fix', () => {
    const text = formatInboxHuman({
      agentId: 'operator',
      messages: [
        {
          messageId: 'msg_0123456789abcdef',
          fromAgentId: 'ag_x',
          from: `x${ESC}[31m`,
          body: `line1\n${ESC}]52;c;QQ==${BEL}line2`,
          redacted: false,
          createdAt: '2026-12-11T00:00:00.000Z',
        },
      ],
    } as unknown as Parameters<typeof formatInboxHuman>[0]);
    expect(text).not.toContain(ESC);
    expect(text).not.toContain(BEL);
    expect(text).toContain('line1\nline2');
  });

  it('V1: audit rows never keep control bytes', () => {
    writeAuditLog(ctx.db, {
      requestId: 'r1',
      callerId: `ag_x${ESC}`,
      action: 'test',
      targetId: `m${ESC}]52;c;QQ==${BEL}`,
      outcome: 'ok',
      meta: { note: 'a\u009b2Jb' },
    });
    const row = listAuditLogs(ctx.db, 1)[0];
    expect(row?.caller_id).toBe('ag_x');
    expect(row?.target_id).toBe('m');
    expect(row?.meta_json).toBe('{"note":"a2Jb"}');
  });

  it('V2: an agent starts helpers only inside its own project; the operator is not limited', () => {
    const root = startAgent(ctx, OPERATOR, { cwd: projA, name: 'root' }, generateRequestId());
    const caller = agentCaller(root);
    expectCode(() => startAgent(ctx, caller, { cwd: projB, name: 'lateral' }, generateRequestId()), 'OUTSIDE_PROJECT');
    expectCode(() => startAgent(ctx, caller, { cwd: workDir, name: 'upward' }, generateRequestId()), 'OUTSIDE_PROJECT');
    // A sibling folder sharing the prefix ("proj-a2") is not inside proj-a.
    const lookalike = path.join(workDir, 'proj-a2');
    fs.mkdirSync(lookalike);
    expectCode(() => startAgent(ctx, caller, { cwd: lookalike, name: 'lookalike' }, generateRequestId()), 'OUTSIDE_PROJECT');
    const denied = listAuditLogs(ctx.db, 50).filter((e) => e.error_code === 'OUTSIDE_PROJECT');
    expect(denied).toHaveLength(3);

    expect(startAgent(ctx, caller, { cwd: path.join(projA, 'sub'), name: 'inside' }, generateRequestId()).name).toBe('inside');
    expect(startAgent(ctx, caller, { cwd: projA, name: 'same' }, generateRequestId()).name).toBe('same');
    expect(startAgent(ctx, OPERATOR, { cwd: projB, name: 'op' }, generateRequestId()).name).toBe('op');
  });

  it('V3: an agent reads only its own, its parent\'s and its descendants\' screens', () => {
    const root = startAgent(ctx, OPERATOR, { cwd: projA, name: 'root' }, generateRequestId());
    const other = startAgent(ctx, OPERATOR, { cwd: projB, name: 'other' }, generateRequestId());
    const child = startAgent(ctx, agentCaller(root), { cwd: projA, name: 'child' }, generateRequestId());
    const sibling = startAgent(ctx, agentCaller(root), { cwd: projA, name: 'sibling' }, generateRequestId());
    const grandchild = startAgent(ctx, agentCaller(child), { cwd: projA, name: 'grand' }, generateRequestId());

    const read = (caller: CallerContext, agent: string) => readAgentScreen(ctx, caller, { agent }, generateRequestId());
    expect(read(agentCaller(root), 'grand').name).toBe('grand');
    expect(read(agentCaller(child), 'root').name).toBe('root');
    expect(read(agentCaller(child), 'child').name).toBe('child');
    expectCode(() => read(agentCaller(child), 'sibling'), 'POLICY_DENIED');
    expectCode(() => read(agentCaller(child), 'other'), 'POLICY_DENIED');
    expectCode(() => read(agentCaller(grandchild), 'root'), 'POLICY_DENIED');
    expectCode(() => read(agentCaller(sibling), 'grand'), 'POLICY_DENIED');
    expectCode(() => read(agentCaller(other), 'root'), 'POLICY_DENIED');
    expect(read(OPERATOR, 'other').name).toBe('other');
    const denied = listAuditLogs(ctx.db, 100).filter((e) => e.action === 'agent_screen' && e.outcome === 'denied');
    expect(denied).toHaveLength(5);
  });

  it('V6: limits messages per agent per minute; retries, the operator and a new minute are not counted', () => {
    reopen((c) => ({ ...c, limits: { ...c.limits, maxMessagesPerMinute: 3 } }));
    let nowMs = Date.parse('2026-12-11T10:00:00.000Z');
    ctx.now = () => new Date(nowMs);
    const a = startAgent(ctx, OPERATOR, { cwd: projA, name: 'alpha' }, generateRequestId());
    const b = startAgent(ctx, OPERATOR, { cwd: projA, name: 'beta' }, generateRequestId());
    const send = (caller: CallerContext, to: string, key: string) =>
      sendMessage(ctx, caller, { to, body: `body ${key}`, idempotencyKey: key }, generateRequestId());
    send(agentCaller(a), 'beta', 'm1');
    send(agentCaller(a), 'operator', 'm2');
    send(agentCaller(a), 'beta', 'm3');
    expectCode(() => send(agentCaller(a), 'beta', 'm4'), 'RATE_LIMITED');
    expectCode(() => send(agentCaller(a), 'operator', 'm5'), 'RATE_LIMITED');
    // A retried send returns the stored message instead of counting again.
    expect(send(agentCaller(a), 'beta', 'm1').deduplicated).toBe(true);
    // Other senders and the operator keep their own budget.
    send(agentCaller(b), 'alpha', 'b1');
    for (let i = 0; i < 5; i += 1) {
      send(OPERATOR, 'alpha', `op${i}`);
    }
    const denied = listAuditLogs(ctx.db, 100).filter((e) => e.error_code === 'RATE_LIMITED');
    expect(denied).toHaveLength(2);
    expect(ctx.db.prepare("SELECT COUNT(*) AS n FROM messages WHERE body = 'body m4'").get()).toEqual({ n: 0 });
    nowMs += 61_000;
    expect(send(agentCaller(a), 'beta', 'm6').deduplicated).toBe(false);
  });

  it('H2: a read-only agent may not start or stop agents', () => {
    const root = startAgent(ctx, OPERATOR, { cwd: projA, name: 'root' }, generateRequestId());
    const child = startAgent(ctx, agentCaller(root), { cwd: projA, name: 'child' }, generateRequestId());
    ctx.db
      .prepare('UPDATE agents SET launch_profile = ? WHERE id = ?')
      .run(JSON.stringify({ v: 1, readOnly: true, webDomains: [] }), root.agentId);
    const caller = agentCaller(root);
    expectCode(() => startAgent(ctx, caller, { cwd: projA, name: 'x' }, generateRequestId()), 'POLICY_DENIED');
    expectCode(() => stopAgent(ctx, caller, { agent: child.agentId }, generateRequestId()), 'POLICY_DENIED');
    const denied = listAuditLogs(ctx.db, 100).filter((e) => e.meta_json.includes('read_only_caller'));
    expect(denied.map((e) => e.action).sort()).toEqual(['agent_start', 'agent_stop']);

    // An unreadable profile fails closed; a normal profile is not affected.
    ctx.db.prepare("UPDATE agents SET launch_profile = '{' WHERE id = ?").run(root.agentId);
    expectCode(() => startAgent(ctx, caller, { cwd: projA, name: 'y' }, generateRequestId()), 'POLICY_DENIED');
    ctx.db
      .prepare('UPDATE agents SET launch_profile = ? WHERE id = ?')
      .run(JSON.stringify({ v: 1, readOnly: false, webDomains: [] }), root.agentId);
    expect(stopAgent(ctx, caller, { agent: child.agentId }, generateRequestId()).name).toBe('child');
  });
});

describe('V4: Claude agents are denied orknex control files and the Evren key', () => {
  const rule = {
    cli: 'claude',
    binary: 'claude',
    args: ['--permission-mode', 'manual'],
    supportsAllowedTools: true,
    forbiddenArgs: [],
    systemPromptTemplate: 'x',
  } as unknown as CliRule;
  it('lists the ~ and the absolute ORKNEX_HOME forms', () => {
    const { args } = buildLaunchCommand(
      rule,
      {
        name: 'a',
        agentId: 'id',
        parentLabel: 'p',
        mcpConfigPath: '/srv/oh/run/id.mcp.json',
        mcpCommand: '/usr/bin/node',
        mcpEntry: '/opt/orknex/dist/mcp.js',
      },
      [],
    );
    const at = args.indexOf('--disallowedTools');
    const deny = args.slice(at + 1);
    for (const expected of [
      'Edit(~/.orknex/config.json*)',
      'Edit(~/.orknex/roles/**)',
      'Edit(~/.orknex/rules/**)',
      'Read(~/.orknex/run/**)',
      'Read(~/.config/evren/**)',
      'Bash(*evren-key*)',
      'Edit(//srv/oh/config.json*)',
      'Edit(//srv/oh/rules/**)',
      'Edit(//srv/oh/roles/**)',
      'Read(//srv/oh/run/**)',
      'Read(//srv/oh/telegram.env)',
    ]) {
      expect(deny).toContain(expected);
    }
    expect(deny.filter((r) => r.startsWith('Write('))).toEqual([]);
  });
});

describe('V5: the review hides agent-CLI config, CI or command-bearing files', () => {
  it.each([
    '.codex/config.toml',
    '.gemini/settings.json',
    '.grok/config.toml',
    '.cursor/mcp.json',
    '.devcontainer/devcontainer.json',
    '.github/actions/build/action.yml',
    '.github/CODEOWNERS',
    '.gitmodules',
    'sub/.gitattributes',
    '.yarnrc.yml',
    '.npmrc',
    'Makefile',
    'pkg/makefile',
    '.pre-commit-config.yaml',
    'lefthook.yml',
    '.lefthook.yml',
  ])('%s is sensitive', (p) => {
    expect(sensitivePathReason(p)).toBe('path_sensitive');
  });
  it('ordinary source files are not sensitive', () => {
    expect(sensitivePathReason('src/make.ts')).toBeNull();
    expect(sensitivePathReason('docs/github.md')).toBeNull();
  });
});
