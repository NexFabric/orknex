/** Every CLI kind orknex can launch (one bundled rule file per kind in rules/). */
export const SUPPORTED_CLIS = ['claude', 'gemini', 'codex', 'grok', 'muse', 'evren'] as const;

export type SupportedCli = (typeof SUPPORTED_CLIS)[number];

export type AgentStatus =
  | 'starting'
  | 'idle'
  | 'busy'
  | 'waiting_approval'
  | 'stopped'
  | 'dead';

export type MessageStatus = 'pending' | 'acked';

export type WakeStatus =
  | 'sent'
  | 'deferred_busy'
  | 'blocked_approval'
  | 'target_dead'
  | 'not_attempted';

export type ErrorCode =
  | 'AUTH_REQUIRED'
  | 'AUTH_INVALID'
  | 'POLICY_DENIED'
  | 'DIR_NOT_ALLOWED'
  | 'LIMIT_EXCEEDED'
  | 'AGENT_NOT_FOUND'
  | 'AGENT_NOT_ACTIVE'
  | 'NAME_CONFLICT'
  | 'VALIDATION_ERROR'
  | 'TMUX_ERROR'
  | 'WAKE_BLOCKED'
  | 'AGENT_LIMIT_REACHED'
  | 'OUTSIDE_PROJECT'
  | 'RATE_LIMITED'
  | 'INTERNAL_ERROR';

export type CallerContext =
  | {
      kind: 'operator';
      id: 'operator';
      label: 'operator';
      depth: -1;
    }
  | {
      kind: 'agent';
      id: string;
      label: string;
      depth: number;
    };

export interface AgentRow {
  id: string;
  name: string;
  parent_id: string | null;
  depth: number;
  cli: string;
  cwd: string;
  tmux_session: string;
  token_hash: string;
  status: AgentStatus;
  idempotency_key: string | null;
  mcp_config_path: string | null;
  max_runtime_sec: number;
  last_state_at: string;
  last_woken_at: string | null;
  last_notified_at: string | null;
  created_at: string;
  stopped_at: string | null;
  worktree_path: string | null;
  worktree_branch: string | null;
  /** Migration 014: commit the worktree branch started from. */
  worktree_base_sha?: string | null;
  /** Migration 015: main repository root (or the folder itself), computed once at start. */
  project_root?: string | null;
  /** Migration 017: ORKNEX_PORT given by the worktree setup, null when none. */
  worktree_port?: number | null;
  /** Set while a resumed agent's permission mode is unverified: the mode it must show (migration 21). */
  resume_pending_mode?: string | null;
  /** Redacted usage-limit line seen on the agent's screen (migration 007), null when none. */
  limit_notice?: string | null;
  limit_seen_at?: string | null;
  /** Migration 013 columns (`limit_resets_at`, `limit_hold_attempts`, `limit_next_try_at`, `limit_gone_at`) are no longer written. */
  /** `last_state_at` of the waiting_approval episode that already alerted the parent (migration 010). */
  approval_alerted_for?: string | null;
  /** Migration 012 (`orknex resume`): the CLI's own conversation id (claude and grok only). */
  cli_session_id?: string | null;
  /** JSON `{v,readOnly,webDomains,model?}`; a row without it cannot be resumed. */
  launch_profile?: string | null;
  /** `dead`, `stopped`, `resume_failed`, or the stop reason (`terminal_closed`, `runtime_exceeded`). */
  end_reason?: string | null;
  /** Id of the ended agent row whose conversation this agent continues. */
  resumed_from?: string | null;
}

export interface MessageRow {
  id: string;
  from_agent_id: string | null;
  from_key: string;
  from_label: string;
  to_agent_id: string;
  body: string;
  redacted: number;
  status: MessageStatus;
  idempotency_key: string;
  wake_status: WakeStatus;
  created_at: string;
  acked_at: string | null;
}

export interface AuditLogRow {
  id: number;
  timestamp: string;
  request_id: string;
  caller_id: string;
  action: string;
  target_id: string | null;
  outcome: 'ok' | 'denied' | 'error';
  error_code: string | null;
  meta_json: string;
}

/**
 * Setup of a new agent worktree, from the operator's config only (never from the repository itself, so a
 * cloned repo cannot run commands on the operator's machine).
 */
export interface WorktreeSetupEntry {
  /** Paths relative to the repo root, copied as regular files into the same place in the new worktree. */
  copy?: string[];
  /** argv arrays run one after another (no shell) in the new worktree. */
  run?: string[][];
  /** Allocate a free TCP port from `worktreeSetupPortRange` and export it to the agent as ORKNEX_PORT. */
  port?: boolean;
}

