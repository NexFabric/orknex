import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  ensureAllowedWorkspaceDir,
  initOrknexHome,
  loadConfig,
  resolveSafeWorkspaceDir,
  setAgyMcpRegistered,
  setClaudeMode,
  setLanguage,
  setTelegramEnabled,
} from '../src/core/index.js';
import { detectLanguage, hasOrchestrator, headerLine, mainItems, parseKeys, printable, renderScreen, step, wrapText, TEXTS, worktreeCleanArgs } from '../src/menu-model.js';
import { removeTestTmuxSocket } from './tmux-socket.js';

const CLI_PATH = path.resolve('dist/cli.js');
const ids = (state: { open: number; waiting: number; resumable: number }) =>
  mainItems(state, 'en').map((item) => item.id);

describe('menu logic', () => {
  it('cleans exactly the confirmed worktrees, one --path each', () => {
    expect(worktreeCleanArgs([{ path: '/r/.orknex-worktrees/a' }, { path: '/r/.orknex-worktrees/b c' }])).toEqual([
      'worktrees', 'clean', '--path', '/r/.orknex-worktrees/a', '--path', '/r/.orknex-worktrees/b c',
    ]);
  });

  it('offers only what makes sense for the state', () => {
    expect(ids({ open: 0, waiting: 0, resumable: 0 })).toEqual(['new', 'approvals', 'usage', 'panel', 'more', 'settings', 'help', 'quit']);
    expect(ids({ open: 2, waiting: 0, resumable: 0 })).toEqual([
      'new', 'connect', 'approvals', 'usage', 'panel', 'more', 'stop', 'settings', 'help', 'quit',
    ]);
    expect(ids({ open: 0, waiting: 0, resumable: 3 })).toContain('resume');
  });

  it('puts waiting approvals first (the first item is preselected)', () => {
    const state = { open: 2, waiting: 1, resumable: 0 };
    expect(ids(state)[0]).toBe('approvals');
    expect(ids(state).filter((id) => id === 'approvals')).toHaveLength(1);
    expect(mainItems(state, 'tr')[0]?.label).toBe('Onay bekleyenlere bak (1)');
    expect(headerLine(state, 'en')).toBe('Agents open: 2. Waiting for your approval: 1.');
  });

  it('has both languages complete with the same keys and placeholders', () => {
    expect(Object.keys(TEXTS.en).sort()).toEqual(Object.keys(TEXTS.tr).sort());
    const holes = (value: string): string[] => (value.match(/\{\w+\}/g) ?? []).sort();
    for (const [key, tr] of Object.entries(TEXTS.tr)) {
      const en = TEXTS.en[key as keyof typeof TEXTS.en];
      expect(tr.length, key).toBeGreaterThan(0);
      expect(en.length, key).toBeGreaterThan(0);
      expect(holes(en), key).toEqual(holes(tr));
    }
  });

  it('highlights a language from the locale', () => {
    expect(detectLanguage({ LANG: 'tr_TR.UTF-8' })).toBe('tr');
    expect(detectLanguage({ LANG: 'en_US.UTF-8' })).toBe('en');
    expect(detectLanguage({ LANG: 'en_US.UTF-8', LC_ALL: 'tr_TR' })).toBe('tr');
    expect(detectLanguage({})).toBe('en');
  });

  it('reads arrows, Enter, numbers, Esc, q and Ctrl+C', () => {
    expect(parseKeys('\x1b[A\x1b[B\x1bOA\r')).toEqual(['up', 'down', 'up', 'enter']);
    expect(parseKeys('\x1b')).toEqual(['back']);
    expect(parseKeys('q')).toEqual(['back']);
    expect(parseKeys('\x03')).toEqual(['interrupt']);
    expect(parseKeys('3')).toEqual([{ digit: 3 }]);
    // Rows after the ninth are reached with letters.
    expect(parseKeys('ad')).toEqual([{ digit: 10 }, { digit: 13 }]);
    expect(parseKeys('\x1b[C x0')).toEqual([]);
  });

  it('wraps around the list and ignores a number with no item', () => {
    expect(step(0, 3, 'up')).toEqual({ index: 2 });
    expect(step(2, 3, 'down')).toEqual({ index: 0 });
    expect(step(0, 3, { digit: 2 })).toEqual({ index: 1, done: 'choose' });
    expect(step(0, 3, { digit: 4 })).toEqual({ index: 0 });
  });

  it('knows when an orchestrator is already running', () => {
    const root = { id: 'a', name: 'orkagent1', cli: 'claude', parentId: null, status: 'idle' };
    expect(hasOrchestrator([])).toBe(false);
    expect(hasOrchestrator([root])).toBe(false);
    expect(hasOrchestrator([{ ...root, name: 'orchestrator' }])).toBe(true);
    expect(hasOrchestrator([{ ...root, name: 'orchestrator', status: 'stopped' }])).toBe(false);
    expect(hasOrchestrator([root, { ...root, id: 'b', parentId: 'a' }])).toBe(true);
  });

  it('draws readably without colour and never passes escape codes from an agent screen', () => {
    const screen = { lines: ['x'], items: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }], index: 1, hint: 'h' };
    const out = renderScreen(screen, false);
    expect(out).not.toContain('\x1b');
    expect(out).toContain('> 2. B');
    expect(printable('a\x1b[2Jb\x1b]0;t\x07c')).not.toMatch(/[\x00-\x1f]/);
  });

  it('can hide the number shortcuts (used on the approval screen) and both languages have the keys it needs', () => {
    const screen = { lines: ['x'], items: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }], index: 0, hint: 'h', numbers: false };
    const out = renderScreen(screen, false);
    expect(out).not.toMatch(/\d\./);
    expect(out).toContain('> ');
    for (const lang of ['tr', 'en'] as const) {
      expect(TEXTS[lang].hintNoNumbers).toMatch(/\S/);
      expect(TEXTS[lang].telegramOffConfirm).toMatch(/\S/);
    }
  });
});

