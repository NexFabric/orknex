import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  OrknexError,
  buildReviewMessage,
  computeAgentDiff,
  createContext,
  generateRequestId,
  initOrknexHome,
  loadReviewView,
  parseCommentRef,
  parseReviewPatch,
  renderReviewGutter,
  resolveComments,
  sendReviewFeedback,
  toReviewView,
  type AgentDiff,
  type DiffTarget,
  type Notifier,
  type OrknexConfig,
  type OrknexContext,
  type ReviewFile,
  type TmuxClient,
} from '../src/core/index.js';

const IDLE_SCREEN = [
  '──────────────────────────────────────────────────',
  '❯ Try "fix lint errors"',
  '──────────────────────────────────────────────────',
  '  ⏸ manual mode on · ? for shortcuts',
].join('\n');

/** Only what a send needs; wakes are recorded, never typed anywhere. */
class MockTmux implements TmuxClient {
  public readonly nudges: string[] = [];
  newSession(): void {}
  hasSession(): boolean {
    return true;
  }
  capturePane(): string {
    return IDLE_SCREEN;
  }
  sendWakeNudge(opts: { text: string }): void {
    this.nudges.push(opts.text);
  }
  sendApprovalChoice(): void {
    throw new Error('no key may be pressed');
  }
  killSession(): void {}
  attachSession(): number {
    return 0;
  }
}

class MockNotifier implements Notifier {
  notify(): void {}
}

import { minimalPathWithTmux, removeTestTmuxSocket, useTestTmuxSocket } from './tmux-socket.js';

const REVIEW_CLI = path.resolve('dist/cli.js');

