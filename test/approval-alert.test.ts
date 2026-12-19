import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  createContext,
  generateRequestId,
  initOrknexHome,
  listAgents,
  sendMessage,
  startAgent,
  type CallerContext,
  type OrknexContext,
  type TmuxClient,
} from '../src/core/index.js';


const IDLE = `${'─'.repeat(30)}\n❯ \n${'─'.repeat(30)}\n  ? for shortcuts`;
class MockTmux implements TmuxClient {
  public readonly sessions = new Map<string, string>();
  public readonly nudges: string[] = [];
  newSession(opts: { session: string }): void {
    this.sessions.set(opts.session, IDLE);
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
  sendApprovalChoice(): void {
    throw new Error('no keys in this test');
  }
  killSession(session: string): void {
    this.sessions.delete(session);
  }
  attachSession(): number {
    return 0;
  }
}

const OPERATOR: CallerContext = { kind: 'operator', id: 'operator', label: 'operator', depth: -1 };
const APPROVAL = [
  'Allow the orknex MCP server to run tool "agent_start"?',
  '› 1. Allow once',
  '  2. Deny',
  '  enter to submit | esc to cancel',
].join('\n');
const WORKING = 'Working (9s • esc to interrupt)\n› \n  ? for shortcuts\nx\ny\nz';

describe('parent alert for a stuck approval', () => {
  let root: string;
  let work: string;
  let tmux: MockTmux;
  let ctx: OrknexContext;
  let nowMs: number;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'orknex-alert-'));
    work = path.join(root, 'work');
    fs.mkdirSync(work, { recursive: true });
    initOrknexHome(path.join(root, 'home'), work);
    tmux = new MockTmux();
    nowMs = Date.parse('2026-11-26T10:00:00Z');
    ctx = createContext({
      home: path.join(root, 'home'),
      tmux,
      notifier: { notify: () => undefined },
      now: () => new Date(nowMs),
    });
  });
  afterEach(() => {
    ctx.close();
    fs.rmSync(root, { recursive: true, force: true });
  });

  const tick = (): void => {
    listAgents(ctx, OPERATOR, {}, generateRequestId());
  };
  const sessionOf = (name: string): string =>
    (ctx.db.prepare('SELECT tmux_session FROM agents WHERE name = ?').get(name) as { tmux_session: string }).tmux_session;
  const alerts = (parentId: string) =>
    (ctx.db
      .prepare("SELECT body FROM messages WHERE from_key = 'system' AND to_agent_id = ? AND body LIKE '%waiting for an approval%'")
      .all(parentId) as Array<{ body: string }>).map((m) => m.body);

  function family(): { orchId: string; child: string } {
    const orch = startAgent(ctx, OPERATOR, { cwd: work, name: 'orch' }, generateRequestId());
    const oc: CallerContext = { kind: 'agent', id: orch.agentId, label: 'orch', depth: 0 };
    startAgent(ctx, oc, { cwd: work, name: 'child', cli: 'codex' }, generateRequestId());
    nowMs += 60_000;
    tick();
    return { orchId: orch.agentId, child: sessionOf('child') };
  }

  it('waits for the debounce, then delivers exactly one alert with name, cli, duration and prompt line', () => {
    const { orchId, child } = family();
    tmux.sessions.set(child, APPROVAL);
    tick(); // enters waiting_approval
    nowMs += 10_000;
    tick();
    expect(alerts(orchId)).toHaveLength(0); // inside the 20 s debounce
    nowMs += 11_000;
    tick();
    const sent = alerts(orchId);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain('child (codex)');
    expect(sent[0]).toContain('21 s');
    expect(sent[0]).toContain('Allow the orknex MCP server to run tool');
    const row = ctx.db.prepare("SELECT wake_status FROM messages WHERE body LIKE '%waiting for an approval%'").get() as { wake_status: string };
    expect(row.wake_status).toBe('deferred_busy'); // woken by the normal reconcile, nothing typed into the child
    nowMs += 120_000;
    tick();
    tick();
    expect(alerts(orchId)).toHaveLength(1); // single delivery per episode
    expect(tmux.nudges).not.toContain(child);
  });

  it('does not alert when the child leaves waiting_approval before the debounce', () => {
    const { orchId, child } = family();
    tmux.sessions.set(child, APPROVAL);
    tick();
    nowMs += 15_000;
    tmux.sessions.set(child, WORKING);
    tick();
    nowMs += 30_000;
    tick();
    expect(alerts(orchId)).toHaveLength(0);
  });

  it('alerts again only after the child left waiting_approval and re-entered it', () => {
    const { orchId, child } = family();
    tmux.sessions.set(child, APPROVAL);
    tick();
    nowMs += 25_000;
    tick();
    expect(alerts(orchId)).toHaveLength(1);
    tmux.sessions.set(child, WORKING);
    nowMs += 5_000;
    tick();
    tmux.sessions.set(child, APPROVAL);
    nowMs += 5_000;
    tick();
    nowMs += 10_000;
    tick();
    expect(alerts(orchId)).toHaveLength(1); // re-entered, still inside the debounce
    nowMs += 15_000;
    tick();
    expect(alerts(orchId)).toHaveLength(2);
  });

  it('keeps current behaviour when the parent is the operator', () => {
    startAgent(ctx, OPERATOR, { cwd: work, name: 'solo', cli: 'codex' }, generateRequestId());
    nowMs += 60_000;
    tick();
    tmux.sessions.set(sessionOf('solo'), APPROVAL);
    tick();
    nowMs += 60_000;
    tick();
    expect(ctx.db.prepare("SELECT COUNT(*) AS n FROM messages WHERE body LIKE '%waiting for an approval%'").get()).toEqual({ n: 0 });
  });

  it('honours limits.approvalAlertSec and redacts secrets in the quoted line', () => {
    ctx.config.limits.approvalAlertSec = 5;
    const { orchId, child } = family();
    tmux.sessions.set(child, 'Allow the tool with sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789ABCD?\n› 1. Allow once\n  enter to submit | esc to cancel');
    tick();
    nowMs += 6_000;
    tick();
    const sent = alerts(orchId);
    expect(sent).toHaveLength(1);
    expect(sent[0]).not.toContain('sk-ant-api03');
  });

  it('agent_start readOnly is refused for grok', () => {
    expect(() =>
      startAgent(ctx, OPERATOR, { cwd: work, name: 'g', cli: 'grok', readOnly: true }, generateRequestId()),
    ).toThrow(/not supported for cli "grok"/);
  });
});
