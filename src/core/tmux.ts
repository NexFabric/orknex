import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { OrknexError } from './errors.js';
import { pick } from './i18n.js';
import { assertTmuxVersion, type TmuxHintLang } from './tmux-hint.js';

export interface TmuxClient {
  newSession(opts: {
    session: string;
    cwd: string;
    cols: number;
    rows: number;
    command: string;
    args: string[];
    statusLabel?: string;
    /** Extra `KEY=value` pairs for the agent process (after TERM). */
    env?: Record<string, string>;
  }): void;
  hasSession(session: string): boolean;
  capturePane(session: string): string;
  sendWakeNudge(opts: {
    session: string;
    text: string;
    requestId: string;
    submitDelayMs: number;
    /**
     * Re-checked on a fresh capture right before the paste and again right before Enter; when it
     * returns true nothing more is sent and `WAKE_BLOCKED` is thrown (Enter on an approval prompt
     * would accept its default option).
     */
    blockIf?: (paneText: string, stage: 'before_paste' | 'before_enter', styledPaneText?: string) => boolean;
    /**
     * True when the pane ends in a known non-prompt survey that swallows typed input (agy feedback
     * survey). Only then, with an identical second capture and the per-session rate limit, the one
     * fixed key `0` (Skip) is pressed before the paste; `onSurveySkipped` lets the caller audit it.
     */
    isFeedbackSurvey?: (paneText: string) => boolean;
    onSurveySkipped?: () => void;
    /**
     * Cross-process cooldown for the survey Skip: called right before the key, after the identical
     * second capture; false withholds the key. Callers reserve it in SQLite (one skip per session per
     * 30 s across the panel, CLI and MCP processes).
     */
    claimSurveySkip?: () => boolean;
  }): void;
  /**
   * The single key orknex may press in an agent pane on a VERIFIED approval prompt (approve -> `1`,
   * deny -> `Escape`), sent only by core/operator-approval.ts after every guard.
   * Deliberately not a general key API (invariant 2).
   */
  sendApprovalChoice(session: string, choice: ApprovalChoice): void;
  killSession(session: string): void;
  attachSession(session: string): number;
}

export type ApprovalChoice = 'approve' | 'deny';

/**
 * Claude Code prompts select an option on a bare digit (no Enter). Fixed; never caller-supplied.
 * Deny is `Escape` (the prompt's own "Esc to cancel"), NOT a digit: on a Bash prompt `3` means "switch to
 * auto mode", so a screen that changed between the last capture and the key press must stay harmless.
 */
export const APPROVAL_CHOICE_KEYS: Readonly<Record<ApprovalChoice, '1' | 'Escape'>> = {
  approve: '1',
  deny: 'Escape',
};

/** Scrollback lines captured above the visible screen (far above any `maxScreenLines`). */
export const CAPTURE_HISTORY_LINES = 2000;
/** Output buffer for tmux calls: a bounded capture of very long (joined) lines still fits. */
const TMUX_MAX_BUFFER = 32 * 1024 * 1024;

/** The survey's "[0] Skip". Fixed; never caller-supplied. */
const FEEDBACK_SURVEY_SKIP_KEY = '0';
const SURVEY_SKIP_MIN_INTERVAL_MS = 30_000;
const surveySkipAt = new Map<string, number>();

// Only these has-session failures mean "the session (or the whole isolated server) is gone".
// Anything else (permissions, broken socket, tmux crash) is an unknown state, not a dead agent.
const MISSING_SESSION_RE = /can't find session|no server running|No such file or directory/i;

/** True when a tmux error only says that the isolated server (or its socket) does not exist. */
export function isNoTmuxServerError(detail: string): boolean {
  return /no server running|No such file or directory/i.test(detail);
}

// Agent identity held by an MCP server process. The first tmux client starts the isolated server with
// its own environment, which every later session inherits, so a parent agent's token must never reach it.
// The Evren gateway key is only ever read by `orknex evren-key` (Codex's provider auth command). An operator
// shell that sourced ~/.config/evren/env would otherwise hand it to the shared tmux server and every agent.
const IDENTITY_ENV_KEYS = [
  'ORKNEX_SESSION_TOKEN',
  'ORKNEX_AGENT_ID',
  'ORKNEX_MCP_ENV_FILE',
  'EVREN_API_KEY',
] as const;

