import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  assertAllowedDir,
  initOrknexHome,
  loadConfig,
  setLanguage,
  setTelegramEnabled,
  resolveOrknexHome,
} from '../src/core/config.js';
import { OrknexError } from '../src/core/errors.js';
import { getUiLanguage, setUiLanguage } from '../src/core/i18n.js';

describe('config and allowlist', () => {
  let tempRoot: string;
  let originalOrknexHome: string | undefined;

  beforeEach(() => {
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'orknex-config-test-'));
    originalOrknexHome = process.env.ORKNEX_HOME;
  });

  afterEach(() => {
    if (originalOrknexHome === undefined) {
      delete process.env.ORKNEX_HOME;
    } else {
      process.env.ORKNEX_HOME = originalOrknexHome;
    }
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  it('resolves ORKNEX_HOME in priority order', () => {
    expect(resolveOrknexHome('/tmp/override-home')).toBe(path.resolve('/tmp/override-home'));

    process.env.ORKNEX_HOME = '/tmp/env-home';
    expect(resolveOrknexHome()).toBe(path.resolve('/tmp/env-home'));

    delete process.env.ORKNEX_HOME;
    expect(resolveOrknexHome()).toBe(path.join(os.homedir(), '.orknex'));
  });

  it('initializes home directories with 0700 and config.json with 0600', () => {
    const home = path.join(tempRoot, 'orknex-home');
    const allowedDir = path.join(tempRoot, 'workspace');
    fs.mkdirSync(allowedDir, { recursive: true });

    const first = initOrknexHome(home, allowedDir);
    expect(first.created).toBe(true);
    expect(first.home).toBe(path.resolve(home));
    expect(first.configPath).toBe(path.join(path.resolve(home), 'config.json'));
    expect(first.dbPath).toBe(path.join(path.resolve(home), 'orknex.db'));

    for (const dir of [
      first.home,
      path.join(first.home, 'run'),
      path.join(first.home, 'logs'),
      path.join(first.home, 'rules'),
    ]) {
      const mode = fs.statSync(dir).mode & 0o777;
      expect(mode).toBe(0o700);
    }

    const configMode = fs.statSync(first.configPath).mode & 0o777;
    expect(configMode).toBe(0o600);

    const loaded = loadConfig(home);
    expect(loaded.version).toBe(1);
    expect(loaded.allowedDirs).toEqual([fs.realpathSync(allowedDir)]);
    expect(loaded.limits.wakeDebounceSec).toBe(2);
    expect(loaded.notifications).toEqual({ macos: process.platform === 'darwin', debounceSec: 60 });

    const second = initOrknexHome(home, allowedDir);
    expect(second.created).toBe(false);
  });

  it('explains a missing config.json in plain words, in the UI language', () => {
    const missingHome = path.join(tempRoot, 'never-set-up');
    const before = getUiLanguage();
    try {
      setUiLanguage('en');
      expect(() => loadConfig(missingHome)).toThrowError('Orknex is not set up yet. Run `ork init` in your project folder (or start your first agent from the `ork` menu).');
      setUiLanguage('tr');
      expect(() => loadConfig(missingHome)).toThrowError('Orknex henüz kurulmadı. Proje klasöründe `ork init` yaz (ya da `ork` menüsünden ilk ajanını başlat).');
    } finally {
      setUiLanguage(before);
    }
  });

  it('fails closed when config.json is missing, malformed, or invalid', () => {
    const missingHome = path.join(tempRoot, 'missing-home');
    expect(() => loadConfig(missingHome)).toThrowError(OrknexError);
    try {
      loadConfig(missingHome);
    } catch (err) {
      expect((err as OrknexError).code).toBe('VALIDATION_ERROR');
    }

    const badJsonHome = path.join(tempRoot, 'bad-json-home');
    fs.mkdirSync(badJsonHome, { recursive: true });
    fs.writeFileSync(path.join(badJsonHome, 'config.json'), '{not json', 'utf8');
    try {
      loadConfig(badJsonHome);
      expect.fail('Expected loadConfig to throw');
    } catch (err) {
      expect(err).toBeInstanceOf(OrknexError);
      expect((err as OrknexError).code).toBe('VALIDATION_ERROR');
    }

    const badSchemaHome = path.join(tempRoot, 'bad-schema-home');
    fs.mkdirSync(badSchemaHome, { recursive: true });
    fs.writeFileSync(
      path.join(badSchemaHome, 'config.json'),
      JSON.stringify({ version: 2, tmuxSocket: 'orknex' }),
      'utf8',
    );
    try {
      loadConfig(badSchemaHome);
      expect.fail('Expected loadConfig to throw');
    } catch (err) {
      expect(err).toBeInstanceOf(OrknexError);
      expect((err as OrknexError).code).toBe('VALIDATION_ERROR');
    }
  });

  it('still loads a config written by an older version (removed machines, supervisorApproval and usage-limit hold keys)', () => {
    const home = path.join(tempRoot, 'old-home');
    const project = path.join(tempRoot, 'proj');
    fs.mkdirSync(project);
    const { configPath } = initOrknexHome(home, project);
    const raw = JSON.parse(fs.readFileSync(configPath, 'utf8')) as Record<string, unknown>;
    raw.machines = [];
    raw.permissions = { ...(raw.permissions as Record<string, unknown>), supervisorApproval: false };
    fs.writeFileSync(configPath, JSON.stringify(raw));
    const cfg = loadConfig(home);
    expect(cfg.defaultCli).toBeTruthy();
    expect('machines' in cfg).toBe(false);
  });

  it('still loads a config that has the removed limits.onUsageLimit: hold setting', () => {
    const home = path.join(tempRoot, 'hold-home');
    const project = path.join(tempRoot, 'hold-proj');
    fs.mkdirSync(project);
    const { configPath } = initOrknexHome(home, project);
    const raw = JSON.parse(fs.readFileSync(configPath, 'utf8')) as { limits: Record<string, unknown> };
    raw.limits = { ...raw.limits, onUsageLimit: 'hold', usageLimitMaxHoldMin: 120 };
    fs.writeFileSync(configPath, JSON.stringify(raw));
    const cfg = loadConfig(home);
    expect('onUsageLimit' in cfg.limits).toBe(false);
    expect('usageLimitMaxHoldMin' in cfg.limits).toBe(false);
  });

  it('enforces realpath allowlist and blocks traversal, sibling prefixes, and symlink escapes', () => {
    const home = path.join(tempRoot, 'orknex-home');
    const allowed = path.join(tempRoot, 'allowed');
    const nested = path.join(allowed, 'sub', 'deep');
    const sibling = path.join(tempRoot, 'allowed2');
    const outside = path.join(tempRoot, 'outside');
    const escapeLink = path.join(allowed, 'escape-link');
    const brokenLink = path.join(allowed, 'broken-link');

    fs.mkdirSync(nested, { recursive: true });
    fs.mkdirSync(sibling, { recursive: true });
    fs.mkdirSync(outside, { recursive: true });
    fs.symlinkSync(outside, escapeLink);
    fs.symlinkSync(path.join(tempRoot, 'does-not-exist'), brokenLink);

    initOrknexHome(home, allowed);
    const config = loadConfig(home);

    expect(assertAllowedDir(allowed, config)).toBe(fs.realpathSync(allowed));
    expect(assertAllowedDir(nested, config)).toBe(fs.realpathSync(nested));

    const expectDenied = (candidate: string): void => {
      try {
        assertAllowedDir(candidate, config);
        expect.fail(`Expected DIR_NOT_ALLOWED for ${candidate}`);
      } catch (err) {
        expect(err).toBeInstanceOf(OrknexError);
        expect((err as OrknexError).code).toBe('DIR_NOT_ALLOWED');
      }
    };

    expectDenied(sibling);
    expectDenied(`${allowed}/../outside`);
    expectDenied(`${allowed}/sub/..`);
    expectDenied(escapeLink);
    expectDenied(brokenLink);
  });
  it('serializes concurrent config updates across processes: no change is lost', async () => {
    const home = path.join(tempRoot, 'home');
    const work = path.join(tempRoot, 'work');
    fs.mkdirSync(work, { recursive: true });
    initOrknexHome(home, work);
    const distConfig = path.resolve(import.meta.dirname, '..', 'dist', 'core', 'config.js');
    const scripts = [
      "m.setClaudeMode(h, 'root', 'auto')",
      "m.setLanguage(h, 'en')",
      'm.setTelegramEnabled(h, true)',
      "m.setAgyMcpRegistered(h, true)",
    ];
    const run = (code: string): Promise<number> =>
      new Promise((resolve, reject) => {
        const child = spawn(
          process.execPath,
          ['--input-type=module', '-e', `const m = await import(${JSON.stringify(distConfig)}); const h = ${JSON.stringify(home)}; for (let i = 0; i < 5; i++) { ${code}; }`],
          { stdio: ['ignore', 'ignore', 'inherit'] },
        );
        child.on('error', reject);
        child.on('exit', (status) => resolve(status ?? 1));
      });
    const statuses = await Promise.all(scripts.map(run));
    expect(statuses).toEqual(scripts.map(() => 0));
    const config = loadConfig(home);
    expect(config.permissions.claudeMode?.root).toBe('auto');
    expect(config.language).toBe('en');
    expect(config.notifications.telegram?.enabled).toBe(true);
    expect(config.integrations.agyMcpRegistered).toBe(true);
    expect(fs.existsSync(path.join(home, 'config.json.lock'))).toBe(false);
  });

  it('takes over a config lock left by a process that is gone, and leaves none behind', () => {
    const home = path.join(tempRoot, 'home');
    const work = path.join(tempRoot, 'work');
    fs.mkdirSync(work, { recursive: true });
    initOrknexHome(home, work);
    const lockPath = path.join(home, 'config.json.lock');
    fs.writeFileSync(lockPath, '2147483646\n', { mode: 0o600 }); // no such pid
    setLanguage(home, 'en');
    expect(loadConfig(home).language).toBe('en');
    expect(fs.existsSync(lockPath)).toBe(false);

    // An old lock whose pid looks alive (ours) still expires by age.
    fs.writeFileSync(lockPath, `${process.ppid}\n`, { mode: 0o600 });
    const old = new Date(Date.now() - 60_000);
    fs.utimesSync(lockPath, old, old);
    setTelegramEnabled(home, true);
    expect(loadConfig(home).notifications.telegram?.enabled).toBe(true);
    expect(fs.existsSync(lockPath)).toBe(false);
  });
});

