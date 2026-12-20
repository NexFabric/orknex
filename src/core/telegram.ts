import crypto from 'node:crypto';
import fs from 'node:fs';
import https from 'node:https';
import path from 'node:path';
import process from 'node:process';
import { z } from 'zod';
import { writeAuditLog } from './audit.js';
import { setTelegramEnabled } from './config.js';
import { OrknexError } from './errors.js';
import { pick } from './i18n.js';
import { parseEvrenEnv } from './evren.js';
import { isTelegramEnabled } from './outbox.js';
import { redactSecrets } from './redact.js';
import type { OrknexContext } from './service.js';

/**
 * Outbound-only Telegram notifications. At runtime the only Bot API method is `sendMessage`;
 * `getUpdates` is used only by the pairing step of `orknex telegram setup`. The token lives only in
 * `<home>/telegram.env` (0600). It is part of the request URL, so URLs and raw network errors are
 * never logged or thrown. Callers must pass a transport: only the operator side passes the real one.
 */

export type TelegramMethod = 'sendMessage' | 'getUpdates';
export type TelegramTransport = (
  token: string,
  method: TelegramMethod,
  params: Record<string, unknown>,
) => Promise<unknown>;

const REQUEST_TIMEOUT_MS = 5000;
const MAX_RESPONSE_BYTES = 1_000_000;
const TOKEN_RE = /^\d{6,12}:[A-Za-z0-9_-]{30,80}$/;
const CHAT_ID_RE = /^-?\d{1,20}$/;

const MAX_ATTEMPTS = 5;
const RETRY_BASE_MS = 30_000;
const LEASE_MS = 60_000;
const EXPIRE_MS = 60 * 60_000;
const KEEP_MS = 30 * 24 * 60 * 60_000;
const MAX_PER_MINUTE = 20;

export const telegramTestText = (): string =>
  pick('Orknex: deneme bildirimi. Telegram bağlantısı çalışıyor.', 'Orknex: test notification. The Telegram connection works.');

export const httpsTelegramTransport: TelegramTransport = (token, method, params) =>
  new Promise((resolve, reject) => {
    const fail = (reason: string): void => reject(
        new OrknexError(
          'VALIDATION_ERROR',
          pick(
            `Telegram'a ulaşılamadı: ${reason}. İnternet bağlantını kontrol et.`,
            `Could not reach Telegram: ${reason}. Check your internet.`,
          ),
        ),
      );
    const payload = Buffer.from(JSON.stringify(params), 'utf8');
    const req = https.request(
      {
        hostname: 'api.telegram.org',
        path: `/bot${token}/${method}`,
        method: 'POST',
        headers: { 'content-type': 'application/json', 'content-length': payload.byteLength },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      },
      (res) => {
        const chunks: Buffer[] = [];
        let size = 0;
        res.on('data', (chunk: Buffer) => {
          size += chunk.byteLength;
          if (size > MAX_RESPONSE_BYTES) {
            req.destroy();
            fail('response too large');
            return;
          }
          chunks.push(chunk);
        });
        res.on('error', () => fail('connection lost'));
        res.on('end', () => {
          try {
            resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown);
          } catch {
            fail(`HTTP ${res.statusCode ?? 0}`);
          }
        });
      },
    );
    req.on('error', (err: NodeJS.ErrnoException) => fail(err.code ?? err.name));
    req.end(payload);
  });

const ResponseSchema = z.object({
  ok: z.boolean(),
  result: z.unknown().optional(),
  error_code: z.number().optional(),
  parameters: z.object({ retry_after: z.number().optional() }).optional(),
});

class TelegramApiError extends OrknexError {
  constructor(
    code: number | undefined,
    readonly retryAfterSec: number | undefined,
  ) {
    // Only the numeric code: the description is remote text.
    super(
      'VALIDATION_ERROR',
      code === 401
        ? pick(
            "Telegram bu bot anahtarını reddetti (401). BotFather'dan anahtarı yeniden kopyala.",
            'Telegram rejected this bot token (401). Copy it again from BotFather.',
          )
        : pick(
            `Telegram isteği reddetti (hata ${code ?? 'bilinmiyor'}). Bot anahtarını ve sohbet kimliğini kontrol et.`,
            `Telegram refused the request (error ${code ?? 'unknown'}). Check the bot token and the chat id.`,
          ),
    );
  }
}