/** An exact environment variable name (what `agentEnv.passthrough` may list). */
export const AGENT_ENV_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

// The operator's shell holds tokens and keys for many things; the agents (and their worktree setup steps)
// need almost none of them. A variable is dropped when its name looks like a secret.
const SECRET_ENV_NAME_RE =
  /(TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|PRIVATE_KEY|API_KEY|APIKEY|ACCESS_KEY|SESSION_KEY|AUTH|COOKIE)/i;
// Cloud and forge families whose names are not always secret-shaped (AWS_PROFILE next to its keys, ...).
// (NPM_TOKEN and the like already match the name pattern; npm_config_* is deliberately left alone.)
const SECRET_ENV_PREFIXES = ['AWS_', 'GH_', 'GITHUB_', 'GITLAB_'] as const;

/**
 * Variables the supported agent CLIs read to sign in. The tmux server is started once with the operator's
 * environment and every later session inherits it, so these cannot be scoped to one CLI without putting
 * secrets into `tmux`/`env` argv (visible in `ps`); they stay in the server environment for every agent
 * and are documented as such. Worktree setup steps never get them (setupStepEnv).
 */
export const AGENT_CLI_AUTH_ENV: readonly string[] = [
  'ANTHROPIC_API_KEY', // claude
  'ANTHROPIC_AUTH_TOKEN', // claude via a gateway
  'CLAUDE_CODE_OAUTH_TOKEN', // claude (setup-token)
  'GEMINI_API_KEY', // agy / gemini
  'GOOGLE_API_KEY', // agy / gemini
  'GOOGLE_APPLICATION_CREDENTIALS', // agy / gemini on Vertex (a file path)
  'OPENAI_API_KEY', // codex
  'CODEX_API_KEY', // codex
  'XAI_API_KEY', // grok
  'GROK_API_KEY', // grok
];

let passthroughNames: ReadonlySet<string> = new Set();

/** Set from config.json `agentEnv.passthrough` when the config is loaded. */
export function setAgentEnvPassthrough(names: readonly string[]): void {
  passthroughNames = new Set(names);
}

// Names that match the pattern but hold no secret value: the ssh-agent socket path (git over ssh in agents and
// setup steps needs it; tmux's own update-environment copies it into sessions anyway).
const NOT_SECRET_ENV = new Set(['SSH_AUTH_SOCK']);

function looksSecret(name: string): boolean {
  if (NOT_SECRET_ENV.has(name)) {
    return false;
  }
  const upper = name.toUpperCase();
  return SECRET_ENV_NAME_RE.test(name) || SECRET_ENV_PREFIXES.some((prefix) => upper.startsWith(prefix));
}

export interface SpawnEnvOptions {
  /** Keep the CLI sign-in variables (AGENT_CLI_AUTH_ENV). Default true; worktree setup steps pass false. */
  keepAgentAuth?: boolean;
  /** Exact extra names to keep; default is the operator's `agentEnv.passthrough`. */
  passthrough?: readonly string[];
}

export function tmuxSpawnEnv(source: NodeJS.ProcessEnv = process.env, options: SpawnEnvOptions = {}): NodeJS.ProcessEnv {
  const keepAuth = options.keepAgentAuth ?? true;
  const keep = new Set<string>(options.passthrough ?? passthroughNames);
  if (keepAuth) {
    for (const name of AGENT_CLI_AUTH_ENV) keep.add(name);
  }
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(source)) {
    if (!keep.has(key) && looksSecret(key)) {
      continue;
    }
    env[key] = value;
  }
  for (const key of IDENTITY_ENV_KEYS) {
    delete env[key];
  }
  // A pane id from the operator's own tmux means a different pane here: on detach, tmux would run the
  // stop-on-close hook of whichever orknex session owns that id and stop the wrong agent.
  delete env.TMUX_PANE;
  return env;
}

