import Database from 'better-sqlite3';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { formatListHuman, formatStatusHuman } from '../src/cli.js';
import { setUiLanguage } from '../src/core/i18n.js';
import {
  buildPanelSnapshot,
  createContext,
  generateRequestId,
  initOrknexHome,
  listAgents,
  startAgent,
  type CallerContext,
  type Notifier,
  type OrknexContext,
  type TmuxClient,
} from '../src/core/index.js';
import { openDatabase } from '../src/core/db.js';
import { deriveProjectRoot, groupByProject, projectLabelOf, projectLabels, projectRootOrCwd } from '../src/core/project.js';

const IDLE = ['────────', '❯ Try', '────────', '  ⏸ manual mode on · ? for shortcuts'].join('\n');

class MockTmux implements TmuxClient {
  sessions = new Set<string>();
  newSession(opts: { session: string }): void {
    this.sessions.add(opts.session);
  }
  hasSession(s: string): boolean {
    return this.sessions.has(s);
  }
  capturePane(): string {
    return IDLE;
  }
  sendWakeNudge(): void {}
  sendApprovalChoice(): void {}
  killSession(s: string): void {
    this.sessions.delete(s);
  }
  attachSession(): number {
    return 0;
  }
}
class NoopNotifier implements Notifier {
  notify(): void {}
}
const OPERATOR: CallerContext = { kind: 'operator', id: 'operator', label: 'operator', depth: -1 };

function git(cwd: string, ...args: string[]): void {
  execFileSync('git', args, { cwd, stdio: 'ignore' });
}

function initRepo(dir: string): string {
  fs.mkdirSync(dir, { recursive: true });
  git(dir, 'init');
  git(dir, 'config', 'user.email', 't@orknex.local');
  git(dir, 'config', 'user.name', 'T');
  fs.writeFileSync(path.join(dir, 'a.txt'), 'x');
  git(dir, 'add', 'a.txt');
  git(dir, 'commit', '-m', 'init');
  return fs.realpathSync(dir);
}

