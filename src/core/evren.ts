import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { OrknexError } from './errors.js';
import { pick } from './i18n.js';

/**
 * Evren LLM Gateway: an OpenAI-compatible third-party gateway that serves the model of `evren` agents.
 * The agent runs the Codex harness; Codex fetches the API key itself by running `orknex evren-key`
 * (provider `auth.command`), so the key never appears in argv, the tmux/agent environment, rules,
 * audit_log or logs. Only `readEvrenApiKey` returns the key, and only the `evren-key` command calls it.
 */

export const DEFAULT_EVREN_MODEL = 'deepseek-v4.1-flash';

/** Context windows of the tool-capable Evren models (Codex has no metadata for them). */
export const EVREN_MODEL_CONTEXT_WINDOWS: Readonly<Record<string, number>> = {
  'deepseek-v4.1-flash': 1_048_576,
  'glm-5.3': 524_288,
  'qwen3.8-flash-next': 262_144,
  'gemma-4-31b': 262_144,
  'qwen3-vl-30b': 262_144,
};

/** Context window assumed for a well-formed model id outside the known table. */
export const EVREN_FALLBACK_CONTEXT_WINDOW = 131_072;

export const EVREN_MODEL_ID_RE = /^[a-z0-9][a-z0-9._-]{0,39}$/;

export interface EvrenModelSpec {
  model: string;
  contextWindow: number;
  compactLimit: number;
  known: boolean;
}

export function evrenModelSpec(model: string): EvrenModelSpec {
  if (!EVREN_MODEL_ID_RE.test(model) || model.split('.').includes('')) {
    throw new OrknexError(
      'VALIDATION_ERROR',
      pick(
        'Evren model adı geçersiz: küçük harf, rakam, ".", "_" ve "-" kullan (en çok 40 karakter). Geçerli adlar için varsayılan: ' +
          DEFAULT_EVREN_MODEL,
        'Invalid Evren model id: use lowercase letters, digits, ".", "_" and "-" (max 40). The default is ' + DEFAULT_EVREN_MODEL,
      ),
    );
  }
  const knownWindow = EVREN_MODEL_CONTEXT_WINDOWS[model];
  const contextWindow = knownWindow ?? EVREN_FALLBACK_CONTEXT_WINDOW;
  return {
    model,
    contextWindow,
    // Auto-compact at 80% of the window so long sessions compact before the gateway rejects them.
    compactLimit: Math.floor(contextWindow * 0.8),
    known: knownWindow !== undefined,
  };
}

/** Path of the operator's Evren env file: ORKNEX_EVREN_ENV_FILE, else ~/.config/evren/env. */
export function resolveEvrenEnvFile(env: NodeJS.ProcessEnv = process.env): string {
  const override = env.ORKNEX_EVREN_ENV_FILE;
  if (override !== undefined && override.trim().length > 0) {
    return path.resolve(override.trim());
  }
  return path.join(os.homedir(), '.config', 'evren', 'env');
}

const ENV_KEY_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * Parses shell-style `KEY=VALUE` lines without a shell: `export ` prefixes, matching single/double
 * quotes, CRLF, blank lines, `#` comments and unquoted trailing ` # comments` are handled; nothing is
 * expanded or executed.
 */
export function parseEvrenEnv(content: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const rawLine of content.split(/\r?\n|\r/)) {
    let line = rawLine.trim();
    if (line.length === 0 || line.startsWith('#')) {
      continue;
    }
    if (line.startsWith('export ') || line.startsWith('export\t')) {
      line = line.slice('export'.length).trim();
    }
    const eq = line.indexOf('=');
    if (eq <= 0) {
      continue;
    }
    const key = line.slice(0, eq).trim();
    if (!ENV_KEY_RE.test(key)) {
      continue;
    }
    let value = line.slice(eq + 1).trim();
    const quote = value[0];
    if ((quote === '"' || quote === "'") && value.length >= 2 && value.endsWith(quote)) {
      value = value.slice(1, -1);
    } else {
      const comment = value.search(/\s#/);
      if (comment >= 0) {
        value = value.slice(0, comment).trimEnd();
      }
    }
    out.set(key, value);
  }
  return out;
}

function missingFileMessage(): string {
  return pick(
    'Evren için anahtar dosyası yok. Evren, Codex programıyla çalışır; önce Codex\'in kurulu olduğundan emin ol. ' +
      'Sonra ~/.config/evren/env dosyasını (ya da ORKNEX_EVREN_ENV_FILE ile gösterdiğin dosyayı) oluştur ve içine ' +
      'EVREN_BASE_URL ile EVREN_API_KEY satırlarını yaz (dosya izni 600 olmalı: chmod 600 ~/.config/evren/env).',
    'The Evren key file is missing. Evren runs through the Codex program, so make sure Codex is installed first. ' +
      'Then create ~/.config/evren/env (or the file named by ORKNEX_EVREN_ENV_FILE) with EVREN_BASE_URL and ' +
      'EVREN_API_KEY lines (file mode 600: chmod 600 ~/.config/evren/env).',
  );
}