export interface OrknexConfig {
  version: 1;
  tmuxSocket: string;
  allowedDirs: string[];
  limits: {
    maxAgents: number;
    maxDepth: number;
    maxRuntimeSec: number;
    onRuntimeExceeded: 'notify' | 'stop';
    maxMessageBytes: number;
    maxScreenLines: number;
    wakeDebounceSec: number;
    /** Seconds a child must stay in waiting_approval before its parent agent is told once (default 20). */
    approvalAlertSec?: number;
    /** Seconds after which an unread message is flagged stuck (default 600). */
    stuckMessageSec?: number;
    /** Messages one agent may send per minute (default 30; operator/system exempt). */
    maxMessagesPerMinute?: number;
  };
  permissions: {
    autoAllowMcpTools: string[];
    /** Claude permission mode per role, set only by `orknex mode`; absent = DEFAULT_CLAUDE_MODE. */
    claudeMode?: ClaudeModeConfig;
  };
  notifications: {
    macos: boolean;
    debounceSec: number;
    /** Set only by `orknex telegram setup|off`; absent = off. Credentials live in telegram.env. */
    telegram?: { enabled: boolean };
    /** "Task finished" notification (macOS + Telegram) after a long busy stretch; absent = true. */
    onDone?: boolean;
    /** Minimum busy stretch, in seconds, before a busy -> idle change counts as "done"; absent = 60. */
    doneMinBusySec?: number;
  };
  defaultCli: string;
  /** Claude launch options set only by the operator in config.json. */
  claude?: {
    /** `--setting-sources` value (default `user`: a repository's own .claude/settings*.json is ignored). */
    settingSources?: 'user' | 'user,project' | 'user,project,local';
  };
  /** Which of the operator's environment variables agents and worktree setup steps may inherit. */
  agentEnv?: {
    /** Extra exact variable names to keep although they look like secrets (default: none). */
    passthrough?: string[];
  };
  /** History clean-up chosen by the operator; absent = keep everything forever (the default). */
  retention?: {
    /** Delete audit rows and answered messages older than this many days (7–3650). */
    days: number;
  };
  /** Language of the interactive menu (bare `ork`); absent until the operator picks one. */
  language?: MenuLanguage;
  /** Keyed by absolute repo root (canonicalized with realpath); absent = no worktree setup anywhere. */
  worktreeSetup?: Record<string, WorktreeSetupEntry>;
  /** Inclusive [from, to] range for `port: true` (default DEFAULT_WORKTREE_SETUP_PORT_RANGE). */
  worktreeSetupPortRange?: [number, number];
  /** Time budget of all `run` steps of one worktree, in seconds (default DEFAULT_WORKTREE_SETUP_TIMEOUT_SEC). */
  worktreeSetupTimeoutSec?: number;
  /** One-time operator integrations; absent in config.json files written before they existed. */
  integrations?: {
    /** True once `orknex setup-agy` registered the static `orknex` server in agy's global MCP list. */
    agyMcpRegistered: boolean;
    /** True once `orknex setup-grok` registered the static `orknex` server in grok's user MCP config. */
    grokMcpRegistered: boolean;
    /** Default model of `evren` agents (`orknex start --cli evren --model` overrides it per launch). */
    evrenModel?: string;
  };
}

export type MenuLanguage = 'tr' | 'en';

export type ClaudeMode = 'manual' | 'auto';

/** `root`: agents the operator starts. `child`: agents started by another agent. */
export interface ClaudeModeConfig {
  root: ClaudeMode;
  child: ClaudeMode;
}

export interface CliRule {
  cli: string;
  binary: string;
  args: string[];
  supportsAllowedTools?: boolean;
  /** orknex MCP tools the server refuses for agents of this CLI. */
  deniedMcpTools?: string[];
  forbiddenArgs: string[];
  tmuxSize: {
    cols: number;
    rows: number;
  };
  /** Extra environment for the agent process (template values, rendered like args). */
  env?: Record<string, string>;
  startupGraceSec: number;
  submitDelayMs: number;
  chromeLines: number;
  /**
   * How to read the input box (top border line, prompt-line prefix, bottom border line, and the
   * placeholder texts an empty box shows). Without it a wake cannot check for an operator draft.
   */
  composer?: {
    top: string;
    prompt: string;
    bottom: string;
    placeholder: string[];
  };
  wakeNudge: string;
  systemPromptTemplate: string;
  patterns: {
    waitingApproval: string[];
    busy: string[];
    idleAll: string[];
  };
}

export type Envelope<T> =
  | {
      ok: true;
      requestId: string;
      data: T;
    }
  | {
      ok: false;
      requestId: string;
      error: {
        code: ErrorCode;
        message: string;
      };
    };
