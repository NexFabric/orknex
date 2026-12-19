export interface RedactResult {
  text: string;
  redacted: boolean;
}

interface RedactPattern {
  name: string;
  regex: RegExp;
  replace: (match: string, ...groups: string[]) => { value: string; changed: boolean };
}

const REDACTED_MARKER_PREFIX = '[REDACTED:';

const SENSITIVE_FIELD_KEY_RE =
  /^(?:password|passwd|secret|token|api[_-]?key|private[_-]?key|authorization|sessiontoken|access[_-]?token|refresh[_-]?token)$/i;

const REDACT_PATTERNS: readonly RedactPattern[] = [
  {
    name: 'orknex_token',
    regex: /(?<![A-Za-z0-9_-])ork_[A-Za-z0-9_-]{20,}/g,
    replace: () => ({ value: '[REDACTED:orknex_token]', changed: true }),
  },
  {
    name: 'anthropic_key',
    regex: /(?<![A-Za-z0-9_-])sk-ant-[A-Za-z0-9_-]{20,}/g,
    replace: () => ({ value: '[REDACTED:anthropic_key]', changed: true }),
  },
  {
    name: 'api_key',
    regex: /(?<![A-Za-z0-9_-])sk-[A-Za-z0-9_-]{20,}/g,
    replace: () => ({ value: '[REDACTED:api_key]', changed: true }),
  },
  {
    // Telegram bot token, bare or inside an API URL (`/bot<id>:<secret>`).
    name: 'telegram_token',
    regex: /(?<!\d)\d{6,12}:[A-Za-z0-9_-]{30,}/g,
    replace: () => ({ value: '[REDACTED:telegram_token]', changed: true }),
  },
  {
    name: 'github_token',
    regex: /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g,
    replace: () => ({ value: '[REDACTED:github_token]', changed: true }),
  },
  {
    // Fine-grained GitHub PAT: github_pat_<22>_<59>.
    name: 'github_pat',
    regex: /(?<![A-Za-z0-9_-])github_pat_[A-Za-z0-9_]{36,}/g,
    replace: () => ({ value: '[REDACTED:github_token]', changed: true }),
  },
  {
    name: 'gitlab_token',
    regex: /(?<![A-Za-z0-9_-])glpat-[A-Za-z0-9_.-]{20,}/g,
    replace: () => ({ value: '[REDACTED:gitlab_token]', changed: true }),
  },
  {
    // npm granular/automation tokens: npm_ + exactly 36 alphanumerics.
    name: 'npm_token',
    regex: /(?<![A-Za-z0-9_-])npm_[A-Za-z0-9]{36}(?![A-Za-z0-9_-])/g,
    replace: () => ({ value: '[REDACTED:npm_token]', changed: true }),
  },
  {
    // Hugging Face access tokens: hf_ + 34 letters (length checked loosely, alphanumerics only).
    name: 'huggingface_token',
    regex: /(?<![A-Za-z0-9_-])hf_[A-Za-z0-9]{30,}(?![A-Za-z0-9_-])/g,
    replace: () => ({ value: '[REDACTED:huggingface_token]', changed: true }),
  },
  {
    name: 'aws_key',
    regex: /\bAKIA[0-9A-Z]{16}\b/g,
    replace: () => ({ value: '[REDACTED:aws_key]', changed: true }),
  },
  {
    name: 'google_key',
    regex: /\bAIza[0-9A-Za-z_-]{35}\b/g,
    replace: () => ({ value: '[REDACTED:google_key]', changed: true }),
  },
  {
    name: 'jwt',
    regex: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
    replace: () => ({ value: '[REDACTED:jwt]', changed: true }),
  },
  {
    name: 'private_key',
    // An unterminated block (cut by a capture window or message cap) is redacted to the end of the text, so the
    // key body never survives. `$` without the m flag is end of input; the lazy scan stays linear per header.
    regex: /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
    replace: () => ({ value: '[REDACTED:private_key]', changed: true }),
  },
  {
    name: 'aws_secret',
    regex: /(aws_secret_access_key["']?\s*[:=]\s*["']?)([A-Za-z0-9/+=]{30,})/gi,
    replace: (_m, prefix = '') => ({ value: `${prefix}[REDACTED:aws_secret]`, changed: true }),
  },
  {
    name: 'stripe_key',
    regex: /\b(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]{10,}\b/g,
    replace: () => ({ value: '[REDACTED:stripe_key]', changed: true }),
  },
  {
    name: 'slack_token',
    regex: /\bxox[abprs]-[A-Za-z0-9-]{10,}/g,
    replace: () => ({ value: '[REDACTED:slack_token]', changed: true }),
  },
  {
    name: 'xai_key',
    regex: /(?<![A-Za-z0-9_-])xai-[A-Za-z0-9]{20,}/g,
    replace: () => ({ value: '[REDACTED:xai_key]', changed: true }),
  },
  {
    name: 'sendgrid_key',
    regex: /(?<![A-Za-z0-9_-])SG\.[\w-]{16,}\.[\w-]{16,}/g,
    replace: () => ({ value: '[REDACTED:sendgrid_key]', changed: true }),
  },
  {
    name: 'digitalocean_token',
    regex: /(?<![A-Za-z0-9_-])do[pro]_v1_[a-f0-9]{64}/g,
    replace: () => ({ value: '[REDACTED:digitalocean_token]', changed: true }),
  },
  {
    // Google OAuth refresh token: `1//0` + a long base64url tail.
    name: 'google_refresh_token',
    regex: /(?<![A-Za-z0-9_/-])1\/\/0[\w-]{20,}/g,
    replace: () => ({ value: '[REDACTED:google_refresh_token]', changed: true }),
  },
  {
    name: 'google_oauth',
    regex: /\bya29\.[A-Za-z0-9_-]{20,}/g,
    replace: () => ({ value: '[REDACTED:google_oauth]', changed: true }),
  },
  {
    name: 'url_credentials',
    regex: /(?<![A-Za-z0-9+.-])([A-Za-z][A-Za-z0-9+.-]{0,31}:\/\/)([^\s:@/'"]*):([^\s@/'"]+)@/g,
    replace: (_m, scheme = '') => ({ value: `${scheme}[REDACTED:url_credentials]@`, changed: true }),
  },
  {
    name: 'auth_header',
    // The value may be quoted as a whole (JSON: "Authorization": "Basic abc") or only after the scheme.
    regex: /(Authorization["']?\s*:\s*["']?(?:Bearer|Basic)\s+['"]?)([^\s'"]+)(['"]?)/gi,
    replace: (match, prefix = '', secret = '', suffix = '') => {
      // Preserve more specific markers placed by earlier rules (e.g. ork_ or JWT).
      if (secret.startsWith(REDACTED_MARKER_PREFIX)) {
        return { value: match, changed: false };
      }
      return { value: `${prefix}[REDACTED:auth_header]${suffix}`, changed: true };
    },
  },
  {
    name: 'bearer_token',
    regex: /\bBearer\s+([A-Za-z0-9._~+/=-]{16,})/g,
    replace: (match, secret = '') => {
      if (secret.startsWith(REDACTED_MARKER_PREFIX) || secret.startsWith('[')) {
        return { value: match, changed: false };
      }
      return { value: 'Bearer [REDACTED:bearer_token]', changed: true };
    },
  },
  {
    // `_pass`/`_pwd` catch DB_PASS= and MYSQL_PWD= (the name before the underscore stays as text); PGPASSWORD=
    // and DB_PASSWORD= already match `password`. No variable-length name prefix: it made long texts slow.
    name: 'secret_assignment_quoted',
    regex:
      /((?:password|passwd|passphrase|_pass|_pwd|secret|token|api[_-]?key|private[_-]?key)["']?\s*[:=]\s*)(["'])((?:(?!\2)[^\n]){4,})\2/gi,
    replace: (match, prefix = '', quote = '"', secret = '') => {
      if (secret.startsWith(REDACTED_MARKER_PREFIX)) {
        return { value: match, changed: false };
      }
      return { value: `${prefix}${quote}[REDACTED:secret_assignment]${quote}`, changed: true };
    },
  },
  {
    name: 'secret_assignment_unquoted',
    regex: /((?:password|passwd|passphrase|_pass|_pwd|secret|token|api[_-]?key|private[_-]?key)\s*[:=]\s*)([^\s'"\n,}{]{8,})/gi,
    replace: (match, prefix = '', secret = '') => {
      if (secret.startsWith(REDACTED_MARKER_PREFIX)) {
        return { value: match, changed: false };
      }
      return { value: `${prefix}[REDACTED:secret_assignment]`, changed: true };
    },
  },
  {
    // Short unquoted values (4-7 chars) only when the separator is a bare `=` (`password=abcd`). With `:` or spaces
    // around the separator, prose such as `password: please enter it` must keep passing, so those stay at 8+.
    name: 'secret_assignment_short_unquoted',
    regex: /((?:password|passwd|passphrase|_pass|_pwd|secret|token|api[_-]?key|private[_-]?key)=)([^\s'"\n,}{]{4,7})(?![^\s'"\n,}{])/gi,
    replace: (match, prefix = '', secret = '') => {
      if (secret.startsWith(REDACTED_MARKER_PREFIX)) {
        return { value: match, changed: false };
      }
      return { value: `${prefix}[REDACTED:secret_assignment]`, changed: true };
    },
  },
];

export function redactSecrets(input: string): RedactResult {
  let text = input;
  let redacted = false;

  for (const pattern of REDACT_PATTERNS) {
    text = text.replace(pattern.regex, (match, ...args: unknown[]) => {
      // String.prototype.replace passes (...captures, offset, fullString[, namedGroups]).
      const tailCount =
        args.length >= 3 && typeof args[args.length - 1] === 'object' && args[args.length - 1] !== null
          ? 3
          : 2;
      const groups = args
        .slice(0, Math.max(0, args.length - tailCount))
        .map((arg) => (typeof arg === 'string' ? arg : ''));
      const result = pattern.replace(match, ...groups);
      if (result.changed) {
        redacted = true;
      }
      return result.value;
    });
  }

  return { text, redacted };
}

function redactObjectInternal(value: unknown, seen: WeakSet<object>): unknown {
  if (typeof value === 'string') {
    return redactSecrets(value).text;
  }

  if (value === null || typeof value !== 'object') {
    return value;
  }

  if (value instanceof Date) {
    return value;
  }

  if (seen.has(value)) {
    return '[Circular]';
  }
  seen.add(value);

  if (Array.isArray(value)) {
    return value.map((item) => redactObjectInternal(item, seen));
  }

  if (value instanceof Error) {
    const out: Record<string, unknown> = {
      name: redactSecrets(value.name).text,
      message: redactSecrets(value.message).text,
    };
    if (value.stack !== undefined) {
      out.stack = redactSecrets(value.stack).text;
    }
    return out;
  }

  const out: Record<string, unknown> = {};
  for (const [key, entryValue] of Object.entries(value)) {
    if (typeof entryValue === 'string' && SENSITIVE_FIELD_KEY_RE.test(key)) {
      const res = redactSecrets(entryValue);
      if (res.redacted || entryValue.startsWith(REDACTED_MARKER_PREFIX)) {
        out[key] = res.text;
      } else if (entryValue.length > 0) {
        out[key] = '[REDACTED:secret_field]';
      } else {
        out[key] = entryValue;
      }
      continue;
    }
    out[key] = redactObjectInternal(entryValue, seen);
  }
  return out;
}

export function redactObject(obj: unknown): unknown {
  return redactObjectInternal(obj, new WeakSet<object>());
}
