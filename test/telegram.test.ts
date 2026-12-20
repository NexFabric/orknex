import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { minimalPathWithTmux } from './tmux-socket.js';
import {
  createContext,
  generateRequestId,
  startPanelServer,
  initOrknexHome,
  listAgents,
  loadConfig,
  redactSecrets,
  sendMessage,
  startAgent,
  type CallerContext,
  type OrknexContext,
  type TmuxClient,
} from '../src/core/index.js';
import {
  disableTelegram,
  enableTelegram,
  flushTelegramOutbox,
  pairTelegramChat,
  readTelegramCredentials,
  telegramEnvPath,
  telegramStatus,
  type TelegramTransport,
} from '../src/core/telegram.js';
import { enqueueNotification } from '../src/core/outbox.js';
import { getUiLanguage, setUiLanguage } from '../src/core/i18n.js';

const CLI_PATH = path.resolve('dist/cli.js');
const TOKEN = `123456789:${'A'.repeat(35)}`;
const IDLE = `${'─'.repeat(30)}\n❯ \n${'─'.repeat(30)}\n  ? for shortcuts`;
const APPROVAL = [
  ' Bash command',
  '   curl https://secret.example/SCREEN-TEXT',
  ' Do you want to proceed?',
  ' ❯ 1. Yes',
  '   2. No',
].join('\n');
const LIMIT = `5-hour limit reached ∙ resets 3pm\n\n${IDLE}`;
const OPERATOR: CallerContext = { kind: 'operator', id: 'operator', label: 'operator', depth: -1 };

