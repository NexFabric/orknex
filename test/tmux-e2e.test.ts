import { execFileSync, spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { removeTestTmuxSocket } from './tmux-socket.js';
import {
  CAPTURE_HISTORY_LINES,
  createContext,
  generateRequestId,
  initOrknexHome,
  listAuditLogs,
  loadCliRule,
  readAgentScreen,
  reconcileAndWake,
  sendMessage,
  showsGeminiSurvey,
  wakeBlockedAt,
  startAgent,
  stopAgent,
  writeAuditLog,
  type AgentStatus,
  type CallerContext,
  type Notifier,
  type OrknexConfig,
  type OrknexContext,
} from '../src/core/index.js';
import { loadConfig } from '../src/core/config.js';
import { RealTmuxClient } from '../src/core/tmux.js';

class RecordingNotifier implements Notifier {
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

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitUntil(
  predicate: () => boolean,
  timeoutMs: number,
  description: string,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) {
      return;
    }
    await sleepMs(100);
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for: ${description}`);
}

function listIsolatedTmuxSessions(socket: string): string | null {
  try {
    return execFileSync('tmux', ['-L', socket, 'ls'], {
      stdio: ['ignore', 'pipe', 'pipe'],
      encoding: 'utf8',
    });
  } catch {
    return null;
  }
}

describe('isolated real tmux E2E (§11.1 #1, #7, #9, #10)', () => {
  const testSocket = `orknex-test-${process.pid}-${Date.now()}`;
  let tempRoot: string;
  let home: string;
  let workDir: string;
  let stateFile: string;
  let inputLog: string;
  let ctx: OrknexContext;
  let isolatedTmuxBefore: string | null;
  let wakeNudgeText: string;

  beforeAll(() => {
    isolatedTmuxBefore = listIsolatedTmuxSessions(testSocket);
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'orknex-tmux-e2e-'));
    home = path.join(tempRoot, 'home');
    workDir = path.join(tempRoot, 'workspace');
    stateFile = path.join(tempRoot, 'mock-state.txt');
    inputLog = path.join(tempRoot, 'mock-input.log');
    fs.mkdirSync(workDir, { recursive: true });
    fs.writeFileSync(stateFile, 'idle\n', 'utf8');

    initOrknexHome(home, workDir);

    const configPath = path.join(home, 'config.json');
    const config = JSON.parse(fs.readFileSync(configPath, 'utf8')) as OrknexConfig;
    const updatedConfig: OrknexConfig = {
      ...config,
      tmuxSocket: testSocket,
      notifications: {
        macos: false,
        debounceSec: 60,
      },
    };
    fs.writeFileSync(configPath, `${JSON.stringify(updatedConfig, null, 2)}\n`, 'utf8');

    const currentDir = path.dirname(fileURLToPath(import.meta.url));
    const mockCliPath = path.resolve(currentDir, 'fixtures', 'mock-cli.mjs');
    const baseRule = loadCliRule('claude');
    wakeNudgeText = baseRule.wakeNudge;
    // Launch rules only accept a binary named after the CLI, so the mock runs behind a `claude` wrapper.
    const mockBinary = path.join(tempRoot, 'claude');
    fs.writeFileSync(mockBinary, `#!/bin/sh\nexec '${process.execPath}' '${mockCliPath}' "$@"\n`, { mode: 0o755 });

    const testRule = {
      ...baseRule,
      binary: mockBinary,
      args: [
        '--state-file',
        stateFile,
        '--input-log',
        inputLog,
        '--permission-mode',
        'manual',
        '--name',
        '{{name}}',
        '--mcp-config',
        '{{mcpConfigPath}}',
      ],
    };
    fs.writeFileSync(
      path.join(home, 'rules', 'claude.json'),
      `${JSON.stringify(testRule, null, 2)}\n`,
      'utf8',
    );

    ctx = createContext({
      home,
      notifier: new RecordingNotifier(),
    });
  });

  afterAll(() => {
    try {
      ctx?.close();
    } catch {
      // Ignore close error during teardown.
    }
    try {
      execFileSync('tmux', ['-L', testSocket, 'kill-server'], { stdio: 'ignore' });
    } catch {
      // Ignore if test tmux server was already stopped or never started.
    }
    removeTestTmuxSocket(testSocket);
    if (tempRoot) {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  it('runs full safe-wake, secret redaction, scrollback defense, approval blocking, and clean stop in isolated tmux', async () => {
    // 1. Start agent (idle mock CLI) and wait until reconcileAndWake classifies it as idle
    const started = startAgent(
      ctx,
      OPERATOR,
      { cwd: workDir, name: 'e2e-worker', idempotencyKey: 'e2e-start-1' },
      generateRequestId(),
    );

    const agentRow = ctx.db
      .prepare('SELECT tmux_session, mcp_config_path FROM agents WHERE id = ?')
      .get(started.agentId) as { tmux_session: string; mcp_config_path: string };

    expect(ctx.tmux.hasSession(agentRow.tmux_session)).toBe(true);
    expect(fs.existsSync(agentRow.mcp_config_path)).toBe(true);

    const getDbStatus = (): AgentStatus => {
      const row = ctx.db
        .prepare('SELECT status FROM agents WHERE id = ?')
        .get(started.agentId) as { status: AgentStatus };
      return row.status;
    };

    await waitUntil(() => {
      reconcileAndWake(ctx, generateRequestId());
      return getDbStatus() === 'idle';
    }, 8000, 'agent to become idle in real tmux');

    // 2. Send message containing a secret -> verify redaction in DB/audit and ONLY static wakeNudge in tmux inputLog
    const secret = 'sk-ant-testsecret1234567890abcdef';
    const sendRes = sendMessage(
      ctx,
      OPERATOR,
      {
        to: started.agentId,
        body: `Deploy with key ${secret} right away`,
        idempotencyKey: 'e2e-secret-msg',
      },
      generateRequestId(),
    );
    expect(sendRes.redacted).toBe(true);
    expect(sendRes.wakeStatus).toBe('sent');

    const msgRow = ctx.db
      .prepare('SELECT body, redacted FROM messages WHERE id = ?')
      .get(sendRes.messageId) as { body: string; redacted: number };
    expect(msgRow.redacted).toBe(1);
    expect(msgRow.body).toBe('Deploy with key [REDACTED:anthropic_key] right away');
    expect(msgRow.body).not.toContain(secret);

    // Also verify audit_log redacts secrets if passed into meta and never stores the raw secret
    writeAuditLog(ctx.db, {
      requestId: generateRequestId(),
      callerId: OPERATOR.id,
      action: 'e2e_secret_check',
      targetId: started.agentId,
      outcome: 'ok',
      meta: { leakedAttempt: secret },
    });
    const recentAudits = listAuditLogs(ctx.db, 20);
    const checkAudit = recentAudits.find((a) => a.action === 'e2e_secret_check');
    expect(checkAudit?.meta_json).toContain('[REDACTED:anthropic_key]');
    for (const audit of recentAudits) {
      expect(audit.meta_json).not.toContain(secret);
    }

    // Wait for mock CLI stdin log to receive the static wakeNudge
    await waitUntil(() => {
      const received = fs.readFileSync(inputLog, 'utf8');
      return received.includes(wakeNudgeText);
    }, 4000, 'mock CLI inputLog to receive wakeNudge');

    const loggedInput = fs.readFileSync(inputLog, 'utf8');
    expect(loggedInput).toContain(wakeNudgeText);
    expect(loggedInput).not.toContain(secret);
    expect(loggedInput).not.toContain('Deploy with key');
    expect(loggedInput).not.toContain('[REDACTED:anthropic_key]');

    // 3. Switch mock CLI to idle_with_secret_scrollback -> screen redacted AND status stays idle
    fs.writeFileSync(stateFile, 'idle_with_secret_scrollback\n', 'utf8');
    let latestScreenText = '';
    await waitUntil(() => {
      const screen = readAgentScreen(
        ctx,
        OPERATOR,
        { agent: started.agentId, lines: 60 },
        generateRequestId(),
      );
      latestScreenText = screen.text;
      return screen.redacted && screen.text.includes('Quick safety check:');
    }, 5000, 'readAgentScreen to observe idle_with_secret_scrollback');

    const screenResult = readAgentScreen(
      ctx,
      OPERATOR,
      { agent: started.agentId, lines: 60 },
      generateRequestId(),
    );
    expect(screenResult.status).toBe('idle');
    expect(screenResult.redacted).toBe(true);
    expect(screenResult.text).toContain('[REDACTED:anthropic_key]');
    expect(screenResult.text).toContain('Quick safety check:');
    expect(screenResult.text).not.toContain('sk-ant-secret1234567890abcdef1234567890');
    expect(latestScreenText).not.toContain('sk-ant-secret1234567890abcdef1234567890');

    // 4. Switch mock CLI to waiting_approval, snapshot inputLog size, sendMessage -> 0 extra bytes!
    fs.writeFileSync(stateFile, 'waiting_approval\n', 'utf8');
    await waitUntil(() => {
      reconcileAndWake(ctx, generateRequestId());
      return getDbStatus() === 'waiting_approval';
    }, 5000, 'agent to transition to waiting_approval');

    const sizeBeforeApprovalSend = fs.statSync(inputLog).size;
    const blockedRes = sendMessage(
      ctx,
      OPERATOR,
      { to: started.agentId, body: 'do not wake on approval', idempotencyKey: 'e2e-approval-msg' },
      generateRequestId(),
    );
    expect(blockedRes.wakeStatus).toBe('blocked_approval');
    await sleepMs(250);
    expect(fs.statSync(inputLog).size).toBe(sizeBeforeApprovalSend);

    // 5. Stop agent -> tmux session gone, mcp_config_path unlinked, only the isolated test socket is inspected
    const stopRes = stopAgent(
      ctx,
      OPERATOR,
      { agent: started.agentId, reason: 'terminal_closed' },
      generateRequestId(),
    );
    expect(stopRes.status).toBe('stopped');
    expect(stopRes.alreadyStopped).toBe(false);
    const stopAudit = listAuditLogs(ctx.db, 20).find(
      (a) => a.action === 'agent_stop' && a.target_id === started.agentId,
    );
    expect(JSON.parse(stopAudit?.meta_json ?? '{}')).toMatchObject({ reason: 'terminal_closed' });
    expect(() =>
      stopAgent(ctx, OPERATOR, { agent: started.agentId, reason: 'Bad Reason!' }, generateRequestId()),
    ).toThrow();
    expect(ctx.tmux.hasSession(agentRow.tmux_session)).toBe(false);
    expect(fs.existsSync(agentRow.mcp_config_path)).toBe(false);

    const isolatedTmuxAfter = listIsolatedTmuxSessions(testSocket);
    expect(isolatedTmuxAfter).toBe(isolatedTmuxBefore);
    if (isolatedTmuxAfter !== null) {
      expect(isolatedTmuxAfter).not.toContain(agentRow.tmux_session);
    }
  });
});

function hasBinary(bin: string): boolean {
  return spawnSync(bin === 'script' ? 'script' : bin, bin === 'tmux' ? ['-V'] : ['-q', '/dev/null', 'true'], {
    stdio: 'ignore',
  }).status === 0;
}

const hookEnabled = hasBinary('tmux') && hasBinary('script');

// Timing-based (tmux notices a killed client asynchronously); under full-suite load a run can miss the
// window, so the group gets retries. The assertions themselves are unchanged.
describe.skipIf(!hookEnabled)('real tmux client-close hook', { retry: 2 }, () => {
  const socket = `orknex-test-hook-${process.pid}-${Date.now()}`;
  let dir: string;
  let client: RealTmuxClient;
  const clients: ChildProcess[] = [];
  let seq = 0;

  const tmux = (...args: string[]): string =>
    execFileSync('tmux', ['-L', socket, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

  function newArmedSession(): { session: string; marker: string } {
    seq += 1;
    const session = `hooksess${seq}`;
    const marker = path.join(dir, `marker-${seq}`);
    tmux('new-session', '-d', '-s', session, '-x', '80', '-y', '24', 'sleep 600');
    expect(client.armStopOnClientClose({ session, stopArgv: ['/usr/bin/touch', marker] })).toBe(true);
    return { session, marker };
  }

  // `script` rejects node's socket stdio and FIFOs ("tcgetattr: Operation not supported on socket"),
  // but accepts an anonymous pipe, so `cat fifo | script` runs in its own process group (killed as
  // a unit = window closed) and the test types into the FIFO.
  const fifoFds = new WeakMap<ChildProcess, number>();

  async function attach(session: string): Promise<ChildProcess> {
    seq += 1;
    const fifo = path.join(dir, `stdin-${seq}.fifo`);
    execFileSync('mkfifo', [fifo]);
    const fd = fs.openSync(fifo, fs.constants.O_RDWR);
    const { TMUX: _nested, ...cleanEnv } = process.env;
    const child = spawn(
      'sh',
      ['-c', 'cat "$0" | script -q /dev/null tmux -L "$1" attach -t "=$2" >/dev/null 2>&1', fifo, socket, session],
      { stdio: 'ignore', detached: true, env: { ...cleanEnv, TERM: 'xterm-256color' } },
    );
    fifoFds.set(child, fd);
    clients.push(child);
    await waitUntil(
      () => tmux('list-clients', '-t', `=${session}`).trim().length > 0,
      5000,
      'client attached',
    );
    return child;
  }

  // Unset user options make `show-options -v` fail with "invalid option": treat that as cleared.
  function keepMarker(session: string): string {
    try {
      return tmux('show-options', '-v', '-t', `=${session}`, '@orknex_keep').trim();
    } catch {
      return '';
    }
  }

  function killGroup(c: ChildProcess): void {
    if (c.pid !== undefined) {
      process.kill(-c.pid, 'SIGKILL');
    }
  }

  const clientCount = (session: string): number =>
    tmux('list-clients', '-t', `=${session}`).split('\n').filter((l) => l.trim()).length;

  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orknex-hook-e2e-'));
    client = new RealTmuxClient(socket);
  });

  afterAll(() => {
    for (const c of clients) {
      try {
        killGroup(c);
      } catch {
        // already gone
      }
    }
    try {
      execFileSync('tmux', ['-L', socket, 'kill-server'], { stdio: 'ignore' });
    } catch {
      // no server
    }
    removeTestTmuxSocket(socket);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('stops when the terminal is killed (window close)', async () => {
    const { marker } = newArmedSession();
    const c = await attach(`hooksess${seq}`);
    await sleepMs(1500);
    killGroup(c);
    await waitUntil(() => fs.existsSync(marker), 5000, 'stop command ran');
  });

  it('keeps the agent on Ctrl+b d and clears the one-shot marker', async () => {
    const { session, marker } = newArmedSession();
    const c = await attach(session);
    await sleepMs(1500);
    fs.writeSync(fifoFds.get(c) ?? -1, '\x02d');
    await waitUntil(() => clientCount(session) === 0, 5000, 'client detached');
    await waitUntil(() => keepMarker(session) === '', 5000, '@orknex_keep cleared');
    await sleepMs(800);
    expect(fs.existsSync(marker)).toBe(false);
    expect(tmux('has-session', '-t', `=${session}`)).toBe('');
    expect(keepMarker(session)).toBe('');
  });

  it('keeps the agent until the last of two clients closes', async () => {
    const { session, marker } = newArmedSession();
    const a = await attach(session);
    const b = await attach(session);
    await sleepMs(1500);
    killGroup(a);
    await waitUntil(() => clientCount(session) === 1, 5000, 'one client left');
    await sleepMs(800);
    expect(fs.existsSync(marker)).toBe(false);
    killGroup(b);
    // Under full-suite load the tmux hook can take > 5 s (seen 2026-11-25); the behaviour is unchanged.
    await waitUntil(() => fs.existsSync(marker), 10000, 'stop command ran after last client');
  }, 30_000);

  it('unbinds session-switch keys and rebinds d to keep+detach', () => {
    newArmedSession();
    const keys = tmux('list-keys', '-T', 'prefix');
    for (const k of ['(', ')', 's', 'w', 'L']) {
      const re = new RegExp(`bind-key\\s+-T prefix\\s+\\\\?${k.replace(/[()]/g, '\\$&')}\\s`);
      expect(keys).not.toMatch(re);
    }
    const dLine = keys.split('\n').find((l) => /-T prefix\s+d\s/.test(l));
    expect(dLine).toContain('@orknex_keep');
    expect(dLine).toContain('detach-client');
  });
});

describe('start directory is taken literally (isolated real tmux)', () => {
  const socket = `orknex-test-cwd-${process.pid}-${Date.now()}`;
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'orknex-cwd-')));

  afterAll(() => {
    spawnSync('tmux', ['-L', socket, 'kill-server'], { stdio: 'ignore' });
    removeTestTmuxSocket(socket);
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('does not let tmux expand a directory name as a format', () => {
    const client = new RealTmuxClient(socket);
    for (const [index, name] of ['#{HOME}', 'a#(true)', 'b##c'].entries()) {
      const cwd = path.join(root, name);
      fs.mkdirSync(cwd);
      const session = `cwd${index}`;
      client.newSession({ session, cwd, cols: 80, rows: 24, command: 'sleep', args: ['60'] });
      const actual = execFileSync('tmux', ['-L', socket, 'display-message', '-p', '-t', `=${session}:`, '#{pane_current_path}'], {
        encoding: 'utf8',
      }).trim();
      expect(actual).toBe(cwd);
    }
    for (const name of ['p#[x]', 'semi;']) {
      const cwd = path.join(root, name);
      fs.mkdirSync(cwd);
      expect(() => client.newSession({ session: 'refused', cwd, cols: 80, rows: 24, command: 'sleep', args: ['60'] })).toThrow(/tmux/);
    }
  });
});

describe('wake nudge approval re-check (isolated real tmux)', () => {
  const socket = `orknex-test-wakeguard-${process.pid}-${Date.now()}`;
  let dir: string;
  let client: RealTmuxClient;
  const rule = loadCliRule('claude');
  const blockIf = (paneText: string, stage: 'before_paste' | 'before_enter'): boolean =>
    wakeBlockedAt(paneText, rule, stage);

  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orknex-wakeguard-'));
    client = new RealTmuxClient(socket);
  });

  afterAll(() => {
    try {
      execFileSync('tmux', ['-L', socket, 'kill-server'], { stdio: 'ignore' });
    } catch {
      // no server
    }
    removeTestTmuxSocket(socket);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  function startScreen(session: string, screen: string): void {
    client.newSession({
      session,
      cwd: dir,
      cols: 100,
      rows: 20,
      command: 'sh',
      args: ['-c', `printf '%s\\n' "$0"; exec cat`, screen],
    });
  }

  it('withholds paste and Enter while an approval prompt is on screen', async () => {
    const session = 'guard-approval';
    startScreen(session, 'Do you want to proceed?\n  1. Yes\n  2. No\nEnter to confirm · Esc to cancel');
    await waitUntil(() => client.capturePane(session).includes('Enter to confirm'), 5000, 'approval screen');
    let code: string | undefined;
    try {
      client.sendWakeNudge({ session, text: 'WAKE-NUDGE-TEXT', requestId: generateRequestId(), submitDelayMs: 50, blockIf });
    } catch (err) {
      code = err instanceof Error && 'code' in err ? String((err as { code: unknown }).code) : undefined;
    }
    expect(code).toBe('WAKE_BLOCKED');
    await sleepMs(200);
    expect(client.capturePane(session)).not.toContain('WAKE-NUDGE-TEXT');
  });

  it('still pastes and submits on an idle screen', async () => {
    const session = 'guard-idle';
    const rule_ = '─'.repeat(20);
    startScreen(session, `${rule_}\n❯ \n${rule_}\n  ? for shortcuts`);
    await waitUntil(() => client.capturePane(session).includes('for shortcuts'), 5000, 'idle screen');
    client.sendWakeNudge({ session, text: 'WAKE-NUDGE-TEXT', requestId: generateRequestId(), submitDelayMs: 50, blockIf });
    await waitUntil(() => client.capturePane(session).includes('WAKE-NUDGE-TEXT'), 5000, 'nudge pasted');
  });

  it('presses only the survey Skip key `0` on the agy feedback survey, then pastes', async () => {
    const session = 'guard-survey';
    const keyFile = path.join(dir, 'survey-key.txt');
    const survey = "How's the CLI experience so far? Help us improve:\n [1] Good  [2] Fine  [3] Bad  [0] Skip\n\n? for shortcuts      Orchestrator · Gemini 4 Neon · high";
    const idle = '─'.repeat(20) + '\n❯ \n' + '─'.repeat(20) + '\n? for shortcuts';
    client.newSession({
      session, cwd: dir, cols: 100, rows: 20, command: 'sh',
      args: ['-c', `printf '%s\\n' "$0"; stty -icanon; dd bs=1 count=1 of="$2" 2>/dev/null; printf '%s\\n' "$1"; exec cat`, survey, idle, keyFile],
    });
    await waitUntil(() => client.capturePane(session).includes('[0] Skip'), 5000, 'survey screen');
    const geminiRule = loadCliRule('gemini');
    let audited = 0;
    client.sendWakeNudge({
      session, text: 'WAKE-NUDGE-TEXT', requestId: generateRequestId(), submitDelayMs: 50,
      blockIf: (paneText, stage) => wakeBlockedAt(paneText, geminiRule, stage),
      isFeedbackSurvey: (paneText) => showsGeminiSurvey(paneText, geminiRule),
      onSurveySkipped: () => { audited += 1; },
    });
    await waitUntil(() => client.capturePane(session).includes('WAKE-NUDGE-TEXT'), 5000, 'nudge pasted');
    expect(fs.readFileSync(keyFile, 'utf8')).toBe('0');
    expect(audited).toBe(1);
  });

  it('withholds the survey Skip when another process skipped it moments ago (shared claim)', async () => {
    const session = 'guard-survey-claimed';
    const keyFile = path.join(dir, 'survey-key-claimed.txt');
    const survey = "How's the CLI experience so far? Help us improve:\n [1] Good  [2] Fine  [3] Bad  [0] Skip\n\n? for shortcuts      Orchestrator · Gemini 4 Neon · high";
    client.newSession({
      session, cwd: dir, cols: 100, rows: 20, command: 'sh',
      args: ['-c', `printf '%s\\n' "$0"; stty -icanon; dd bs=1 count=1 of="$1" 2>/dev/null; exec cat`, survey, keyFile],
    });
    await waitUntil(() => client.capturePane(session).includes('[0] Skip'), 5000, 'survey screen');
    const geminiRule = loadCliRule('gemini');
    let claims = 0;
    expect(() => client.sendWakeNudge({
      session, text: 'WAKE-NUDGE-TEXT', requestId: generateRequestId(), submitDelayMs: 50,
      blockIf: (paneText, stage) => wakeBlockedAt(paneText, geminiRule, stage),
      isFeedbackSurvey: (paneText) => showsGeminiSurvey(paneText, geminiRule),
      claimSurveySkip: () => { claims += 1; return false; },
    })).toThrow(expect.objectContaining({ code: 'WAKE_BLOCKED' }));
    expect(claims).toBe(1);
    await sleepMs(200);
    expect(fs.existsSync(keyFile) ? fs.readFileSync(keyFile, 'utf8') : '').toBe('');
  });

  it('never presses a key on an approval prompt even with the survey hook set', async () => {
    const session = 'guard-survey-approval';
    startScreen(session, 'Do you want to proceed?\n  1. Yes\n  2. No\nEnter to confirm · Esc to cancel');
    await waitUntil(() => client.capturePane(session).includes('Enter to confirm'), 5000, 'approval screen');
    const geminiRule = loadCliRule('gemini');
    let audited = 0;
    expect(() => client.sendWakeNudge({
      session, text: 'WAKE-NUDGE-TEXT', requestId: generateRequestId(), submitDelayMs: 50,
      blockIf: (paneText, stage) => wakeBlockedAt(paneText, geminiRule, stage),
      isFeedbackSurvey: (paneText) => showsGeminiSurvey(paneText, geminiRule),
      onSurveySkipped: () => { audited += 1; },
    })).toThrow(expect.objectContaining({ code: 'WAKE_BLOCKED' }));
    expect(audited).toBe(0);
  });

  it('sends no key at all while the agent window is split into several panes', async () => {
    const session = 'guard-split';
    const divider = '─'.repeat(20);
    startScreen(session, `${divider}\n❯ \n${divider}\n  ? for shortcuts`);
    await waitUntil(() => client.capturePane(session).includes('for shortcuts'), 5000, 'idle screen');
    execFileSync('tmux', ['-L', socket, 'split-window', '-d', '-t', `=${session}:`, 'cat'], { stdio: 'ignore' });
    expect(() => client.sendWakeNudge({
      session, text: 'WAKE-NUDGE-TEXT', requestId: generateRequestId(), submitDelayMs: 50, blockIf,
    })).toThrow(expect.objectContaining({ code: 'WAKE_BLOCKED' }));
    expect(() => client.sendApprovalChoice(session, 'approve')).toThrow(expect.objectContaining({ code: 'POLICY_DENIED' }));
    const panes = execFileSync('tmux', ['-L', socket, 'list-panes', '-s', '-t', `=${session}:`, '-F', '#{pane_id}'], { encoding: 'utf8' });
    for (const pane of panes.trim().split('\n')) {
      const text = execFileSync('tmux', ['-L', socket, 'capture-pane', '-p', '-t', pane], { encoding: 'utf8' });
      expect(text).not.toContain('WAKE-NUDGE-TEXT');
      expect(text).not.toMatch(/^1$/m);
    }
  });

  it('captures a bounded tail of a pane with a long scrollback', async () => {
    const session = 'guard-history';
    execFileSync('tmux', ['-L', socket, 'start-server', ';', 'set-option', '-g', 'history-limit', '20000'], { stdio: 'ignore' });
    client.newSession({
      session, cwd: dir, cols: 100, rows: 20, command: 'sh',
      args: ['-c', 'i=1; while [ $i -le 6000 ]; do echo "line-$i"; i=$((i+1)); done; echo END-MARK; exec cat'],
    });
    await waitUntil(() => client.capturePane(session).includes('END-MARK'), 10000, 'long output');
    const lines = client.capturePane(session).split('\n');
    expect(lines.length).toBeLessThanOrEqual(CAPTURE_HISTORY_LINES + 25);
    expect(lines.some((l) => l === 'line-1')).toBe(false);
    expect(lines.some((l) => l === 'line-5999')).toBe(true);
  });

  it('withholds the paste on busy chrome even when the idle prompt is visible', async () => {
    const session = 'guard-busy';
    const divider = '─'.repeat(20);
    startScreen(session, `Working (esc to interrupt)\n${divider}\n❯ \n  ? for shortcuts`);
    await waitUntil(() => client.capturePane(session).includes('for shortcuts'), 5000, 'busy screen');
    expect(() => client.sendWakeNudge({
      session, text: 'WAKE-NUDGE-TEXT', requestId: generateRequestId(), submitDelayMs: 50, blockIf,
    })).toThrow(expect.objectContaining({ code: 'WAKE_BLOCKED' }));
    expect(client.capturePane(session)).not.toContain('WAKE-NUDGE-TEXT');
  });
});

describe('orknex approve is refused from a worker session even with $TMUX removed (isolated real tmux)', () => {
  const socket = `orknex-test-approveguard-${process.pid}-${Date.now()}`;
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  let dir: string;
  let home: string;

  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orknex-approveguard-'));
    home = path.join(dir, 'home');
    const work = path.join(dir, 'work');
    fs.mkdirSync(work, { recursive: true });
    initOrknexHome(home, work);
    const cfgPath = path.join(home, 'config.json');
    const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8')) as OrknexConfig;
    cfg.tmuxSocket = socket;
    fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2));
    const fake: Pick<RealTmuxClient, 'newSession'> = { newSession: () => undefined };
    const ctx = createContext({ home, tmux: Object.assign(new RealTmuxClient(socket), fake), notifier: { notify: () => undefined } });
    try {
      const started = startAgent(ctx, OPERATOR, { cwd: work, name: 'worker' }, generateRequestId());
      // Make it a worker (depth 1) whose session we create ourselves below.
      ctx.db.prepare('UPDATE agents SET depth = 1, tmux_session = ? WHERE id = ?').run('guard-worker', started.agentId);
      const rootAuto = startAgent(ctx, OPERATOR, { cwd: work, name: 'rootauto' }, generateRequestId());
      ctx.db.prepare('UPDATE agents SET tmux_session = ? WHERE id = ?').run('guard-root-auto', rootAuto.agentId);
      const rootManual = startAgent(ctx, OPERATOR, { cwd: work, name: 'rootmanual' }, generateRequestId());
      ctx.db.prepare('UPDATE agents SET tmux_session = ? WHERE id = ?').run('guard-root-manual', rootManual.agentId);
      // Their placeholder sessions never existed; reconcile may have marked them dead meanwhile.
      ctx.db.prepare("UPDATE agents SET status = 'idle'").run();
    } finally {
      ctx.close();
    }
  });

  afterAll(() => {
    try {
      execFileSync('tmux', ['-L', socket, 'kill-server'], { stdio: 'ignore' });
    } catch {
      // no server
    }
    removeTestTmuxSocket(socket);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('refuses by process ancestry', async () => {
    const out = path.join(dir, 'out.txt');
    const cli = path.join(repoRoot, 'dist', 'cli.js');
    execFileSync('tmux', [
      '-L', socket, 'new-session', '-d', '-s', 'guard-worker',
      `env -u TMUX -u TMUX_PANE ORKNEX_HOME='${home}' '${process.execPath}' '${cli}' approve worker --code 000000 > '${out}' 2>&1; sleep 30`,
    ]);
    await waitUntil(() => fs.existsSync(out) && fs.readFileSync(out, 'utf8').length > 0, 15000, 'approve output');
    expect(fs.readFileSync(out, 'utf8')).toMatch(/cannot run inside an agent session|ajan oturumunda çalışmaz/);
  });

  it('from the root orchestrator session: refused in auto mode, passes the shell check in manual mode', async () => {
    const cli = path.join(repoRoot, 'dist', 'cli.js');
    for (const [session, mode, out] of [
      ['guard-root-auto', 'auto mode on (shift+tab to cycle)', path.join(dir, 'auto.txt')],
      ['guard-root-manual', 'manual mode on · ? for shortcuts', path.join(dir, 'manual.txt')],
    ] as const) {
      execFileSync('tmux', [
        '-L', socket, 'new-session', '-d', '-s', session,
        `printf '%s\\n' '${mode}'; ORKNEX_HOME='${home}' '${process.execPath}' '${cli}' approve worker --code 000000 > '${out}' 2>&1; printf '%s\\n' '${mode}'; sleep 30`,
      ]);
      await waitUntil(() => fs.existsSync(out) && fs.readFileSync(out, 'utf8').length > 0, 15000, `${session} output`);
    }
    expect(fs.readFileSync(path.join(dir, 'auto.txt'), 'utf8')).toContain('manual mode on');
    // Manual mode passes the shell check; it then fails later only because "worker" has no prompt.
    const manual = fs.readFileSync(path.join(dir, 'manual.txt'), 'utf8');
    expect(manual).not.toContain('manual mode on');
    expect(manual).not.toMatch(/cannot run inside|ajan oturumunda çalışmaz/);
  });

  it('refuses mode and inbox --as from a worker pane even without $TMUX', async () => {
    const out = path.join(dir, 'sup.txt');
    const cli = path.join(repoRoot, 'dist', 'cli.js');
    execFileSync('tmux', ['-L', socket, 'kill-session', '-t', '=guard-worker'], { stdio: 'ignore' });
    execFileSync('tmux', [
      '-L', socket, 'new-session', '-d', '-s', 'guard-worker',
      `env -u TMUX -u TMUX_PANE ORKNEX_HOME='${home}' '${process.execPath}' '${cli}' mode ana otomatik > '${out}' 2>&1; env -u TMUX ORKNEX_HOME='${home}' '${process.execPath}' '${cli}' inbox --as rootauto >> '${out}' 2>&1; env -u TMUX ORKNEX_HOME='${home}' '${process.execPath}' '${cli}' inbox >> '${out}' 2>&1; ( env -u TMUX ORKNEX_HOME='${home}' '${process.execPath}' '${cli}' mode ana otomatik >> '${out}' 2>&1 & ); sleep 30`,
    ]);
    // Includes a background fork (reparented to launchd): its terminal is still the worker pane.
    await waitUntil(() => fs.existsSync(out) && (fs.readFileSync(out, 'utf8').match(/an agent session|ajan oturumunda/g) ?? []).length >= 4, 15000, 'four refusals');
    expect(loadConfig(home).permissions.claudeMode?.root).not.toBe('auto');
  });

  it('refuses a double-forked, terminal-less process that escaped the pane (fail-closed)', async () => {
    const out = path.join(dir, 'out2.txt');
    const cli = path.join(repoRoot, 'dist', 'cli.js');
    // fork + setsid: reparented to launchd and no controlling terminal.
    const perl = `use POSIX; fork and exit; POSIX::setsid(); exec('/bin/sh','-c', q{ORKNEX_HOME='${home}' '${process.execPath}' '${cli}' approve worker --code 000000 > '${out}' 2>&1});`;
    execFileSync('tmux', ['-L', socket, 'new-session', '-d', '-s', 'guard-escape', `perl -e "${perl.replace(/"/g, '\\"')}"; sleep 30`]);
    await waitUntil(() => fs.existsSync(out) && fs.readFileSync(out, 'utf8').length > 0, 15000, 'escaped approve output');
    expect(fs.readFileSync(out, 'utf8')).toMatch(/needs your own terminal|cannot run inside an agent session|ajan oturumunda çalışmaz|kendi terminalin/);
  });
});
