import Database from 'better-sqlite3';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { assertAllowedDir, ensureAllowedWorkspaceDir, loadConfig } from '../src/core/config.js';
import { openDatabase } from '../src/core/db.js';
import { OrknexError } from '../src/core/errors.js';
import { buildLaunchCommand, loadCliRule } from '../src/core/rules.js';
import { classifyScreen } from '../src/core/state.js';
import type { OrknexConfig } from '../src/core/types.js';
import { RealWorktreeManager } from '../src/core/worktree.js';

function makeConfig(allowedDirs: string[]): OrknexConfig {
  return {
    version: 1,
    tmuxSocket: 'orknex-test-worktree',
    allowedDirs,
    limits: {
      maxAgents: 4,
      maxDepth: 2,
      maxRuntimeSec: 3600,
      onRuntimeExceeded: 'notify',
      maxMessageBytes: 16384,
      maxScreenLines: 200,
      wakeDebounceSec: 2,
    },
    permissions: {
      autoAllowMcpTools: ['mcp__orknex__inbox_read'],
    },
    notifications: {
      macos: false,
      debounceSec: 60,
    },
    defaultCli: 'claude',
  };
}

function initTempGitRepo(baseDir: string, withCommit = true): string {
  const repoDir = path.join(baseDir, 'repo');
  fs.mkdirSync(repoDir, { recursive: true });
  execFileSync('git', ['init'], { cwd: repoDir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.email', 'test@orknex.local'], {
    cwd: repoDir,
    stdio: 'ignore',
  });
  execFileSync('git', ['config', 'user.name', 'Orknex Test'], {
    cwd: repoDir,
    stdio: 'ignore',
  });

  if (withCommit) {
    fs.writeFileSync(path.join(repoDir, 'README.md'), '# test repo\n', 'utf8');
    execFileSync('git', ['add', 'README.md'], { cwd: repoDir, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'initial commit'], {
      cwd: repoDir,
      stdio: 'ignore',
    });
  }

  return fs.realpathSync(repoDir);
}