async function callTelegram(
  transport: TelegramTransport,
  token: string,
  method: TelegramMethod,
  params: Record<string, unknown>,
): Promise<unknown> {
  const parsed = ResponseSchema.safeParse(await transport(token, method, params));
  if (!parsed.success) {
    throw new OrknexError(
      'VALIDATION_ERROR',
      pick('Telegram beklenmeyen bir cevap verdi. Biraz sonra yeniden dene.', 'Telegram sent an unexpected response. Try again in a moment.'),
    );
  }
  if (!parsed.data.ok) {
    throw new TelegramApiError(parsed.data.error_code, parsed.data.parameters?.retry_after);
  }
  return parsed.data.result;
}

export interface TelegramCredentials {
  token: string;
  chatId: string;
}

export function telegramEnvPath(home: string): string {
  return path.join(home, 'telegram.env');
}

export function assertTelegramToken(token: string): void {
  if (!TOKEN_RE.test(token)) {
    throw new OrknexError('VALIDATION_ERROR', pick('Bot token biçimi geçersiz (BotFather\'ın verdiği "123456:ABC..." metni).', 'The bot token looks wrong (it is the "123456:ABC..." text from BotFather).'));
  }
}

export function assertTelegramChatId(chatId: string): void {
  if (!CHAT_ID_RE.test(chatId)) {
    throw new OrknexError('VALIDATION_ERROR', pick('Sohbet kimliği yalnızca rakam olmalı.', 'The chat id must be digits only.'));
  }
}

/** Parsed, never sourced; refuses symlinks, other owners and group/world permission bits. */
export function readTelegramCredentials(home: string): TelegramCredentials {
  const file = telegramEnvPath(home);
  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(file);
  } catch {
    throw new OrknexError('VALIDATION_ERROR', pick('Telegram kurulu değil: orknex telegram setup', 'Telegram is not set up: orknex telegram setup'));
  }
  const uid = typeof process.getuid === 'function' ? process.getuid() : undefined;
  if (!stat.isFile() || (uid !== undefined && stat.uid !== uid) || (stat.mode & 0o077) !== 0) {
    throw new OrknexError(
      'VALIDATION_ERROR',
      pick(
        `Telegram ayar dosyası düz bir dosya, sana ait ve izni 600 olmalı: ${file}. Düzeltmek için: chmod 600 ${file}`,
        `The Telegram settings file must be a regular file owned by you with mode 600: ${file}. Fix it with: chmod 600 ${file}`,
      ),
    );
  }
  const vars = parseEvrenEnv(fs.readFileSync(file, 'utf8'));
  const token = vars.get('TELEGRAM_BOT_TOKEN') ?? '';
  const chatId = vars.get('TELEGRAM_CHAT_ID') ?? '';
  assertTelegramToken(token);
  assertTelegramChatId(chatId);
  return { token, chatId };
}

function writeTelegramCredentials(home: string, creds: TelegramCredentials): void {
  const file = telegramEnvPath(home);
  const tmp = `${file}.tmp.${process.pid}.${crypto.randomBytes(6).toString('hex')}`;
  fs.writeFileSync(tmp, `TELEGRAM_BOT_TOKEN=${creds.token}\nTELEGRAM_CHAT_ID=${creds.chatId}\n`, {
    encoding: 'utf8',
    mode: 0o600,
    flag: 'wx',
  });
  fs.chmodSync(tmp, 0o600);
  fs.renameSync(tmp, file);
}

export async function sendTelegramText(
  transport: TelegramTransport,
  creds: TelegramCredentials,
  text: string,
): Promise<void> {
  await callTelegram(transport, creds.token, 'sendMessage', {
    chat_id: creds.chatId,
    text: redactSecrets(text).text,
    link_preview_options: { is_disabled: true },
  });
}

interface OutboxRow {
  id: number;
  body: string;
  attempts: number;
}

export function hasDueNotifications(ctx: OrknexContext): boolean {
  return (
    ctx.db
      .prepare(
        `SELECT 1 AS one FROM notification_outbox
         WHERE sent_at IS NULL AND attempts < ? AND (next_attempt_at IS NULL OR next_attempt_at <= ?) LIMIT 1`,
      )
      .get(MAX_ATTEMPTS, ctx.now().toISOString()) !== undefined
  );
}

const GAVE_UP_PREFIX = 'gave up: ';

