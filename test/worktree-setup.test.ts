import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  createContext,
  generateRequestId,
  initOrknexHome,
  loadConfig,
  OrknexError,
  resumeAgents,
  setUiLanguage,
  startAgent,
  type CallerContext,
  type Logger,
  type LogLevel,
  type LogMeta,
  type OrknexContext,
  type OrknexConfig,
  type TmuxClient,
} from '../src/core/index.js';
import { RealWorktreeManager } from '../src/core/worktree.js';
import { allocateWorktreePort, findWorktreeSetup, runWorktreeSetup } from '../src/core/worktree-setup.js';

const OPERATOR: CallerContext = { kind: 'operator', id: 'operator', label: 'operator', depth: -1 };
const NODE = process.execPath;

class FakeTmux implements TmuxClient {
  readonly sessions = new Map<string, string>();
  readonly launches: Array<{ session: string; cwd: string; env?: Record<string, string> }> = [];
  newSession(opts: { session: string; cwd: string; env?: Record<string, string> }): void {
    this.launches.push({ session: opts.session, cwd: opts.cwd, ...(opts.env ? { env: opts.env } : {}) });
    this.sessions.set(opts.session, '');
  }
  hasSession(session: string): boolean {
    return this.sessions.has(session);
  }
  capturePane(session: string): string {
    return this.sessions.get(session) ?? '';
  }
  sendWakeNudge(): void {}
  sendApprovalChoice(): void {
    throw new Error('no key presses here');
  }
  killSession(session: string): void {
    this.sessions.delete(session);
  }
  attachSession(): number {
    return 0;
  }
}

class CaptureLogger implements Logger {
  readonly lines: Array<{ level: LogLevel; event: string; meta?: LogMeta }> = [];
  log(level: LogLevel, event: string, meta?: LogMeta): void {
    this.lines.push({ level, event, ...(meta ? { meta } : {}) });
  }
  debug(event: string, meta?: LogMeta): void {
    this.log('debug', event, meta);
  }
  info(event: string, meta?: LogMeta): void {
    this.log('info', event, meta);
  }
  warn(event: string, meta?: LogMeta): void {
    this.log('warn', event, meta);
  }
  error(event: string, meta?: LogMeta): void {
    this.log('error', event, meta);
  }
}

function initRepo(dir: string): string {
  fs.mkdirSync(dir, { recursive: true });
  const git = (...args: string[]) => execFileSync('git', ['-C', dir, ...args], { stdio: 'ignore' });
  git('init', '-q');
  fs.writeFileSync(path.join(dir, 'README.md'), '# t\n');
  git('add', 'README.md');
  git('-c', 'user.email=t@example.com', '-c', 'user.name=t', 'commit', '-q', '-m', 'init');
  return fs.realpathSync(dir);
}

