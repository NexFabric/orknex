import { afterEach, describe, expect, it } from 'vitest';
import { setupStepEnv } from '../src/core/worktree-setup.js';
import { setAgentEnvPassthrough, tmuxSpawnEnv } from '../src/core/tmux.js';

const SECRETS = {
  GITHUB_TOKEN: 'a', NPM_TOKEN: 'b', AWS_SECRET_ACCESS_KEY: 'c', AWS_PROFILE: 'd', GH_HOST: 'e',
  DB_PASSWORD: 'f', STRIPE_API_KEY: 'g', MY_PRIVATE_KEY: 'h', slack_token: 'j',
};

describe('tmuxSpawnEnv', () => {
  afterEach(() => setAgentEnvPassthrough([]));

  it("drops the operator's outer pane id so a detach never stops another agent", () => {
    expect(tmuxSpawnEnv({ TMUX_PANE: '%0', PATH: '/bin' })).toEqual({ PATH: '/bin' });
  });

  it('strips secret-looking variables and keeps ordinary ones', () => {
    expect(tmuxSpawnEnv({ ...SECRETS, PATH: '/bin', HOME: '/h', npm_config_registry: 'r', LANG: 'C' })).toEqual({
      PATH: '/bin', HOME: '/h', npm_config_registry: 'r', LANG: 'C',
    });
  });

  it('keeps the ssh-agent socket path (git over ssh), which only looks secret by name', () => {
    expect(tmuxSpawnEnv({ SSH_AUTH_SOCK: '/tmp/agent.sock', PATH: '/bin' })).toEqual({ SSH_AUTH_SOCK: '/tmp/agent.sock', PATH: '/bin' });
  });

  it('keeps the agent CLI sign-in variables for the tmux server', () => {
    const env = tmuxSpawnEnv({ ANTHROPIC_API_KEY: 'a', GEMINI_API_KEY: 'g', OPENAI_API_KEY: 'o', XAI_API_KEY: 'x', CODEX_API_KEY: 'c', GOOGLE_API_KEY: 'k', GITHUB_TOKEN: 't' });
    expect(Object.keys(env).sort()).toEqual(['ANTHROPIC_API_KEY', 'CODEX_API_KEY', 'GEMINI_API_KEY', 'GOOGLE_API_KEY', 'OPENAI_API_KEY', 'XAI_API_KEY']);
  });

  it('keeps exact passthrough names, nothing broader', () => {
    setAgentEnvPassthrough(['GITHUB_TOKEN']);
    expect(tmuxSpawnEnv({ GITHUB_TOKEN: 't', GITHUB_TOKEN_2: 'u', NPM_TOKEN: 'n' })).toEqual({ GITHUB_TOKEN: 't' });
    expect(tmuxSpawnEnv({ NPM_TOKEN: 'n', X: '1' }, { passthrough: ['NPM_TOKEN'] })).toEqual({ NPM_TOKEN: 'n', X: '1' });
  });

  it('never restores the identity variables, even when listed', () => {
    expect(tmuxSpawnEnv({ ORKNEX_SESSION_TOKEN: 's', EVREN_API_KEY: 'e' }, { passthrough: ['ORKNEX_SESSION_TOKEN', 'EVREN_API_KEY'] })).toEqual({});
  });
});

describe('setupStepEnv', () => {
  afterEach(() => setAgentEnvPassthrough([]));

  it('strips secrets and the agent sign-in keys, keeps passthrough and extras', () => {
    setAgentEnvPassthrough(['NPM_TOKEN']);
    const env = setupStepEnv(
      { ...SECRETS, ANTHROPIC_API_KEY: 'a', OPENAI_API_KEY: 'o', PATH: '/bin', ORKNEX_HOME: '/h' },
      { ORKNEX_PORT: '41000' },
    );
    expect(env).toEqual({ NPM_TOKEN: 'b', PATH: '/bin', ORKNEX_PORT: '41000' });
  });
});

describe('isCommandAvailable (missing agent CLI is reported, not started)', () => {
  it('finds names on PATH and executable paths, and rejects missing or non-executable ones', async () => {
    const { isCommandAvailable } = await import('../src/core/tmux.js');
    const fs = await import('node:fs');
    const os = await import('node:os');
    const path = await import('node:path');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orknex-cmd-'));
    try {
      fs.writeFileSync(path.join(dir, 'fakecli'), '#!/bin/sh\n', { mode: 0o755 });
      fs.writeFileSync(path.join(dir, 'notexec'), 'x', { mode: 0o644 });
      expect(isCommandAvailable('fakecli', `/nonexistent${path.delimiter}${dir}`)).toBe(true);
      expect(isCommandAvailable(path.join(dir, 'fakecli'), undefined)).toBe(true);
      expect(isCommandAvailable('notexec', dir)).toBe(false);
      expect(isCommandAvailable('surely-not-installed-cli', dir)).toBe(false);
      expect(isCommandAvailable('fakecli', undefined)).toBe(false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