function readEnvFile(envFile: string): Map<string, string> {
  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(envFile);
  } catch {
    throw new OrknexError('VALIDATION_ERROR', missingFileMessage());
  }
  if (!stat.isFile()) {
    throw new OrknexError(
      'VALIDATION_ERROR',
      pick(
        `Evren anahtar dosyası düz bir dosya olmalı (kısayol ya da klasör olamaz): ${envFile}`,
        `The Evren key file must be a regular file (not a symlink or directory): ${envFile}`,
      ),
    );
  }
  const uid = typeof process.getuid === 'function' ? process.getuid() : undefined;
  if (uid !== undefined && stat.uid !== uid) {
    throw new OrknexError(
      'VALIDATION_ERROR',
      pick(
        `Evren anahtar dosyası senin kullanıcına ait olmalı: ${envFile}`,
        `The Evren key file must be owned by the current user: ${envFile}`,
      ),
    );
  }
  // The file holds the API key: any group/world bit (read included) exposes it to other accounts.
  if ((stat.mode & 0o077) !== 0) {
    throw new OrknexError(
      'VALIDATION_ERROR',
      pick(
        `Evren anahtar dosyasının izni çok açık: ${envFile}. Düzeltmek için: chmod 600 ${envFile}`,
        `The Evren key file is readable by other users: ${envFile}. Fix it with: chmod 600 ${envFile}`,
      ),
    );
  }
  let content: string;
  try {
    content = fs.readFileSync(envFile, 'utf8');
  } catch {
    throw new OrknexError(
      'VALIDATION_ERROR',
      pick(`Evren anahtar dosyası okunamadı: ${envFile}`, `The Evren key file could not be read: ${envFile}`),
    );
  }
  return parseEvrenEnv(content);
}

// https only, a plain host (optional port) and a conservative path: no userinfo, query, fragment,
// quotes or backslashes, so the value is safe inside a Codex TOML basic string.
const BASE_URL_RE = /^https:\/\/[A-Za-z0-9.-]+(?::\d{1,5})?(?:\/[A-Za-z0-9._~/-]*)?$/;

export function validateEvrenBaseUrl(raw: string): string {
  const value = raw.trim();
  if (!BASE_URL_RE.test(value)) {
    throw new OrknexError(
      'VALIDATION_ERROR',
      pick(
        'EVREN_BASE_URL https:// ile başlayan sade bir adres olmalı (kullanıcı adı, ? sorgusu ya da # parçası olmadan). Anahtar dosyasını düzelt.',
        'EVREN_BASE_URL must be an https:// URL with a plain host and path (no credentials, query or fragment). Fix it in the Evren key file.',
      ),
    );
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new OrknexError(
      'VALIDATION_ERROR',
      pick('EVREN_BASE_URL geçerli bir adres değil. Anahtar dosyasını düzelt.', 'EVREN_BASE_URL is not a valid URL. Fix it in the Evren key file.'),
    );
  }
  if (url.protocol !== 'https:' || url.username !== '' || url.password !== '' || url.search !== '' || url.hash !== '') {
    throw new OrknexError(
      'VALIDATION_ERROR',
      pick(
        'EVREN_BASE_URL https:// olmalı; kullanıcı adı, sorgu ve parça içeremez. Anahtar dosyasını düzelt.',
        'EVREN_BASE_URL must be https:// without credentials, query or fragment. Fix it in the Evren key file.',
      ),
    );
  }
  if (value.split('/').slice(3).includes('..')) {
    throw new OrknexError(
      'VALIDATION_ERROR',
      pick('EVREN_BASE_URL yolunda ".." olamaz. Anahtar dosyasını düzelt.', 'EVREN_BASE_URL path must not contain "..". Fix it in the Evren key file.'),
    );
  }
  // Codex appends `/responses`; a trailing slash would produce `//responses`.
  return value.replace(/\/+$/, '');
}

export interface EvrenConfig {
  baseUrl: string;
  hasKey: boolean;
  envFile: string;
}

export interface ReadEvrenOptions {
  envFile?: string;
  env?: NodeJS.ProcessEnv;
}

/** Launch-time view of the Evren env file: the base URL and whether a key exists, never the key. */
export function readEvrenConfig(opts: ReadEvrenOptions = {}): EvrenConfig {
  const envFile = opts.envFile ?? resolveEvrenEnvFile(opts.env);
  const vars = readEnvFile(envFile);
  const rawBaseUrl = vars.get('EVREN_BASE_URL');
  if (rawBaseUrl === undefined || rawBaseUrl.length === 0) {
    throw new OrknexError(
      'VALIDATION_ERROR',
      pick(
        `EVREN_BASE_URL anahtar dosyasında yok: ${envFile}. Dosyaya EVREN_BASE_URL=https://... satırını ekle.`,
        `EVREN_BASE_URL is missing from the Evren key file: ${envFile}. Add an EVREN_BASE_URL=https://... line.`,
      ),
    );
  }
  const key = vars.get('EVREN_API_KEY');
  return {
    baseUrl: validateEvrenBaseUrl(rawBaseUrl),
    hasKey: key !== undefined && key.length > 0,
    envFile,
  };
}

/** Returns the API key. Only the operator-side `orknex evren-key` command may call this. */
export function readEvrenApiKey(opts: ReadEvrenOptions = {}): string {
  const envFile = opts.envFile ?? resolveEvrenEnvFile(opts.env);
  const key = readEnvFile(envFile).get('EVREN_API_KEY');
  if (key === undefined || key.length === 0) {
    throw new OrknexError(
      'VALIDATION_ERROR',
      pick(
        `EVREN_API_KEY anahtar dosyasında yok: ${envFile}. Dosyaya EVREN_API_KEY satırını ekle.`,
        `EVREN_API_KEY is missing from the Evren key file: ${envFile}. Add an EVREN_API_KEY line.`,
      ),
    );
  }
  if (/[\s\0]/.test(key)) {
    throw new OrknexError(
      'VALIDATION_ERROR',
      pick(
        `EVREN_API_KEY boşluk ya da denetim karakteri içeriyor: ${envFile}. Anahtarı yeniden yapıştır.`,
        `EVREN_API_KEY contains whitespace or control characters: ${envFile}. Paste the key again.`,
      ),
    );
  }
  return key;
}
