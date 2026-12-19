import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { initOrknexHome, loadConfig } from '../src/core/index.js';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');
const CLI_PATH = path.join(REPO_ROOT, 'dist', 'cli.js');
const MCP_PATH = path.join(REPO_ROOT, 'dist', 'mcp.js');

// Never the real agy: keeps its "global MCP list" in a temp state file and logs every argv.
const FAKE_AGY = `#!/bin/bash
printf '%s\\n' "$(printf '<%s>' "$@")" >> "$FAKE_AGY_LOG"
state="$FAKE_AGY_STATE"
touch "$state"
if [ "$1" = mcp ] && [ "$2" = list ]; then
  if [ ! -s "$state" ]; then echo "No MCP servers configured."; exit 0; fi
  echo "Configured MCP servers:"
  echo
  while IFS='|' read -r n c; do echo "✓ $n: $c (stdio) - Connected"; done < "$state"
  exit 0
fi
if [ "$1" = mcp ] && [ "$2" = add ]; then
  name="$3"
  if [ "$4" != "--" ]; then echo "expected -- before the command" >&2; exit 2; fi
  shift 4
  grep -v "^$name|" "$state" > "$state.tmp"; mv "$state.tmp" "$state"
  echo "$name|$*" >> "$state"
  echo "MCP server \\"$name\\" added."
  exit 0
fi
if [ "$1" = mcp ] && [ "$2" = remove ]; then
  grep -v "^$3|" "$state" > "$state.tmp"; mv "$state.tmp" "$state"
  exit 0
fi
echo "unknown command" >&2
exit 3
`;

interface CliResult {
  status: number;
  json: { ok: boolean; data?: Record<string, unknown>; error?: { code: string; message: string } };
  stdout: string;
}

