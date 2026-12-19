import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  addTask,
  agyLogPath,
  recordCodexSessionId,
  buildLaunchCommand,
  finishTask,
  listTasks,
  countResumableAgents,
  listResumableAgents,
  createContext,
  deliverReadyTasks,
  forbiddenModeOnScreen,
  generateRequestId,
  initOrknexHome,
  loadCliRule,
  OrknexError,
  reconcileAndWake,
  resumeAgents,
  sendMessage,
  setClaudeMode,
  setUiLanguage,
  startAgent,
  stopAgent,
  type AgentRow,
  type CallerContext,
  type OrknexContext,
  type TmuxClient,
} from '../src/core/index.js';

const OPERATOR: CallerContext = { kind: 'operator', id: 'operator', label: 'operator', depth: -1 };
const FAST = { verifyTimeoutMs: 20, pollMs: 1 };
const CLI_PATH = path.resolve('dist/cli.js');
const UUID = '0f8fad5b-d9cb-469f-a165-70867728950e';

const claudeScreen = (mode: string, history = ''): string =>
  [
    history,
    '──────────────────────────────────────────────────',
    '❯ ',
    '──────────────────────────────────────────────────',
    `  ⏸ ${mode} · ? for shortcuts`,
  ].join('\n');

class FakeTmux implements TmuxClient {
  readonly sessions = new Map<string, string>();
  readonly launches: Array<{ session: string; cwd: string; args: string[] }> = [];
  readonly nudged: string[] = [];
  screen = claudeScreen('manual mode on');
  /** The next launches exit immediately (as `--resume` with an unknown id does). */
  exitOnLaunch = false;

  newSession(opts: { session: string; cwd: string; args: string[] }): void {
    this.launches.push({ session: opts.session, cwd: opts.cwd, args: opts.args });
    if (!this.exitOnLaunch) this.sessions.set(opts.session, this.screen);
  }
  hasSession(session: string): boolean {
    return this.sessions.has(session);
  }
  capturePane(session: string): string {
    return this.sessions.get(session) ?? '';
  }
  sendWakeNudge(opts: { session: string }): void {
    this.nudged.push(opts.session);
  }
  sendApprovalChoice(): void {
    throw new Error('resume must never press a key');
  }
  killSession(session: string): void {
    this.sessions.delete(session);
  }
  attachSession(): number {
    return 0;
  }
}

const flagValue = (args: string[], flag: string): string | undefined =>
  args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined;