describe('menu language setting and folder check', () => {
  let tempRoot: string;
  let home: string;

  beforeEach(() => {
    tempRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'orknex-menu-')));
    home = path.join(tempRoot, 'home');
    initOrknexHome(home, tempRoot);
  });

  afterEach(() => {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  it('loads a config without a language, saves one and keeps it through every other writer', () => {
    expect(loadConfig(home).language).toBeUndefined();
    setLanguage(home, 'tr');
    expect(fs.statSync(path.join(home, 'config.json')).mode & 0o777).toBe(0o600);
    const project = fs.mkdtempSync(path.join(os.tmpdir(), 'orknex-menu-project-'));
    try {
      setClaudeMode(home, 'child', 'manual');
      setTelegramEnabled(home, false);
      setAgyMcpRegistered(home, true);
      ensureAllowedWorkspaceDir(home, project);
    } finally {
      fs.rmSync(project, { recursive: true, force: true });
    }
    expect(loadConfig(home).language).toBe('tr');
  });

  it('refuses the same folders as `ork go`, without writing anything', () => {
    const before = fs.readFileSync(path.join(home, 'config.json'), 'utf8');
    for (const dir of ['/', os.homedir(), home]) {
      expect(() => resolveSafeWorkspaceDir(home, dir)).toThrow(/Refusing/);
    }
    expect(resolveSafeWorkspaceDir(home, tempRoot)).toBe(tempRoot);
    expect(fs.readFileSync(path.join(home, 'config.json'), 'utf8')).toBe(before);
  });
});

