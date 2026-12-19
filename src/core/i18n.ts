import process from 'node:process';
import type { MenuLanguage } from './types.js';

/**
 * Language for a given locale environment: Turkish when the first of LC_ALL, LC_MESSAGES, LANG that is
 * set starts with `tr`, otherwise English. Pure so it can be tested without touching the process env.
 */
export function languageFromEnv(env: Readonly<Record<string, string | undefined>>): MenuLanguage {
  const locale = ['LC_ALL', 'LC_MESSAGES', 'LANG']
    .map((name) => env[name])
    .find((value): value is string => value !== undefined && value !== '');
  return locale !== undefined && locale.toLowerCase().startsWith('tr') ? 'tr' : 'en';
}

/**
 * Language of human CLI text. It follows the environment's locale unless the CLI sets it from the
 * operator's menu language or config; the MCP server never does, so what agents receive does not change.
 */
let uiLanguage: MenuLanguage = languageFromEnv(process.env);

export function setUiLanguage(language: MenuLanguage): void {
  uiLanguage = language;
}

export function getUiLanguage(): MenuLanguage {
  return uiLanguage;
}

export function pick(tr: string, en: string): string {
  return uiLanguage === 'en' ? en : tr;
}

/** Text in an explicit language, for callers that resolve it per request instead of using the global one. */
export function pickIn(language: MenuLanguage, tr: string, en: string): string {
  return language === 'en' ? en : tr;
}

const MAX_ACCEPT_LANGUAGE_CHARS = 256;
const MAX_ACCEPT_LANGUAGE_ITEMS = 16;

/**
 * First supported language (`tr` or `en`) of an `Accept-Language` header by q-order, or null.
 * Defensive: the header is capped, split with plain string operations (no backtracking patterns) and
 * anything unreadable is skipped.
 */
export function languageFromAcceptLanguage(header: string | undefined): MenuLanguage | null {
  if (header === undefined || header === '') {
    return null;
  }
  const items = header.slice(0, MAX_ACCEPT_LANGUAGE_CHARS).split(',').slice(0, MAX_ACCEPT_LANGUAGE_ITEMS);
  let bestLanguage: MenuLanguage | null = null;
  let bestQ = 0;
  for (const item of items) {
    const parts = item.split(';');
    const tag = (parts[0] ?? '').trim().toLowerCase();
    const language: MenuLanguage | null =
      tag === 'tr' || tag.startsWith('tr-') ? 'tr' : tag === 'en' || tag.startsWith('en-') ? 'en' : null;
    if (language === null) {
      continue;
    }
    let q = 1;
    for (const param of parts.slice(1)) {
      const trimmed = param.trim();
      if (trimmed.startsWith('q=')) {
        const parsed = Number(trimmed.slice(2));
        q = Number.isFinite(parsed) && parsed >= 0 && parsed <= 1 ? parsed : 0;
      }
    }
    if (q > bestQ) {
      bestLanguage = language;
      bestQ = q;
    }
  }
  return bestLanguage;
}

/** Value of the panel's own `orknex_lang` cookie when it is exactly `tr` or `en`, else null. */
export function languageFromCookieValue(value: string | null): MenuLanguage | null {
  return value === 'tr' || value === 'en' ? value : null;
}