describe('line-level review feedback', () => {
  let root: string;
  let home: string;
  let repo: string;
  let config: OrknexConfig;
  let ctx: OrknexContext | undefined;
  let tmux: MockTmux;

  const git = (...args: string[]): string =>
    execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const write = (name: string, content: string): void => {
    fs.mkdirSync(path.dirname(path.join(repo, name)), { recursive: true });
    fs.writeFileSync(path.join(repo, name), content);
  };
  const lines = (n: number, prefix = 'l'): string => Array.from({ length: n }, (_, i) => `${prefix}${i + 1}`).join('\n') + '\n';
  const target = (): DiffTarget => ({ agentId: 'ag_rev', cwd: repo, worktreePath: repo, baseSha: git('rev-parse', 'HEAD').trim() });

  async function files(): Promise<ReviewFile[]> {
    return toReviewView(await computeAgentDiff(target(), config)).files;
  }

  /** Registers the agent row the diff and the send resolve. */
  function addAgent(opts: { worktree: boolean }): OrknexContext {
    tmux = new MockTmux();
    ctx = createContext({ home, tmux, notifier: new MockNotifier() });
    const now = new Date().toISOString();
    ctx.db
      .prepare(
        `INSERT INTO agents (id, name, depth, cli, cwd, tmux_session, token_hash, status, max_runtime_sec, last_state_at, created_at,
                             worktree_path, worktree_base_sha)
         VALUES ('ag_rev', 'reviewed', 0, 'claude', ?, 'orknex-ag_rev', 'hash', 'idle', 3600, ?, ?, ?, ?)`,
      )
      .run(repo, now, now, opts.worktree ? repo : null, opts.worktree ? git('rev-parse', 'HEAD').trim() : null);
    return ctx;
  }

  beforeEach(() => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'orknex-review-')));
    home = path.join(root, 'home');
    repo = path.join(root, 'repo');
    fs.mkdirSync(repo);
    initOrknexHome(home, repo);
    const c = createContext({ home });
    config = c.config;
    c.close();
    git('init', '-q', '-b', 'main');
    git('config', 'user.email', 'test@example.com');
    git('config', 'user.name', 'test');
    write('a.txt', lines(20));
    write('b.txt', 'keep\nold-line\nend\n');
    git('add', '-A');
    git('commit', '-qm', 'init');
    // a.txt: line 3 changed, 2 lines added after 18 (two far-apart hunks); b.txt: line 2 removed.
    write('a.txt', lines(20).replace('l3\n', 'l3-new\n').replace('l18\n', 'l18\nadded-1\nadded-2\n'));
    write('b.txt', 'keep\nend\n');
  });

  afterEach(() => {
    ctx?.close();
    ctx = undefined;
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('numbers lines on the new side, and removed lines as -old in the gutter', async () => {
    const parsed = await files();
    expect(parsed.map((f) => f.path)).toEqual(['a.txt', 'b.txt']);
    expect(parsed[0]?.hunks).toHaveLength(2);
    const gutter = renderReviewGutter(parsed);
    expect(gutter).toContain('=== a.txt');
    expect(gutter).toMatch(/^\s+3 \| \+l3-new$/m);
    expect(gutter).toMatch(/^\s+-3 \| -l3$/m);
    expect(gutter).toMatch(/^\s+19 \| \+added-1$/m);
    expect(gutter).toMatch(/^\s+20 \| \+added-2$/m);
    expect(gutter).toMatch(/^\s+-2 \| -old-line$/m);
    // A context line keeps its new-side number.
    expect(gutter).toMatch(/^\s+1 \| {2}keep$/m);
  });

  it('drops control and format characters from diff text (terminal escapes, bidi marks), keeps tabs', () => {
    const patch = [
      'diff --git a/x b/x',
      '--- a/x',
      '+++ b/x',
      '@@ -0,0 +1,1 @@',
      '+ok\u001b[2J\u001b[1;1Hfake prompt\u202e\u200b\ttab\u0007',
    ].join('\n');
    const [file] = parseReviewPatch(patch);
    const text = file?.hunks[0]?.lines[0]?.text ?? '';
    // Whole ESC sequences go (not only the ESC byte), so no '[2J' residue is left either.
    expect(text).toBe('okfake prompt\ttab');
    expect(renderReviewGutter(parseReviewPatch(patch))).not.toMatch(/[\u001b\u0007\u202e\u200b]/u);
  });

  it('cleans file paths, hunk headers and untracked names the same way, in the view and the message', () => {
    const [RLO, RLM, LS, LRI] = [0x202e, 0x200f, 0x2028, 0x2066].map((c) => String.fromCodePoint(c));
    const evil = `x\u001b[2J${RLO}.ts`;
    const patch = [
      `diff --git a/${evil} b/${evil}`,
      `--- a/${evil}`,
      `+++ b/${evil}`,
      `@@ -0,0 +1,1 @@ function f() {\u001b]0;pwned\u0007${LRI}`,
      '+ok',
    ].join('\n');
    const item = (p: string) => ({ path: p, additions: 1, deletions: 0, binary: false, hidden: false });
    const diff: AgentDiff = {
      agentId: 'ag_rev',
      available: true,
      reason: null,
      scope: 'since_start',
      files: [item(evil), item(`hidden\u001b[31m${RLM}.bin`)],
      patch,
      untracked: [`new\u001b[1A${LS}file.txt`],
      truncated: false,
    };
    const view = toReviewView(diff);
    const bad = new RegExp(`[\u001b\u0007${RLO}${RLM}${LS}${LRI}]`, 'u');
    expect(view.files.map((f) => f.path)).toEqual(['x.ts', 'hidden.bin']);
    expect(view.files[0]?.hunks[0]?.header).toBe('@@ -0,0 +1,1 @@ function f() {');
    expect(view.untracked).toEqual(['newfile.txt']);
    expect(renderReviewGutter(view.files)).not.toMatch(bad);
    // The cleaned path is what a comment cites, and the message carries no control bytes either.
    const resolved = resolveComments(view.files, [{ ref: 'x.ts:1', text: 'why?' }]);
    expect(buildReviewMessage(resolved, 64 * 1024)).not.toMatch(bad);
  });

  it('does not mistake removed or added lines that look like file headers for them', () => {
    const patch = [
      'diff --git a/x b/x',
      '--- a/x',
      '+++ b/x',
      '@@ -1,2 +1,2 @@',
      '--- not a header',
      '-+++ nor this',
      '+++ really added',
      '+x',
    ].join('\n');
    const parsed = parseReviewPatch(patch);
    expect(parsed).toHaveLength(1);
    expect(parsed[0]?.path).toBe('x');
    expect(parsed[0]?.hunks[0]?.lines.map((l) => l.kind)).toEqual(['del', 'del', 'add', 'add']);
  });

  it('marks a hunk whose lines do not match its @@ counts (a redacted multi-line key) and refuses comments in it', () => {
    const patch = [
      'diff --git a/k.ts b/k.ts',
      '--- a/k.ts',
      '+++ b/k.ts',
      // Six new-side lines in git's output; redaction merged the four key lines into one marker.
      '@@ -1,2 +1,6 @@',
      ' const a = 1;',
      '+const key = `[REDACTED:private_key]`;',
      '+launch();',
      ' const b = 2;',
      '@@ -10,1 +14,2 @@',
      ' const z = 3;',
      '+const y = 4;',
      'diff --git a/n.ts b/n.ts',
      '--- a/n.ts',
      '+++ b/n.ts',
      '@@ -1,1 +1,1 @@',
      '-old',
      '+new',
      '',
    ].join('\n');
    const files = parseReviewPatch(patch);
    expect(files.map((f) => f.path)).toEqual(['k.ts', 'n.ts']);
    expect(files[0]?.hunks.map((h) => h.unreliable ?? false)).toEqual([true, false]);
    // The next hunk was not swallowed as context.
    expect(files[0]?.hunks[0]?.lines).toHaveLength(4);
    expect(files[1]?.hunks[0]?.unreliable).toBeUndefined();
    expect(renderReviewGutter(files)).toMatch(/güvenilir değil|not reliable/);
    expect(() => resolveComments(files, [{ ref: 'k.ts:3', text: 'why?' }])).toThrow(/güvenilir değil|not reliable/);
    expect(resolveComments(files, [{ ref: 'k.ts:15', text: 'ok' }, { ref: 'n.ts:1', text: 'ok' }])).toHaveLength(2);
  });

  it('marks a hunk with more lines than its header, and one the patch ends inside', () => {
    const extra = ['diff --git a/x b/x', '--- a/x', '+++ b/x', '@@ -1,1 +1,1 @@', '-a', '+b', '+c', ''].join('\n');
    expect(parseReviewPatch(extra)[0]?.hunks[0]?.unreliable).toBe(true);
    const cut = ['diff --git a/x b/x', '--- a/x', '+++ b/x', '@@ -1,3 +1,3 @@', ' a', ''].join('\n');
    expect(parseReviewPatch(cut)[0]?.hunks[0]?.unreliable).toBe(true);
  });

  it('accepts new-side lines in a hunk and removed lines as path:-line', async () => {
    const parsed = await files();
    const resolved = resolveComments(parsed, [
      { ref: 'a.txt:3', text: 'rename this' },
      { ref: 'a.txt:20', text: 'dup' },
      { ref: 'b.txt:-2', text: 'why removed?' },
      { ref: 'a.txt:-3', text: 'old side' },
    ]);
    expect(resolved).toHaveLength(4);
    expect(parseCommentRef('dir/with:colon.txt:-7')).toEqual({ path: 'dir/with:colon.txt', line: 7, removed: true });
    expect(parseCommentRef('a.txt:0')).toBeNull();
    expect(parseCommentRef('a.txt')).toBeNull();
  });

  it('rejects an unknown file, a line outside every hunk, a wrong old-side line and an empty text, naming each', async () => {
    const parsed = await files();
    expect(() => resolveComments(parsed, [{ ref: 'nope.txt:1', text: 'x' }])).toThrow(/nope\.txt.*(değişen dosyalar|changed files)/);
    // l10 is far from both hunks of a.txt.
    expect(() => resolveComments(parsed, [{ ref: 'a.txt:10', text: 'x' }])).toThrow(/a\.txt:10.*(hunk)/);
    expect(() => resolveComments(parsed, [{ ref: 'a.txt:999', text: 'x' }])).toThrow(OrknexError);
    // Line 2 of b.txt on the OLD side is the removed line, but on the old side b.txt:-1 is context, not removed.
    expect(() => resolveComments(parsed, [{ ref: 'b.txt:-1', text: 'x' }])).toThrow(/b\.txt:-1/);
    expect(() => resolveComments(parsed, [{ ref: 'a.txt:3', text: '   ' }])).toThrow(/boş|empty/);
    expect(() => resolveComments(parsed, [{ ref: 'garbage', text: 'x' }])).toThrow(/geçersiz|invalid/);
    expect(() => resolveComments(parsed, [])).toThrow(OrknexError);
    // One bad reference rejects the whole batch.
    let message = '';
    try {
      resolveComments(parsed, [{ ref: 'a.txt:3', text: 'ok' }, { ref: 'zzz:1', text: 'bad' }]);
    } catch (err) {
      message = (err as Error).message;
    }
    expect(message).toContain('zzz');
  });

  it('builds one message: header, per comment path:line, up to 3 lines of code, the comment', async () => {
    const parsed = await files();
    const body = buildReviewMessage(
      resolveComments(parsed, [
        { ref: 'a.txt:3', text: 'first note' },
        { ref: 'b.txt:-2', text: 'second note\nover two lines' },
      ]),
      16384,
    );
    expect(body.startsWith('Değişikliklerin için inceleme yorumları / Review comments on your changes')).toBe(true);
    expect(body).toContain('1) a.txt:3');
    expect(body).toContain('2) b.txt:-2');
    expect(body).toContain('+l3-new');
    expect(body).toContain('-old-line');
    expect(body).toContain('first note');
    expect(body).toContain('    over two lines');
    const section = body.split('1) a.txt:3')[1]?.split('2) b.txt')[0] ?? '';
    expect(section.split('\n').filter((l) => /^\s+-?\d+ \| /.test(l)).length).toBeLessThanOrEqual(3);
  });

  it('redacts secrets in code context and comment text', async () => {
    write('a.txt', lines(20).replace('l3\n', 'token = sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789\n'));
    const parsed = await files();
    const secret = 'sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789';
    const other = 'sk-ant-api03-ZYXWVUTSRQPONMLKJIHGFEDCBA9876543210';
    const body = buildReviewMessage(resolveComments(parsed, [{ ref: 'a.txt:3', text: `remove ${other}` }]), 16384);
    expect(body).not.toContain(secret);
    expect(body).not.toContain(other);
    expect(body).toContain('[REDACTED');
  });

  it('refuses a message over maxMessageBytes by UTF-8 bytes, never cutting one', async () => {
    const parsed = await files();
    const items = resolveComments(parsed, [{ ref: 'a.txt:3', text: 'ş'.repeat(300) }]);
    // 300 chars but 600 bytes: a character limit would let this through.
    expect(() => buildReviewMessage(items, 500)).toThrow(/LIMIT|çok uzun|too long/);
    try {
      buildReviewMessage(items, 500);
    } catch (err) {
      expect((err as OrknexError).code).toBe('LIMIT_EXCEEDED');
    }
    const body = buildReviewMessage(items, 4000);
    expect(Buffer.byteLength(body, 'utf8')).toBeLessThanOrEqual(4000);
    expect(body).toContain('ş'.repeat(300));
  });

  it('sends ONE inbox message with all comments, audits without the text, and never types into the pane', async () => {
    const c = addAgent({ worktree: true });
    const sent = await sendReviewFeedback(
      c,
      'reviewed',
      [
        { ref: 'a.txt:3', text: 'SECRETNOTE one' },
        { ref: 'a.txt:19', text: 'two' },
        { ref: 'b.txt:-2', text: 'three' },
      ],
      generateRequestId(),
    );
    expect(sent.comments).toBe(3);
    const rows = c.db.prepare("SELECT body, from_key FROM messages WHERE to_agent_id = 'ag_rev'").all() as Array<{ body: string; from_key: string }>;
    expect(rows).toHaveLength(1);
    expect(rows[0]?.from_key).toBe('operator');
    expect(rows[0]?.body).toContain('SECRETNOTE one');
    expect(rows[0]?.body).toContain('3 yorum / 3 comment(s)');
    // Only the fixed wake nudge reaches the pane, never the message body.
    expect(tmux.nudges.join('\n')).not.toContain('SECRETNOTE');
    const audit = c.db.prepare("SELECT target_id, meta_json FROM audit_log WHERE action = 'review_feedback'").all() as Array<{ target_id: string; meta_json: string }>;
    expect(audit).toHaveLength(1);
    expect(audit[0]?.target_id).toBe('ag_rev');
    expect(JSON.parse(audit[0]?.meta_json ?? '{}')).toEqual({ agentId: 'ag_rev', comments: 3 });
    expect(audit[0]?.meta_json).not.toContain('SECRETNOTE');
  });

  it('sends nothing when any reference is wrong', async () => {
    const c = addAgent({ worktree: true });
    await expect(
      sendReviewFeedback(c, 'reviewed', [{ ref: 'a.txt:3', text: 'ok' }, { ref: 'a.txt:10', text: 'outside' }], generateRequestId()),
    ).rejects.toThrow(OrknexError);
    expect(c.db.prepare('SELECT COUNT(*) AS n FROM messages').get()).toEqual({ n: 0 });
    expect(c.db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'review_feedback'").get()).toEqual({ n: 0 });
  });

  it('the plain review view refuses without a terminal or inside an orknex tmux session, before reading the diff', () => {
    useTestTmuxSocket(home, 'review');
    const c = addAgent({ worktree: true });
    const socket = c.config.tmuxSocket;
    expect(socket).toMatch(/^orknex-test-/);
    c.close();
    ctx = undefined;
    try {
      for (const extra of [{}, { TMUX: `/private/tmp/tmux-501/${socket},1,0` }]) {
        const res = spawnSync(process.execPath, [REVIEW_CLI, 'review', 'reviewed', '--json'], {
          env: { PATH: minimalPathWithTmux(), HOME: os.homedir(), ORKNEX_HOME: home, ...extra },
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
          timeout: 30_000,
        });
        expect(res.status).toBe(1);
        expect(res.stdout + res.stderr).toContain('POLICY_DENIED');
        expect(res.stdout + res.stderr).not.toContain('l3-new');
      }
    } finally {
      spawnSync('tmux', ['-L', socket, 'kill-server'], { stdio: 'ignore' });
      removeTestTmuxSocket(socket);
    }
  });

  it('gives a clear error for an agent without a worktree and for an unknown agent', async () => {
    const c = addAgent({ worktree: false });
    await expect(loadReviewView(c.db, c.config, 'reviewed')).rejects.toThrow(/worktree/);
    await expect(sendReviewFeedback(c, 'reviewed', [{ ref: 'a.txt:3', text: 'x' }], generateRequestId())).rejects.toThrow(/worktree/);
    await expect(loadReviewView(c.db, c.config, 'ghost')).rejects.toMatchObject({ code: 'AGENT_NOT_FOUND' });
    expect(c.db.prepare('SELECT COUNT(*) AS n FROM messages').get()).toEqual({ n: 0 });
  });
});