describe('project grouping', () => {
  let root: string;
  let home: string;
  let work: string;

  beforeEach(() => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'orknex-proj-')));
    home = path.join(root, 'home');
    work = path.join(root, 'work');
    fs.mkdirSync(work, { recursive: true });
    initOrknexHome(home, work);
    setUiLanguage('en');
  });
  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  const ctxOf = (): OrknexContext => createContext({ home, tmux: new MockTmux(), notifier: new NoopNotifier() });

  it('derives the key for a plain repo, a subfolder, a worktree and a non-git folder', () => {
    const repo = initRepo(path.join(work, 'alpha'));
    expect(deriveProjectRoot(repo)).toBe(repo);
    fs.mkdirSync(path.join(repo, 'sub'));
    expect(deriveProjectRoot(path.join(repo, 'sub'))).toBe(repo);

    const wt = path.join(root, 'wt-elsewhere');
    git(repo, 'worktree', 'add', '-b', 'feat', wt);
    expect(deriveProjectRoot(wt)).toBe(repo);

    const plain = path.join(work, 'notes');
    fs.mkdirSync(plain);
    expect(deriveProjectRoot(plain)).toBe(fs.realpathSync(plain));
    // A folder that does not exist must not throw.
    expect(deriveProjectRoot(path.join(work, 'missing'))).toBe(path.join(work, 'missing'));

    expect(projectLabelOf('/a/b/alpha/')).toBe('alpha');
    expect(groupByProject([1, 2, 3, 4], (n) => (n % 2 ? 'odd' : 'even')).map((g) => g.items)).toEqual([[1, 3], [2, 4]]);
  });

  it('stores project_root at start and exposes project in list and the panel payload', () => {
    const repo = initRepo(path.join(work, 'alpha'));
    const ctx = ctxOf();
    try {
      startAgent(ctx, OPERATOR, { cwd: repo, name: 'a1' }, generateRequestId());
      const plain = path.join(work, 'notes');
      fs.mkdirSync(plain);
      startAgent(ctx, OPERATOR, { cwd: plain, name: 'n1' }, generateRequestId());

      const stored = ctx.db.prepare('SELECT name, project_root FROM agents ORDER BY name').all();
      expect(stored).toEqual([
        { name: 'a1', project_root: repo },
        { name: 'n1', project_root: fs.realpathSync(plain) },
      ]);

      const list = listAgents(ctx, OPERATOR, {}, generateRequestId(), { skipReconcile: true });
      expect(list.agents.map((a) => [a.name, a.project, a.projectRoot])).toEqual([
        ['a1', 'alpha', repo],
        ['n1', 'notes', fs.realpathSync(plain)],
      ]);
      expect(JSON.parse(JSON.stringify(list)).agents[0]).toMatchObject({ name: 'a1', cwd: repo, project: 'alpha' });

      const snap = buildPanelSnapshot(ctx, { skipReconcile: true });
      expect(snap.agents.map((a) => a.project).sort()).toEqual(['alpha', 'notes']);
    } finally {
      ctx.close();
    }
  });

  it('migrates an old database additively and falls back to cwd without git', () => {
    const old = path.join(root, 'old-home');
    fs.mkdirSync(old, { recursive: true });
    const db = openDatabase(old);
    db.exec('ALTER TABLE agents DROP COLUMN project_root');
    db.prepare('DELETE FROM schema_migrations WHERE version = 15').run();
    db.close();

    const again = openDatabase(old);
    const cols = (again.prepare("PRAGMA table_info('agents')").all() as { name: string }[]).map((c) => c.name);
    expect(cols).toContain('project_root');
    expect(again.prepare('SELECT 1 FROM schema_migrations WHERE version = 15').get()).toBeTruthy();
    again.close();

    // A row without project_root shows its cwd's last segment.
    const ctx = ctxOf();
    try {
      const a = startAgent(ctx, OPERATOR, { cwd: work, name: 'legacy' }, generateRequestId());
      ctx.db.prepare('UPDATE agents SET project_root = NULL WHERE id = ?').run(a.agentId);
      const list = listAgents(ctx, OPERATOR, {}, generateRequestId(), { skipReconcile: true });
      expect(list.agents[0]?.project).toBe('work');
    } finally {
      ctx.close();
    }
    void Database;
  });

  it('groups human list/status output under project headings', () => {
    const base = {
      parentId: null,
      depth: 0,
      cli: 'claude',
      worktreePath: null,
      worktreeBranch: null,
      status: 'idle' as const,
      unreadCount: 0,
      runtimeExceeded: false,
      limitNotice: null,
      role: null,
      createdAt: '2026-12-11T00:00:00.000Z',
      lastStateAt: '2026-12-11T00:00:00.000Z',
    };
    const agents = [
      { ...base, id: 'ag_1', name: 'a1', cwd: '/x/alpha', project: 'alpha', projectRoot: '/x/alpha' },
      { ...base, id: 'ag_2', name: 'b1', cwd: '/x/beta', project: 'beta', projectRoot: '/x/beta' },
      { ...base, id: 'ag_3', name: 'a2', cwd: '/x/alpha/.wt/ag3', project: 'alpha', projectRoot: '/x/alpha' },
    ];
    const text = formatListHuman({ agents });
    const lines = text.split('\n');
    expect(lines.filter((l) => l.startsWith('▸'))).toEqual(['▸ alpha (2)', '▸ beta (1)']);
    expect(lines.indexOf('▸ beta (1)')).toBeGreaterThan(lines.findIndex((l) => l.includes('a2')));
    expect(formatStatusHuman({ agents })).toContain('▸ alpha (2)');

    // An old row without project falls back to the cwd's last segment.
    const local = formatListHuman({ agents: agents.map(({ project: _p, projectRoot: _r, ...rest }) => rest as never) });
    expect(local).toContain('▸ alpha (1)');

    // Two different repos with the same folder name stay apart, told apart by their parent folder.
    const twins = [
      { ...base, id: 'ag_4', name: 'w1', cwd: '/work/api', project: 'api', projectRoot: '/work/api' },
      { ...base, id: 'ag_5', name: 'p1', cwd: '/personal/api', project: 'api', projectRoot: '/personal/api' },
      { ...base, id: 'ag_6', name: 'w2', cwd: '/work/api', project: 'api', projectRoot: '/work/api' },
    ];
    expect(formatListHuman({ agents: twins }).split('\n').filter((l) => l.startsWith('▸'))).toEqual([
      '▸ work/api (2)',
      '▸ personal/api (1)',
    ]);
  });

  it('derives the repo of an old worktree row by path, and labels colliding roots', () => {
    expect(projectRootOrCwd({ project_root: null, cwd: '/r/shop/.orknex-worktrees/ag_1' })).toBe('/r/shop');
    expect(projectRootOrCwd({ project_root: null, cwd: '/r/shop/.orknex-worktrees/ag_1/src' })).toBe('/r/shop');
    expect(projectRootOrCwd({ project_root: null, cwd: '/r/shop/.orknex-worktrees' })).toBe('/r/shop/.orknex-worktrees');
    expect(projectRootOrCwd({ project_root: '/stored', cwd: '/r/shop/.orknex-worktrees/ag_1' })).toBe('/stored');
    expect(projectRootOrCwd({ project_root: null, cwd: '/plain/dir' })).toBe('/plain/dir');
    expect([...projectLabels(['/a/api', '/b/api', '/c/web'])]).toEqual([
      ['/a/api', 'a/api'],
      ['/b/api', 'b/api'],
      ['/c/web', 'web'],
    ]);

    // An old row (no project_root) of an orknex worktree sits with the new rows of that repo.
    const ctx = ctxOf();
    try {
      const repo = initRepo(path.join(work, 'shop'));
      const wtCwd = path.join(repo, '.orknex-worktrees', 'ag_old');
      fs.mkdirSync(wtCwd, { recursive: true });
      const fresh = startAgent(ctx, OPERATOR, { cwd: repo, name: 'fresh' }, generateRequestId());
      const old = startAgent(ctx, OPERATOR, { cwd: wtCwd, name: 'old' }, generateRequestId());
      ctx.db.prepare('UPDATE agents SET project_root = NULL WHERE id = ?').run(old.agentId);
      const list = listAgents(ctx, OPERATOR, {}, generateRequestId(), { skipReconcile: true });
      const byName = new Map(list.agents.map((a) => [a.name, a]));
      expect(byName.get('old')).toMatchObject({ project: 'shop', projectRoot: repo });
      expect(byName.get('fresh')?.projectRoot).toBe(repo);
      expect(formatListHuman(list).split('\n').filter((l) => l.startsWith('▸'))).toEqual(['▸ shop (2)']);
      void fresh;
    } finally {
      ctx.close();
    }
  });
});