describe('orknex resume', () => {
  let tempRoot: string;
  let home: string;
  let project: string;
  let tmux: FakeTmux;
  let ctx: OrknexContext;

  const open = (): OrknexContext => createContext({ home, tmux, notifier: { notify: () => {} } });
  const row = (id: string): AgentRow => ctx.db.prepare('SELECT * FROM agents WHERE id = ?').get(id) as AgentRow;
  const start = (input: Record<string, unknown>, caller: CallerContext = OPERATOR) =>
    startAgent(ctx, caller, { cwd: project, ...input }, generateRequestId());
  const asAgent = (a: { agentId: string; name: string; depth: number }): CallerContext => ({
    kind: 'agent',
    id: a.agentId,
    label: a.name,
    depth: a.depth,
  });
  /** What a reboot looks like: every tmux session is gone and the next reconcile notices. */
  const reboot = (): void => {
    tmux.sessions.clear();
    reconcileAndWake(ctx, generateRequestId());
  };
  const resume = (target: { agent: string } | { all: true }) =>
    resumeAgents(ctx, OPERATOR, target, generateRequestId(), FAST);

  beforeEach(() => {
    tempRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'orknex-resume-')));
    home = path.join(tempRoot, 'home');
    project = path.join(tempRoot, 'project');
    fs.mkdirSync(project);
    initOrknexHome(home, tempRoot);
    // Never look at the developer's real Claude conversations.
    process.env.CLAUDE_CONFIG_DIR = path.join(tempRoot, 'claude');
    tmux = new FakeTmux();
    ctx = open();
  });

  afterEach(() => {
    ctx.close();
    delete process.env.CLAUDE_CONFIG_DIR;
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  it('records the session id, launch profile and end reason', () => {
    const a = start({ name: 'w1', model: 'sonnet' });
    const saved = row(a.agentId);
    expect(flagValue(tmux.launches[0]!.args, '--session-id')).toBe(saved.cli_session_id);
    expect(JSON.parse(saved.launch_profile!)).toEqual({ v: 1, readOnly: false, webDomains: [], model: 'sonnet', claudeMode: 'manual' });
    stopAgent(ctx, OPERATOR, { agent: 'w1', reason: 'terminal_closed' }, generateRequestId());
    expect(row(a.agentId).end_reason).toBe('terminal_closed');
    const g = start({ name: 'g1', cli: 'grok' });
    expect(flagValue(tmux.launches[1]!.args, '--session-id')).toBe(row(g.agentId).cli_session_id);
    const c = start({ name: 'c1', cli: 'codex' });
    expect(row(c.agentId).cli_session_id).toBeNull();
  });

  it('resumes the same conversation as a new agent and leaves the old row ended', () => {
    const a = start({ name: 'w1', model: 'sonnet' });
    sendMessage(ctx, OPERATOR, { to: 'w1', body: 'run the report', idempotencyKey: 't1' }, generateRequestId());
    reboot();
    expect(countResumableAgents(ctx)).toBe(1);
    expect(listResumableAgents(ctx)).toEqual(['w1 (claude)']);

    const result = resume({ agent: 'w1' });
    const [back] = result.resumed;
    expect(back).toMatchObject({ name: 'w1', resumedFrom: a.agentId, modeVerified: true, unfinishedTasks: 1 });
    expect(back!.agentId).not.toBe(a.agentId);
    const args = tmux.launches.at(-1)!.args;
    expect(flagValue(args, '--resume')).toBe(row(a.agentId).cli_session_id);
    expect(flagValue(args, '--model')).toBe('sonnet');
    expect(args).not.toContain('--session-id');
    expect(row(a.agentId).status).toBe('dead');
    expect(row(back!.agentId).cli_session_id).toBe(row(a.agentId).cli_session_id);
    const note = ctx.db.prepare('SELECT from_key, body FROM messages WHERE to_agent_id = ?').get(back!.agentId) as {
      from_key: string;
      body: string;
    };
    expect(note.from_key).toBe('system');
    expect(note.body).toContain('run the report');
    expect(tmux.nudged.at(-1)).toBe(row(back!.agentId).tmux_session);
    expect(countResumableAgents(ctx)).toBe(0);
    expect(() => resume({ agent: 'w1' })).toThrow(/zaten açık/);
    expect(() => resume({ agent: a.agentId })).toThrow(/zaten geri getirildi/);
    expect(resume({ all: true }).resumed).toEqual([]);
  });

  it('--all restores a whole tree root-first with new parent ids, skipping manual stops', () => {
    const boss = start({ name: 'boss' });
    const kid = start({ name: 'kid' }, asAgent(boss));
    start({ name: 'gone' });
    stopAgent(ctx, OPERATOR, { agent: 'gone' }, generateRequestId());
    tmux.screen = claudeScreen('manual mode on');
    reboot();
    setClaudeMode(home, 'child', 'manual');
    ctx.close();
    ctx = open();

    expect(countResumableAgents(ctx)).toBe(2);
    expect(() => resume({ agent: kid.agentId })).toThrow(/önce üst ajanı/);
    const result = resume({ all: true });
    expect(result.resumed.map((r) => r.name)).toEqual(['boss', 'kid']);
    const [newBoss, newKid] = result.resumed;
    expect(row(newKid!.agentId).parent_id).toBe(newBoss!.agentId);
    expect(row(newKid!.agentId).depth).toBe(1);
  });

  it('uses the mode configured now and accepts "auto mode on" only when configured', () => {
    start({ name: 'w1' });
    reboot();
    setClaudeMode(home, 'root', 'auto');
    ctx.close();
    ctx = open();
    tmux.screen = claudeScreen('auto mode on');
    expect(resume({ agent: 'w1' }).resumed[0]?.modeVerified).toBe(true);
    expect(flagValue(tmux.launches.at(-1)!.args, '--permission-mode')).toBe('auto');
  });

  it.each(['auto mode on', 'accept edits on', 'bypass permissions on'])(
    'kills a resumed agent that shows "%s" while manual is configured, and stays resumable',
    (mode) => {
      const a = start({ name: 'w1' });
      reboot();
      tmux.screen = claudeScreen(mode);
      expect(() => resume({ agent: 'w1' })).toThrow(/izin verilmeyen modda/);
      expect(tmux.sessions.size).toBe(0);
      expect(tmux.nudged).toEqual([]);
      tmux.screen = claudeScreen('manual mode on');
      expect(resume({ agent: 'w1' }).resumed[0]?.resumedFrom).toBe(a.agentId);
    },
  );

  it('reads only the footer, not the old conversation', () => {
    expect(forbiddenModeOnScreen('claude', 'manual', claudeScreen('manual mode on', 'it said accept edits on'))).toBeNull();
    expect(forbiddenModeOnScreen('claude', 'auto', claudeScreen('bypass permissions on'))).toBe('bypass permissions on');
    expect(forbiddenModeOnScreen('grok', 'default', '│ ❯ │\n╰──── Grok 4.7 · always-approve ─╯')).toBe('always-approve');
  });

  it('sends tasks kept ready for the stopped agent to its verified successor', () => {
    start({ name: 'w1' });
    const tA = addTask(ctx, OPERATOR, { title: 'A', to: 'w1' }, generateRequestId()).task;
    const tB = addTask(ctx, OPERATOR, { title: 'B', to: 'w1', after: [tA.id] }, generateRequestId()).task;
    reboot();
    finishTask(ctx, OPERATOR, tA.id, generateRequestId());
    expect(listTasks(ctx).tasks.find((t) => t.id === tB.id)).toMatchObject({ status: 'ready', agentActive: false });

    const result = resume({ agent: 'w1' });
    const back = result.resumed[0]!;
    expect(result.taskDeliveries).toEqual([expect.objectContaining({ taskId: tB.id, outcome: 'sent' })]);
    expect(listTasks(ctx).tasks.find((t) => t.id === tB.id)).toMatchObject({ status: 'sent', agentId: back.agentId });
  });

  it('an unverified resume sends no task, but the list shows the successor as active', () => {
    start({ name: 'w1' });
    const tA = addTask(ctx, OPERATOR, { title: 'A', to: 'w1' }, generateRequestId()).task;
    const tB = addTask(ctx, OPERATOR, { title: 'B', to: 'w1', after: [tA.id] }, generateRequestId()).task;
    reboot();
    finishTask(ctx, OPERATOR, tA.id, generateRequestId());
    tmux.screen = ' Resume from summary?\n ❯ 1. Yes\n   2. No\n Enter to confirm · Esc to cancel';
    const result = resume({ agent: 'w1' });
    expect(result.resumed[0]?.modeVerified).toBe(false);
    expect(result.taskDeliveries).toEqual([]);
    expect(listTasks(ctx).tasks.find((t) => t.id === tB.id)).toMatchObject({
      status: 'ready',
      agentActive: true,
      agentName: 'w1',
      blockedReason: null,
    });
  });

  it('in a mixed batch only the verified successor gets work; the other waits until reconcile sees its mode', () => {
    start({ name: 'w1' });
    start({ name: 'w2' });
    const t1 = addTask(ctx, OPERATOR, { title: 'A1', to: 'w1' }, generateRequestId()).task;
    const t1b = addTask(ctx, OPERATOR, { title: 'B1', to: 'w1', after: [t1.id] }, generateRequestId()).task;
    const t2 = addTask(ctx, OPERATOR, { title: 'A2', to: 'w2' }, generateRequestId()).task;
    const t2b = addTask(ctx, OPERATOR, { title: 'B2', to: 'w2', after: [t2.id] }, generateRequestId()).task;
    reboot();
    finishTask(ctx, OPERATOR, t1.id, generateRequestId());
    finishTask(ctx, OPERATOR, t2.id, generateRequestId());

    // w1 comes back in its manual mode; w2's screen is still a startup question when the check ends.
    const launch = tmux.newSession.bind(tmux);
    tmux.newSession = (opts) => {
      launch(opts);
      tmux.screen = ' Resume from summary?\n ❯ 1. Yes\n   2. No\n Enter to confirm · Esc to cancel';
    };
    const result = resume({ all: true });
    const byName = new Map(result.resumed.map((r) => [r.name, r]));
    expect(byName.get('w1')?.modeVerified).toBe(true);
    expect(byName.get('w2')?.modeVerified).toBe(false);
    expect(result.taskDeliveries).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ taskId: t1b.id, outcome: 'sent' }),
        expect.objectContaining({ taskId: t2b.id, outcome: 'kept_ready', reason: 'RESUME_UNVERIFIED' }),
      ]),
    );
    const w2 = byName.get('w2')!;
    const w2Session = row(w2.agentId).tmux_session;
    expect(row(w2.agentId).resume_pending_mode).toBe('manual');
    // An idle box that shows a looser mode than asked never verifies, and nothing wakes it.
    tmux.sessions.set(w2Session, claudeScreen('auto mode on'));
    reconcileAndWake(ctx, generateRequestId());
    expect(row(w2.agentId).resume_pending_mode).toBe('manual'); // a looser mode never verifies
    expect(tmux.nudged).not.toContain(w2Session);

    // The expected mode shows up: verified, the waiting note wakes it and the task goes out.
    tmux.sessions.set(w2Session, claudeScreen('manual mode on'));
    reconcileAndWake(ctx, generateRequestId());
    expect(row(w2.agentId).resume_pending_mode).toBeNull();
    expect(tmux.nudged).toContain(w2Session);
    expect(deliverReadyTasks(ctx, OPERATOR, generateRequestId())).toEqual([
      expect.objectContaining({ taskId: t2b.id, outcome: 'sent' }),
    ]);
  });

  it('does not wake an agent whose mode could not be read', () => {
    start({ name: 'w1' });
    reboot();
    tmux.screen = ' Resume from summary?\n ❯ 1. Yes\n   2. No\n Enter to confirm · Esc to cancel';
    expect(resume({ agent: 'w1' }).resumed[0]?.modeVerified).toBe(false);
    expect(tmux.nudged).toEqual([]);
  });

  /** What Claude leaves on disk once the first message was sent. */
  const saveConversation = (agentId: string): void => {
    const dir = path.join(process.env.CLAUDE_CONFIG_DIR!, 'projects', '-some-folder');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${row(agentId).cli_session_id}.jsonl`), '{}\n');
  };

  it('keeps offering an agent with a saved conversation after it exits at once', () => {
    const a = start({ name: 'w1' });
    saveConversation(a.agentId);
    reboot();
    tmux.exitOnLaunch = true;
    expect(() => resume({ agent: 'w1' })).toThrow(/açılır açılmaz kapandı/);
    expect(countResumableAgents(ctx)).toBe(1);
  });

  it('keeps offering it when the conversation folder cannot be read', () => {
    start({ name: 'w1' });
    reboot();
    tmux.exitOnLaunch = true;
    expect(() => resume({ agent: 'w1' })).toThrow(/açılır açılmaz kapandı/);
    expect(countResumableAgents(ctx)).toBe(1);
  });

  it('stops offering an agent that was closed before its first message', () => {
    fs.mkdirSync(path.join(process.env.CLAUDE_CONFIG_DIR!, 'projects'), { recursive: true });
    const a = start({ name: 'w1' });
    reboot();
    tmux.exitOnLaunch = true;
    const result = resume({ all: true });
    expect(result.skipped).toEqual([{ name: 'w1', reason: expect.stringContaining('kayıtlı konuşması yok') }]);
    expect(countResumableAgents(ctx)).toBe(0);
    expect(resume({ all: true })).toEqual({ resumed: [], skipped: [], taskDeliveries: [] });
    const launches = tmux.launches.length;
    setUiLanguage('en');
    try {
      expect(() => resume({ agent: 'w1' })).toThrow(/no saved conversation/);
    } finally {
      setUiLanguage('tr');
    }
    expect(tmux.launches.length).toBe(launches);

    // If the conversation turns out to exist after all, resuming by name works again.
    saveConversation(a.agentId);
    tmux.exitOnLaunch = false;
    expect(resume({ agent: 'w1' }).resumed[0]?.resumedFrom).toBe(a.agentId);
  });

  it('keeps the read-only profile and manual mode', () => {
    start({ name: 'ro', readOnly: true, webDomains: ['example.com'] });
    reboot();
    setClaudeMode(home, 'root', 'auto');
    ctx.close();
    ctx = open();
    resume({ agent: 'ro' });
    const args = tmux.launches.at(-1)!.args;
    expect(flagValue(args, '--permission-mode')).toBe('manual');
    expect(args).toContain('WebFetch(domain:example.com)');
    expect(args.slice(args.indexOf('--disallowedTools'))).toContain('Bash');
  });

  it('refuses other CLIs, rows without a record, and non-operators', () => {
    start({ name: 'm1', cli: 'muse' });
    const old = start({ name: 'old1' });
    reboot();
    ctx.db.prepare('UPDATE agents SET cli_session_id = NULL, launch_profile = NULL WHERE id = ?').run(old.agentId);
    expect(() => resume({ agent: 'm1' })).toThrow(/muse için devam etme henüz desteklenmiyor/);
    expect(() => resume({ agent: 'old1' })).toThrow(/oturum kaydı yok/);
    expect(resume({ all: true }).skipped.map((s) => s.name)).toEqual(['m1']);
    expect(() =>
      resumeAgents(ctx, { kind: 'agent', id: 'agt_x', label: 'x', depth: 0 }, { all: true }, generateRequestId()),
    ).toThrow(OrknexError);
  });

  it('puts a removed worktree back on its branch', () => {
    const git = (...args: string[]) => execFileSync('git', ['-C', project, ...args], { encoding: 'utf8' });
    git('init', '-q');
    git('-c', 'user.email=t@example.com', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'init');
    const a = start({ name: 'w1', worktree: true });
    reboot();
    expect(fs.existsSync(a.worktreePath!)).toBe(false);

    const [back] = resume({ agent: 'w1' }).resumed;
    expect(back!.cwd).toBe(a.worktreePath);
    expect(execFileSync('git', ['-C', back!.cwd, 'branch', '--show-current'], { encoding: 'utf8' }).trim()).toBe(
      a.worktreeBranch,
    );
    // Stopping the old, ended row must not delete the folder the new agent works in.
    stopAgent(ctx, OPERATOR, { agent: a.agentId }, generateRequestId());
    expect(fs.existsSync(a.worktreePath!)).toBe(true);
  });

  it('passes only an exact UUID and refuses session flags from rule files', () => {
    const params = {
      name: 'w',
      agentId: 'agt_x',
      parentLabel: 'operator',
      mcpConfigPath: '/tmp/orknex-home/run/agt_x.mcp.json',
      mcpCommand: '/usr/local/bin/node',
      mcpEntry: '/opt/orknex/dist/mcp.js',
    };
    for (const cli of ['claude', 'grok']) {
      const rule = loadCliRule(cli);
      expect(buildLaunchCommand(rule, { ...params, resumeSessionId: UUID }, []).args.slice(-2)).toEqual(['--resume', UUID]);
      expect(() => buildLaunchCommand(rule, { ...params, resumeSessionId: 'latest' }, [])).toThrow(/UUID/);
      for (const extra of ['--resume', '--continue', '-c', '-r', `-r${UUID}`, '--session-id', '--fork-session']) {
        expect(() => buildLaunchCommand({ ...rule, args: [...rule.args, extra] }, params, [])).toThrow(OrknexError);
      }
    }
    const grok = loadCliRule('grok');
    expect(() => buildLaunchCommand({ ...grok, args: [...grok.args, '--restore-code'] }, params, [])).toThrow(OrknexError);
    // codex and agy pick their own ids: they take one only to resume, with the approval flags still there.
    const codex = buildLaunchCommand(loadCliRule('codex'), { ...params, resumeSessionId: UUID }, []).args;
    expect(codex.slice(-2)).toEqual(['resume', UUID]);
    expect(codex.slice(0, 4)).toEqual(['-a', 'on-request', '-s', 'workspace-write']);
    expect(buildLaunchCommand(loadCliRule('gemini'), { ...params, resumeSessionId: UUID }, []).args.slice(-2)).toEqual(['--conversation', UUID]);
    for (const cli of ['codex', 'gemini']) {
      expect(() => buildLaunchCommand(loadCliRule(cli), { ...params, sessionId: UUID }, [])).toThrow(/not supported/);
      expect(() => buildLaunchCommand(loadCliRule(cli), { ...params, resumeSessionId: 'latest' }, [])).toThrow(/UUID/);
    }
    expect(() => buildLaunchCommand(loadCliRule('muse'), { ...params, resumeSessionId: UUID }, [])).toThrow(/not supported/);
  });

  it('resumes codex with the thread id its own tool calls reported', () => {
    const c = start({ name: 'c1', cli: 'codex' });
    const meta = (id: string, source: string) => ({ threadId: id, 'x-codex-turn-metadata': { thread_source: source } });
    recordCodexSessionId(ctx.db, c.agentId, meta(UUID, 'user'));
    // A helper thread inside codex, or junk, never replaces the operator's conversation.
    recordCodexSessionId(ctx.db, c.agentId, meta('11111111-1111-1111-1111-111111111111', 'subagent'));
    recordCodexSessionId(ctx.db, c.agentId, meta('--last', 'user'));
    recordCodexSessionId(ctx.db, c.agentId, null);
    expect(row(c.agentId).cli_session_id).toBe(UUID);
    reboot();
    const [back] = resume({ agent: 'c1' }).resumed;
    expect(tmux.launches.at(-1)!.args.slice(-2)).toEqual(['resume', UUID]);
    expect(row(back!.agentId).cli_session_id).toBe(UUID);
  });

  it('resumes gemini with the conversation its own agy log names', () => {
    const g = start({ name: 'g1', cli: 'gemini' });
    const log = flagValue(tmux.launches[0]!.args, '--log-file');
    expect(log).toBe(agyLogPath(home, g.agentId));
    const other = '11111111-1111-1111-1111-111111111111';
    fs.writeFileSync(
      log!,
      [
        `I1211 14:10:56.892861    5669 server.go:1373] Created conversation ${other} (backend=X)`,
        `I1211 14:18:51.859179    7614 conversation_manager.go:1496] Forwarding user message to conversation ${UUID} (items=1)`,
        // Quoted text inside a line is not a log record.
        `I1211 14:19:00.000000    7614 x.go:1] tool said: Forwarding user message to conversation ${other}`,
      ].join('\n'),
    );
    reboot();
    const [back] = resume({ agent: 'g1' }).resumed;
    expect(tmux.launches.at(-1)!.args.slice(-2)).toEqual(['--conversation', UUID]);
    expect(row(back!.agentId).cli_session_id).toBe(UUID);
  });

  it('does not offer a codex or gemini agent that never named a conversation', () => {
    start({ name: 'c1', cli: 'codex' });
    start({ name: 'g1', cli: 'gemini' });
    reboot();
    expect(countResumableAgents(ctx)).toBe(0);
    expect(() => resume({ agent: 'g1' })).toThrow(/oturum kaydı yok/);
  });

  it('CLI refuses to run inside an agent shell', () => {
    for (const env of [{ ORKNEX_AGENT_ID: 'agt_x' }, { TMUX: '/private/tmp/tmux-501/orknex,1,0' }]) {
      const res = spawnSync(process.execPath, [CLI_PATH, 'resume', '--all'], {
        env: { PATH: '/usr/bin:/bin', HOME: os.homedir(), ORKNEX_HOME: home, ...(env as Record<string, string>) },
        encoding: 'utf8',
      });
      expect(res.status).toBe(1);
      expect(res.stderr + res.stdout).toContain('POLICY_DENIED');
    }
  });
});