class MockTmux implements TmuxClient {
  public readonly sessions = new Map<string, string>();
  newSession(opts: { session: string }): void {
    this.sessions.set(opts.session, IDLE);
  }
  hasSession(session: string): boolean {
    return this.sessions.has(session);
  }
  capturePane(session: string): string {
    return this.sessions.get(session) ?? '';
  }
  sendWakeNudge(): void {}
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

describe('telegram notifications', () => {
  let root: string;
  let home: string;
  let work: string;
  let tmux: MockTmux;
  let ctx: OrknexContext;
  let nowMs: number;
  let calls: Array<{ method: string; params: Record<string, unknown> }>;
  const socket = `orknex-test-tg-${process.pid}`;

  const ok: TelegramTransport = async (_token, method, params) => {
    calls.push({ method, params });
    return { ok: true, result: {} };
  };

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'orknex-telegram-'));
    home = path.join(root, 'home');
    work = path.join(root, 'work');
    fs.mkdirSync(work, { recursive: true });
    initOrknexHome(home, work);
    const configPath = path.join(home, 'config.json');
    fs.writeFileSync(configPath, JSON.stringify({ ...loadConfig(home), tmuxSocket: socket }), { mode: 0o600 });
    tmux = new MockTmux();
    nowMs = Date.parse('2026-12-10T11:00:00Z');
    calls = [];
    ctx = createContext({ home, tmux, notifier: { notify: () => undefined }, now: () => new Date(nowMs) });
  });

  afterEach(() => {
    ctx.close();
    fs.rmSync(root, { recursive: true, force: true });
  });

  const enable = async (): Promise<void> => {
    await enableTelegram(ctx, ok, { token: TOKEN, chatId: '42' }, generateRequestId());
    calls = [];
  };
  const bodies = (): string[] =>
    (ctx.db.prepare('SELECT body FROM notification_outbox ORDER BY id').all() as Array<{ body: string }>).map((r) => r.body);
  const poll = (advanceSec = 0): void => {
    nowMs += advanceSec * 1000;
    listAgents(ctx, OPERATOR, {}, generateRequestId());
  };
  const start = (name: string): { id: string; session: string } => {
    const started = startAgent(ctx, OPERATOR, { cwd: work, name }, generateRequestId());
    const row = ctx.db.prepare('SELECT tmux_session FROM agents WHERE id = ?').get(started.agentId) as {
      tmux_session: string;
    };
    nowMs += 60_000;
    return { id: started.agentId, session: row.tmux_session };
  };

  it('keeps config files without a telegram block valid and queues nothing while off', () => {
    expect(loadConfig(home).notifications.telegram).toBeUndefined();
    const w = start('w1');
    tmux.sessions.delete(w.session);
    poll();
    expect(bodies()).toEqual([]);
  });

  it('words the phone notification by config.language, not by the process language', async () => {
    await enable();
    const w = start('w2');
    const previous = getUiLanguage();
    try {
      setUiLanguage('tr');
      (ctx.config as { language?: 'tr' | 'en' }).language = 'en';
      enqueueNotification(ctx, { kind: 'agent_dead', agentId: w.id });
      setUiLanguage('en');
      (ctx.config as { language?: 'tr' | 'en' }).language = 'tr';
      enqueueNotification(ctx, { kind: 'limit_cleared', agentId: w.id, at: 'x' });
    } finally {
      setUiLanguage(previous);
    }
    const all = bodies();
    expect(all[0]).toContain('disconnected.');
    expect(all[1]).toContain('kota açıldı.');
  });

  it('stores the token only in a 0600 file, never in config or the audit log', async () => {
    await enable();
    expect(fs.statSync(telegramEnvPath(home)).mode & 0o777).toBe(0o600);
    expect(readTelegramCredentials(home)).toEqual({ token: TOKEN, chatId: '42' });
    expect(fs.readFileSync(path.join(home, 'config.json'), 'utf8')).not.toContain(TOKEN);
    expect(JSON.stringify(ctx.db.prepare('SELECT * FROM audit_log').all())).not.toContain(TOKEN);
    fs.chmodSync(telegramEnvPath(home), 0o644);
    expect(() => readTelegramCredentials(home)).toThrow(/mode 600|izni 600/);
  });

  it('does not save credentials when the test message fails', async () => {
    const refuse: TelegramTransport = async () => ({ ok: false, error_code: 401, description: 'Unauthorized' });
    await expect(enableTelegram(ctx, refuse, { token: TOKEN, chatId: '42' }, generateRequestId())).rejects.toThrow(/401/);
    expect(fs.existsSync(telegramEnvPath(home))).toBe(false);
    expect(loadConfig(home).notifications.telegram).toBeUndefined();
  });

  it('redacts bot tokens, bare and inside an API URL', () => {
    for (const text of [TOKEN, `https://api.telegram.org/bot${TOKEN}/sendMessage`]) {
      expect(redactSecrets(text).text).not.toContain(TOKEN);
    }
  });

  it('queues one approval message per episode, only after the delay, without screen text', async () => {
    await enable();
    const w = start('w1');
    tmux.sessions.set(w.session, APPROVAL);
    poll();
    expect(bodies()).toEqual([]);
    poll(40);
    poll(90);
    poll(900);
    expect(bodies()).toEqual(["Orknex: w1 (claude) 40 sn'dir onay bekliyor."]);
    tmux.sessions.set(w.session, IDLE);
    poll(1);
    tmux.sessions.set(w.session, APPROVAL);
    poll(1);
    poll(30);
    expect(bodies()).toHaveLength(2);
  });

  it('queues limit reached and cleared with the fixed label only', async () => {
    await enable();
    const w = start('w1');
    tmux.sessions.set(w.session, LIMIT);
    poll();
    poll(6);
    poll(6);
    tmux.sessions.set(w.session, IDLE);
    poll(6);
    poll(6);
    expect(bodies()).toEqual(['Orknex: w1 (claude) kota doldu. Sıfırlanma: 3pm.', 'Orknex: w1 (claude) kota açıldı.']);
  });

  it('reports only the validated agy countdown', async () => {
    await enable();
    const w = start('w1');
    ctx.db.prepare("UPDATE agents SET cli = 'gemini' WHERE id = ?").run(w.id);
    tmux.sessions.set(w.session, '⚠ Individual quota reached. Resets in 8h42m8s.\nError ID: abc12345');
    poll();
    poll(6);
    expect(bodies()).toEqual(['Orknex: w1 (gemini) kota doldu. Kalan süre: 8h42m8s.']);
  });

  it('queues an operator-inbox message once, without its text, and a death', async () => {
    await enable();
    const w = start('w1');
    const caller: CallerContext = { kind: 'agent', id: w.id, label: 'w1', depth: 0 };
    const input = { to: 'operator', body: 'MESSAGE-TEXT see https://evil.example', idempotencyKey: 'k1' };
    sendMessage(ctx, caller, input, generateRequestId());
    sendMessage(ctx, caller, input, generateRequestId());
    sendMessage(ctx, OPERATOR, { to: 'operator', body: 'note to self', idempotencyKey: 'k2' }, generateRequestId());
    tmux.sessions.delete(w.session);
    poll(1);
    poll(1);
    expect(bodies()).toEqual(['Orknex: w1 (claude) sana mesaj yazdı.', 'Orknex: w1 (claude) koptu.']);
    expect(calls).toEqual([]); // enqueueing never sends
  });

  function queueDeath(name: string): void {
    const w = start(name);
    tmux.sessions.delete(w.session);
    poll();
  }

  it('sends each queued message once, with only sendMessage and plain text', async () => {
    await enable();
    queueDeath('w1');
    expect(await flushTelegramOutbox(ctx, ok)).toEqual({ sent: 1, failed: 0 });
    expect(await flushTelegramOutbox(ctx, ok)).toEqual({ sent: 0, failed: 0 });
    expect(calls).toEqual([
      {
        method: 'sendMessage',
        params: { chat_id: '42', text: 'Orknex: w1 (claude) koptu.', link_preview_options: { is_disabled: true } },
      },
    ]);
  });

  it('retries with backoff, gives up after five attempts and never records the token', async () => {
    await enable();
    queueDeath('w1');
    let attempts = 0;
    const down: TelegramTransport = async (token) => {
      attempts += 1;
      throw new Error(`connect failed https://api.telegram.org/bot${token}/sendMessage`);
    };
    await flushTelegramOutbox(ctx, down);
    await flushTelegramOutbox(ctx, down);
    expect(attempts).toBe(1); // backoff
    for (let i = 0; i < 10; i += 1) {
      nowMs += 5 * 60_000;
      await flushTelegramOutbox(ctx, down);
    }
    expect(attempts).toBe(5);
    expect(JSON.stringify(ctx.db.prepare('SELECT * FROM notification_outbox').all())).not.toContain(TOKEN);
    expect(fs.readFileSync(path.join(home, 'logs', 'orknex.jsonl'), 'utf8')).not.toContain(TOKEN);
    expect(telegramStatus(ctx).lastError).toBe('gave up: send failed');
    // Terminal: no longer pending, and a later quiet flush leaves it alone.
    expect(telegramStatus(ctx).pending).toBe(0);
    expect(ctx.db.prepare('SELECT sent_at FROM notification_outbox').get()).not.toEqual({ sent_at: null });
  });

  it('closes a row whose last attempt died mid-send instead of leaving it pending', async () => {
    await enable();
    queueDeath('w1');
    ctx.db.prepare('UPDATE notification_outbox SET attempts = 5, next_attempt_at = ?').run(new Date(nowMs - 1000).toISOString());
    expect(telegramStatus(ctx).pending).toBe(1);
    await flushTelegramOutbox(ctx, async () => {
      throw new Error('must not send');
    });
    expect(telegramStatus(ctx).pending).toBe(0);
    expect(telegramStatus(ctx).lastError).toBe('gave up: send did not finish');
  });

  it('is flushed by the ui watcher through the transport it was given', async () => {
    await enable();
    queueDeath('w1');
    const handle = await startPanelServer({
      port: 0,
      ctxFactory: () => createContext({ home, tmux, notifier: { notify: () => undefined }, now: () => new Date(nowMs) }),
      telegramTransport: ok,
    });
    await handle.close();
    expect(calls.map((c) => c.method)).toEqual(['sendMessage']);
  });

  it('drops messages older than an hour instead of sending them late', async () => {
    await enable();
    queueDeath('w1');
    nowMs += 61 * 60_000;
    expect(await flushTelegramOutbox(ctx, ok)).toEqual({ sent: 0, failed: 0 });
    expect(calls).toEqual([]);
  });

  it('pairs only the private chat that sends the code', async () => {
    const methods: string[] = [];
    const updates: TelegramTransport = async (_token, method) => {
      methods.push(method);
      return {
        ok: true,
        result: [
          { update_id: 1, message: { text: '000000', chat: { id: 7, type: 'private' } } },
          { update_id: 2, message: { text: '123456', chat: { id: -8, type: 'group' } } },
          { update_id: 3, message: { text: '123456', chat: { id: 9, type: 'private' } } },
        ],
      };
    };
    expect(await pairTelegramChat(updates, TOKEN, '123456', { pollMs: 1 })).toBe('9');
    expect(methods).toEqual(['getUpdates']);
    const silent: TelegramTransport = async () => ({ ok: true, result: [] });
    await expect(pairTelegramChat(silent, TOKEN, '123456', { timeoutMs: 5, pollMs: 1 })).rejects.toThrow(/süre doldu/);
  });

  it('off removes the token and unsent messages', async () => {
    await enable();
    queueDeath('w1');
    disableTelegram(ctx, generateRequestId());
    expect(fs.existsSync(telegramEnvPath(home))).toBe(false);
    expect(telegramStatus(ctx)).toEqual({ enabled: false, configured: false, pending: 0, lastError: null });
  });

  it('gives the MCP server no way to send', () => {
    expect(fs.readFileSync(path.resolve('src/mcp.ts'), 'utf8')).not.toMatch(/telegram/i);
  });

  // The operator's own terminal: run under a pseudo-terminal (`script`). No command here uses the network.
  function runCli(args: string[], extraEnv: Record<string, string> = {}) {
    const argv = [process.execPath, CLI_PATH, 'telegram', ...args];
    const quoted = argv.map((a) => `'${a.replace(/'/g, `'\\''`)}'`).join(' ');
    const [cmd, cmdArgs] =
      process.platform === 'darwin'
        ? ['script', ['-q', '/dev/null', ...argv]]
        : ['script', ['-qec', quoted, '/dev/null']];
    return spawnSync(cmd, cmdArgs as string[], {
      env: { PATH: minimalPathWithTmux(), HOME: root, ORKNEX_HOME: home, LC_ALL: 'tr_TR.UTF-8', ...extraEnv },
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  }

  it('shows status and turns off from the operator terminal', async () => {
    await enable();
    expect(runCli(['status']).stdout).toContain('AÇIK');
    expect(runCli(['off']).status).toBe(0);
    expect(loadConfig(home).notifications.telegram).toEqual({ enabled: false });
  });

  it('refuses every subcommand inside an agent shell', async () => {
    await enable();
    for (const env of [{ ORKNEX_AGENT_ID: 'agt_x' }, { TMUX: `/private/tmp/tmux-501/${socket},1,0` }]) {
      for (const sub of ['setup', 'test', 'off', 'status']) {
        const res = runCli([sub], env as Record<string, string>);
        expect(res.status).toBe(1);
      }
    }
    expect(fs.existsSync(telegramEnvPath(home))).toBe(true);
    expect(loadConfig(home).notifications.telegram).toEqual({ enabled: true });
  });

  it('never accepts the token on the command line and does not echo it', () => {
    for (const args of [['setup', '--token', TOKEN], ['setup', TOKEN]]) {
      const res = runCli(args);
      expect(res.status).toBe(1);
      expect(res.stdout).not.toContain(TOKEN);
    }
  });
});
