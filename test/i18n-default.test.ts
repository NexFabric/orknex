import { describe, expect, it } from 'vitest';
import { languageFromEnv } from '../src/core/i18n.js';

describe('languageFromEnv', () => {
  it('uses Turkish for a Turkish locale', () => {
    expect(languageFromEnv({ LANG: 'tr_TR.UTF-8' })).toBe('tr');
  });

  it('uses English for an English locale', () => {
    expect(languageFromEnv({ LANG: 'en_US.UTF-8' })).toBe('en');
  });

  it('uses English when no locale variable is set', () => {
    expect(languageFromEnv({})).toBe('en');
  });

  it('lets LC_ALL win over LC_MESSAGES and LANG', () => {
    expect(languageFromEnv({ LC_ALL: 'en_US.UTF-8', LC_MESSAGES: 'tr_TR.UTF-8', LANG: 'tr_TR.UTF-8' })).toBe('en');
    expect(languageFromEnv({ LC_MESSAGES: 'tr_TR.UTF-8', LANG: 'en_US.UTF-8' })).toBe('tr');
  });

  it('skips empty variables', () => {
    expect(languageFromEnv({ LC_ALL: '', LANG: 'tr_TR.UTF-8' })).toBe('tr');
  });
});