/** True when `command` (a path, or a name looked up on `searchPath`) is an executable file. */
export function isCommandAvailable(command: string, searchPath: string | undefined): boolean {
  const executable = (file: string): boolean => {
    try {
      fs.accessSync(file, fs.constants.X_OK);
      return fs.statSync(file).isFile();
    } catch {
      return false;
    }
  };
  if (command.includes('/')) {
    return executable(command);
  }
  return (searchPath ?? '').split(path.delimiter).some((dir) => dir !== '' && executable(path.join(dir, command)));
}

const SESSION_ENV_KEY_RE = /^[A-Z_][A-Z0-9_]*$/;

function sessionEnvArgs(env: Record<string, string> | undefined): string[] {
  if (env === undefined) {
    return [];
  }
  return Object.entries(env).map(([key, value]) => {
    if (!SESSION_ENV_KEY_RE.test(key) || key === 'TERM') {
      throw new OrknexError('VALIDATION_ERROR', `Invalid agent environment key: "${key}"`);
    }
    if (/[\n\r\0]/.test(value)) {
      throw new OrknexError('VALIDATION_ERROR', `Invalid characters in agent environment value: ${key}`);
    }
    return `${key}=${value}`;
  });
}

const SLEEP_BUFFER = new Int32Array(new SharedArrayBuffer(4));

function syncSleepMs(ms: number): void {
  if (ms <= 0) {
    return;
  }
  Atomics.wait(SLEEP_BUFFER, 0, 0, ms);
}

function formatExecError(err: unknown): string {
  if (err && typeof err === 'object') {
    const e = err as { stderr?: string | Buffer; message?: string };
    const stderr =
      typeof e.stderr === 'string'
        ? e.stderr.trim()
        : Buffer.isBuffer(e.stderr)
          ? e.stderr.toString('utf8').trim()
          : '';
    if (stderr.length > 0) {
      return stderr;
    }
    if (typeof e.message === 'string' && e.message.length > 0) {
      return e.message;
    }
  }
  return String(err);
}

export class RealTmuxClient implements TmuxClient {
  constructor(private readonly socket: string) {
    if (!socket || socket.trim().length === 0) {
      throw new OrknexError('VALIDATION_ERROR', 'tmux socket name must be non-empty');
    }
  }

  private runTmux(args: string[], input?: string): string {
    try {
      return execFileSync('tmux', ['-L', this.socket, ...args], {
        input,
        stdio: [input !== undefined ? 'pipe' : 'ignore', 'pipe', 'pipe'],
        encoding: 'utf8',
        env: tmuxSpawnEnv(),
        maxBuffer: TMUX_MAX_BUFFER,
      });
    } catch (err) {
      throw new OrknexError('TMUX_ERROR', `tmux command failed (${args[0] ?? 'unknown'}): ${formatExecError(err)}`);
    }
  }

