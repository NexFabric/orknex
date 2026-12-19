import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { initOrknexHome } from '../src/core/index.js';
import { openDatabase } from '../src/core/db.js';

const CLI_PATH = path.resolve('dist/cli.js');

// Commands that act with the operator's identity: a worker agent's shell must not reach them.
const GUARDED: string[][] = [
  ['send', '--to', 'x', '--body', 'hi', '--idempotency-key', 'k1'],
  ['start', '--cwd', '/tmp'],
  ['go', 'claude', 'w1', '--no-attach'],
  ['screen', 'x'],
  ['stop', 'x'],
  ['stop', '--all'],
  ['reconcile'],
  ['audit'],
  ['setup-agy'],
  ['setup-grok'],
];

describe('operator identity commands refuse a worker shell', () => {
  let root: string;
  let home: string;
  let socket: string;
  let bin: string;

  beforeAll(() => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'orknex-worker-guard-')));
    home = path.join(root, 'home');
    initOrknexHome(home, root);
    openDatabase(home).close();
    socket = (JSON.parse(fs.readFileSync(path.join(home, 'config.json'), 'utf8')) as { tmuxSocket: string }).tmuxSocket;
    // A stub tmux that reports "no server": no real tmux server is ever touched.
    bin = path.join(root, 'bin');
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, 'tmux'), '#!/bin/sh\necho "no server running on /tmp/none" >&2\nexit 1\n', { mode: 0o755 });
  });
  afterAll(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  const run = (args: string[], extraEnv: Record<string, string> = {}) =>
    spawnSync(process.execPath, [CLI_PATH, ...args], {
      env: { PATH: `${bin}:/usr/bin:/bin`, HOME: root, ORKNEX_HOME: home, ...extraEnv },
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 20_000,
    });
  const refused = (res: { status: number | null; stdout: string; stderr: string }): boolean =>
    res.status !== 0 && /operator-only/.test(`${res.stdout}${res.stderr}`);

  it.each(GUARDED)('refuses %s with an agent identity env', (...args) => {
    expect(refused(run(args, { ORKNEX_AGENT_ID: 'ag_x' }))).toBe(true);
    expect(refused(run(args, { ORKNEX_MCP_ENV_FILE: path.join(root, 'x.mcp.json') }))).toBe(true);
  });

  it.each(GUARDED)('refuses %s inside the orknex tmux server ($TMUX)', (...args) => {
    expect(refused(run(args, { TMUX: `/tmp/tmux-501/${socket},123,0` }))).toBe(true);
  });

  it.each(GUARDED)('does not refuse %s from the operator shell (no worker markers)', (...args) => {
    const res = run(args);
    expect(`${res.stdout}${res.stderr}`).not.toMatch(/operator-only/);
  });

  it('keeps read-only listing allowed inside a worker shell', () => {
    for (const args of [['status'], ['list'], ['--version']]) {
      const res = run(args, { ORKNEX_AGENT_ID: 'ag_x', TMUX: `/tmp/tmux-501/${socket},123,0` });
      expect(`${res.stdout}${res.stderr}`).not.toMatch(/operator-only/);
    }
  });

  it('lets the stop-on-close hook (no pane above it) stop an agent even though tmux exports $TMUX', () => {
    const res = run(['stop', 'nobody', '--json', '--reason', 'terminal_closed'], { TMUX: `/tmp/tmux-501/${socket},123,0` });
    expect(`${res.stdout}${res.stderr}`).not.toMatch(/operator-only/);
    // Without that reason the same $TMUX is refused.
    expect(refused(run(['stop', 'nobody', '--json'], { TMUX: `/tmp/tmux-501/${socket},123,0` }))).toBe(true);
  });
});