/** Terminalizes rows that used all attempts without a recorded outcome (e.g. process died mid-send). */
function giveUpExhausted(ctx: OrknexContext): void {
  ctx.db
    .prepare(
      `UPDATE notification_outbox
       SET sent_at = ?, last_error = ? || COALESCE(last_error, 'send did not finish')
       WHERE sent_at IS NULL AND attempts >= ? AND next_attempt_at <= ?`,
    )
    .run(ctx.now().toISOString(), GAVE_UP_PREFIX, MAX_ATTEMPTS, ctx.now().toISOString());
}

/** Takes one due row and leases it, so a concurrent `ui` and CLI never send it twice. */
function claimNext(ctx: OrknexContext): OutboxRow | undefined {
  return ctx.db
    .transaction((): OutboxRow | undefined => {
      const nowMs = ctx.now().getTime();
      const now = new Date(nowMs).toISOString();
      const recent = ctx.db
        .prepare('SELECT COUNT(*) AS n FROM notification_outbox WHERE sent_at > ? AND last_error IS NULL')
        .get(new Date(nowMs - 60_000).toISOString()) as { n: number };
      if (recent.n >= MAX_PER_MINUTE) {
        return undefined;
      }
      const row = ctx.db
        .prepare(
          `SELECT id, body, attempts FROM notification_outbox
           WHERE sent_at IS NULL AND attempts < ? AND (next_attempt_at IS NULL OR next_attempt_at <= ?)
           ORDER BY id LIMIT 1`,
        )
        .get(MAX_ATTEMPTS, now) as OutboxRow | undefined;
      if (row === undefined) {
        return undefined;
      }
      ctx.db
        .prepare('UPDATE notification_outbox SET attempts = attempts + 1, next_attempt_at = ? WHERE id = ?')
        .run(new Date(nowMs + LEASE_MS).toISOString(), row.id);
      return { ...row, attempts: row.attempts + 1 };
    })
    .immediate();
}

export interface FlushResult {
  sent: number;
  failed: number;
}

/**
 * Sends due notifications, oldest first. Stops at the first failure (retried later with backoff, at
 * most MAX_ATTEMPTS times) or when `budgetMs` is used up. Rows older than an hour are dropped unsent.
 */
export async function flushTelegramOutbox(
  ctx: OrknexContext,
  transport: TelegramTransport,
  opts: { budgetMs?: number } = {},
): Promise<FlushResult> {
  const result: FlushResult = { sent: 0, failed: 0 };
  if (!isTelegramEnabled(ctx.home)) {
    return result;
  }
  // A row whose last attempt died mid-send (crash after the lease) has no due check left; close it
  // before the quiet-queue early return so it never stays "pending" forever.
  giveUpExhausted(ctx);
  if (!hasDueNotifications(ctx)) {
    return result;
  }
  const startMs = Date.now();
  const nowMs = ctx.now().getTime();
  ctx.db
    .prepare("UPDATE notification_outbox SET sent_at = ?, last_error = 'expired' WHERE sent_at IS NULL AND created_at < ?")
    .run(new Date(nowMs).toISOString(), new Date(nowMs - EXPIRE_MS).toISOString());
  ctx.db.prepare('DELETE FROM notification_outbox WHERE created_at < ?').run(new Date(nowMs - KEEP_MS).toISOString());

  while (Date.now() - startMs < (opts.budgetMs ?? REQUEST_TIMEOUT_MS)) {
    const row = claimNext(ctx);
    if (row === undefined) {
      break;
    }
    try {
      await sendTelegramText(transport, readTelegramCredentials(ctx.home), row.body);
      ctx.db
        .prepare('UPDATE notification_outbox SET sent_at = ?, last_error = NULL WHERE id = ?')
        .run(ctx.now().toISOString(), row.id);
      result.sent += 1;
    } catch (err) {
      const message = redactSecrets(err instanceof OrknexError ? err.message : 'send failed').text;
      const retryAfterMs = err instanceof TelegramApiError ? (err.retryAfterSec ?? 0) * 1000 : 0;
      const delayMs = Math.max(retryAfterMs, RETRY_BASE_MS * 2 ** (row.attempts - 1));
      if (row.attempts >= MAX_ATTEMPTS) {
        // Final attempt: terminal, so it leaves the pending count (same marker style as 'expired'); the
        // error stays readable in last_error.
        ctx.db
          .prepare('UPDATE notification_outbox SET sent_at = ?, last_error = ? WHERE id = ?')
          .run(ctx.now().toISOString(), `${GAVE_UP_PREFIX}${message}`, row.id);
      } else {
        ctx.db
          .prepare('UPDATE notification_outbox SET next_attempt_at = ?, last_error = ? WHERE id = ?')
          .run(new Date(ctx.now().getTime() + delayMs).toISOString(), message, row.id);
      }
      ctx.logger.warn('telegram_send_failed', { attempts: row.attempts, message });
      result.failed += 1;
      break;
    }
  }
  return result;
}

