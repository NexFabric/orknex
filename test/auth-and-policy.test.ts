import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  OrknexError,
  authenticateAgent,
  createContext,
  generateRequestId,
  inboxAck,
  inboxRead,
  initOrknexHome,
  listAuditLogs,
  sendMessage,
  startAgent,
  stopAgent,
  stopAllAgents,
  type CallerContext,
  type Notifier,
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

class MockTmuxClient implements TmuxClient {
  public readonly sessions = new Map<string, string>();
  public readonly newSessionCalls: string[] = [];
  public readonly killSessionCalls: string[] = [];

  newSession(opts: {
    session: string;
    cwd: string;
    cols: number;
    rows: number;
    command: string;
    args: string[];
  }): void {
    this.newSessionCalls.push(opts.session);
    this.sessions.set(opts.session, IDLE_SCREEN);
  }

  hasSession(session: string): boolean {
    return this.sessions.has(session);
  }

  capturePane(session: string): string {
    return this.sessions.get(session) ?? '';
  }

  sendWakeNudge(_opts: {
    session: string;
    text: string;
    requestId: string;
    submitDelayMs: number;
  }): void {
    // No-op in policy test.
  }

  sendApprovalChoice(_session: string, _choice: 'approve' | 'deny'): void {
    throw new Error('sendApprovalChoice must not be called in this test');
  }

  killSession(session: string): void {
    this.killSessionCalls.push(session);
    this.sessions.delete(session);
  }

  attachSession(_session: string): number {
    return 0;
  }
}

class MockNotifier implements Notifier {
  public readonly notifications: Array<{ title: string; message: string }> = [];

  notify(title: string, message: string): void {
    this.notifications.push({ title, message });
  }
}

const OPERATOR: CallerContext = {
  kind: 'operator',
  id: 'operator',
  label: 'operator',
  depth: -1,
};

function readMcpCredentials(mcpConfigPath: string): { agentId: string; token: string } {
  const raw = JSON.parse(fs.readFileSync(mcpConfigPath, 'utf8')) as {
    mcpServers: {
      orknex: {
        env: {
          ORKNEX_AGENT_ID: string;
          ORKNEX_SESSION_TOKEN: string;
        };
      };
    };
  };
  return {
    agentId: raw.mcpServers.orknex.env.ORKNEX_AGENT_ID,
    token: raw.mcpServers.orknex.env.ORKNEX_SESSION_TOKEN,
  };
}

function expectOrknexError(fn: () => unknown, expectedCode: OrknexError['code']): OrknexError {
  try {
    fn();
    expect.fail(`Expected OrknexError with code ${expectedCode}`);
  } catch (err) {
    expect(err).toBeInstanceOf(OrknexError);
    const orknexErr = err as OrknexError;
    expect(orknexErr.code).toBe(expectedCode);
    return orknexErr;
  }
}

