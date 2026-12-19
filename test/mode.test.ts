import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { minimalPathWithTmux, useTestTmuxSocket } from './tmux-socket.js';
import {
  buildLaunchCommand,
  initOrknexHome,
  loadCliRule,
  loadConfig,
  setClaudeMode,
} from '../src/core/index.js';

const CLI_PATH = path.resolve('dist/cli.js');
const params = {
  name: 'boss',
  agentId: 'agt_x',
  parentLabel: 'operator',
  mcpConfigPath: '/tmp/orknex-home/run/agt_x.mcp.json',
  mcpCommand: '/usr/local/bin/node',
  mcpEntry: '/opt/orknex/dist/mcp.js',
};

function modeOf(args: string[]): string | undefined {
  return args[args.indexOf('--permission-mode') + 1];
}

describe('claude permission mode setting', () => {
  let tempRoot: string;
  let home: string;

  beforeEach(() => {
    tempRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'orknex-mode-')));
    home = path.join(tempRoot, 'home');
    initOrknexHome(home, tempRoot);
    useTestTmuxSocket(home, 'mode');
  });

  afterEach(() => {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  it('launches with the chosen mode', () => {
    for (const claudeMode of ['manual', 'auto'] as const) {
      expect(modeOf(buildLaunchCommand(loadCliRule('claude'), { ...params, claudeMode }, []).args)).toBe(claudeMode);
    }
  });

  it('persists one role without touching the other', () => {
    expect(setClaudeMode(home, 'child', 'manual')).toEqual({
      previous: 'auto',
      modes: { root: 'manual', child: 'manual' },
    });
    expect(loadConfig(home).permissions.claudeMode).toEqual({ root: 'manual', child: 'manual' });
    expect(fs.statSync(path.join(home, 'config.json')).mode & 0o777).toBe(0o600);
  });

  // The change needs the operator's own terminal: run under a pseudo-terminal (`script`).
  function runCli(args: string[], extraEnv: Record<string, string> = {}, command = 'mode') {
    const argv = [process.execPath, CLI_PATH, command, ...args];
    const quoted = argv.map((a) => `'${a.replace(/'/g, `'\\''`)}'`).join(' ');
    const [cmd, cmdArgs] =
      process.platform === 'darwin'
        ? ['script', ['-q', '/dev/null', ...argv]]
        : ['script', ['-qec', quoted, '/dev/null']];
    return spawnSync(cmd, cmdArgs as string[], {
      env: { PATH: minimalPathWithTmux(), HOME: os.homedir(), ORKNEX_HOME: home, LANG: 'tr_TR.UTF-8', ...extraEnv },
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  }

  it('shows the default and changes it from the operator terminal', () => {
    expect(runCli([]).stdout).toContain('her şeyi sorar');
    expect(runCli(['ana', 'otomatik']).status).toBe(0);
    expect(loadConfig(home).permissions.claudeMode).toEqual({ root: 'auto', child: 'auto' });
  });

  it('refuses a change from inside an agent shell', () => {
    for (const env of [{ ORKNEX_AGENT_ID: 'agt_x' }, { TMUX: `/private/tmp/tmux-501/${loadConfig(home).tmuxSocket},1,0` }]) {
      expect(runCli(['ana', 'otomatik'], env as Record<string, string>).status).toBe(1);
    }
    expect(loadConfig(home).permissions.claudeMode).toBeUndefined();
  });

  it('rejects unsafe or unknown values', () => {
    expect(runCli(['ana', 'bypassPermissions']).status).toBe(1);
    expect(runCli(['ana']).status).toBe(1);
  });
});