  newSession(opts: {
    session: string;
    cwd: string;
    cols: number;
    rows: number;
    command: string;
    args: string[];
    statusLabel?: string;
    env?: Record<string, string>;
  }): void {
    // A missing agent CLI would otherwise "start" and its window close at once, with no word why.
    if (!isCommandAvailable(opts.command, process.env.PATH)) {
      throw new OrknexError(
        'VALIDATION_ERROR',
        pick(
          `${opts.command} bu bilgisayarda bulunamadı. Önce o aracı kur (ya da PATH'e ekle), sonra tekrar dene.`,
          `${opts.command} was not found on this computer. Install it (or add it to PATH), then try again.`,
        ),
      );
    }
    // Two names tmux cannot take literally even escaped: `#[` (the pane silently starts in $HOME) and a
    // trailing `;` (command separator).
    if (opts.cwd.includes('#[') || opts.cwd.endsWith(';')) {
      throw new OrknexError(
        'VALIDATION_ERROR',
        pick(
          'Klasör adında "#[" olamaz ve ";" ile bitemez (tmux bu adı yanlış okur). Klasörü yeniden adlandır.',
          'The folder path may not contain "#[" or end with ";" (tmux misreads it). Rename the folder.',
        ),
      );
    }
    assertTmuxVersion(pick('tr', 'en') as TmuxHintLang);
    const extraEnv = sessionEnvArgs(opts.env);
    this.runTmux([
      'new-session',
      '-d',
      '-s',
      opts.session,
      '-x',
      String(opts.cols),
      '-y',
      String(opts.rows),
      '-c',
      // tmux format-expands -c (`#{…}`, `#(…)`), so a directory name could move the start elsewhere.
      opts.cwd.replaceAll('#', '##'),
      '--',
      'env',
      'TERM=xterm-256color',
      ...extraEnv,
      opts.command,
      ...opts.args,
    ]);

    try {
      // Without this the terminal turns the wheel into Up/Down keys, which walk the prompt history.
      this.runTmux(['set-option', '-t', `=${opts.session}:`, 'mouse', 'on']);
    } catch {
      // Scrolling is a convenience; it must never block agent startup.
    }

    try {
      // A drag selection is copied silently by default; say so on the bottom line.
      // Key tables are server-wide, which is fine on orknex's own tmux socket.
      const notice = pick('✓ Kopyalandı', '✓ Copied');
      for (const table of ['copy-mode', 'copy-mode-vi']) {
        this.runTmux([
          'bind-key', '-T', table, 'MouseDragEnd1Pane',
          'send-keys', '-X', 'copy-pipe-and-cancel', '\\;',
          'display-message', '-d', '1500', notice,
        ]);
      }
    } catch {
      // The notice is cosmetic; it must never block agent startup.
    }

    if (opts.statusLabel) {
      const target = `=${opts.session}:`;
      try {
        this.runTmux(['set-option', '-t', target, 'status', 'on']);
        this.runTmux(['set-option', '-t', target, 'status-style', 'bg=#24202e,fg=#f5b942,bold']);
        this.runTmux(['set-option', '-t', target, 'status-left-length', '48']);
        this.runTmux(['set-option', '-t', target, 'status-left', ` [orknex] ${opts.statusLabel} `]);
        this.runTmux(['set-option', '-t', target, 'status-right', pick(' Ctrl+b d: çık ', ' Ctrl+b d: leave ')]);
        this.runTmux(['set-option', '-t', target, 'set-titles', 'on']);
        this.runTmux(['set-option', '-t', target, 'set-titles-string', `orknex: ${opts.statusLabel}`]);
        this.runTmux(['set-window-option', '-t', target, 'window-status-format', '']);
        this.runTmux(['set-window-option', '-t', target, 'window-status-current-format', '']);
      } catch {
        // Cosmetic session bar failure should never block agent startup.
      }
    }
  }

