import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  cleanAgentWorktrees,
  createContext,
  generateRequestId,
  initOrknexHome,
  listAgentWorktrees,
  loadConfig,
  markAgentDead,
  OrknexError,
  startAgent,
  type OrknexConfig,
  type OrknexContext,
} from '../src/core/index.js';
import { countFinishedWorktrees } from '../src/core/worktree-cleanup.js';
import { mainItems } from '../src/menu-model.js';
import { minimalPathWithTmux, removeTestTmuxSocket, useTestTmuxSocket } from './tmux-socket.js';

const CLI_PATH = path.resolve('dist/cli.js');

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

function initRepo(dir: string): string {
  fs.mkdirSync(dir, { recursive: true });
  git(dir, 'init', '-q');
  git(dir, 'config', 'user.email', 'test@orknex.local');
  git(dir, 'config', 'user.name', 'Orknex Test');
  fs.writeFileSync(path.join(dir, 'README.md'), '# test\n');
  git(dir, 'add', 'README.md');
  git(dir, 'commit', '-q', '-m', 'initial');
  return fs.realpathSync(dir);
}

function commitIn(dir: string, file: string): string {
  fs.writeFileSync(path.join(dir, file), `${file}\n`);
  git(dir, 'add', file);
  git(dir, 'commit', '-q', '-m', `add ${file}`);
  return git(dir, 'rev-parse', 'HEAD');
}

const branchExists = (repo: string, branch: string): boolean =>
  spawnSync('git', ['-C', repo, 'show-ref', '--verify', '--quiet', `refs/heads/${branch}`]).status === 0;

