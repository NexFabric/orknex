import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  DIFF_MAX_PATCH_LINES,
  RealWorktreeManager,
  computeAgentDiff,
  createContext,
  initOrknexHome,
  startPanelServer,
  type DiffTarget,
  type OrknexConfig,
  type PanelServerHandle,
} from '../src/core/index.js';

describe('agent changes (diff)', () => {
  let root: string;
  let home: string;
  let repo: string;
  let config: OrknexConfig;
  let handle: PanelServerHandle | undefined;

  const git = (...args: string[]): string =>
    execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const write = (name: string, content: string | Buffer): void => {
    fs.mkdirSync(path.dirname(path.join(repo, name)), { recursive: true });
    fs.writeFileSync(path.join(repo, name), content);
  };
  const shared = (): DiffTarget => ({ agentId: 'a1', cwd: repo, worktreePath: null, baseSha: null });

  /** Configures every way a repository could make git run a program; each one would create `marker`. */
  function plantTraps(): string {
    const marker = path.join(root, 'pwned');
    const trap = path.join(root, 'trap.sh');
    fs.writeFileSync(trap, `#!/bin/sh\ntouch '${marker}'\ncat "$1" 2>/dev/null || cat\n`, { mode: 0o755 });
    write('.gitattributes', '*.txt diff=evil filter=evil\n');
    git('config', 'core.fsmonitor', trap);
    git('config', 'diff.external', trap);
    git('config', 'diff.evil.textconv', trap);
    git('config', 'diff.evil.command', trap);
    git('config', 'filter.evil.clean', trap);
    git('config', 'filter.evil.smudge', trap);
    git('config', 'filter.evil.required', 'true');
    fs.mkdirSync(path.join(repo, '.git/hooks'), { recursive: true });
    fs.copyFileSync(trap, path.join(repo, '.git/hooks/post-checkout'));
    fs.chmodSync(path.join(repo, '.git/hooks/post-checkout'), 0o755);
    return marker;
  }

  beforeEach(() => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'orknex-diff-')));
    home = path.join(root, 'home');
    repo = path.join(root, 'repo');
    fs.mkdirSync(repo);
    initOrknexHome(home, repo);
    const ctx = createContext({ home });
    config = ctx.config;
    ctx.close();
    git('init', '-q', '-b', 'main');
    git('config', 'user.email', 'test@example.com');
    git('config', 'user.name', 'test');
    write('notes.txt', 'one\ntwo\n');
    write('.env', 'SAFE=1\n');
    git('add', '-A');
    git('commit', '-qm', 'init');
  });

  afterEach(async () => {
    await handle?.close();
    handle = undefined;
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('never runs a program named by the repository config, in the diff or in worktree handling', async () => {
    const marker = plantTraps();
    write('notes.txt', 'one\nchanged\n');

    const diff = await computeAgentDiff(shared(), config);
    expect(diff.available).toBe(true);
    expect(diff.patch).toContain('+changed');
    expect(fs.existsSync(marker)).toBe(false);

    const manager = new RealWorktreeManager();
    const wt = manager.createAgentWorktree({ repoDir: repo, agentId: 'trapped', config });
    fs.writeFileSync(path.join(wt.worktreePath, 'notes.txt'), 'dirty\n');
    expect(manager.cleanupAgentWorktree(wt.worktreePath).reason).toBe('dirty_worktree');
    expect(fs.existsSync(marker)).toBe(false);

    // The trap itself works: plain git does run it.
    git('status', '--porcelain');
    expect(fs.existsSync(marker)).toBe(true);
  });

  it('does not rewrite the git index', async () => {
    const index = path.join(repo, '.git/index');
    // Same content, new mtime: a normal `git status` would refresh and rewrite the index.
    const later = new Date(Date.now() + 60_000);
    fs.utimesSync(path.join(repo, 'notes.txt'), later, later);
    const before = fs.readFileSync(index);
    await computeAgentDiff(shared(), config);
    expect(fs.readFileSync(index).equals(before)).toBe(true);
  });

  it('hides sensitive files, redacts secrets and lists new files by name only', async () => {
    write('.env', 'SAFE=2\nPLAIN_VALUE=do-not-show-this\n');
    write('notes.txt', 'one\nkey sk-ant-secretvalue1234567890abcdef\n');
    write('new file ü.txt', 'untracked-content\n');

    const diff = await computeAgentDiff(shared(), config);
    expect(diff.scope).toBe('shared_uncommitted');
    expect(diff.files.find((f) => f.path === '.env')?.hidden).toBe(true);
    expect(diff.patch).not.toContain('do-not-show-this');
    expect(diff.patch).toContain('[REDACTED:anthropic_key]');
    expect(diff.patch).not.toContain('sk-ant-secretvalue1234567890abcdef');
    expect(diff.untracked).toEqual(['new file ü.txt']);
    expect(JSON.stringify(diff)).not.toContain('untracked-content');
  });

  it('keeps a hidden file hidden when a shown path is the folder above it', async () => {
    write('conf', 'plain\n');
    git('add', 'conf');
    git('commit', '-qm', 'conf file');
    fs.rmSync(path.join(repo, 'conf'));
    write('conf/.env', 'PIN=do-not-show-4821\n');
    git('add', '-A');

    const diff = await computeAgentDiff(shared(), config);
    expect(diff.files.find((f) => f.path === 'conf/.env')?.hidden).toBe(true);
    expect(diff.patch).not.toContain('do-not-show-4821');
  });

  it('handles binary files, odd names and cuts a huge diff', async () => {
    write('blob.bin', Buffer.from([0, 1, 2, 3]));
    write('tab\tand\nnewline.txt', 'a\n');
    write('big.txt', 'x\n');
    git('add', '-A');
    git('commit', '-qm', 'more');
    write('blob.bin', Buffer.from([0, 9, 9, 9]));
    write('tab\tand\nnewline.txt', 'b\n');
    write('big.txt', 'line\n'.repeat(DIFF_MAX_PATCH_LINES * 2));

    const diff = await computeAgentDiff(shared(), config);
    expect(diff.files.find((f) => f.path === 'blob.bin')?.binary).toBe(true);
    expect(diff.files.map((f) => f.path)).toContain('tab\tand\nnewline.txt');
    expect(diff.truncated).toBe(true);
    expect(diff.patch.split('\n').length).toBeLessThanOrEqual(DIFF_MAX_PATCH_LINES);
  });

  it('shows committed and uncommitted work of an own worktree since its start, and copes with its removal', async () => {
    const manager = new RealWorktreeManager();
    const wt = manager.createAgentWorktree({ repoDir: repo, agentId: 'worker', config });
    const inWorktree = (...args: string[]): void => {
      execFileSync('git', ['-C', wt.worktreePath, ...args], { stdio: 'ignore' });
    };
    fs.writeFileSync(path.join(wt.worktreePath, 'notes.txt'), 'one\ncommitted-line\n');
    inWorktree('commit', '-qam', 'work');
    fs.appendFileSync(path.join(wt.worktreePath, 'notes.txt'), 'uncommitted-line\n');

    const target: DiffTarget = {
      agentId: 'worker',
      cwd: wt.worktreePath,
      worktreePath: wt.worktreePath,
      baseSha: wt.baseSha ?? null,
    };
    const diff = await computeAgentDiff(target, config);
    expect(diff.scope).toBe('since_start');
    expect(diff.patch).toContain('+committed-line');
    expect(diff.patch).toContain('+uncommitted-line');

    fs.rmSync(wt.worktreePath, { recursive: true, force: true });
    const gone = await computeAgentDiff(target, config);
    expect(gone.available).toBe(false);
    expect(gone.reason).toBeTruthy();
  });

  it('serves /api/diff behind the panel guards', async () => {
    write('notes.txt', 'one\nover-http\n');
    const ctx = createContext({ home });
    const now = new Date().toISOString();
    ctx.db
      .prepare(
        `INSERT INTO agents (id, name, depth, cli, cwd, tmux_session, token_hash, status, max_runtime_sec, last_state_at, created_at, stopped_at)
         VALUES ('ag_diff', 'differ', 0, 'claude', ?, 'orknex-ag_diff', 'hash', 'stopped', 60, ?, ?, ?)`,
      )
      .run(repo, now, now, now);
    ctx.close();
    handle = await startPanelServer({ home, port: 0 });
    const cookie = handle.cookie;
    const port = handle.port;
    const request = (
      reqPath: string,
      method = 'GET',
      headers: Record<string, string> = {},
    ): Promise<{ status: number; body: string }> =>
      new Promise((resolve, reject) => {
        const req = http.request({ host: '127.0.0.1', port, path: reqPath, method, headers: { Cookie: cookie, ...headers } }, (res) => {
          let body = '';
          res.on('data', (chunk) => (body += String(chunk)));
          res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
        });
        req.on('error', reject);
        req.end();
      });

    const ok = await request('/api/diff?agent=ag_diff');
    expect(ok.status).toBe(200);
    expect(ok.body).toContain('over-http');
    expect((await request('/api/diff?agent=ag_diff', 'POST')).status).toBe(405);
    expect((await request('/api/diff?agent=ag_diff', 'GET', { 'Sec-Fetch-Site': 'cross-site' })).status).toBe(403);
    expect((await request('/api/diff?agent=ag_diff', 'GET', { Host: 'evil.example' })).status).toBe(403);
    expect((await request('/api/diff?agent=nobody')).status).toBe(404);
    expect((await request('/api/diff')).status).toBe(404);
  });
});