  hasSession(session: string): boolean {
    try {
      execFileSync('tmux', ['-L', this.socket, 'has-session', '-t', `=${session}`], {
        stdio: ['ignore', 'pipe', 'pipe'],
        encoding: 'utf8',
        env: tmuxSpawnEnv(),
      });
      return true;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | null)?.code;
      if (code === 'ENOENT') {
        throw new OrknexError('TMUX_ERROR', `tmux binary not found: ${formatExecError(err)}`);
      }
      const detail = formatExecError(err);
      if (MISSING_SESSION_RE.test(detail)) {
        return false;
      }
      throw new OrknexError('TMUX_ERROR', `tmux command failed (has-session): ${detail}`);
    }
  }

  capturePane(session: string): string {
    // Bounded: the visible screen plus CAPTURE_HISTORY_LINES of scrollback. Every reader needs only the
    // bottom (classifier chrome, prompt box, at most `maxScreenLines` of tail); the whole history of a
    // long-running pane could outgrow the output buffer and make every read of that agent fail.
    return this.runTmux(['capture-pane', '-p', '-J', '-t', `=${session}:`, '-S', `-${CAPTURE_HISTORY_LINES}`]);
  }

  /** The same bounded capture with escape sequences kept, so dimmed text can be told from typed text. */
  private capturePaneStyled(session: string): string {
    return this.runTmux(['capture-pane', '-p', '-e', '-J', '-t', `=${session}:`, '-S', `-${CAPTURE_HISTORY_LINES}`]);
  }

  sendWakeNudge(opts: {
    session: string;
    text: string;
    requestId: string;
    submitDelayMs: number;
    blockIf?: (paneText: string, stage: 'before_paste' | 'before_enter', styledPaneText?: string) => boolean;
    isFeedbackSurvey?: (paneText: string) => boolean;
    onSurveySkipped?: () => void;
    claimSurveySkip?: () => boolean;
  }): void {
    const target = this.soleKeyTarget(opts.session, 'WAKE_BLOCKED');
    if (opts.isFeedbackSurvey) {
      this.skipFeedbackSurvey(opts.session, target, opts.isFeedbackSurvey, opts.onSurveySkipped, opts.claimSurveySkip);
    }
    const assertNotBlocked = (stage: 'before_paste' | 'before_enter'): void => {
      // A split made since the start would let the capture and the keys reach different panes.
      if (this.soleKeyTarget(opts.session, 'WAKE_BLOCKED') !== target) {
        throw new OrknexError('WAKE_BLOCKED', `wake nudge withheld ${stage}: the agent pane changed`);
      }
      // Only the paste needs to tell dimmed CLI suggestions from typing; Enter compares exact text.
      if (
        opts.blockIf &&
        opts.blockIf(
          this.capturePane(opts.session),
          stage,
          stage === 'before_paste' ? this.capturePaneStyled(opts.session) : undefined,
        )
      ) {
        throw new OrknexError('WAKE_BLOCKED', `wake nudge withheld ${stage}: pane did not pass wake re-check`);
      }
    };
    const bufferName = `orknex-wake-${opts.requestId}`;
    this.runTmux(['load-buffer', '-b', bufferName, '-'], opts.text);
    try {
      assertNotBlocked('before_paste');
      this.leaveCopyMode(target);
      this.runTmux(['paste-buffer', '-p', '-d', '-b', bufferName, '-t', target]);
    } catch (err) {
      try {
        this.runTmux(['delete-buffer', '-b', bufferName]);
      } catch {
        // Best-effort cleanup of unused buffer when paste fails.
      }
      throw err;
    }
    syncSleepMs(opts.submitDelayMs);
    assertNotBlocked('before_enter');
    this.leaveCopyMode(target);
    this.runTmux(['send-keys', '-t', target, 'Enter']);
  }

  /**
   * Dedicated, narrow key path (invariant 2): presses the literal `0` ("Skip") of the agy feedback
   * survey and nothing else. Guards: the pane matches the survey, a second capture is byte-identical,
   * and the session was not skipped within the last 30 s (in this process, and through `claim`
   * across processes). A miss is silent (the wake re-check that follows decides); the key is never
   * retried.
   */
  private skipFeedbackSurvey(
    session: string,
    target: string,
    isSurvey: (paneText: string) => boolean,
    onSkipped?: () => void,
    claim?: () => boolean,
  ): void {
    const first = this.capturePane(session);
    if (!isSurvey(first)) {
      return;
    }
    const last = surveySkipAt.get(session);
    const now = Date.now();
    if (last !== undefined && now - last < SURVEY_SKIP_MIN_INTERVAL_MS) {
      return;
    }
    if (this.capturePane(session) !== first) {
      return;
    }
    if (claim !== undefined && !claim()) {
      return;
    }
    surveySkipAt.set(session, now);
    this.leaveCopyMode(target);
    this.runTmux(['send-keys', '-t', target, '-l', FEEDBACK_SURVEY_SKIP_KEY]);
    onSkipped?.();
    syncSleepMs(400);
  }

  sendApprovalChoice(session: string, choice: ApprovalChoice): void {
    // Re-checked at runtime: the type alone would not stop a cast string from reaching send-keys.
    const key = Object.prototype.hasOwnProperty.call(APPROVAL_CHOICE_KEYS, choice)
      ? APPROVAL_CHOICE_KEYS[choice]
      : undefined;
    if (key === undefined) {
      throw new OrknexError('POLICY_DENIED', 'Invalid approval choice');
    }
    const target = this.soleKeyTarget(session, 'POLICY_DENIED');
    // approve: the digit is sent as literal text (-l), never looked up as a tmux key name.
    // deny: the fixed tmux key name `Escape` (no -l, a key name is needed).
    this.leaveCopyMode(target);
    this.runTmux(
      key === 'Escape' ? ['send-keys', '-t', target, 'Escape'] : ['send-keys', '-t', target, '-l', key],
    );
  }

  /**
   * The pane id every key press goes to. Keys are only sent while the agent session has exactly ONE
   * pane: the captures read the session's active pane, so with a split (and the operator moving focus)
   * a key could reach a different pane from the one that was verified.
   */
  private soleKeyTarget(session: string, code: 'WAKE_BLOCKED' | 'POLICY_DENIED'): string {
    const panes = this.runTmux(['list-panes', '-s', '-t', `=${session}:`, '-F', '#{pane_id}'])
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
    const only = panes.length === 1 ? panes[0] : undefined;
    if (only === undefined || !/^%\d+$/.test(only)) {
      throw new OrknexError(code, 'The agent window is split into several panes; close the extra panes so keys reach the agent');
    }
    return only;
  }

  /**
   * A pane scrolled back with the wheel is in copy mode, which would swallow our keys.
   * `copy-mode -q` returns it to the live screen, sends nothing to the app, and is a no-op otherwise.
   */
  private leaveCopyMode(target: string): void {
    this.runTmux(['copy-mode', '-q', '-t', target]);
  }

  killSession(session: string): void {
    this.runTmux(['kill-session', '-t', `=${session}`]);
  }

  /**
   * Stop the agent when the last terminal client of this session disappears (window closed, tty lost,
   * client killed) but not on a deliberate `Ctrl+b d`, which sets a one-shot keep marker first.
   * The hook runs inside the isolated tmux server; it is skipped if any path is not shell-safe.
   */
  armStopOnClientClose(opts: { session: string; stopArgv: string[]; orknexHome?: string }): boolean {
    const hook = buildStopOnCloseHook(opts.stopArgv, opts.orknexHome);
    if (hook === null) {
      return false;
    }
    // `d` (default detach key) marks the detach as deliberate before detaching.
    // A bare ';' argument would end the bind-key command; '\\;' keeps both commands in the binding.
    this.runTmux(['bind-key', 'd', 'set-option', '@orknex_keep', '1', '\\;', 'detach-client']);
    // Default prefix keys that move a client to another session: a window close there would stop
    // the wrong agent. Best-effort; an already-unbound key must not skip arming.
    for (const key of ['(', ')', 's', 'w', 'L']) {
      try {
        this.runTmux(['unbind-key', '-T', 'prefix', key]);
      } catch {
        // Already unbound / unknown key.
      }
    }
    this.runTmux(['set-hook', '-t', `=${opts.session}:`, 'client-detached', hook]);
    return true;
  }

  attachSession(session: string): number {
    const result = spawnSync('tmux', ['-L', this.socket, 'attach', '-t', `=${session}`], {
      stdio: 'inherit',
      env: tmuxSpawnEnv(),
    });
    if (result.error) {
      throw new OrknexError('TMUX_ERROR', `tmux attach failed: ${result.error.message}`);
    }
    return result.status ?? 1;
  }
}

const SHELL_SAFE = /^[A-Za-z0-9_./:@+=-]+$/;

/**
 * tmux command run on `client-detached`. Keeps the agent when the detach was deliberate (marker set by
 * the `d` binding) or another client is still attached; otherwise stops it. Returns null when an
 * argument could not be embedded safely.
 */
export function buildStopOnCloseHook(stopArgv: string[], orknexHome?: string): string | null {
  if (stopArgv.length === 0 || !stopArgv.every((a) => SHELL_SAFE.test(a))) {
    return null;
  }
  if (orknexHome !== undefined && !SHELL_SAFE.test(orknexHome)) {
    return null;
  }
  const envPrefix = orknexHome !== undefined ? `ORKNEX_HOME=${orknexHome} ` : '';
  // Output must be discarded: run-shell prints it into whichever pane is current (view-mode),
  // which freezes typing in an unrelated agent's terminal.
  const command = `${envPrefix}${stopArgv.join(' ')} >/dev/null 2>&1`;
  return (
    "if-shell -F '#{||:#{@orknex_keep},#{session_attached}}' " +
    "'set-option -u @orknex_keep' " +
    `"run-shell -b '${command}'"`
  );
}