describe('RealWorktreeManager', () => {
  const tempDirs: string[] = [];
  const manager = new RealWorktreeManager();

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('creates an isolated worktree with default and custom branch names and passes assertAllowedDir', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orknex-wt-'));
    tempDirs.push(tmpDir);
    const repoDir = initTempGitRepo(tmpDir);
    const config = makeConfig([repoDir]);

    const resDefault = manager.createAgentWorktree({
      repoDir,
      agentId: 'ag_default1',
      config,
    });

    expect(resDefault.repoRoot).toBe(repoDir);
    expect(resDefault.branchName).toBe('orknex/ag_default1');
    expect(resDefault.worktreePath).toBe(path.join(repoDir, '.orknex-worktrees', 'ag_default1'));
    expect(fs.existsSync(path.join(resDefault.worktreePath, 'README.md'))).toBe(true);
    expect(assertAllowedDir(resDefault.worktreePath, config)).toBe(resDefault.worktreePath);

    const activeBranch = execFileSync('git', ['-C', resDefault.worktreePath, 'branch', '--show-current'], {
      encoding: 'utf8',
    }).trim();
    expect(activeBranch).toBe('orknex/ag_default1');

    const resCustom = manager.createAgentWorktree({
      repoDir,
      agentId: 'ag_custom2',
      branchName: 'feature/agent-task_2',
      config,
    });

    expect(resCustom.branchName).toBe('feature/agent-task_2');
    expect(resCustom.worktreePath).toBe(path.join(repoDir, '.orknex-worktrees', 'ag_custom2'));
    expect(assertAllowedDir(resCustom.worktreePath, config)).toBe(resCustom.worktreePath);

    const customBranch = execFileSync('git', ['-C', resCustom.worktreePath, 'branch', '--show-current'], {
      encoding: 'utf8',
    }).trim();
    expect(customBranch).toBe('feature/agent-task_2');
  });

  it('preserves dirty worktrees and cleanly removes clean worktrees', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orknex-wt-clean-'));
    tempDirs.push(tmpDir);
    const repoDir = initTempGitRepo(tmpDir);
    const config = makeConfig([repoDir]);

    const res = manager.createAgentWorktree({
      repoDir,
      agentId: 'ag_dirty1',
      config,
    });

    const dirtyFile = path.join(res.worktreePath, 'uncommitted.txt');
    fs.writeFileSync(dirtyFile, 'do not lose me\n', 'utf8');

    const dirtyResult = manager.cleanupAgentWorktree(res.worktreePath);
    expect(dirtyResult).toEqual({ removed: false, reason: 'dirty_worktree' });
    expect(fs.existsSync(dirtyFile)).toBe(true);
    expect(fs.existsSync(res.worktreePath)).toBe(true);

    fs.rmSync(dirtyFile);

    const cleanResult = manager.cleanupAgentWorktree(res.worktreePath);
    expect(cleanResult).toEqual({ removed: true });
    expect(fs.existsSync(res.worktreePath)).toBe(false);

    const missingResult = manager.cleanupAgentWorktree(res.worktreePath);
    expect(missingResult).toEqual({ removed: false, reason: 'not_found' });
  });

  it('rejects invalid branch names and non-git or empty repositories with VALIDATION_ERROR', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orknex-wt-invalid-'));
    tempDirs.push(tmpDir);
    const repoDir = initTempGitRepo(tmpDir);
    const nonGitDir = path.join(tmpDir, 'plain-dir');
    fs.mkdirSync(nonGitDir, { recursive: true });
    const emptyRepoParent = path.join(tmpDir, 'empty-parent');
    const emptyRepoDir = initTempGitRepo(emptyRepoParent, false);

    const config = makeConfig([repoDir, nonGitDir, emptyRepoDir]);

    for (const badBranch of ['--force', '../escape', 'foo.lock', 'a//b', '/leading', 'trailing/']) {
      let caught: unknown;
      try {
        manager.createAgentWorktree({
          repoDir,
          agentId: 'ag_badbranch',
          branchName: badBranch,
          config,
        });
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(OrknexError);
      expect((caught as OrknexError).code).toBe('VALIDATION_ERROR');
    }

    let nonGitErr: unknown;
    try {
      manager.createAgentWorktree({
        repoDir: nonGitDir,
        agentId: 'ag_nongit',
        config,
      });
    } catch (err) {
      nonGitErr = err;
    }
    expect(nonGitErr).toBeInstanceOf(OrknexError);
    expect((nonGitErr as OrknexError).code).toBe('VALIDATION_ERROR');

    let emptyRepoErr: unknown;
    try {
      manager.createAgentWorktree({
        repoDir: emptyRepoDir,
        agentId: 'ag_empty',
        config,
      });
    } catch (err) {
      emptyRepoErr = err;
    }
    expect(emptyRepoErr).toBeInstanceOf(OrknexError);
    expect((emptyRepoErr as OrknexError).code).toBe('VALIDATION_ERROR');
  });

  it('rejects pre-existing .orknex-worktrees symlink escape and supports start rollback vs cleanup', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orknex-wt-sec-'));
    tempDirs.push(tmpDir);
    const repoDir = initTempGitRepo(tmpDir);
    const outsideDir = path.join(tmpDir, 'outside');
    fs.mkdirSync(outsideDir, { recursive: true });
    const config = makeConfig([repoDir]);

    fs.symlinkSync(outsideDir, path.join(repoDir, '.orknex-worktrees'));

    let symlinkErr: unknown;
    try {
      manager.createAgentWorktree({
        repoDir,
        agentId: 'ag_symlink_escape',
        config,
      });
    } catch (err) {
      symlinkErr = err;
    }
    expect(symlinkErr).toBeInstanceOf(OrknexError);
    expect((symlinkErr as OrknexError).code).toBe('DIR_NOT_ALLOWED');
    expect(fs.readdirSync(outsideDir)).toEqual([]);

    fs.rmSync(path.join(repoDir, '.orknex-worktrees'));

    const created = manager.createAgentWorktree({
      repoDir,
      agentId: 'ag_rollback1',
      branchName: 'feature/rollback-test',
      config,
    });
    manager.rollbackAgentWorktree({
      repoRoot: created.repoRoot,
      worktreePath: created.worktreePath,
      branchName: created.branchName,
    });
    expect(fs.existsSync(created.worktreePath)).toBe(false);
    const branchList = execFileSync('git', ['-C', repoDir, 'branch', '--list', 'feature/rollback-test'], {
      encoding: 'utf8',
    }).trim();
    expect(branchList).toBe('');
  });

  it('preserves files and the branch when post-creation path validation fails', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orknex-wt-rollback-'));
    tempDirs.push(tmpDir);
    const repoDir = initTempGitRepo(tmpDir);
    const tree = path.join(repoDir, '.orknex-worktrees', 'ag_rollback2');
    const file = path.join(tree, 'uncommitted.txt');
    const realpath = fs.realpathSync;
    const spy = vi.spyOn(fs, 'realpathSync').mockImplementation((requestedPath, options) => {
      if (requestedPath === tree) {
        fs.writeFileSync(file, 'preserve this work');
        throw new Error('post-creation validation failed');
      }
      return realpath(requestedPath, options);
    });
    try {
      expect(() => manager.createAgentWorktree({
        repoDir, agentId: 'ag_rollback2', config: makeConfig([repoDir]),
      })).toThrow(expect.objectContaining({ code: 'DIR_NOT_ALLOWED' }));
    } finally {
      spy.mockRestore();
    }
    expect(fs.readFileSync(file, 'utf8')).toBe('preserve this work');
    expect(execFileSync('git', ['-C', tree, 'branch', '--show-current'], { encoding: 'utf8' }).trim())
      .toBe('orknex/ag_rollback2');
  });

  it('upgrades a v1 database to v2 idempotently', () => {
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'orknex-db-v1-'));
    tempDirs.push(tmpHome);
    const dbPath = path.join(tmpHome, 'orknex.db');
    const raw = new Database(dbPath);
    raw.exec(`
      CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL);
      CREATE TABLE agents (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL UNIQUE,
        parent_id TEXT REFERENCES agents(id),
        depth INTEGER NOT NULL,
        cli TEXT NOT NULL,
        cwd TEXT NOT NULL,
        tmux_session TEXT NOT NULL UNIQUE,
        token_hash TEXT NOT NULL,
        status TEXT NOT NULL,
        idempotency_key TEXT,
        mcp_config_path TEXT,
        max_runtime_sec INTEGER NOT NULL,
        last_state_at TEXT NOT NULL,
        last_woken_at TEXT,
        last_notified_at TEXT,
        created_at TEXT NOT NULL,
        stopped_at TEXT
      );
      INSERT INTO schema_migrations (version, applied_at) VALUES (1, '2026-01-01T00:00:00Z');
    `);
    raw.close();

    const upgraded = openDatabase(tmpHome);
    try {
      const cols = upgraded.prepare('PRAGMA table_info(agents)').all() as Array<{ name: string }>;
      const colNames = cols.map((c) => c.name);
      expect(colNames).toContain('worktree_path');
      expect(colNames).toContain('worktree_branch');
      const v2 = upgraded
        .prepare('SELECT version FROM schema_migrations WHERE version = 2')
        .get() as { version: number } | undefined;
      expect(v2?.version).toBe(2);
    } finally {
      upgraded.close();
    }
  });
});