describe('auto-allow directory blocklist', () => {
  it('blocks Linux system and credential directories but not temp dirs', async () => {
    const { assertSafeAutoAllowDir } = await import('../src/core/config.js');
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'orknex-blocklist-'));
    try {
      // These paths do not exist here; the check falls back to the literal path.
      for (const dir of ['/root/x', ...(process.platform === 'darwin' ? [] : ['/var/lib/x']), '/boot', '/opt/app', '/proc/1', '/sys/x', '/dev/shm', '/run/x', '/srv/www', '/lib64/x']) {
        expect(() => assertSafeAutoAllowDir(dir, home, 'linux', '/tmp')).toThrow(/sensitive|root/);
      }
      for (const sub of ['.kube', '.docker', '.gnupg', '.netrc']) {
        expect(() => assertSafeAutoAllowDir(path.join(fs.realpathSync(os.homedir()), sub, 'x'), home, 'linux', '/tmp')).toThrow();
      }
      // Linux: /tmp project, and a temp dir that itself lives under /var, stay allowed.
      expect(() => assertSafeAutoAllowDir('/tmp/proj', home, 'linux', '/tmp')).not.toThrow();
      if (process.platform !== 'darwin') {
      expect(() => assertSafeAutoAllowDir('/var/tmp/orknex-x/proj', home, 'linux', '/var/tmp/orknex-x')).not.toThrow();
        expect(() => assertSafeAutoAllowDir('/var/tmp/other', home, 'linux', '/var/tmp/orknex-x')).toThrow();
      }
      // macOS: the real temp dir (/var/folders -> /private/var/folders) is allowed, /private/var/db is not.
      const real = fs.mkdtempSync(path.join(os.tmpdir(), 'orknex-proj-'));
      try {
        expect(() => assertSafeAutoAllowDir(fs.realpathSync(real), home, 'darwin', os.tmpdir())).not.toThrow();
        expect(() => assertSafeAutoAllowDir(fs.realpathSync(real), home, process.platform, os.tmpdir())).not.toThrow();
        expect(() => assertSafeAutoAllowDir('/private/var/db/x', home, 'darwin', os.tmpdir())).toThrow();
      } finally {
        fs.rmSync(real, { recursive: true, force: true });
      }
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  it('writes notifications.macos from the platform', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'orknex-notif-'));
    try {
      const proj = path.join(root, 'proj');
      fs.mkdirSync(proj);
      initOrknexHome(path.join(root, 'home'), proj);
      expect(loadConfig(path.join(root, 'home')).notifications.macos).toBe(process.platform === 'darwin');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