describe('worktree setup', () => {
  let tempRoot: string;
  let home: string;
  let repo: string;
  let tmux: FakeTmux;
  let ctx: OrknexContext;

  const writeConfig = (patch: Partial<OrknexConfig>): void => {
    const configPath = path.join(home, 'config.json');
    const current = JSON.parse(fs.readFileSync(configPath, 'utf8')) as Record<string, unknown>;
    fs.writeFileSync(configPath, JSON.stringify({ ...current, ...patch }), { mode: 0o600 });
    ctx.close();
    ctx = createContext({ home, tmux, notifier: { notify: () => {} } });
  };
  const start = () => startAgent(ctx, OPERATOR, { cwd: repo, worktree: true }, generateRequestId());
  const audits = (action: string) =>
    ctx.db.prepare('SELECT outcome, error_code, meta_json FROM audit_log WHERE action = ? ORDER BY id').all(action) as Array<{
      outcome: string;
      error_code: string | null;
      meta_json: string;
    }>;
  const worktreeDirs = (): string[] => {
    const base = path.join(repo, '.orknex-worktrees');
    return fs.existsSync(base) ? fs.readdirSync(base) : [];
  };

  beforeEach(() => {
    setUiLanguage('en');
    tempRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'orknex-wtsetup-')));
    home = path.join(tempRoot, 'home');
    repo = initRepo(path.join(tempRoot, 'repo'));
    initOrknexHome(home, tempRoot);
    process.env.CLAUDE_CONFIG_DIR = path.join(tempRoot, 'claude');
    tmux = new FakeTmux();
    ctx = createContext({ home, tmux, notifier: { notify: () => {} } });
  });

  afterEach(() => {
    ctx.close();
    delete process.env.CLAUDE_CONFIG_DIR;
    setUiLanguage('tr');
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  it('does nothing when no entry matches the repo root', () => {
    fs.writeFileSync(path.join(repo, '.env.local'), 'A=1\n');
    const other = fs.mkdtempSync(path.join(tempRoot, 'other-'));
    writeConfig({ worktreeSetup: { [other]: { copy: ['.env.local'], port: true } } });
    const a = start();
    expect(fs.existsSync(path.join(a.worktreePath!, '.env.local'))).toBe(false);
    expect(tmux.launches[0]!.env?.ORKNEX_PORT).toBeUndefined();
    expect(audits('worktree_setup')).toHaveLength(0);
  });

  it('copies files with their mode, skips missing sources, runs steps and exports the port', () => {
    fs.writeFileSync(path.join(repo, '.env.local'), 'SECRET_VALUE=hunter2\n', { mode: 0o600 });
    fs.chmodSync(path.join(repo, '.env.local'), 0o600);
    fs.mkdirSync(path.join(repo, 'config'));
    fs.writeFileSync(path.join(repo, 'config', 'run.sh'), 'echo hi\n');
    fs.chmodSync(path.join(repo, 'config', 'run.sh'), 0o750);
    // Keys are canonicalized: a trailing-slash / non-canonical spelling still matches.
    writeConfig({
      worktreeSetup: {
        [`${repo}/`]: {
          copy: ['.env.local', 'config/run.sh', 'missing.txt'],
          run: [[NODE, '-e', "require('fs').writeFileSync('port.txt', process.env.ORKNEX_PORT || 'none')"]],
          port: true,
        },
      },
      worktreeSetupPortRange: [42100, 42199],
    });
    const a = start();
    const wt = a.worktreePath!;
    expect(fs.readFileSync(path.join(wt, '.env.local'), 'utf8')).toBe('SECRET_VALUE=hunter2\n');
    expect(fs.statSync(path.join(wt, '.env.local')).mode & 0o777).toBe(0o600);
    expect(fs.statSync(path.join(wt, 'config', 'run.sh')).mode & 0o777).toBe(0o750);
    const port = tmux.launches[0]!.env?.ORKNEX_PORT;
    expect(Number(port)).toBeGreaterThanOrEqual(42100);
    expect(Number(port)).toBeLessThanOrEqual(42199);
    expect(fs.readFileSync(path.join(wt, 'port.txt'), 'utf8')).toBe(port);
    const [audit] = audits('worktree_setup');
    expect(audit!.outcome).toBe('ok');
    expect(JSON.parse(audit!.meta_json)).toEqual({ copied: 2, skipped: 1, steps: 1, port: Number(port) });
    // Never file contents in the audit trail.
    expect(JSON.stringify(ctx.db.prepare('SELECT * FROM audit_log').all())).not.toContain('hunter2');
  });

  it('fails the start and keeps the worktree when a step fails', () => {
    writeConfig({ worktreeSetup: { [repo]: { run: [[NODE, '-e', 'process.exit(0)'], [NODE, '-e', 'process.exit(7)']] } } });
    expect(() => start()).toThrow(/step 2 .*failed: exit 7.*kept/);
    expect(tmux.launches).toHaveLength(0);
    expect(worktreeDirs()).toHaveLength(1);
    expect(ctx.db.prepare('SELECT COUNT(*) AS n FROM agents').get()).toEqual({ n: 0 });
    const [audit] = audits('worktree_setup');
    expect(audit!.outcome).toBe('error');
    const [dir] = worktreeDirs();
    const keptPath = path.join(repo, '.orknex-worktrees', dir!);
    expect(JSON.parse(audit!.meta_json)).toMatchObject({
      stage: 'run',
      steps: 1,
      worktreeKept: true,
      worktreePath: keptPath,
      worktreeBranch: `orknex/${dir}`,
    });
    const startAudit = audits('agent_start').at(-1)!;
    expect(startAudit.outcome).toBe('error');
    expect(JSON.parse(startAudit.meta_json)).toMatchObject({ worktreePath: keptPath, worktreeBranch: `orknex/${dir}` });
  });

  it('fails on timeout and on a program that does not exist', () => {
    writeConfig({ worktreeSetup: { [repo]: { run: [[NODE, '-e', 'setTimeout(() => {}, 20000)']] } }, worktreeSetupTimeoutSec: 1 });
    const t0 = Date.now();
    expect(() => start()).toThrow(/timed out/);
    expect(Date.now() - t0).toBeLessThan(10_000);
    expect(audits('worktree_setup')[0]!.error_code).toBe('LIMIT_EXCEEDED');

    writeConfig({ worktreeSetup: { [repo]: { run: [['orknex-no-such-program-xyz']] } } });
    expect(() => start()).toThrow(/could not run: ENOENT/);
    expect(worktreeDirs()).toHaveLength(2);
  });

  it('does not wait for a background process the step leaves running', () => {
    const pidFile = path.join(tempRoot, 'bg.pid');
    // The background child inherits the step's stdout/stderr; with pipes this held the start until timeout.
    const script = `const c = require('child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], { stdio: 'inherit' }); require('fs').writeFileSync(${JSON.stringify(pidFile)}, String(c.pid)); c.unref(); console.log('started');`;
    writeConfig({ worktreeSetup: { [repo]: { run: [[NODE, '-e', script]] } }, worktreeSetupTimeoutSec: 20 });
    const t0 = Date.now();
    try {
      const a = start();
      expect(a.worktreePath).toBeTruthy();
      expect(Date.now() - t0).toBeLessThan(10_000);
      expect(audits('worktree_setup')[0]!.outcome).toBe('ok');
    } finally {
      const pid = Number(fs.readFileSync(pidFile, 'utf8'));
      try {
        process.kill(pid, 'SIGKILL');
      } catch {
        // already gone
      }
    }
  });

  it('kills the whole process group of a step that times out', async () => {
    const pidFile = path.join(tempRoot, 'grandchild.pid');
    const script = `const c = require('child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], { stdio: 'ignore' }); require('fs').writeFileSync(${JSON.stringify(pidFile)}, String(c.pid)); setTimeout(() => {}, 30000);`;
    writeConfig({ worktreeSetup: { [repo]: { run: [[NODE, '-e', script]] } }, worktreeSetupTimeoutSec: 2 });
    expect(() => start()).toThrow(/timed out/);
    const pid = Number(fs.readFileSync(pidFile, 'utf8'));
    const alive = (): boolean => {
      try {
        process.kill(pid, 0);
        // In a container without an init process a killed orphan stays a zombie (state Z) until PID 1 reaps it.
        if (process.platform === 'linux') {
          const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
          if (stat.slice(stat.lastIndexOf(')') + 2).startsWith('Z')) return false;
        }
        return true;
      } catch {
        return false;
      }
    };
    for (let i = 0; i < 50 && alive(); i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    if (alive()) {
      process.kill(pid, 'SIGKILL');
    }
    expect(alive()).toBe(false);
  });

  it('never passes the caller\'s ORKNEX_* variables to a step', () => {
    process.env.ORKNEX_PORT = '1111';
    process.env.ORKNEX_TEST_LEAK = 'x';
    try {
      writeConfig({
        worktreeSetup: {
          [repo]: {
            port: true,
            run: [[NODE, '-e', "require('fs').writeFileSync('env.json', JSON.stringify(Object.entries(process.env).filter(([k]) => k.startsWith('ORKNEX_'))))"]],
          },
        },
        worktreeSetupPortRange: [42500, 42599],
      });
      const a = start();
      const seen = JSON.parse(fs.readFileSync(path.join(a.worktreePath!, 'env.json'), 'utf8')) as Array<[string, string]>;
      expect(seen).toEqual([['ORKNEX_PORT', tmux.launches[0]!.env!.ORKNEX_PORT]]);
      expect(seen[0]![1]).not.toBe('1111');
    } finally {
      delete process.env.ORKNEX_PORT;
      delete process.env.ORKNEX_TEST_LEAK;
    }
  });

  it('stores the port, skips ports live agents hold, and frees them when the agent ends', () => {
    const a = start();
    // Simulate an agent started by another process that holds 42600 (nothing listens on it yet).
    ctx.db.prepare('UPDATE agents SET worktree_port = 42600 WHERE id = ?').run(a.agentId);
    writeConfig({ worktreeSetup: { [repo]: { port: true } }, worktreeSetupPortRange: [42600, 42601] });
    const b = start();
    expect(tmux.launches.at(-1)!.env?.ORKNEX_PORT).toBe('42601');
    expect(ctx.db.prepare('SELECT worktree_port FROM agents WHERE id = ?').get(b.agentId)).toEqual({ worktree_port: 42601 });
    // Both ports are taken now (42601 by b's row).
    expect(() => start()).toThrow(/No free port/);
    ctx.db.prepare("UPDATE agents SET status = 'dead' WHERE id = ?").run(a.agentId);
    start();
    expect(tmux.launches.at(-1)!.env?.ORKNEX_PORT).toBe('42600');
  });

  it('gives a resumed agent its port back', () => {
    writeConfig({ worktreeSetup: { [repo]: { port: true } }, worktreeSetupPortRange: [42700, 42799] });
    const a = startAgent(ctx, OPERATOR, { cwd: repo, worktree: true, name: 'porty' }, generateRequestId());
    const port = tmux.launches[0]!.env!.ORKNEX_PORT!;
    ctx.db.prepare("UPDATE agents SET status = 'dead', stopped_at = ? WHERE id = ?").run(new Date().toISOString(), a.agentId);
    tmux.sessions.clear();
    const res = resumeAgents(ctx, OPERATOR, { agent: a.name }, generateRequestId(), {
      verifyTimeoutMs: 20,
      pollMs: 1,
    });
    const [back] = res.resumed;
    expect(back).toBeDefined();
    expect(tmux.launches.at(-1)!.env?.ORKNEX_PORT).toBe(port);
    expect(ctx.db.prepare('SELECT worktree_port FROM agents WHERE id = ?').get(back!.agentId)).toEqual({
      worktree_port: Number(port),
    });
  });

  it('gives a resumed agent a fresh port when a live agent took its old one', () => {
    writeConfig({ worktreeSetup: { [repo]: { port: true } }, worktreeSetupPortRange: [42800, 42899] });
    const a = startAgent(ctx, OPERATOR, { cwd: repo, worktree: true, name: 'olda' }, generateRequestId());
    const port = Number(tmux.launches[0]!.env!.ORKNEX_PORT!);
    ctx.db.prepare("UPDATE agents SET status = 'dead', stopped_at = ? WHERE id = ?").run(new Date().toISOString(), a.agentId);
    const b = startAgent(ctx, OPERATOR, { cwd: repo, worktree: true, name: 'newb' }, generateRequestId());
    ctx.db.prepare('UPDATE agents SET worktree_port = ? WHERE id = ?').run(port, b.agentId);
    tmux.sessions.delete(tmux.launches[0]!.session);
    const res = resumeAgents(ctx, OPERATOR, { agent: a.name }, generateRequestId(), { verifyTimeoutMs: 20, pollMs: 1 });
    const [back] = res.resumed;
    expect(back).toBeDefined();
    const fresh = Number(tmux.launches.at(-1)!.env?.ORKNEX_PORT);
    expect(fresh).not.toBe(port);
    expect(fresh).toBeGreaterThanOrEqual(42800);
    expect(fresh).toBeLessThanOrEqual(42899);
  });

  it('refuses a symlinked source or destination parent', () => {
    const outside = path.join(tempRoot, 'outside.txt');
    fs.writeFileSync(outside, 'private\n');
    fs.symlinkSync(outside, path.join(repo, 'link.txt'));
    writeConfig({ worktreeSetup: { [repo]: { copy: ['link.txt'] } } });
    expect(() => start()).toThrow(/Copy refused \(link\.txt\): the source is a symlink/);

    // A symlinked directory on the source side.
    fs.mkdirSync(path.join(tempRoot, 'outdir'));
    fs.writeFileSync(path.join(tempRoot, 'outdir', 'f.txt'), 'x');
    fs.symlinkSync(path.join(tempRoot, 'outdir'), path.join(repo, 'linkdir'));
    writeConfig({ worktreeSetup: { [repo]: { copy: ['linkdir/f.txt'] } } });
    expect(() => start()).toThrow(/resolves outside the repo/);

    // A symlink in the destination parent chain (committed, so the new worktree has it).
    fs.mkdirSync(path.join(repo, 'sub'));
    fs.writeFileSync(path.join(repo, 'sub', 'a.txt'), 'a');
    fs.symlinkSync(path.join(tempRoot, 'outdir'), path.join(repo, 'dlink'));
    execFileSync('git', ['-C', repo, 'add', 'dlink'], { stdio: 'ignore' });
    execFileSync('git', ['-C', repo, '-c', 'user.email=t@e', '-c', 'user.name=t', 'commit', '-q', '-m', 'l'], {
      stdio: 'ignore',
    });
    fs.rmSync(path.join(repo, 'dlink'));
    fs.mkdirSync(path.join(repo, 'dlink'));
    fs.writeFileSync(path.join(repo, 'dlink', 'g.txt'), 'g');
    writeConfig({ worktreeSetup: { [repo]: { copy: ['dlink/g.txt'] } } });
    expect(() => start()).toThrow(/destination path contains a symlink/);
    expect(fs.existsSync(path.join(tempRoot, 'outdir', 'g.txt'))).toBe(false);
  });

  it('runWorktreeSetup refuses escaping copy paths even when the config was not validated', () => {
    const wt = new RealWorktreeManager().createAgentWorktree({ repoDir: repo, agentId: 'agt_direct', config: ctx.config });
    const logger = new CaptureLogger();
    const run = (copy: string[]) =>
      runWorktreeSetup({
        entry: { copy },
        repoRoot: repo,
        worktreePath: wt.worktreePath,
        config: ctx.config,
        logger,
        requestId: 'r',
        agentId: 'agt_direct',
      });
    expect(() => run(['../outside.txt'])).toThrow(/cannot contain "\.\."/);
    expect(() => run(['/etc/hosts'])).toThrow(/must be relative/);
    expect(() => run([''])).toThrow(OrknexError);
    expect(() => run(['.git/config'])).toThrow(/\.git/);
    expect(run(['nope.txt']).skipped).toEqual(['nope.txt']);
  });

  it('logs redacted, truncated step output to the logger only', () => {
    const wt = new RealWorktreeManager().createAgentWorktree({ repoDir: repo, agentId: 'agt_log', config: ctx.config });
    const logger = new CaptureLogger();
    const token = `ghp_${'a'.repeat(36)}`;
    const result = runWorktreeSetup({
      entry: { run: [[NODE, '-e', `console.log('x'.repeat(10000)); console.error('token ${token}')`]] },
      repoRoot: repo,
      worktreePath: wt.worktreePath,
      config: ctx.config,
      logger,
      requestId: 'r',
      agentId: 'agt_log',
    });
    expect(result.steps).toBe(1);
    const step = logger.lines.find((l) => l.event === 'worktree_setup_step')!;
    expect(String(step.meta!.stdout).length).toBeLessThanOrEqual(4001);
    expect(String(step.meta!.stderr)).not.toContain(token);
  });

  it('allocates a free port and skips ones in use', async () => {
    const server = net.createServer();
    await new Promise<void>((resolve) => server.listen({ port: 42301, host: '127.0.0.1' }, resolve));
    try {
      const ports = new Set([allocateWorktreePort([42301, 42302]), allocateWorktreePort([42301, 42303])]);
      expect(ports.has(42301)).toBe(false);
      // Ports already handed out by this process are not handed out again.
      expect(ports.size).toBe(2);
      expect(() => allocateWorktreePort([42301, 42301])).toThrow(/No free port/);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('skips reserved ports and ports bound only on IPv6 loopback', async () => {
    expect(() => allocateWorktreePort([42320, 42320], [42320])).toThrow(/No free port/);
    const server = net.createServer();
    const v6 = await new Promise<boolean>((resolve) => {
      server.once('error', () => resolve(false));
      server.listen({ port: 42330, host: '::1' }, () => resolve(true));
    });
    if (!v6) {
      return; // no IPv6 loopback on this machine
    }
    try {
      expect(() => allocateWorktreePort([42330, 42330])).toThrow(/No free port/);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('matches only canonical keys inside the allowlist', () => {
    expect(findWorktreeSetup(ctx.config, repo)).toBeNull();
    const config: OrknexConfig = { ...ctx.config, worktreeSetup: { [repo]: { port: true } } };
    expect(findWorktreeSetup(config, repo)).toEqual({ port: true });
    const outside: OrknexConfig = { ...config, allowedDirs: [path.join(tempRoot, 'home')] };
    expect(findWorktreeSetup(outside, repo)).toBeNull();
  });

  it('rejects invalid setup config at load time', () => {
    const bad = (patch: Record<string, unknown>): string => {
      const configPath = path.join(home, 'config.json');
      const current = JSON.parse(fs.readFileSync(configPath, 'utf8')) as Record<string, unknown>;
      fs.writeFileSync(configPath, JSON.stringify({ ...current, ...patch }));
      try {
        loadConfig(home);
        return 'ok';
      } catch (err) {
        return err instanceof Error ? err.message : String(err);
      }
    };
    expect(bad({ worktreeSetup: { 'relative/repo': {} } })).toMatch(/absolute repo root/);
    expect(bad({ worktreeSetup: { [`${repo}/../x`]: {} } })).toMatch(/absolute repo root/);
    expect(bad({ worktreeSetup: { [repo]: { copy: ['../x'] } } })).toMatch(/cannot contain "\.\."/);
    expect(bad({ worktreeSetup: { [repo]: { copy: ['/abs'] } } })).toMatch(/relative/);
    expect(bad({ worktreeSetup: { [repo]: { copy: [''] } } })).toMatch(/1-500/);
    expect(bad({ worktreeSetup: { [repo]: { run: ['npm ci'] } } })).not.toBe('ok');
    expect(bad({ worktreeSetup: { [repo]: { run: [[]] } } })).not.toBe('ok');
    expect(bad({ worktreeSetup: { [repo]: { run: [['-rf']] } } })).toMatch(/program name/);
    expect(bad({ worktreeSetup: { [repo]: { shell: 'x' } } })).not.toBe('ok');
    expect(bad({ worktreeSetupPortRange: [5000, 4000] })).toMatch(/from <= to/);
    expect(bad({ worktreeSetupPortRange: [80, 90] })).not.toBe('ok');
    expect(bad({ worktreeSetupTimeoutSec: 0 })).not.toBe('ok');
    expect(
      bad({
        worktreeSetup: { [repo]: { copy: ['.env'], run: [['npm', 'ci']], port: true } },
        worktreeSetupPortRange: [41000, 41999],
        worktreeSetupTimeoutSec: 600,
      }),
    ).toBe('ok');
  });
});