describe('rules/gemini.json & agy state classification', () => {
  it('loads gemini rule and builds launch command without --allowedTools', () => {
    const rule = loadCliRule('gemini');
    expect(rule.cli).toBe('gemini');
    expect(rule.binary).toBe('agy');
    expect(rule.supportsAllowedTools).toBe(false);

    const cmd = buildLaunchCommand(
      rule,
      {
        name: 'gem-worker',
        agentId: 'ag_gem1',
        parentLabel: 'operator',
        mcpConfigPath: '/tmp/ag_gem1.mcp.json',
      },
      ['mcp__orknex__inbox_read', 'mcp__orknex__inbox_ack'],
    );

    expect(cmd.command).toBe('agy');
    // Session-only override so the user's global always-proceed / accept-edits cannot disable approvals.
    expect(cmd.args).toEqual([
      '--settings',
      '{"agentMode":"","toolPermission":"strict","allowNonWorkspaceAccess":false}',
    ]);
    expect(cmd.args).not.toContain('--allowedTools');
  });

  it('rejects extra --settings keys such as a permissions allow list', () => {
    const baseRule = loadCliRule('gemini');
    const settings = JSON.stringify({
      agentMode: '',
      toolPermission: 'strict',
      allowNonWorkspaceAccess: false,
      permissions: { allow: ['command(*)', 'mcp(*)'] },
    });
    expect(() =>
      buildLaunchCommand(
        { ...baseRule, args: ['--settings', settings] },
        { name: 'gem-x', agentId: 'ag_gemx', parentLabel: 'operator', mcpConfigPath: '/tmp/ag_gemx.mcp.json' },
        [],
      ),
    ).toThrow(/POLICY|settings/i);
  });

  it('request-review needs an explicit orknex-only allow list (global command rules would leak)', () => {
    const baseRule = loadCliRule('gemini');
    const build = (settings: Record<string, unknown>) =>
      buildLaunchCommand(
        { ...baseRule, args: ['--settings', JSON.stringify(settings)] },
        { name: 'gem-y', agentId: 'ag_gemy', parentLabel: 'operator', mcpConfigPath: '/tmp/ag_gemy.mcp.json' },
        ['mcp__orknex__inbox_read'],
      );
    const base = { agentMode: '', allowNonWorkspaceAccess: false };
    expect(() => build({ ...base, toolPermission: 'request-review' })).toThrow();
    expect(() =>
      build({ ...base, toolPermission: 'request-review', permissions: { allow: ['command(python3)'] } }),
    ).toThrow();
    expect(() =>
      build({ ...base, toolPermission: 'request-review', permissions: { allow: ['mcp(orknex/agent_start)'] } }),
    ).toThrow();
    expect(() =>
      build({ ...base, toolPermission: 'strict', permissions: { allow: ['mcp(*)'] } }),
    ).toThrow();
    expect(() =>
      build({ ...base, toolPermission: 'request-review', permissions: { allow: ['mcp(orknex/inbox_read)'] } }),
    ).not.toThrow();
    // an entry that is a valid orknex tool but not in the operator's autoAllowMcpTools is refused
    expect(() =>
      build({ ...base, toolPermission: 'request-review', permissions: { allow: ['mcp(orknex/agent_send)'] } }),
    ).toThrow();
    expect(() => build({ ...base, toolPermission: 'strict' })).not.toThrow();
  });

  it('rejects forbidden flags programmatically even when rule forbiddenArgs is empty', () => {
    const baseRule = loadCliRule('gemini');

    for (const unsafeArgs of [
      ['--dangerously-skip-permissions'],
      ['--yolo'],
      ['-y'],
      ['--mode=auto'],
      ['--mode=accept-edits'],
      ['--mode', 'auto'],
      ['--approval-mode=yolo'],
      ['--approval-mode', 'auto_edit'],
    ]) {
      let caught: unknown;
      try {
        buildLaunchCommand(
          { ...baseRule, args: unsafeArgs, forbiddenArgs: [] },
          {
            name: 'gem-worker',
            agentId: 'ag_gem2',
            parentLabel: 'operator',
            mcpConfigPath: '/tmp/ag_gem2.mcp.json',
          },
          [],
        );
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(OrknexError);
      expect((caught as OrknexError).code).toBe('POLICY_DENIED');
    }
  });

  it('classifies gemini agy screen states from bottom chrome lines', () => {
    const rule = loadCliRule('gemini');

    const busyScreen = [
      '  Working on task...',
      '────────────────────────────────────────────────────────────────────────────────',
      '> ',
      '────────────────────────────────────────────────────────────────────────────────',
      '  esc to cancel · ctrl+c to exit',
    ].join('\n');

    expect(
      classifyScreen({
        paneText: busyScreen,
        hasSession: true,
        dbStatus: 'idle',
        rule,
        ageSec: 20,
      }),
    ).toBe('busy');

    const idleScreen = [
      '  Gemini / Agy ready',
      '────────────────────────────────────────────────────────────────────────────────',
      '> ',
      '────────────────────────────────────────────────────────────────────────────────',
      '  ? for shortcuts',
    ].join('\n');

    expect(
      classifyScreen({
        paneText: idleScreen,
        hasSession: true,
        dbStatus: 'busy',
        rule,
        ageSec: 20,
      }),
    ).toBe('idle');

    const approvalScreen = [
      '  Tool execution requires approval',
      '  1. Allow once',
      '  2. Deny',
      '  Enter to confirm',
    ].join('\n');

    expect(
      classifyScreen({
        paneText: approvalScreen,
        hasSession: true,
        dbStatus: 'busy',
        rule,
        ageSec: 20,
      }),
    ).toBe('waiting_approval');

    const unknownScreen = [
      '  Initializing workspace...',
      '  Loading extensions...',
    ].join('\n');

    expect(
      classifyScreen({
        paneText: unknownScreen,
        hasSession: true,
        dbStatus: 'starting',
        rule,
        ageSec: rule.startupGraceSec + 1,
      }),
    ).toBe('waiting_approval');
  });
});

describe('rules/codex.json & ensureAllowedWorkspaceDir', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('loads codex rule with safe defaults and rejects forbidden flags programmatically', () => {
    const rule = loadCliRule('codex');
    expect(rule.cli).toBe('codex');
    expect(rule.binary).toBe('codex');
    expect(rule.supportsAllowedTools).toBe(false);

    const cmd = buildLaunchCommand(
      rule,
      {
        name: 'codex-worker',
        agentId: 'ag_cdx1',
        parentLabel: 'operator',
        mcpConfigPath: '/tmp/ag_cdx1.mcp.json',
      },
      ['mcp__orknex__inbox_read'],
    );
    expect(cmd.command).toBe('codex');
    expect(cmd.args.slice(0, 4)).toEqual(['-a', 'on-request', '-s', 'workspace-write']);
    expect(cmd.args).toContain('mcp_servers.orknex.tools.inbox_read.approval_mode="approve"');
    expect(cmd.args).not.toContain('--allowedTools');

    for (const unsafeArgs of [
      ['--dangerously-bypass-approvals-and-sandbox'],
      ['--dangerously-bypass-hook-trust'],
      ['--approve-for-me'],
      ['-a', 'never'],
      ['--ask-for-approval=never'],
      ['-s', 'danger-full-access'],
      ['--sandbox=danger-full-access'],
    ]) {
      let caught: unknown;
      try {
        buildLaunchCommand(
          { ...rule, args: unsafeArgs, forbiddenArgs: [] },
          {
            name: 'codex-worker',
            agentId: 'ag_cdx2',
            parentLabel: 'operator',
            mcpConfigPath: '/tmp/ag_cdx2.mcp.json',
          },
          [],
        );
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(OrknexError);
      expect((caught as OrknexError).code).toBe('POLICY_DENIED');
    }
  });

  it('auto-allows project directories safely and blocks root, home root, and system paths', () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'orknex-autoallow-'));
    tempDirs.push(tmpRoot);
    const home = path.join(tmpRoot, 'ork-home');
    const projA = path.join(tmpRoot, 'proj-a');
    const projB = path.join(tmpRoot, 'proj-b');
    fs.mkdirSync(projA, { recursive: true });
    fs.mkdirSync(projB, { recursive: true });

    const first = ensureAllowedWorkspaceDir(home, projA);
    expect(first.initialized).toBe(true);
    expect(first.added).toBe(true);
    expect(first.canonicalDir).toBe(fs.realpathSync(projA));

    const second = ensureAllowedWorkspaceDir(home, projB);
    expect(second.initialized).toBe(false);
    expect(second.added).toBe(true);
    expect(fs.statSync(path.join(home, 'config.json')).mode & 0o777).toBe(0o600);

    const third = ensureAllowedWorkspaceDir(home, projB);
    expect(third.added).toBe(false);

    const cfg = loadConfig(home);
    expect(cfg.allowedDirs).toContain(fs.realpathSync(projA));
    expect(cfg.allowedDirs).toContain(fs.realpathSync(projB));

    for (const unsafeDir of ['/', os.homedir(), '/etc', home]) {
      let caught: unknown;
      try {
        ensureAllowedWorkspaceDir(home, unsafeDir);
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(OrknexError);
      expect((caught as OrknexError).code).toBe('DIR_NOT_ALLOWED');
    }
  });

  it('classifies real agy (Antigravity CLI 1.5.16) idle and MCP approval screens', () => {
    const rule = loadCliRule('gemini');
    const classify = (paneText: string) =>
      classifyScreen({ paneText, hasSession: true, dbStatus: 'busy', rule, ageSec: 20 });
    const bar = '─'.repeat(100);
    expect(
      classify(
        ['Antigravity CLI 1.5.16', bar, '>', bar, '? for shortcuts            Orchestrator · Gemini 4 Neon · high'].join('\n'),
      ),
    ).toBe('idle');
    // Captured live: agy asks before reading its own MCP tool descriptor files and before each tool call.
    expect(
      classify(
        ['File access', bar, 'Allow access to this file?', '> 1. Yes, allow access', '  2. No, deny access', '  ↑/↓ Navigate', 'esc to cancel'].join('\n'),
      ),
    ).toBe('waiting_approval');
    expect(
      classify(
        ['MCP', bar, 'orknex/agent_send', 'Allow calling this tool?', '> 1. Yes, allow tool call', '  2. No, deny tool call', 'esc to cancel'].join('\n'),
      ),
    ).toBe('waiting_approval');
  });

  it('classifies codex idle, busy, and interactive enter-select prompt as waiting_approval', () => {
    const rule = loadCliRule('codex');

    const idleScreen = [
      '› Ask Codex to do anything',
      '  GPT-6.2-Sol medium · ~/projects/demo',
      '  ← for agents · ? for shortcuts',
    ].join('\n');

    expect(
      classifyScreen({
        paneText: idleScreen,
        hasSession: true,
        dbStatus: 'busy',
        rule,
        ageSec: 20,
      }),
    ).toBe('idle');

    const menuScreen = [
      'Switch to gpt-6-luna for lower credit usage?',
      '› 1. Switch to gpt-6-luna   Fast and affordable model',
      '  2. Keep current model',
      '  3. Keep current model (never show again)',
      '  enter select · esc back',
    ].join('\n');

    expect(
      classifyScreen({
        paneText: menuScreen,
        hasSession: true,
        dbStatus: 'busy',
        rule,
        ageSec: 20,
      }),
    ).toBe('waiting_approval');

    // Codex asks before an MCP tool call that is not auto-approved (seen live with agent_send).
    const mcpApprovalScreen = [
      '• Calling orknex.agent_send',
      '  Allow the orknex MCP server to run tool "agent_send"?',
      '  to: operator',
      '  › 1. Allow                   Run the tool and continue',
      '    2. Allow for this session  Run the tool and remember this choice for this session',
      '    3. Always allow            Run the tool and remember this choice for future tool calls',
      '    4. Cancel                  Cancel this tool call',
      '  enter to submit | esc to cancel',
    ].join('\n');
    expect(
      classifyScreen({
        paneText: mcpApprovalScreen,
        hasSession: true,
        dbStatus: 'busy',
        rule,
        ageSec: 20,
      }),
    ).toBe('waiting_approval');

    const busyScreen = [
      '  Reading package.json...',
      '  esc to interrupt',
    ].join('\n');

    expect(
      classifyScreen({
        paneText: busyScreen,
        hasSession: true,
        dbStatus: 'idle',
        rule,
        ageSec: 20,
      }),
    ).toBe('busy');

    const busyWithWarningScreen = [
      '• Analiz sürüyor...',
      'Working (32s • esc to interrupt)',
      '⚠ weekly limit: 7% left · resets at 14:32 · /status',
      '› [Image #1]',
      '  GPT-6.2-Sol medium · ~/projects/demo · Hesapla: 1+1 · Main [default]',
      '  tab to queue message',
    ].join('\n');

    expect(
      classifyScreen({
        paneText: busyWithWarningScreen,
        hasSession: true,
        dbStatus: 'idle',
        rule,
        ageSec: 20,
      }),
    ).toBe('busy');
  });
});