describe('bare `ork` in a real terminal', () => {
  const suffix = `${process.pid}-${Date.now().toString(36)}`;
  const agentsSocket = `orknex-test-menu-a-${suffix}`;
  const driveSocket = `orknex-test-menu-d-${suffix}`;
  const tempRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'orknex-menu-pty-')));
  const home = path.join(tempRoot, 'home');
  initOrknexHome(home, tempRoot);
  const configPath = path.join(home, 'config.json');
  fs.writeFileSync(configPath, JSON.stringify({ ...loadConfig(home), tmuxSocket: agentsSocket }));

  const tmux = (...args: string[]): string => execFileSync('tmux', ['-L', driveSocket, ...args], { encoding: 'utf8' });
  const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  async function waitFor(expected: string): Promise<string> {
    let screen = '';
    for (let i = 0; i < 100; i += 1) {
      screen = tmux('capture-pane', '-p', '-t', 'menu:');
      if (screen.includes(expected)) {
        return screen;
      }
      await sleep(100);
    }
    throw new Error(`"${expected}" never appeared:\n${screen}`);
  }
  async function press(key: string): Promise<void> {
    tmux('send-keys', '-t', 'menu:', key);
    await sleep(150);
  }

  afterAll(() => {
    for (const socket of [driveSocket, agentsSocket]) {
      spawnSync('tmux', ['-L', socket, 'kill-server'], { stdio: 'ignore' });
      removeTestTmuxSocket(socket);
    }
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  it('prints the same help as before when it is not a terminal', () => {
    const env = { ...process.env, ORKNEX_HOME: home };
    const bare = spawnSync(process.execPath, [CLI_PATH], { env, encoding: 'utf8' });
    const help = spawnSync(process.execPath, [CLI_PATH, '--help'], { env, encoding: 'utf8' });
    expect(bare.status).toBe(0);
    expect(bare.stdout).toBe(help.stdout);
    expect(bare.stdout).toMatch(/Usage:|Kullanım:/);
  });

  it('asks the language once, shows the menu, saves the choice and gives the terminal back', async () => {
    tmux(
      'new-session', '-d', '-s', 'menu', '-x', '100', '-y', '40', '-c', tempRoot,
      'env', `ORKNEX_HOME=${home}`, 'LANG=tr_TR.UTF-8', 'LC_ALL=', 'bash', '--norc', '--noprofile',
    );
    const run = `clear; '${process.execPath}' '${CLI_PATH}'`;
    tmux('send-keys', '-t', 'menu:', run, 'Enter');
    await waitFor('Sadece orkestrasyon.');
    await waitFor('> 1. Türkçe');
    await press('2');
    await waitFor('Start a new agent');
    expect(loadConfig(home).language).toBe('en');
    await press('q');
    await waitFor('Bye.');
    tmux('send-keys', '-t', 'menu:', `clear; stty -a | grep -q -- ' -icanon' && echo STILL-RAW || echo TTY-"OK"`, 'Enter');
    await waitFor('TTY-OK');

    // Second run: no language question; Ctrl+C leaves cleanly too.
    tmux('send-keys', '-t', 'menu:', run, 'Enter');
    await waitFor('No agents are open.');
    await press('C-c');
    await waitFor('Bye.');
  });

  it('speaks the menu language and keeps log lines off the screen only for menu commands', () => {
    const run = (extra: Record<string, string>) =>
      spawnSync(process.execPath, [CLI_PATH, 'stop', '--all'], {
        env: { ...process.env, ORKNEX_HOME: home, ...extra },
        encoding: 'utf8',
      }).stdout.trim();
    setLanguage(home, 'tr');
    expect(run({})).toBe('Durdurulacak ajan yok.');
    expect(run({ ORKNEX_MENU_LANG: 'en' })).toBe('There is no agent to stop.');
    setLanguage(home, 'en');
    expect(run({})).toBe('There is no agent to stop.');
  });

  it('prints the help instead of the menu inside an agent shell', async () => {
    for (const marker of ['ORKNEX_AGENT_ID=ag_x', `TMUX=/tmp/tmux-0/${agentsSocket},1,0`]) {
      tmux('send-keys', '-t', 'menu:', `clear; tmux clear-history; ${marker} '${process.execPath}' '${CLI_PATH}'; echo END-$?`, 'Enter');
      const screen = await waitFor('END-0');
      expect(screen).toContain('--json');
      expect(screen).not.toContain('Start a new agent');
    }
  });

  it('word-wraps long lines at spaces, keeps indent and colour codes, never cuts a word', () => {
    const long = 'Claude\'u seçersen ajan açılır ve sen onunla konuşursun, hepsi bu kadar basit';
    const out = wrapText(long, 30).split('\n');
    expect(out.length).toBeGreaterThan(1);
    for (const line of out) expect(line.length).toBeLessThanOrEqual(30);
    expect(out.join(' ')).toBe(long);
    expect(wrapText('  │ ' + long, 30).split('\n').slice(1).every((l) => l.startsWith('  '))).toBe(true);
    expect(wrapText('short', 30)).toBe('short');
    const painted = '\x1b[2m' + long + '\x1b[0m';
    expect(wrapText(painted, 30).replace(/\x1b\[[0-9;]*m/g, '').split('\n').every((l) => l.length <= 30)).toBe(true);
    expect(wrapText('x'.repeat(50), 30)).toBe('x'.repeat(50));
    const screen = { lines: [long], items: [{ id: 'a', label: 'A' }], index: 0, hint: 'h', width: 30 };
    for (const line of renderScreen(screen, false).split('\n')) expect(line.length).toBeLessThanOrEqual(30);
  });

  it('the language picker hints are bilingual and say quit on first run', () => {
    for (const lang of ['tr', 'en'] as const) {
      expect(TEXTS[lang].hintLangFirst).toBe('↑↓ · Enter: seç / select · Esc: çıkış / quit');
      expect(TEXTS[lang].hintLang).toContain('geri / back');
    }
  });
});