describe('orknex worktrees', () => {
  let tempRoot: string;
  let home: string;
  let repo: string;
  let ctx: OrknexContext;
  const sockets: string[] = [];
  let seq = 0;

  /** Records an agent row the way `startAgent --worktree` leaves it, without launching anything. */
  function addAgent(status: string, worktreePath: string, branch: string | null): string {
    seq += 1;
    const id = `agt_wt${seq}`;
    const now = new Date(Date.now() + seq).toISOString();
    ctx.db
      .prepare(
        `INSERT INTO agents (id, name, depth, cli, cwd, tmux_session, token_hash, status, max_runtime_sec,
           last_state_at, created_at, worktree_path, worktree_branch)
         VALUES (?, ?, 0, 'claude', ?, ?, 'x', ?, 3600, ?, ?, ?, ?)`,
      )
      .run(id, `w${seq}`, worktreePath, `orknex-${id}`, status, now, now, worktreePath, branch);
    return id;
  }

  function addWorktreeAgent(status: string, agentId?: string): { id: string; path: string; branch: string } {
    seq += 1;
    const wt = ctx.worktree.createAgentWorktree({ repoDir: repo, agentId: agentId ?? `agt_w${seq}`, config: ctx.config });
    const id = addAgent(status, wt.worktreePath, wt.branchName);
    return { id, path: wt.worktreePath, branch: wt.branchName };
  }

  const item = (res: { worktrees: Array<{ agentId: string }> }, id: string) => res.worktrees.find((w) => w.agentId === id);

  beforeEach(() => {
    tempRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'orknex-wtc-')));
    home = path.join(tempRoot, 'home');
    initOrknexHome(home, tempRoot);
    useTestTmuxSocket(home, 'wtc');
    sockets.push(loadConfig(home).tmuxSocket);
    repo = initRepo(path.join(tempRoot, 'repo'));
    ctx = createContext({ home, notifier: { notify: () => {} } });
  });

  afterEach(() => {
    ctx.close();
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  afterAll(() => {
    for (const socket of sockets) {
      spawnSync('tmux', ['-L', socket, 'kill-server'], { stdio: 'ignore' });
      removeTestTmuxSocket(socket);
    }
  });

  it('removes a finished clean worktree and deletes its merged branch, audited', () => {
    const done = addWorktreeAgent('stopped');
    const listed = listAgentWorktrees(ctx);
    expect(item(listed, done.id)).toMatchObject({ exists: true, allowed: true, clean: true, uniqueCommits: 0 });
    expect(item(listed, done.id)).not.toHaveProperty('keepReason');
    expect(listed.removable).toBe(1);
    expect(countFinishedWorktrees(ctx)).toBe(1);

    const res = cleanAgentWorktrees(ctx, 'operator', generateRequestId());
    expect(res.removed).toHaveLength(1);
    expect(res.removed[0]).toMatchObject({ agentId: done.id, branchDeleted: true, exists: false });
    expect(fs.existsSync(done.path)).toBe(false);
    expect(branchExists(repo, done.branch)).toBe(false);

    const audits = ctx.db
      .prepare("SELECT target_id, outcome, meta_json FROM audit_log WHERE action = 'worktree_cleanup'")
      .all() as Array<{ target_id: string; outcome: string; meta_json: string }>;
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ target_id: done.id, outcome: 'ok' });
    expect(JSON.parse(audits[0]!.meta_json)).toMatchObject({ path: done.path, branchDeleted: true });

    // Second run: the path is gone and is reported, nothing else happens.
    const again = cleanAgentWorktrees(ctx, 'operator', generateRequestId());
    expect(again.removed).toHaveLength(0);
    expect(again.kept[0]).toMatchObject({ agentId: done.id, exists: false, keepReason: 'missing' });
  });

  it('keeps a dirty worktree with its files', () => {
    const dirty = addWorktreeAgent('dead');
    fs.writeFileSync(path.join(dirty.path, 'wip.txt'), 'do not lose me\n');
    const res = cleanAgentWorktrees(ctx, 'operator', generateRequestId());
    expect(res.removed).toHaveLength(0);
    expect(res.kept[0]).toMatchObject({ agentId: dirty.id, clean: false, keepReason: 'dirty' });
    expect(fs.readFileSync(path.join(dirty.path, 'wip.txt'), 'utf8')).toBe('do not lose me\n');
    expect(branchExists(repo, dirty.branch)).toBe(true);
  });

  it("never touches a live agent's worktree, even when an older ended row shares the path", () => {
    const live = addWorktreeAgent('idle');
    // A resumed agent reuses its predecessor's worktree path.
    const ended = addAgent('stopped', live.path, live.branch);
    const listed = listAgentWorktrees(ctx);
    expect(listed.worktrees).toHaveLength(1);
    expect(listed.worktrees[0]).toMatchObject({ agentId: live.id, status: 'idle', keepReason: 'agent_running' });
    expect(countFinishedWorktrees(ctx)).toBe(0);
    const res = cleanAgentWorktrees(ctx, 'operator', generateRequestId());
    expect(res.removed).toHaveLength(0);
    expect(res.kept.map((k) => k.agentId)).toEqual([live.id]);
    expect(res.kept.map((k) => k.agentId)).not.toContain(ended);
    expect(fs.existsSync(live.path)).toBe(true);
  });

  it('keeps a branch whose commits are on no other branch', () => {
    const work = addWorktreeAgent('stopped');
    commitIn(work.path, 'feature.txt');
    const listed = listAgentWorktrees(ctx);
    expect(item(listed, work.id)).toMatchObject({ clean: true, uniqueCommits: 1, keepReason: 'unique_commits' });
    const res = cleanAgentWorktrees(ctx, 'operator', generateRequestId());
    expect(res.removed).toHaveLength(0);
    expect(fs.existsSync(path.join(work.path, 'feature.txt'))).toBe(true);
    expect(branchExists(repo, work.branch)).toBe(true);
  });

  it('removes the worktree but keeps the branch when its commits are on another, unmerged branch', () => {
    const work = addWorktreeAgent('stopped');
    const sha = commitIn(work.path, 'shared.txt');
    git(repo, 'branch', 'feature/copy', sha);
    const res = cleanAgentWorktrees(ctx, 'operator', generateRequestId());
    expect(res.removed[0]).toMatchObject({ agentId: work.id, branchDeleted: false, branchKept: 'not_merged' });
    expect(fs.existsSync(work.path)).toBe(false);
    expect(branchExists(repo, work.branch)).toBe(true);
  });

  it('keeps a worktree whose only work is in git-ignored files, but not for node_modules', () => {
    fs.writeFileSync(path.join(repo, '.gitignore'), 'out/\nnode_modules/\n');
    git(repo, 'add', '.gitignore');
    git(repo, 'commit', '-q', '-m', 'ignore');
    const deps = addWorktreeAgent('stopped');
    fs.mkdirSync(path.join(deps.path, 'node_modules', 'pkg'), { recursive: true });
    fs.writeFileSync(path.join(deps.path, 'node_modules', 'pkg', 'index.js'), 'x\n');
    const work = addWorktreeAgent('stopped');
    fs.mkdirSync(path.join(work.path, 'out'));
    fs.writeFileSync(path.join(work.path, 'out', 'analysis.md'), 'results\n');

    const listed = listAgentWorktrees(ctx);
    expect(item(listed, work.id)).toMatchObject({ clean: true, uniqueCommits: 0, keepReason: 'ignored_files' });
    expect(item(listed, deps.id)).not.toHaveProperty('keepReason');
    const res = cleanAgentWorktrees(ctx, 'operator', generateRequestId());
    expect(res.removed.map((r) => r.agentId)).toEqual([deps.id]);
    expect(fs.readFileSync(path.join(work.path, 'out', 'analysis.md'), 'utf8')).toBe('results\n');
  });

  it('treats an unchanged worktreeSetup copy as disposable and a changed one as work', () => {
    fs.writeFileSync(path.join(repo, '.gitignore'), '*.local\n');
    git(repo, 'add', '.gitignore');
    git(repo, 'commit', '-q', '-m', 'ignore');
    fs.writeFileSync(path.join(repo, '.env.local'), 'A=1\n');
    (ctx.config as OrknexConfig).worktreeSetup = { [repo]: { copy: ['.env.local'] } };
    const same = addWorktreeAgent('stopped');
    fs.copyFileSync(path.join(repo, '.env.local'), path.join(same.path, '.env.local'));
    const edited = addWorktreeAgent('stopped');
    fs.writeFileSync(path.join(edited.path, '.env.local'), 'A=2\n');
    const other = addWorktreeAgent('stopped');
    fs.writeFileSync(path.join(other.path, 'notes.local'), 'mine\n');

    const listed = listAgentWorktrees(ctx);
    expect(item(listed, same.id)).not.toHaveProperty('keepReason');
    expect(item(listed, edited.id)).toMatchObject({ keepReason: 'ignored_files' });
    expect(item(listed, other.id)).toMatchObject({ keepReason: 'ignored_files' });
  });

  it('counts commits reachable only from the worktree HEAD reflog', () => {
    const work = addWorktreeAgent('stopped');
    git(work.path, 'checkout', '-q', '--detach');
    commitIn(work.path, 'detached.txt');
    git(work.path, 'checkout', '-q', work.branch);
    const listed = listAgentWorktrees(ctx);
    expect(item(listed, work.id)).toMatchObject({ clean: true, uniqueCommits: 1, keepReason: 'unique_commits' });
    expect(cleanAgentWorktrees(ctx, 'operator', generateRequestId()).removed).toHaveLength(0);
    expect(fs.existsSync(work.path)).toBe(true);
  });

  it('does not trust a remote-tracking ref as another branch', () => {
    const work = addWorktreeAgent('stopped');
    const sha = commitIn(work.path, 'pushed.txt');
    // A cached ref whose remote branch may already be gone.
    git(repo, 'update-ref', 'refs/remotes/origin/pushed', sha);
    expect(item(listAgentWorktrees(ctx), work.id)).toMatchObject({ uniqueCommits: 1, keepReason: 'unique_commits' });
    expect(cleanAgentWorktrees(ctx, 'operator', generateRequestId()).removed).toHaveLength(0);
  });

  it('keeps a worktree a live agent only works inside (cwd, no worktree column)', () => {
    const done = addWorktreeAgent('stopped');
    fs.mkdirSync(path.join(done.path, 'sub'));
    const now = new Date().toISOString();
    ctx.db
      .prepare(
        `INSERT INTO agents (id, name, depth, cli, cwd, tmux_session, token_hash, status, max_runtime_sec,
           last_state_at, created_at)
         VALUES ('agt_cwd', 'cwd-user', 0, 'claude', ?, 'orknex-agt_cwd', 'x', 'busy', 3600, ?, ?)`,
      )
      .run(path.join(done.path, 'sub'), now, now);
    expect(item(listAgentWorktrees(ctx), done.id)).toMatchObject({ keepReason: 'agent_running' });
    expect(cleanAgentWorktrees(ctx, 'operator', generateRequestId()).removed).toHaveLength(0);
    expect(fs.existsSync(done.path)).toBe(true);
    // A sibling path that merely shares the prefix does not count.
    ctx.db.prepare("UPDATE agents SET cwd = ? WHERE id = 'agt_cwd'").run(`${done.path}-other`);
    expect(item(listAgentWorktrees(ctx), done.id)).not.toHaveProperty('keepReason');
  });

  it('a removal and a start into the same worktree are serialized across processes', () => {
    const done = addWorktreeAgent('stopped');
    const now = new Date().toISOString();
    // Another process is starting (or resuming) an agent inside this tree: the cleanup keeps it.
    ctx.db
      .prepare(
        'INSERT INTO agent_start_reservations (agent_id, parent_key, idempotency_key, name, pid, created_at, cwd) VALUES (?, ?, NULL, NULL, ?, ?, ?)',
      )
      .run('agt_starting', '', process.ppid, now, done.path);
    const kept = cleanAgentWorktrees(ctx, 'operator', generateRequestId());
    expect(kept.removed).toHaveLength(0);
    expect(kept.kept.find((w) => w.agentId === done.id)).toMatchObject({ keepReason: 'agent_running' });
    expect(fs.existsSync(done.path)).toBe(true);
    ctx.db.prepare('DELETE FROM agent_start_reservations').run();

    // Another process is removing this tree right now: a start with its cwd inside is refused.
    ctx.config.allowedDirs.push(tempRoot);
    ctx.db
      .prepare('INSERT INTO worktree_removals (path, pid, created_at) VALUES (?, ?, ?)')
      .run(done.path, process.ppid, now);
    let code: string | undefined;
    try {
      startAgent(ctx, { kind: 'operator', id: 'operator', label: 'operator', depth: -1 }, { cwd: done.path }, generateRequestId());
    } catch (err) {
      code = err instanceof OrknexError ? err.code : undefined;
    }
    expect(code).toBe('POLICY_DENIED');
    expect(
      (ctx.db.prepare('SELECT COUNT(*) AS n FROM agents WHERE cwd = ?').get(done.path) as { n: number }).n,
    ).toBe(1); // only the ended owner's row

    // A marker whose process is gone does not block anything; a finished removal leaves no marker.
    ctx.db.prepare('UPDATE worktree_removals SET pid = 2147483646').run();
    const res = cleanAgentWorktrees(ctx, 'operator', generateRequestId());
    expect(res.removed.map((r) => r.agentId)).toEqual([done.id]);
    expect((ctx.db.prepare('SELECT COUNT(*) AS n FROM worktree_removals').get() as { n: number }).n).toBe(0);
  });

  it("a dead owner's worktree stays while another live agent works inside it", () => {
    const owner = addWorktreeAgent('idle');
    const now = new Date().toISOString();
    ctx.db
      .prepare(
        `INSERT INTO agents (id, name, depth, cli, cwd, tmux_session, token_hash, status, max_runtime_sec,
           last_state_at, created_at)
         VALUES ('agt_guest', 'guest', 0, 'claude', ?, 'orknex-agt_guest', 'x', 'busy', 3600, ?, ?)`,
      )
      .run(owner.path, now, now);
    const row = {
      id: owner.id, name: 'w', status: 'idle' as const, mcp_config_path: null, worktree_path: owner.path, worktree_branch: owner.branch,
    };
    expect(markAgentDead(ctx, row, generateRequestId(), now)).toBe(true);
    expect(fs.existsSync(owner.path)).toBe(true);
    const audit = ctx.db
      .prepare("SELECT meta_json FROM audit_log WHERE action = 'agent_dead' AND target_id = ?")
      .get(owner.id) as { meta_json: string };
    expect(JSON.parse(audit.meta_json)).toMatchObject({ worktreeCleanup: { removed: false, reason: 'in_use' } });
    // Once the guest is gone too, bulk cleanup may remove it.
    ctx.db.prepare("UPDATE agents SET status = 'stopped' WHERE id = 'agt_guest'").run();
    expect(cleanAgentWorktrees(ctx, 'operator', generateRequestId()).removed.map((r) => r.agentId)).toEqual([owner.id]);
  });

  describe('stop/dead cleanup uses the same safety check', () => {
    const dead = (wt: { id: string; path: string; branch: string }) => {
      const row = {
        id: wt.id, name: 'w', status: 'idle' as const, mcp_config_path: null, worktree_path: wt.path, worktree_branch: wt.branch,
      };
      expect(markAgentDead(ctx, row, generateRequestId(), new Date().toISOString())).toBe(true);
      const audit = ctx.db
        .prepare("SELECT meta_json FROM audit_log WHERE action = 'agent_dead' AND target_id = ?")
        .get(wt.id) as { meta_json: string };
      return (JSON.parse(audit.meta_json) as { worktreeCleanup?: { removed: boolean; reason?: string } }).worktreeCleanup;
    };

    it('keeps a worktree holding an ignored .env (git worktree remove would delete it silently)', () => {
      fs.writeFileSync(path.join(repo, '.gitignore'), '.env\n');
      git(repo, 'add', '.gitignore');
      git(repo, 'commit', '-q', '-m', 'ignore env');
      const wt = addWorktreeAgent('idle');
      fs.writeFileSync(path.join(wt.path, '.env'), 'TOKEN=only-here\n');
      expect(dead(wt)).toEqual({ removed: false, reason: 'ignored_files' });
      expect(fs.readFileSync(path.join(wt.path, '.env'), 'utf8')).toBe('TOKEN=only-here\n');
    });

    it('keeps a worktree whose only copy of a commit is the HEAD reflog', () => {
      const wt = addWorktreeAgent('idle');
      const lost = commitIn(wt.path, 'work.txt');
      git(wt.path, 'reset', '-q', '--hard', 'HEAD~1');
      expect(dead(wt)).toEqual({ removed: false, reason: 'unique_commits' });
      expect(fs.existsSync(wt.path)).toBe(true);
      expect(git(wt.path, 'cat-file', '-t', lost)).toBe('commit');
    });

    it('still removes a clean worktree with nothing of its own (node_modules does not count)', () => {
      fs.writeFileSync(path.join(repo, '.gitignore'), 'node_modules/\n');
      git(repo, 'add', '.gitignore');
      git(repo, 'commit', '-q', '-m', 'ignore deps');
      const wt = addWorktreeAgent('idle');
      fs.mkdirSync(path.join(wt.path, 'node_modules', 'x'), { recursive: true });
      fs.writeFileSync(path.join(wt.path, 'node_modules', 'x', 'index.js'), '\n');
      expect(dead(wt)).toEqual({ removed: true });
      expect(fs.existsSync(wt.path)).toBe(false);
    });
  });

  it('with onlyPaths removes just the confirmed worktrees, still re-checked', () => {
    const confirmed = addWorktreeAgent('stopped');
    const later = addWorktreeAgent('stopped'); // became removable after the dialog was drawn
    const dirtyConfirmed = addWorktreeAgent('stopped');
    fs.writeFileSync(path.join(dirtyConfirmed.path, 'wip.txt'), 'x\n');
    const res = cleanAgentWorktrees(ctx, 'operator', generateRequestId(), {
      onlyPaths: [confirmed.path, dirtyConfirmed.path, path.join(tempRoot, 'not-a-worktree')],
    });
    expect(res.removed.map((r) => r.agentId)).toEqual([confirmed.id]);
    expect(res.kept).toEqual([expect.objectContaining({ agentId: dirtyConfirmed.id, keepReason: 'dirty' })]);
    expect(fs.existsSync(later.path)).toBe(true);
    expect(branchExists(repo, later.branch)).toBe(true);
    // An empty confirmation removes nothing at all.
    expect(cleanAgentWorktrees(ctx, 'operator', generateRequestId(), { onlyPaths: [] }).removed).toHaveLength(0);
    expect(fs.existsSync(later.path)).toBe(true);
  });

  it('reports a missing path and refuses a worktree outside the allowed dirs', () => {
    const gone = addAgent('dead', path.join(repo, '.orknex-worktrees', 'agt_gone'), 'orknex/agt_gone');
    const outsideRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'orknex-wtc-out-')));
    try {
      const outsideRepo = initRepo(path.join(outsideRoot, 'repo'));
      const outsidePath = path.join(outsideRepo, '.orknex-worktrees', 'agt_out');
      git(outsideRepo, 'worktree', 'add', '-q', '-b', 'orknex/agt_out', outsidePath);
      const outside = addAgent('stopped', outsidePath, 'orknex/agt_out');

      const res = cleanAgentWorktrees(ctx, 'operator', generateRequestId());
      expect(res.removed).toHaveLength(0);
      expect(res.kept.find((k) => k.agentId === gone)).toMatchObject({ exists: false, keepReason: 'missing' });
      expect(res.kept.find((k) => k.agentId === outside)).toMatchObject({
        exists: true,
        allowed: false,
        clean: null,
        uniqueCommits: null,
        keepReason: 'outside_allowed_dirs',
      });
      expect(fs.existsSync(outsidePath)).toBe(true);
      expect(ctx.db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'worktree_cleanup'").get()).toEqual({ n: 0 });
    } finally {
      fs.rmSync(outsideRoot, { recursive: true, force: true });
    }
  });

  it('offers the menu entry only when finished worktrees exist', () => {
    expect(mainItems({ open: 0, waiting: 0, resumable: 0 }, 'en').map((i) => i.id)).not.toContain('worktrees');
    const items = mainItems({ open: 0, waiting: 0, resumable: 0, worktrees: 2 }, 'tr');
    expect(items.find((i) => i.id === 'worktrees')?.label).toBe('Bitmiş kopyalara bak ve temizle (2)');
  });

  describe('CLI', () => {
    const env = (extra: Record<string, string> = {}): NodeJS.ProcessEnv => ({
      PATH: minimalPathWithTmux(),
      HOME: os.homedir(),
      ORKNEX_HOME: home,
      ...extra,
    });

    it('lists with --json, also from inside an agent shell (read-only)', () => {
      const done = addWorktreeAgent('stopped');
      const res = spawnSync(process.execPath, [CLI_PATH, 'worktrees', '--json'], {
        env: env({ ORKNEX_AGENT_ID: 'agt_x' }),
        encoding: 'utf8',
      });
      expect(res.status).toBe(0);
      const envelope = JSON.parse(res.stdout) as {
        ok: boolean;
        data: { removable: number; worktrees: Array<Record<string, unknown>> };
      };
      expect(envelope.ok).toBe(true);
      expect(envelope.data.removable).toBe(1);
      expect(Object.keys(envelope.data.worktrees[0]!).sort()).toEqual(
        ['agentId', 'allowed', 'branch', 'clean', 'exists', 'name', 'path', 'status', 'uniqueCommits'].sort(),
      );
      expect(envelope.data.worktrees[0]).toMatchObject({ agentId: done.id, path: done.path, branch: done.branch });
      expect(fs.existsSync(done.path)).toBe(true);
    });

    it('refuses clean inside an agent shell or an orknex tmux session', () => {
      const done = addWorktreeAgent('stopped');
      for (const extra of [{ ORKNEX_AGENT_ID: 'agt_x' }, { TMUX: `/private/tmp/tmux-501/${ctx.config.tmuxSocket},1,0` }]) {
        const res = spawnSync(process.execPath, [CLI_PATH, 'worktrees', 'clean', '--json'], { env: env(extra), encoding: 'utf8' });
        expect(res.status).toBe(1);
        expect(res.stderr + res.stdout).toContain('POLICY_DENIED');
      }
      expect(fs.existsSync(done.path)).toBe(true);
    });

    it('cleans from the operator terminal with a --json result', () => {
      const done = addWorktreeAgent('stopped');
      const dirty = addWorktreeAgent('stopped');
      fs.writeFileSync(path.join(dirty.path, 'wip.txt'), 'x\n');
      const argv = [process.execPath, CLI_PATH, 'worktrees', 'clean', '--json'];
      const quoted = argv.map((a) => `'${a.replace(/'/g, `'\\''`)}'`).join(' ');
      const [cmd, cmdArgs] =
        process.platform === 'darwin' ? ['script', ['-q', '/dev/null', ...argv]] : ['script', ['-qec', quoted, '/dev/null']];
      const res = spawnSync(cmd, cmdArgs as string[], { env: env(), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
      expect(res.status).toBe(0);
      // `script` may put terminal control bytes before the output: take the JSON line from its first `{`.
      const raw = res.stdout.split(/\r?\n/).find((l) => l.includes('{"ok"')) ?? '';
      const line = raw.slice(raw.indexOf('{'));
      const envelope = JSON.parse(line) as {
        ok: boolean;
        data: { removed: Array<Record<string, unknown>>; kept: Array<Record<string, unknown>> };
      };
      expect(envelope.ok).toBe(true);
      expect(envelope.data.removed.map((r) => r.agentId)).toEqual([done.id]);
      expect(envelope.data.removed[0]).toMatchObject({ branchDeleted: true });
      expect(envelope.data.kept).toEqual([expect.objectContaining({ agentId: dirty.id, keepReason: 'dirty' })]);
      expect(fs.existsSync(done.path)).toBe(false);
      expect(fs.existsSync(dirty.path)).toBe(true);
    });

    it('clean --path limits removal to the given paths; --path without clean is refused', () => {
      const a = addWorktreeAgent('stopped');
      const b = addWorktreeAgent('stopped');
      const argv = [process.execPath, CLI_PATH, 'worktrees', 'clean', '--path', a.path, '--json'];
      const quoted = argv.map((x) => `'${x.replace(/'/g, `'\\''`)}'`).join(' ');
      const [cmd, cmdArgs] =
        process.platform === 'darwin' ? ['script', ['-q', '/dev/null', ...argv]] : ['script', ['-qec', quoted, '/dev/null']];
      const res = spawnSync(cmd, cmdArgs as string[], { env: env(), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
      expect(res.status).toBe(0);
      expect(fs.existsSync(a.path)).toBe(false);
      expect(fs.existsSync(b.path)).toBe(true);
      const list = spawnSync(process.execPath, [CLI_PATH, 'worktrees', '--path', b.path], { env: env(), encoding: 'utf8' });
      expect(list.status).toBe(1);
      expect(fs.existsSync(b.path)).toBe(true);
    });
  });
});