const UpdatesSchema = z.array(
  z.object({
    update_id: z.number().int(),
    message: z
      .object({ text: z.string().optional(), chat: z.object({ id: z.number().int(), type: z.string() }) })
      .optional(),
  }),
);

export function generatePairingCode(): string {
  return String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
}

/** Setup only: waits until a private chat sends exactly `code` to the bot and returns its chat id. */
export async function pairTelegramChat(
  transport: TelegramTransport,
  token: string,
  code: string,
  opts: { timeoutMs?: number; pollMs?: number } = {},
): Promise<string> {
  const deadline = Date.now() + (opts.timeoutMs ?? 120_000);
  let offset: number | undefined;
  do {
    const updates = UpdatesSchema.safeParse(
      await callTelegram(transport, token, 'getUpdates', { timeout: 0, ...(offset !== undefined ? { offset } : {}) }),
    );
    if (!updates.success) {
      throw new OrknexError(
      'VALIDATION_ERROR',
      pick('Telegram beklenmeyen bir cevap verdi. Biraz sonra yeniden dene.', 'Telegram sent an unexpected response. Try again in a moment.'),
    );
    }
    for (const update of updates.data) {
      offset = update.update_id + 1;
      const message = update.message;
      if (message?.chat.type === 'private' && message.text?.trim() === code) {
        return String(message.chat.id);
      }
    }
    await new Promise((resolve) => setTimeout(resolve, opts.pollMs ?? 2000));
  } while (Date.now() < deadline);
  throw new OrknexError('VALIDATION_ERROR', pick('Kod bota ulaşmadı (süre doldu). orknex telegram setup ile tekrar dene.', 'The code did not reach the bot (time ran out). Try again with orknex telegram setup.'));
}

/** Saves the credentials only after a test message really went through. */
export async function enableTelegram(
  ctx: OrknexContext,
  transport: TelegramTransport,
  creds: TelegramCredentials,
  requestId: string,
): Promise<void> {
  assertTelegramToken(creds.token);
  assertTelegramChatId(creds.chatId);
  await sendTelegramText(transport, creds, telegramTestText());
  writeTelegramCredentials(ctx.home, creds);
  setTelegramEnabled(ctx.home, true);
  writeAuditLog(ctx.db, { requestId, callerId: 'operator', action: 'telegram_setup', outcome: 'ok' });
}

export function disableTelegram(ctx: OrknexContext, requestId: string): void {
  setTelegramEnabled(ctx.home, false);
  fs.rmSync(telegramEnvPath(ctx.home), { force: true });
  ctx.db.prepare('DELETE FROM notification_outbox WHERE sent_at IS NULL').run();
  writeAuditLog(ctx.db, { requestId, callerId: 'operator', action: 'telegram_off', outcome: 'ok' });
}

export interface TelegramStatus {
  enabled: boolean;
  configured: boolean;
  pending: number;
  lastError: string | null;
}

export function telegramStatus(ctx: OrknexContext): TelegramStatus {
  let configured = true;
  try {
    readTelegramCredentials(ctx.home);
  } catch {
    configured = false;
  }
  const pending = ctx.db.prepare('SELECT COUNT(*) AS n FROM notification_outbox WHERE sent_at IS NULL').get() as {
    n: number;
  };
  const failed = ctx.db
    .prepare(
      "SELECT last_error FROM notification_outbox WHERE last_error IS NOT NULL AND last_error <> 'expired' AND (sent_at IS NULL OR last_error LIKE 'gave up: %') ORDER BY id DESC LIMIT 1",
    )
    .get() as { last_error: string } | undefined;

  return {
    enabled: isTelegramEnabled(ctx.home),
    configured,
    pending: pending.n,
    lastError: failed?.last_error ?? null,
  };
}
