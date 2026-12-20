import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { initOrknexHome } from '../src/core/config.js';

const CLI_PATH = path.join(path.resolve(import.meta.dirname, '..'), 'dist', 'cli.js');
const TURKISH_LETTERS = /[ğüşöçıİĞÜŞÖÇ]/;

// Plain-text output of every read-only command must be fully English under an English locale.
const COMMANDS = [
  ['--help'],
  ['status'],
  ['list'],
  ['inbox'],
  ['search', 'nothing-matches'],
  ['approvals'],
  ['task', 'list'],
  ['note', 'list'],
  ['worktrees'],
  ['usage'],
  ['telegram', 'status'],
  ['retention'],
  ['mode'],
  ['roles'],
  ['send'],
  ['start'],
  ['mode', 'ana'],
  ['telegram'],
];

describe('English locale output', () => {
  it('shows no Turkish text for read-only commands and usage errors', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'orknex-en-'));
    const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orknex-en-work-'));
    initOrknexHome(home, workDir);
    const offenders: string[] = [];
    for (const args of COMMANDS) {
      const res = spawnSync(process.execPath, [CLI_PATH, ...args], {
        cwd: workDir,
        env: { PATH: process.env.PATH ?? '', HOME: home, ORKNEX_HOME: home, LC_ALL: 'en_US.UTF-8', LANG: 'en_US.UTF-8' },
        encoding: 'utf8',
        timeout: 20_000,
        input: '',
      });
      const text = `${res.stdout}${res.stderr}`;
      const hit = text.split('\n').find((line) => TURKISH_LETTERS.test(line));
      if (hit !== undefined) {
        offenders.push(`${args.join(' ')}: ${hit.trim().slice(0, 100)}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});
