import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import {
  assertTmuxVersion,
  isTmuxTooOld,
  onPath,
  parseTmuxVersion,
  tmuxInstallCommand,
  tmuxMissingMessage,
  tmuxTooOldMessage,
} from '../src/core/tmux-hint.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orknex-tmuxhint-'));
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

function binDirWith(...names: string[]): string {
  const d = fs.mkdtempSync(path.join(dir, 'bin-'));
  for (const n of names) {
    fs.writeFileSync(path.join(d, n), '#!/bin/sh\n', { mode: 0o755 });
  }
  return d;
}

describe('tmux install hint', () => {
  it('finds a binary on a given PATH', () => {
    expect(onPath('dnf', binDirWith('dnf'))).toBe(true);
    expect(onPath('dnf', binDirWith())).toBe(false);
  });

  it('drops sudo from the Linux hint when running as root', () => {
    const spy = vi.spyOn(process, 'getuid').mockReturnValue(0);
    try {
      expect(tmuxInstallCommand('linux', binDirWith('apt-get'))).toBe('apt install tmux');
    } finally {
      spy.mockRestore();
    }
  });

  it('names the command of the package manager the machine has', () => {
    expect(tmuxInstallCommand('darwin', binDirWith('brew'))).toBe('brew install tmux');
    expect(tmuxInstallCommand('linux', binDirWith('apt-get'))).toBe('sudo apt install tmux');
    expect(tmuxInstallCommand('linux', binDirWith('dnf'))).toBe('sudo dnf install tmux');
    expect(tmuxInstallCommand('linux', binDirWith('pacman'))).toBe('sudo pacman -S tmux');
    expect(tmuxInstallCommand('linux', binDirWith('apk'))).toBe('sudo apk add tmux');
  });

  it('never guesses a command when no known package manager exists', () => {
    expect(tmuxInstallCommand('linux', binDirWith())).toBeNull();
    expect(tmuxInstallCommand('darwin', binDirWith())).toBeNull();
    expect(tmuxInstallCommand('win32', binDirWith('brew'))).toBeNull();
  });

  it('says plainly what to do, in both languages and on every platform', () => {
    expect(tmuxMissingMessage('tr', 'linux', binDirWith('dnf'))).toContain('Kurmak için: sudo dnf install tmux');
    expect(tmuxMissingMessage('en', 'linux', binDirWith('dnf'))).toContain('To install: sudo dnf install tmux');
    expect(tmuxMissingMessage('tr', 'darwin', binDirWith())).toContain('https://brew.sh');
    expect(tmuxMissingMessage('en', 'linux', binDirWith())).toContain('package manager');
    expect(tmuxMissingMessage('en', 'win32', binDirWith())).toContain('WSL');
  });
});

describe('tmux minimum version', () => {
  it('parses release, suffixed, prefixed and dev formats', () => {
    expect(parseTmuxVersion('tmux 3.3a')).toEqual({ major: 3, minor: 3 });
    expect(parseTmuxVersion('tmux 3.4\n')).toEqual({ major: 3, minor: 4 });
    expect(parseTmuxVersion('tmux next-3.6')).toEqual({ major: 3, minor: 6 });
    expect(parseTmuxVersion('tmux openbsd-7.5')).toEqual({ major: 7, minor: 5 });
    expect(parseTmuxVersion('tmux master')).toBeNull();
    expect(parseTmuxVersion('')).toBeNull();
  });

  it('flags only versions older than 3.3; unknown output is never too old', () => {
    expect(isTmuxTooOld('tmux 3.2a')).toBe(true);
    expect(isTmuxTooOld('tmux 2.9')).toBe(true);
    expect(isTmuxTooOld('tmux 3.3a')).toBe(false);
    expect(isTmuxTooOld('tmux 3.4')).toBe(false);
    expect(isTmuxTooOld('tmux next-3.6')).toBe(false);
    expect(isTmuxTooOld('tmux master')).toBe(false);
    expect(isTmuxTooOld('something else')).toBe(false);
  });

  it('refuses with found and required versions in both languages, and passes when unreadable', () => {
    expect(() => assertTmuxVersion('en', 'tmux 3.2a')).toThrowError(/3\.2a.*3\.3/);
    expect(() => assertTmuxVersion('tr', 'tmux 3.2a')).toThrowError(/3\.2a.*3\.3/);
    expect(() => assertTmuxVersion('en', null)).not.toThrow();
    expect(() => assertTmuxVersion('en', 'tmux 3.4')).not.toThrow();
    const bin = binDirWith('apt-get');
    expect(tmuxTooOldMessage('en', '3.2a', 'linux', bin)).toContain('sudo apt upgrade tmux');
    expect(tmuxTooOldMessage('tr', '3.2a', 'linux', bin)).toContain('Güncellemek için');
  });
});