describe('orknex setup-agy (fake agy on PATH)', () => {
  let tempRoot: string;
  let home: string;
  let bin: string;
  let stateFile: string;
  let logFile: string;

  beforeEach(() => {
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'orknex-setup-agy-'));
    home = path.join(tempRoot, 'home');
    const workDir = path.join(tempRoot, 'workspace');
    fs.mkdirSync(workDir, { recursive: true });
    initOrknexHome(home, workDir);
    bin = path.join(tempRoot, 'bin');
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, 'agy'), FAKE_AGY, { mode: 0o755 });
    stateFile = path.join(tempRoot, 'agy-state.txt');
    logFile = path.join(tempRoot, 'agy-argv.log');
    fs.writeFileSync(stateFile, 'chrome-devtools|npx chrome-devtools-mcp@latest\ncontext|/usr/bin/ctx serve\n');
  });

  afterEach(() => {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  function runCli(args: string[], extraEnv: Record<string, string> = {}, pathDir = bin): CliResult {
    const env: Record<string, string> = {
      PATH: `${pathDir}:/usr/bin:/bin`,
      HOME: os.homedir(),
      ORKNEX_HOME: home,
      FAKE_AGY_STATE: stateFile,
      FAKE_AGY_LOG: logFile,
      ...extraEnv,
    };
    const res = spawnSync(process.execPath, [CLI_PATH, 'setup-agy', ...args, '--json'], {
      env,
      encoding: 'utf8',
      timeout: 20_000,
    });
    if (res.error) throw res.error;
    const line = res.stdout.trim().split('\n').pop() ?? '{}';
    return { status: res.status ?? 1, json: JSON.parse(line) as CliResult['json'], stdout: res.stdout };
  }

  const calls = (): string[] => (fs.existsSync(logFile) ? fs.readFileSync(logFile, 'utf8').trim().split('\n') : []);
  const state = (): string => fs.readFileSync(stateFile, 'utf8');
  const auditActions = (): Array<{ action: string; outcome: string }> => {
    const db = new Database(path.join(home, 'orknex.db'), { readonly: true });
    try {
      return db.prepare("SELECT action, outcome FROM audit_log WHERE action = 'setup_agy' ORDER BY id").all() as Array<{
        action: string;
        outcome: string;
      }>;
    } finally {
      db.close();
    }
  };

  it('adds the static orknex server once, verifies it, sets the flag and leaves other servers alone', () => {
    const first = runCli([]);
    expect(first.status).toBe(0);
    expect(first.json.data?.action).toBe('added');
    expect(first.json.data?.ranArgs).toEqual(['mcp', 'add', 'orknex', '--', process.execPath, MCP_PATH]);
    expect(calls()).toEqual([
      '<mcp><list>',
      `<mcp><add><orknex><--><${process.execPath}><${MCP_PATH}>`,
      '<mcp><list>',
    ]);
    expect(state()).toContain('chrome-devtools|npx chrome-devtools-mcp@latest\n');
    expect(state()).toContain('context|/usr/bin/ctx serve\n');
    expect(state()).toContain(`orknex|${process.execPath} ${MCP_PATH}\n`);
    expect(state()).not.toMatch(/ORKNEX_|ork_/);
    expect(loadConfig(home).integrations?.agyMcpRegistered).toBe(true);
    expect(fs.statSync(path.join(home, 'config.json')).mode & 0o777).toBe(0o600);

    // Idempotent: second run only lists.
    fs.rmSync(logFile);
    const second = runCli([]);
    expect(second.json.data?.action).toBe('unchanged');
    expect(calls()).toEqual(['<mcp><list>']);
    expect(auditActions()).toEqual([
      { action: 'setup_agy', outcome: 'ok' },
      { action: 'setup_agy', outcome: 'ok' },
    ]);
  });

  it('updates an orknex entry that points at another command', () => {
    fs.appendFileSync(stateFile, 'orknex|/old/node /old/dist/mcp.js\n');
    const res = runCli([]);
    expect(res.json.data?.action).toBe('updated');
    expect(res.json.data?.previousDetail).toContain('/old/dist/mcp.js');
    expect(state()).not.toContain('/old/');
    expect(state().match(/^orknex\|/gm)).toHaveLength(1);
    expect(state()).toContain('context|/usr/bin/ctx serve\n');
  });

  it('--remove removes only orknex, clears the flag, and is a no-op when absent', () => {
    expect(runCli([]).status).toBe(0);
    const removed = runCli(['--remove']);
    expect(removed.json.data?.action).toBe('removed');
    expect(state()).toBe('chrome-devtools|npx chrome-devtools-mcp@latest\ncontext|/usr/bin/ctx serve\n');
    expect(loadConfig(home).integrations?.agyMcpRegistered).toBe(false);
    fs.rmSync(logFile);
    const again = runCli(['--remove']);
    expect(again.json.data?.action).toBe('absent');
    expect(calls()).toEqual(['<mcp><list>']);
  });

  it('prints a Turkish summary without --json', () => {
    const res = spawnSync(process.execPath, [CLI_PATH, 'setup-agy'], {
      env: { PATH: `${bin}:/usr/bin:/bin`, HOME: os.homedir(), ORKNEX_HOME: home, LC_ALL: 'tr_TR.UTF-8', FAKE_AGY_STATE: stateFile, FAKE_AGY_LOG: logFile },
      encoding: 'utf8',
      timeout: 20_000,
    });
    expect(res.status).toBe(0);
    expect(res.stdout).toContain('orknex MCP sunucusu eklendi');
    expect(res.stdout).toContain('chrome-devtools, context');
  });

  it('missing agy binary is a clear VALIDATION_ERROR and the flag stays false', () => {
    const empty = path.join(tempRoot, 'empty-bin');
    fs.mkdirSync(empty);
    const res = runCli([], {}, empty);
    expect(res.status).toBe(1);
    expect(res.json.error?.code).toBe('VALIDATION_ERROR');
    expect(res.json.error?.message).toMatch(/agy binary not found/);
    expect(loadConfig(home).integrations?.agyMcpRegistered).toBe(false);
    expect(auditActions()).toEqual([{ action: 'setup_agy', outcome: 'error' }]);
  });

  it('a failed verification does not set the flag', () => {
    // An agy that accepts add but never lists it.
    fs.writeFileSync(path.join(bin, 'agy'), '#!/bin/bash\nif [ "$2" = list ]; then echo "No MCP servers configured."; fi\nexit 0\n', { mode: 0o755 });
    const res = runCli([]);
    expect(res.status).toBe(1);
    expect(res.json.error?.message).toMatch(/does not show the orknex server/);
    expect(loadConfig(home).integrations?.agyMcpRegistered).toBe(false);
  });

  it('refuses to run inside a managed agent shell and never calls agy', () => {
    for (const key of ['ORKNEX_MCP_ENV_FILE', 'ORKNEX_AGENT_ID', 'ORKNEX_SESSION_TOKEN']) {
      const res = runCli([], { [key]: 'x' });
      expect(res.status).toBe(1);
      expect(res.json.error?.code).toBe('POLICY_DENIED');
    }
    expect(calls()).toEqual([]);
  });
});