describe('auth, limits, policy, and cascade stop (§11.1 #4, #5, #11)', () => {
  let tempRoot: string;
  let home: string;
  let workDir: string;
  let tmux: MockTmuxClient;
  let notifier: MockNotifier;
  let ctx: OrknexContext;

  function setupContext(overrides?: Partial<OrknexConfig['limits']>): OrknexContext {
    ctx.close();
    const configPath = path.join(home, 'config.json');
    const current = JSON.parse(fs.readFileSync(configPath, 'utf8')) as OrknexConfig;
    const updated: OrknexConfig = {
      ...current,
      limits: {
        ...current.limits,
        ...overrides,
      },
      notifications: {
        ...current.notifications,
        macos: false,
      },
    };
    fs.writeFileSync(configPath, `${JSON.stringify(updated, null, 2)}\n`, 'utf8');
    ctx = createContext({ home, tmux, notifier });
    return ctx;
  }

  beforeEach(() => {
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'orknex-auth-policy-'));
    home = path.join(tempRoot, 'home');
    workDir = path.join(tempRoot, 'workspace');
    fs.mkdirSync(workDir, { recursive: true });
    initOrknexHome(home, workDir);
    tmux = new MockTmuxClient();
    notifier = new MockNotifier();
    ctx = createContext({ home, tmux, notifier });
  });

  afterEach(() => {
    ctx.close();
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  it('[#4] enforces token authentication, hashes tokens in SQLite, and isolates inboxes', () => {
    const agentA = startAgent(ctx, OPERATOR, { cwd: workDir, name: 'alpha' }, generateRequestId());
    const agentB = startAgent(ctx, OPERATOR, { cwd: workDir, name: 'beta' }, generateRequestId());

    const rowA = ctx.db
      .prepare('SELECT token_hash, mcp_config_path FROM agents WHERE id = ?')
      .get(agentA.agentId) as { token_hash: string; mcp_config_path: string };

    expect(rowA.token_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(rowA.token_hash).not.toContain('ork_');

    const credsA = readMcpCredentials(rowA.mcp_config_path);
    expect(credsA.agentId).toBe(agentA.agentId);
    expect(credsA.token.startsWith('ork_')).toBe(true);
    expect(rowA.token_hash).not.toBe(credsA.token);

    // Missing credentials -> AUTH_REQUIRED
    expectOrknexError(() => authenticateAgent(ctx.db, undefined, credsA.token), 'AUTH_REQUIRED');
    expectOrknexError(() => authenticateAgent(ctx.db, agentA.agentId, undefined), 'AUTH_REQUIRED');
    expectOrknexError(() => authenticateAgent(ctx.db, agentA.agentId, '   '), 'AUTH_REQUIRED');

    // Wrong token -> AUTH_INVALID
    expectOrknexError(
      () => authenticateAgent(ctx.db, agentA.agentId, 'ork_wrong_token_1234567890abcdef'),
      'AUTH_INVALID',
    );

    // Valid token -> agent caller context
    const callerA = authenticateAgent(ctx.db, agentA.agentId, credsA.token);
    expect(callerA).toEqual({
      kind: 'agent',
      id: agentA.agentId,
      label: 'alpha',
      depth: 0,
    });

    const rowB = ctx.db
      .prepare('SELECT mcp_config_path FROM agents WHERE id = ?')
      .get(agentB.agentId) as { mcp_config_path: string };
    const credsB = readMcpCredentials(rowB.mcp_config_path);
    const callerB = authenticateAgent(ctx.db, agentB.agentId, credsB.token);

    // Send message to alpha; beta must not be able to read or ack it
    const sent = sendMessage(
      ctx,
      OPERATOR,
      { to: agentA.agentId, body: 'secret mission for alpha', idempotencyKey: 'msg-alpha-1' },
      generateRequestId(),
    );

    // inboxRead ignores asAgent for agent callers (returns caller's own inbox)
    const betaRead = inboxRead(ctx, callerB, { limit: 20 }, generateRequestId(), {
      asAgent: agentA.agentId,
    });
    expect(betaRead.agentId).toBe(agentB.agentId);
    expect(betaRead.messages).toHaveLength(0);

    // inboxAck strictly rejects another agent's message with POLICY_DENIED
    expectOrknexError(
      () =>
        inboxAck(ctx, callerB, { messageId: sent.messageId }, generateRequestId(), {
          asAgent: agentA.agentId,
        }),
      'POLICY_DENIED',
    );

    // Alpha can read and ack its own message
    const alphaRead = inboxRead(ctx, callerA, { limit: 20 }, generateRequestId());
    expect(alphaRead.messages).toHaveLength(1);
    expect(alphaRead.messages[0]?.messageId).toBe(sent.messageId);

    const acked = inboxAck(ctx, callerA, { messageId: sent.messageId }, generateRequestId());
    expect(acked).toEqual({ messageId: sent.messageId, status: 'acked', alreadyAcked: false });

    // Stopped agent token -> AUTH_INVALID
    stopAgent(ctx, OPERATOR, { agent: agentA.agentId }, generateRequestId());
    expectOrknexError(() => authenticateAgent(ctx.db, agentA.agentId, credsA.token), 'AUTH_INVALID');

    // Dead agent token -> AUTH_INVALID
    ctx.db.prepare("UPDATE agents SET status = 'dead' WHERE id = ?").run(agentB.agentId);
    expectOrknexError(() => authenticateAgent(ctx.db, agentB.agentId, credsB.token), 'AUTH_INVALID');
  });

  it('[#5] enforces maxDepth, maxAgents, active name uniqueness, and stop authorization', () => {
    setupContext({ maxDepth: 2, maxAgents: 4 });

    const root = startAgent(ctx, OPERATOR, { cwd: workDir, name: 'root' }, generateRequestId());
    const rootCaller: CallerContext = {
      kind: 'agent',
      id: root.agentId,
      label: root.name,
      depth: root.depth,
    };

    // Duplicate active name rejected with NAME_CONFLICT
    expectOrknexError(
      () => startAgent(ctx, OPERATOR, { cwd: workDir, name: 'root' }, generateRequestId()),
      'NAME_CONFLICT',
    );

    const childA = startAgent(
      ctx,
      rootCaller,
      { cwd: workDir, name: 'child-a' },
      generateRequestId(),
    );
    expect(childA.depth).toBe(1);
    expect(childA.parentId).toBe(root.agentId);

    const childB = startAgent(
      ctx,
      rootCaller,
      { cwd: workDir, name: 'child-b' },
      generateRequestId(),
    );

    const childACaller: CallerContext = {
      kind: 'agent',
      id: childA.agentId,
      label: childA.name,
      depth: childA.depth,
    };

    const grandchild = startAgent(
      ctx,
      childACaller,
      { cwd: workDir, name: 'grandchild' },
      generateRequestId(),
    );
    expect(grandchild.depth).toBe(2);

    // Depth 3 exceeds maxDepth=2
    const grandchildCaller: CallerContext = {
      kind: 'agent',
      id: grandchild.agentId,
      label: grandchild.name,
      depth: grandchild.depth,
    };
    expectOrknexError(
      () =>
        startAgent(
          ctx,
          grandchildCaller,
          { cwd: workDir, name: 'too-deep' },
          generateRequestId(),
        ),
      'LIMIT_EXCEEDED',
    );

    // Active count is now 4 (root, child-a, child-b, grandchild) -> maxAgents=4 reached
    expectOrknexError(
      () => startAgent(ctx, OPERATOR, { cwd: workDir, name: 'fifth' }, generateRequestId()),
      'LIMIT_EXCEEDED',
    );

    // agent_stop on self, sibling, and parent rejected with POLICY_DENIED
    expectOrknexError(
      () => stopAgent(ctx, childACaller, { agent: childA.agentId }, generateRequestId()),
      'POLICY_DENIED',
    );
    expectOrknexError(
      () => stopAgent(ctx, childACaller, { agent: childB.agentId }, generateRequestId()),
      'POLICY_DENIED',
    );
    expectOrknexError(
      () => stopAgent(ctx, childACaller, { agent: root.agentId }, generateRequestId()),
      'POLICY_DENIED',
    );

    // Parent stopping direct child succeeds
    const stopChildB = stopAgent(ctx, rootCaller, { agent: childB.agentId }, generateRequestId());
    expect(stopChildB.status).toBe('stopped');
    expect(stopChildB.alreadyStopped).toBe(false);
  });

  it('[#11] cascade stops depth-2 grandchild bottom-up before depth-1 child, unlinks both mcp.json, and audits both', () => {
    const root = startAgent(ctx, OPERATOR, { cwd: workDir, name: 'root' }, generateRequestId());
    const rootCaller: CallerContext = {
      kind: 'agent',
      id: root.agentId,
      label: root.name,
      depth: root.depth,
    };

    const child = startAgent(
      ctx,
      rootCaller,
      { cwd: workDir, name: 'child' },
      generateRequestId(),
    );
    const childCaller: CallerContext = {
      kind: 'agent',
      id: child.agentId,
      label: child.name,
      depth: child.depth,
    };

    const grandchild = startAgent(
      ctx,
      childCaller,
      { cwd: workDir, name: 'grandchild' },
      generateRequestId(),
    );

    const rows = ctx.db
      .prepare('SELECT id, tmux_session, mcp_config_path FROM agents WHERE id IN (?, ?, ?)')
      .all(root.agentId, child.agentId, grandchild.agentId) as Array<{
      id: string;
      tmux_session: string;
      mcp_config_path: string;
    }>;
    const byId = new Map(rows.map((r) => [r.id, r]));

    const rootRow = byId.get(root.agentId);
    const childRow = byId.get(child.agentId);
    const grandchildRow = byId.get(grandchild.agentId);
    expect(rootRow).toBeDefined();
    expect(childRow).toBeDefined();
    expect(grandchildRow).toBeDefined();

    expect(fs.existsSync(childRow!.mcp_config_path)).toBe(true);
    expect(fs.existsSync(grandchildRow!.mcp_config_path)).toBe(true);

    const stopReqId = generateRequestId();
    const stopRes = stopAgent(ctx, rootCaller, { agent: child.agentId }, stopReqId);

    expect(stopRes).toEqual({
      agentId: child.agentId,
      name: 'child',
      status: 'stopped',
      alreadyStopped: false,
      stoppedDescendants: ['grandchild'],
    });

    // Bottom-up kill order: grandchild tmux session killed before child tmux session
    expect(tmux.killSessionCalls).toEqual([
      grandchildRow!.tmux_session,
      childRow!.tmux_session,
    ]);
    expect(tmux.hasSession(grandchildRow!.tmux_session)).toBe(false);
    expect(tmux.hasSession(childRow!.tmux_session)).toBe(false);
    expect(tmux.hasSession(rootRow!.tmux_session)).toBe(true);

    // Both mcp.json files unlinked; root untouched
    expect(fs.existsSync(grandchildRow!.mcp_config_path)).toBe(false);
    expect(fs.existsSync(childRow!.mcp_config_path)).toBe(false);
    expect(fs.existsSync(rootRow!.mcp_config_path)).toBe(true);

    // Both DB rows marked stopped
    const statuses = ctx.db
      .prepare('SELECT id, status FROM agents WHERE id IN (?, ?)')
      .all(child.agentId, grandchild.agentId) as Array<{ id: string; status: string }>;
    for (const row of statuses) {
      expect(row.status).toBe('stopped');
    }

    // Audit log entries written for both in bottom-up order
    const audits = listAuditLogs(ctx.db, 20)
      .filter((a) => a.request_id === stopReqId && a.action === 'agent_stop')
      .reverse();
    expect(audits).toHaveLength(2);
    expect(audits[0]?.target_id).toBe(grandchild.agentId);
    expect(audits[0]?.outcome).toBe('ok');
    expect(JSON.parse(audits[0]!.meta_json)).toMatchObject({
      name: 'grandchild',
      cascadeRootId: child.agentId,
    });
    expect(audits[1]?.target_id).toBe(child.agentId);
    expect(audits[1]?.outcome).toBe('ok');
    expect(JSON.parse(audits[1]!.meta_json)).toMatchObject({
      name: 'child',
      cascadeRootId: null,
    });
  });

  it('prunes dead tmux sessions on startAgent and stops all active agents via stopAllAgents', () => {
    ctx = setupContext({ maxAgents: 2 });

    const first = startAgent(ctx, OPERATOR, { cwd: workDir, name: 'orkagent1' }, generateRequestId());
    const second = startAgent(ctx, OPERATOR, { cwd: workDir, name: 'orkagent2' }, generateRequestId());
    const firstRow = ctx.db
      .prepare('SELECT tmux_session, mcp_config_path FROM agents WHERE id = ?')
      .get(first.agentId) as { tmux_session: string; mcp_config_path: string };

    // Simulate orkagent1's underlying tmux session exiting without `ork stop`.
    tmux.killSession(firstRow.tmux_session);

    // maxAgents=2 and name='orkagent1' would both fail if dead sessions were not pruned first.
    const restarted = startAgent(
      ctx,
      OPERATOR,
      { cwd: workDir, name: 'orkagent1' },
      generateRequestId(),
    );
    expect(restarted.name).toBe('orkagent1');
    expect(fs.existsSync(firstRow.mcp_config_path)).toBe(false);
    const deadRow = ctx.db
      .prepare('SELECT status FROM agents WHERE id = ?')
      .get(first.agentId) as { status: string };
    expect(deadRow.status).toBe('dead');

    // Non-operator caller cannot call stopAllAgents.
    const agentCaller: CallerContext = {
      kind: 'agent',
      id: second.agentId,
      label: 'orkagent2',
      depth: 0,
    };
    expect(() => stopAllAgents(ctx, agentCaller, generateRequestId())).toThrowError(OrknexError);
    try {
      stopAllAgents(ctx, agentCaller, generateRequestId());
    } catch (err) {
      expect((err as OrknexError).code).toBe('POLICY_DENIED');
    }

    // Kill orkagent2's tmux directly and verify stopAllAgents prunes dead + stops active.
    const secondRow = ctx.db
      .prepare('SELECT tmux_session, mcp_config_path FROM agents WHERE id = ?')
      .get(second.agentId) as { tmux_session: string; mcp_config_path: string };
    tmux.killSession(secondRow.tmux_session);

    const stopAllRes = stopAllAgents(ctx, OPERATOR, generateRequestId());
    expect(stopAllRes.markedDead).toEqual([second.agentId]);
    expect(stopAllRes.totalStopped).toBe(1);
    expect(stopAllRes.stopped).toEqual([
      {
        agentId: restarted.agentId,
        name: 'orkagent1',
        stoppedDescendants: [],
      },
    ]);
    expect(fs.existsSync(secondRow.mcp_config_path)).toBe(false);
    const activeRemaining = ctx.db
      .prepare("SELECT COUNT(*) AS count FROM agents WHERE status NOT IN ('stopped', 'dead')")
      .get() as { count: number };
    expect(activeRemaining.count).toBe(0);
  });
});
