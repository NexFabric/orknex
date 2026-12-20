/**
 * Tells a user whose machine lacks `tmux` how to install it. Orknex never installs software itself:
 * it only looks for the package manager the machine has and names the matching command.
 */
import { execFileSync } from 'node:child_process';
import process from 'node:process';
import fs from 'node:fs';
import path from 'node:path';
import { OrknexError } from './errors.js';

export function onPath(binary: string, envPath: string = process.env.PATH ?? ''): boolean {
  return envPath
    .split(path.delimiter)
    .filter(Boolean)
    .some((dir) => {
      try {
        const file = path.join(dir, binary);
        fs.accessSync(file, fs.constants.X_OK);
        return fs.statSync(file).isFile();
      } catch {
        return false;
      }
    });
}

const LINUX_MANAGERS: ReadonlyArray<readonly [string, string]> = [
  ['apt-get', 'sudo apt install tmux'],
  ['dnf', 'sudo dnf install tmux'],
  ['pacman', 'sudo pacman -S tmux'],
  ['zypper', 'sudo zypper install tmux'],
  ['apk', 'sudo apk add tmux'],
  ['brew', 'brew install tmux'],
];

/** The install command that fits this machine, or null when no known package manager is found. */
export function tmuxInstallCommand(
  platform: NodeJS.Platform = process.platform,
  envPath: string = process.env.PATH ?? '',
): string | null {
  if (platform === 'darwin') {
    return onPath('brew', envPath) ? 'brew install tmux' : null;
  }
  if (platform === 'linux') {
    const command = LINUX_MANAGERS.find(([manager]) => onPath(manager, envPath))?.[1] ?? null;
    // A root shell (typically a container) often has no sudo, and does not need it.
    return command !== null && process.getuid?.() === 0 ? command.replace(/^sudo /, '') : command;
  }
  return null;
}

export type TmuxHintLang = 'tr' | 'en';

/** One plain sentence: tmux is missing and what to do about it. */
export function tmuxMissingMessage(
  lang: TmuxHintLang,
  platform: NodeJS.Platform = process.platform,
  envPath: string = process.env.PATH ?? '',
): string {
  const command = tmuxInstallCommand(platform, envPath);
  const tr = 'tmux kurulu değil, Orknex onsuz ajan başlatamaz.';
  const en = 'tmux is not installed; Orknex cannot start agents without it.';
  if (platform === 'win32') {
    return lang === 'tr'
      ? `${tr} Windows'ta doğrudan çalışmaz; WSL içinde kullan.`
      : `${en} It does not run natively on Windows; use WSL.`;
  }
  if (command !== null) {
    return lang === 'tr' ? `${tr} Kurmak için: ${command}` : `${en} To install: ${command}`;
  }
  if (platform === 'darwin') {
    return lang === 'tr'
      ? `${tr} Önce Homebrew kur (https://brew.sh), sonra: brew install tmux`
      : `${en} Install Homebrew first (https://brew.sh), then: brew install tmux`;
  }
  return lang === 'tr'
    ? `${tr} Paket yöneticinle "tmux" paketini kur.`
    : `${en} Install the "tmux" package with your package manager.`;
}

/** Orknex uses `paste-buffer -p`, `set-hook client-detached`, `#{||:...}` and `copy-pipe-and-cancel`; verified on 3.3a and 3.4. */
export const MIN_TMUX_VERSION = { major: 3, minor: 3 } as const;

/**
 * Parses `tmux -V` output ("tmux 3.3a", "tmux next-3.6", "tmux openbsd-7.5", "tmux master").
 * Returns null for anything without a numeric version (master, dev builds): those count as OK.
 */
export function parseTmuxVersion(output: string): { major: number; minor: number } | null {
  const m = /^tmux\s+(?:[a-z]+-)?(\d+)\.(\d+)/i.exec(output.trim());
  if (m === null) {
    return null;
  }
  return { major: Number(m[1]), minor: Number(m[2]) };
}

/** True when the version is older than the minimum; unknown/unparsable output is never "too old". */
export function isTmuxTooOld(output: string): boolean {
  const v = parseTmuxVersion(output);
  if (v === null) {
    return false;
  }
  return v.major < MIN_TMUX_VERSION.major || (v.major === MIN_TMUX_VERSION.major && v.minor < MIN_TMUX_VERSION.minor);
}

/** One plain sentence naming the found and the required version and how to upgrade. */
export function tmuxTooOldMessage(
  lang: TmuxHintLang,
  found: string,
  platform: NodeJS.Platform = process.platform,
  envPath: string = process.env.PATH ?? '',
): string {
  const command = tmuxInstallCommand(platform, envPath);
  const upgrade = command === null ? null : command.replace(/\b(install|-S|add)\b/, (w) => (w === 'install' ? 'upgrade' : w));
  const need = `${MIN_TMUX_VERSION.major}.${MIN_TMUX_VERSION.minor}`;
  const tr = `tmux sürümü çok eski (bulunan: ${found}, gereken: en az ${need}).`;
  const en = `tmux is too old (found: ${found}, required: ${need} or newer).`;
  if (lang === 'tr') {
    return upgrade === null ? `${tr} Paket yöneticinle tmux'u güncelle.` : `${tr} Güncellemek için: ${upgrade}`;
  }
  return upgrade === null ? `${en} Upgrade tmux with your package manager.` : `${en} To upgrade: ${upgrade}`;
}

let cachedTmuxVersion: string | null | undefined;

/** `tmux -V` once per process; a failure to read it (missing or fake tmux) is null, never a refusal. */
export function readTmuxVersionOutput(): string | null {
  if (cachedTmuxVersion === undefined) {
    try {
      cachedTmuxVersion = execFileSync('tmux', ['-V'], {
        // `-V` needs nothing but PATH: no agent identity or secret ever reaches a tmux spawn (invariant 5).
        env: { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '', LANG: 'C' },
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
        timeout: 5000,
      }).trim();
    } catch {
      cachedTmuxVersion = null;
    }
  }
  return cachedTmuxVersion;
}

/** Test hook: forget the cached `tmux -V` result. */
export function resetTmuxVersionCache(): void {
  cachedTmuxVersion = undefined;
}

/** Throws a plain bilingual VALIDATION_ERROR when the installed tmux is older than the minimum. */
export function assertTmuxVersion(lang: TmuxHintLang, versionOutput: string | null = readTmuxVersionOutput()): void {
  if (versionOutput !== null && isTmuxTooOld(versionOutput)) {
    throw new OrknexError('VALIDATION_ERROR', tmuxTooOldMessage(lang, versionOutput.replace(/^tmux\s+/i, '')));
  }
}
