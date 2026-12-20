# Orknex Architecture

Companion documents:
- Usage: [docs/usage.md](./docs/usage.md); commands: [docs/commands.md](./docs/commands.md)
- Original Phase 1 design (historical): [SPEC-phase1.md](./SPEC-phase1.md)

---

## 1. Overview & Design Principles

Orknex is a local-first, security-hardened orchestrator that lets coding agents
(`claude`, `gemini`/`agy`, `codex`, `grok`, `muse`, `evren` via per-CLI rule JSON files) run in isolated
tmux sessions, spawn and stop child agents, exchange messages, and inspect
status/screens without bypassing operator approvals.

> **MCP messaging scope:** `claude` agents get the `orknex-mcp` config via
> `--mcp-config`; `codex` agents get it via session-scoped
> `-c mcp_servers.orknex.*` overrides with `--identity-file <run file>`, `muse`
> agents via one session-only `-c mcpServers.orknex=<JSON>` override (`evren`
> agents are codex agents with the same wiring plus a pinned Evren provider). `gemini`
> (`agy`) and `grok` agents use a static global `orknex` server registered once
> by `orknex setup-agy` / `orknex setup-grok` (see docs/configuration.md);
> until then messages to them are stored with `wake_status = 'not_attempted'`
> and are never nudged.

Core principles:
1. **CLI-first single core (`orknex --json`):** All business logic, SQLite access,
   policy checks, and tmux control live in one TypeScript core (`src/core/`).
   The MCP server (`orknex-mcp`) is a thin authenticated stdio adapter over the
   same core, with zero daemons or open TCP ports.
2. **Approvals ON by default:** Managed `claude` agents launch with
   `--permission-mode manual` or `auto`, per role as the operator set with
   `orknex mode` (default: operator-started `manual`, agent-started `auto`;
   the read-only profile is always `manual`), `codex` with `-a on-request -s workspace-write`,
   `gemini` (`agy`) rejects auto/yolo flags at config and launch boundaries and requires a session `--settings` (`toolPermission` `strict`, or `request-review` only with an explicit allow list equal to the generated `mcp(orknex/<tool>)` entries from `autoAllowMcpTools`; `agentMode` `""`, `allowNonWorkspaceAccess` false, no other keys),
   `grok` with `--permission-mode default` (vendor auto-review) and `muse` with
   `--approval-mode untrusted` (sandbox ON); `evren` uses the codex guard plus a
   provider/model pin.
3. **Zero raw terminal injection:** Peer message bodies never enter a terminal
   via `send-keys` or `paste-buffer`. Messages are stored in SQLite; only the
   manager sends a fixed static wake nudge when a target is verified `idle`;
   the pane is re-captured right before the paste (anything not busy/idle,
   incl. the fail-safe, withholds it; with a rule `composer` block — claude —
   the input box must also be empty or show only its placeholder, so an
   operator's unsent draft is never merged and submitted) and right before
   Enter (an explicit approval prompt, or a readable box holding anything but
   the nudge, withholds it) → `WAKE_BLOCKED` → `blocked_approval` (the
   message stays pending for the next wake).
   One more narrow key: on the agy (gemini) feedback survey footer (exact three-part block at the very
   bottom, classified `idle`) `sendWakeNudge` first presses the literal `0` (Skip) via the private
   `skipFeedbackSurvey` — second capture identical, ≤ 1 per 30 s per session across processes (`claimSurveySkip` reserves the `survey_skip` audit row in SQLite), never retried, audited
   `survey_skip` — because the survey replaces the composer and would swallow the paste.
   Residual: a prompt drawn in the milliseconds between the last capture and
   Enter cannot be excluded; a withheld Enter may leave the nudge text in the
   composer, so the retry submits it twice (harmless).
4. **No required background daemon:** Core deferred wakes and state
   reconciliation run opportunistically on `agent_list`, `agent_send`, and
   `orknex reconcile`. Optionally, `orknex ui` hosts a local `127.0.0.1`
   read-only HTTP/SSE dashboard with an in-process `agent_runs` work tracker.
5. **Boring primitives:** Node.js, TypeScript (strict, zero `any`), SQLite
   (WAL mode), Zod, `tmux -L <socket>`, and `osascript` via `execFile` arrays.

---

## 2. High-Level System Diagram

```text
+----------------------------------------------------------------------------+
|                              OPERATOR (Human)                              |
|  ork <cli> (go) · init/start/list/status/send/inbox/ack/screen/stop/ui      |
|  approvals/approve · mode · resume · telegram                               |
+------------------------------------+---------------------------------------+
                                     |
                                     v
+----------------------------------------------------------------------------+
|                       ORKNEX CORE  (src/core/ + src/cli.ts)                |
|  Zod Validation · Token Auth · Realpath Allowlist · Redactor · Audit Log   |
+------+-------------------------------+--------------------------------------+
       |                               |
       v                               v
+--------------+              +------------------+
| SQLite WAL   |              | macOS Notifier   |
| ~/.orknex/   |              | osascript argv   |
| orknex.db    |              | waiting_approval |
+------^-------+              +------------------+
       |
       |  stdio JSON-RPC (8 MCP tools, authenticated via ORKNEX_SESSION_TOKEN)
       |
+------+---------------------------------------------------------------------+
|  ISOLATED TMUX SERVER:  tmux -L orknex   (personal tmux server untouched)  |
|                                                                            |
|  +----------------------------------+  +--------------------------------+  |
|  | Agent A (main, depth 0)          |  | Agent B (child, depth 1)       |  |
|  | claude --permission-mode manual  |  | claude --permission-mode auto  |  |
|  |   +-- orknex-mcp (stdio env)     |  |   +-- orknex-mcp (stdio env)   |  |
|  +----------------------------------+  +--------------------------------+  |
|          ^                                            ^                    |
|          +--- capture-pane + static wake nudge -------+                    |
|               (ONLY when idle; NEVER raw message body)                     |
+----------------------------------------------------------------------------+
```

---

## 3. Codebase & Module Dependency Map

```text
src/
├── cli.ts              Operator CLI entrypoint (`orknex` & `ork` quick launcher)
├── menu.ts             Interactive Turkish/English menu (bare `ork` in the operator's terminal); actions run as separate CLI processes
├── menu-model.ts       Menu texts, items, keys and drawing (pure, no I/O)
├── mcp.ts              Stdio MCP server entrypoint (`orknex-mcp`)
└── core/
    ├── index.ts        Public barrel exports
    ├── service.ts      OrknexContext wiring (`createContext`)
    ├── agents.ts       Lifecycle: start, list, screen, stop, reconcileAndWake
    ├── messages.ts     Inbox: sendMessage, inboxRead, inboxAck, operator_messages
    ├── panel.ts        Read-only 127.0.0.1 HTTP/SSE server, paneActivity stream detector, and `agent_runs` tracker
    ├── panel-html.ts   Zero-CDN Orknex Stage dashboard (`Tasks`, `Changes`, `Messages`; `Runs` and `Audit log` under `More`)
    ├── worktree.ts     Phase 4 isolated git worktree lifecycle & dirty preservation
    ├── git-safe.ts     Flags/env so a repository's config can never run a program (fsmonitor, hooks, filters)
    ├── diff.ts         Read-only agent diff for `GET /api/diff` (copied index, sensitive files hidden, redacted, capped)
    ├── limits.ts       Quota handoff, task ownership, cancellation and recovery notices
    ├── resume.ts       `orknex resume`: reopen ended claude/codex/gemini/grok agents as new rows with the recorded session id (codex: from its MCP `_meta`; agy: from its per-agent log, `session-id.ts`)
    ├── outbox.ts       Notification outbox (fixed words only, incl. `agent_done`, "worked for … and is done"); any process may enqueue
    ├── project.ts      Project key of an agent (main repo of a worktree), stored once at start in `agents.project_root`
    ├── delivery.ts     Message delivery state (read/delivered/waiting/held/gone/stuck), read-only
    ├── worktree-cleanup.ts  `orknex worktrees [clean]`: list and remove only finished, clean, fully-on-another-branch worktrees
    ├── worktree-setup.ts    Operator-config `worktreeSetup`: copy files, run argv steps, allocate `ORKNEX_PORT`
    ├── issue.ts        `orknex issue`: strict issue reference parsing, read-only `gh issue view`, untrusted wrapper
    ├── review.ts       `orknex review`: diff gutter, line-reference checks, one inbox message with the comments
    ├── tasks.ts        `orknex task`: tasks with dependencies, released through the inbox
    ├── telegram.ts     Outbound-only Bot API sender and `orknex telegram` setup; only the operator side sends
    ├── auth.ts         IDs, ork_ tokens, SHA-256, timingSafeEqual, mcp.json
    ├── audit.ts        Append-only redacted audit_log writer & reader
    ├── config.ts       ~/.orknex/config.json loader, init, realpath allowlist, `ensureAllowedWorkspaceDir`
    ├── db.ts           SQLite WAL setup + schema migrations 001–022
    ├── global-mcp.ts   Registry for CLIs with a global MCP list (agy, grok): list/add/remove for `setup-agy`/`setup-grok`
    ├── agy-mcp.ts      agy adapter (`agy mcp list` parser, add argv) on top of global-mcp.ts
    ├── rules.ts        Per-CLI rule loader & launch command hardening (`claude`, `gemini`, `codex`, `grok`, `muse`, `evren`)
    ├── evren.ts        Evren env-file parser (no shell), `readEvrenConfig` (base URL + hasKey), model table
    ├── state.ts        Bottom-chrome extraction & 6-state classifier
    ├── tmux.ts         Isolated `tmux -L <socket>` wrapper & per-session golden status bar (`=<session>:`)
    ├── notify.ts       Debounced macOS notification via osascript argv
    ├── operator-approval.ts  `orknex approvals` / `approve --code` and the operator-terminal check
    ├── explain.ts      Advice-only plain sentence + risk level for a pending prompt (local rules, no model)
    ├── roles.ts        Agent roles: built-ins + `<ORKNEX_HOME>/roles/*.md`, delivered as the first inbox message
    ├── usage.ts        `orknex usage`: token counts from local Claude transcripts (incremental, cached, read-only)
    ├── i18n.ts         Turkish/English pick for human CLI text
    ├── approval-alert.ts     One system message to the parent of a child stuck on an approval
    ├── mcp-identity.ts       Identity-file loader for `orknex-mcp`
    ├── approval-claim.ts     Cross-process claim so one approval prompt gets one key press (`orknex approve`, migration 018)
    ├── notes.ts        Project notes (`orknex note`, MCP `note_add`): stored per project, delivered to its agents as untrusted data
    ├── panel-owner.ts  Finds which process listens on the panel port, only to name the command that closes it (never signals)
    ├── panel-view.ts   Pure view helpers of the panel page (task grouping, approval target), embedded into the page script and unit-tested
    ├── resume-mode.ts  Reads the permission mode a resumed agent's CLI shows in its footer (used by reconcile and resume)
    ├── retention.ts    History retention: prune old `audit_log` rows and acknowledged messages (`orknex retention`)
    ├── search.ts       Message search behind `orknex search` (redacted snippets)
    ├── sensitive-paths.ts    Path segments whose content review diffs hide (`.git`, `.ssh`, `.aws`, `.orknex`, …)
    ├── session-id.ts   Conversation ids of codex (from MCP `_meta`) and agy (from its per-agent log) for resume
    ├── start-reservation.ts  Start/removal reservations (migrations 019/020): slot, name, idempotency key and cwd held before any worktree or tmux session exists
    ├── successor.ts    The resume chain (`resumed_from`): which live agent continues an ended one
    ├── terminal-text.ts      Strips terminal control sequences from peer/agent-controlled text before it is printed or pasted
    ├── tmux-hint.ts    Names the install command for `tmux` when it is missing (installs nothing itself)
    ├── worktree-safety.ts    What would be lost if an agent worktree were removed (shared by `worktrees clean` and stop cleanup)
    ├── redact.ts       11-rule regex redactor + sensitive-key object redactor
    ├── logger.ts       Redacted JSONL logger (stderr + logs/orknex.jsonl)
    ├── errors.ts       OrknexError + JSON Envelope error mapper
    └── types.ts        Shared domain types, DB rows, config & rule types
```

Dependency layering:
- **Leaf utilities:** `types.ts`, `errors.ts`, `redact.ts`.
- **Infrastructure:** `logger.ts`, `config.ts`, `db.ts`, `auth.ts`, `audit.ts`,
  `rules.ts`, `tmux.ts`, `state.ts`, `notify.ts`.
- **Application core:** `service.ts` -> `agents.ts` <-> `messages.ts`.
- **Adapters:** `cli.ts` (operator caller) and `mcp.ts` (token-authenticated
  agent caller).

---

## 4. Runtime Directory & Isolation Layout (`~/.orknex/`)

Override location with `ORKNEX_HOME` (used automatically in tests).

```text
~/.orknex/                    mode 0700
├── config.json               mode 0600  Allowlist, limits, permissions, notify
├── telegram.env              mode 0600  Bot token + chat id (only after `telegram setup`)
├── orknex.db                 mode 0600  SQLite WAL database
├── rules/
│   ├── claude.json           Optional user overrides (bundled `rules/claude.json`,
│   ├── gemini.json           `rules/gemini.json`, `rules/codex.json`,
│   ├── codex.json            `rules/grok.json`, `rules/muse.json` are
│   ├── grok.json             the fallbacks)
│   ├── muse.json
│   └── evren.json
├── run/                      mode 0700  Ephemeral per-agent MCP configs
│   └── <agent_id>.mcp.json   mode 0600  Passed via --mcp-config; unlinked on
│                             agent_stop / dead cleanup
└── logs/                     mode 0700
    └── orknex.jsonl          mode 0600  Redacted structured JSONL logs
```

Tmux isolation:
- Every `tmux` invocation passes `['-L', config.tmuxSocket, ...]` (default
  socket `orknex`). The user's default tmux server (`tmux ls`) is never queried
  or modified.
- All session targets use exact `=<session>` / `=<session>:` prefixes so tmux
  never performs substring/prefix session matching.

---

## 5. Agent Lifecycle & 6-State Machine

```text
                  +----------+
                  | starting | (ageSec <= startupGraceSec)
                  +----+-----+
                       |
                       v
     +--------+     +------+     +------------------+
     |  busy  | <-> | idle | <-> | waiting_approval |
     +---+----+     +--+---+     +---------+--------+
         |             |                   |
         +-------------+-------------------+
                       |
           +-----------+-----------+
           |                       |
           v                       v
      +---------+              +------+
      | stopped |              | dead |
      +---------+              +------+
```

### State Classification Precedence (`src/core/state.ts`)

`classifyScreen` extracts only the **bottom `chromeLines` non-empty lines**
(`4` for `claude`/`gemini`/`grok`, `5` for `muse`, `6` for `codex`/`evren` so warning/quota bars never push
`Working (...)` out of window) from `tmux capture-pane -p -J`. Conversation
scrollback above the prompt box is intentionally ignored so agent output quoting
`"Quick safety check:"` or `"Esc to cancel"` never triggers a false
`waiting_approval`. Additionally, `orknex ui` (`src/core/panel.ts`) layers a
`3500ms` SHA-256 `paneActivity` streaming detector on top of `idle` so mid-stream
output stays `busy` (never overriding `waiting_approval`).

| Order | Condition (row 1 uses `hasSession`; the other rows are evaluated on the bottom `chromeLines`) | Resulting State |
| --- | --- | --- |
| 1 | `tmux has-session` fails | `stopped` (if DB `stopped`) else `dead` |
| 2 | Any `patterns.waitingApproval` regex matches (case-insensitive) | `waiting_approval` |
| 3 | Any `patterns.busy` regex matches (case-insensitive) | `busy` |
| 4 | All `patterns.idleAll` regexes match (`─{10,}`, `❯`, footer) | `idle` |
| 4a | Gemini only: the feedback survey footer ends the screen. What sits above it is classified first (approval prompt → `waiting_approval`, busy spinner → `busy`); otherwise | `idle` |
| 4b | Claude only: a background-task panel under the composer had focus and replaced the status line, no approval prompt or spinner matched, and the composer box is still there | `idle` |
| 5 | `ageSec <= startupGraceSec` (`15s`) | `starting` |
| 6 | Unrecognized screen after startup grace (fail-safe) | `waiting_approval` |

---

## 6. End-to-End Message & Safe-Wake Flow

```text
Sender (A / Op)       Orknex Core               SQLite WAL          tmux -L orknex
     |                     |                         |                    |
     |-- agent_send ------>|                         |                    |
     |                     |-- reconcileAndWake() -->|                    |
     |                     |-- redactSecrets(body)   |                    |
     |                     |-- capturePane + classify|------------------->|
     |                     |                         |                    |
     |                     |== BEGIN IMMEDIATE =====>|                    |
     |                     |  check idempotencyKey   |                    |
     |                     |  check last_woken_at    |                    |
     |                     |  INSERT message         |                    |
     |                     |== COMMIT ==============>|                    |
     |                     |                         |                    |
     |   [idle + outside   |-- load-buffer -b orknex-wake-<reqId> ------->|
     |    wakeDebounceSec] |-- paste-buffer -p -d + submitDelayMs + Enter>|
     |                     |-- UPDATE wake_status='sent'                  |
     |                     |                         |                    |
     |   [busy / starting /|-- stays wake_status='deferred_busy'          |
     |    idle in debounce]|   (re-nudged by reconcileAndWake; never      |
     |                     |    flipped to 'sent' without a nudge)        |
     |                     |                         |                    |
     |   [waiting_approval]|-- stays wake_status='blocked_approval'       |
     |                     |-- ZERO keystrokes sent to tmux!              |
     |                     |-- debounced macOS notification to operator   |
     |                     |   (re-woken by reconcileAndWake when idle:   |
     |                     |    deferred_busy AND blocked_approval)       |
     |                     |                         |                    |
     |   [gemini / grok    |-- wake_status='not_attempted' + note         |
     |    before setup-*]  |   (MCP server not registered; never nudged)  |
     |<-- SendMessageResult|                         |                    |
```

Failure atomicity:
- If `sendWakeNudge()` throws `TMUX_ERROR`, Orknex checks `hasSession()`. If dead,
  it marks the agent `dead` (which cancels its still-pending tasks: acked, `cancelled_at`,
  reason `agent dead`; live senders get one system line, the operator a note for its own
  tasks; the same happens with reason `agent stopped` on `stop`) and removes its `.mcp.json`.
  If still alive, it restores `last_woken_at` to its pre-claim value and leaves the message as `deferred_busy` so a
  subsequent `reconcileAndWake()` retries cleanly.
- `WAKE_BLOCKED` (an approval prompt appeared before the paste or Enter) is not a tmux error:
  the rows become `blocked_approval`; `last_woken_at` is restored to the value it had before the
  wake claimed it (in `agent_send`; `reconcileAndWake` keeps its value, so the debounce still applies).

---

### Quota detection and task ownership

A quota is an overlay on the six lifecycle states. `detectLimitNotice` in `state.ts` matches a
recognized banner near the current input area. For Gemini it accounts for the warning marker,
optional error ID and running subagent rows. Stored notices contain a fixed label and optionally
a validated time or duration. Reconcile suppresses wakes during confirmation. A busy observation
or a missing banner clears an unconfirmed candidate.

After at least five seconds, `quotaTargets` in `agents.ts` probes idle peers before acquiring the
write lock. Candidates share the stored project root and parent (including two roots), use a
different CLI, have no live children or pending inbox messages and have a configured MCP inbox.
Read-only mode must match and the destination's web domains must be a subset of the source's.
The probe excludes unreadable panes, non-idle screens and visible limits. A matching working
directory ranks first. The probe cannot guarantee remaining provider credits.

In one immediate transaction, `limits.ts` claims the limit, replaces eligible pending requests,
relinks sent tasks and retires original deliveries. The replacement keeps the sender and
idempotency key. Uniqueness across sender, recipient and key prevents returning to a previous
recipient on the same attempt. The replacement starts as `deferred_busy` for normal safe wake.
Replies, system messages, cancellation notices and already answered requests do not transfer.

On a failed transfer, cancellation returns linked tasks to `ready`. When the banner disappears,
only ready tasks still assigned to that agent are retried. The operator inbox reports destinations
and counts. Audit events are `agent_limit` and `agent_limit_cleared`.

## 7. Security & Defense-in-Depth Model

| Control | Implementation |
| --- | --- |
| Enforced approval mode | `buildLaunchCommand` allows only `--permission-mode manual` or `auto` on `claude` (the bundled rule says `manual`; the operator's `orknex mode` choice is applied on top), enforces `-a on-request -s workspace-write` on `codex`, rejects `--dangerously-skip-permissions`/`--mode=auto`/`--mode=accept-edits`/`--yolo`/`-y` on `gemini`, requires `--permission-mode default` on `grok` (rejecting `--always-approve`, `--yolo`, every other mode, system-prompt overrides, `--agent(s)` and non-generated `--allow` rules) and `--approval-mode untrusted\|on-request` on `muse` (rejecting `--yolo`, `--disable-approval`, `--disable-sandbox`, `--trust-workspace`, `--contributor-mode`, `--base-url`, `--permission-profile`, `--agents`, `--sandbox-network enabled`, non-`meta` providers and any `-c` other than the generated `mcpServers.orknex` override) alongside `forbiddenArgs`. grok's `default` is vendor auto-review and muse's mode is sandbox-bounded autonomy: both still stop risky actions for the operator, but not every action. |
| Plumbing-only auto-allow | `autoAllowMcpTools` is an allowlist (`AUTO_ALLOW_TOOL_RE`): only `mcp__orknex__{inbox_read,inbox_ack,agent_list,agent_screen,agent_send}` pass, in both the config schema and `buildLaunchCommand`. Wildcards, `Bash(...)`, `Edit`, `Write`, the bare server name, `agent_start` and `agent_stop` are rejected. |
| Unattended-MCP CLIs | `grok` (auto-review) and `muse` (no per-tool approval) can run MCP tools without asking, so grok launches with hard `--deny` rules for `orknex__agent_start`/`agent_stop` and the MCP server itself refuses `agent_start`/`agent_stop` for those CLIs (`MANDATORY_DENIED_MCP_TOOLS`, rule field `deniedMcpTools`, audit `mcp_tool_denied`), independent of the rule file. |
| Codex flags enforced | `assertSafeCodexArgs` requires `-a on-request` and `-s workspace-write` (also in `=`/long forms) and rejects empty args, `--yolo`, `--full-auto`, and `-c`/`--config` overrides of `approval_policy`, `sandbox_mode`, `sandbox_permissions`, `approvals_reviewer`, `default_permissions`. Any `-c` touching `mcp_servers` or an `approval_mode` must exactly equal an override the launch builder generated (orknex `command`/`args`/`env`/`tool_timeout_sec`, approve entries for allowlisted tools); TOML escape sequences are rejected. Every other `-c` override is refused (`assertSafeCodexConfigOverride`: only the generated overrides, `tool_timeout_sec` and a reasoning-effort setting pass), and `--add-dir`, `-p` and `--profile` are refused outside the read-only profile. |
| Codex per-tool approvals | `{{mcpAutoApproveArgs}}` expands (as whole argv elements) to `-c mcp_servers.orknex.tools.<tool>.approval_mode="approve"` only for entries of `permissions.autoAllowMcpTools` that pass `AUTO_ALLOW_TOOL_RE`; all other tools keep codex's approval prompt. Paths embedded in TOML (`mcpCommand`, `mcpEntry`, `mcpConfigPath`, `orknexHome`) must be absolute, use a conservative charset (no quotes, backslashes, control chars) and contain no `..`. |
| Identity-file loader | `orknex-mcp --identity-file <path>` (or `ORKNEX_MCP_ENV_FILE`) loads `ORKNEX_HOME`/`ORKNEX_AGENT_ID`/`ORKNEX_SESSION_TOKEN` from the run file before any context/auth use, after `lstat` (regular file, no symlink), owner = current uid, no group/other mode bits, realpath directly inside `<ORKNEX_HOME>/run/`, name `ag_<id>.mcp.json` matching `ORKNEX_AGENT_ID`, and `ORKNEX_HOME` matching the run directory. Failures exit 1 with one JSON line on stderr and zero stdout bytes. The flag is not `--env-file` because Node 20 parses that option even after the script path. |
| Race-safe status writes | Every status `UPDATE` is guarded with `status NOT IN ('stopped','dead')`; `markAgentDead` returns `false` (no cleanup, no `agent_dead` audit) when nothing changed. `tmux.hasSession` returns `false` only for "can't find session" / "no server running" / "No such file or directory"; other failures throw `TMUX_ERROR` and `safeHasSession` yields "unknown", which never marks an agent dead. |
| Scoped idempotency & names | `agent_start` idempotency lookups are scoped by `parent_id` (operator = `NULL`); agent names `operator` and `system` are reserved (`to: "operator"` always routes to the operator inbox). A reused key must carry the same body (and `replyTo`); otherwise `VALIDATION_ERROR` instead of a silently dropped duplicate. |
| Agent scope | `agent_send` and `agent_list` reach only the operator, the caller, its parent, its descendants and agents of the same project (`project_root`, else `cwd`); any other target answers `AGENT_NOT_FOUND`, identical to an unknown name, so an agent learns nothing about other projects. `agent_start` `webDomains` is operator-only (`POLICY_DENIED` for an agent), and the project root derived from the child's cwd must stay inside the caller's own project, so a planted `.git` gitdir file cannot move a child elsewhere (`OUTSIDE_PROJECT`). |
| Panel read-only guard | `orknex ui` accepts only GET/HEAD, binds `127.0.0.1`, requires a per-start access token (32 random bytes, memory only, printed by `ork ui` as `/?k=<token>`; a valid `k` sets a `HttpOnly; SameSite=Strict` cookie and redirects to `/`; without it the page answers 401 and `/api/*` answers 401 JSON; constant-time compare; the link is never logged), checks the `Host` allowlist (DNS rebinding), rejects `Sec-Fetch-Site: cross-site` and foreign `Origin` with 403 (a top-level `navigate`/`document` link click to the static page `/` is exempt; `/api/*` is never exempt), sends a per-request CSP nonce, and the page uses `textContent` only (no `innerHTML`). Per-request snapshot screen reads are side-effect free (`readAgentScreenReadOnly`), and a request target that fails URL parsing gets 400 while the server keeps running. Snapshot read failures surface as `selectedScreenError` / an SSE `snapshot_error` event and a client "Veri eski" (stale) state instead of a false "Canlı". |
| Zero shell injection | All `tmux` (`execFileSync`/`spawnSync`), `agy`/`grok` (`setup-agy`/`setup-grok`, `execFileSync`), `git`, and `osascript` (`execFile` with `on run argv --`) invocations pass argument arrays without shells. |
| Path allowlist | `assertAllowedDir` rejects null bytes and `..` segments, checks `statSync().isDirectory()`, resolves `realpathSync`, and requires exact match or `dir + path.sep`. `ensureAllowedWorkspaceDir` (`ork`/`go`) also blocks `/`, `$HOME`, system dirs, and `~/.ssh`, `~/.gnupg`, `~/.aws`, `~/.config`, `~/.orknex`. |
| Per-agent token auth | Tokens use `ork_` + 32 random bytes (`base64url`), stored only as SHA-256 hex (`agents.token_hash`), verified with `crypto.timingSafeEqual`. |
| Evren API key (`evren-key`) | The Evren key is never in argv, the tmux/agent env, rules, `audit_log`, logs or screens. The launch passes only the base URL (https, plain host, validated) and `auth={command="<node>",args=["<dist/cli.js>","evren-key"]}`; Codex runs that command and uses its stdout as the bearer token. `orknex evren-key` parses `~/.config/evren/env` (or `ORKNEX_EVREN_ENV_FILE`) without a shell, requires a regular file owned by the user with no group/other write bit, refuses a TTY stdout and agent-identity shells, prints only the key and writes no audit entry. `readEvrenConfig()` returns only `{baseUrl, hasKey}`. The evren guard refuses any other provider, `base_url`, `env_key`, bearer token, `http_headers`, `auth`, profile, `--oss`/`--local-provider`, and `OPENAI_*`/`CODEX_*`/`EVREN_*` env. |
| Credential isolation | `ORKNEX_SESSION_TOKEN` is injected into `<home>/run/<agentId>.mcp.json` (`0600`) for `orknex-mcp`, never into the agent's tmux shell environment or argv (codex and agy receive only the file path). |
| tmux client env scrub | Every `tmux` spawn in `src/core/tmux.ts` (and `agy`/`grok` in `setup-agy`/`setup-grok`) gets `tmuxSpawnEnv()`: `process.env` without `ORKNEX_SESSION_TOKEN`, `ORKNEX_AGENT_ID`, `ORKNEX_MCP_ENV_FILE`. Otherwise an MCP server that starts the first isolated tmux server via `agent_start` would seed that server's global environment, inherited by every later session, with its own agent's token. The same env is also stripped of secret-looking variables (names with `TOKEN`, `SECRET`, `PASSWORD`, `API_KEY`, `AUTH`, `COOKIE`, …, and `AWS_`/`GH_`/`GITHUB_`/`GITLAB_` prefixes) before the server starts; the CLI sign-in variables (`AGENT_CLI_AUTH_ENV`) and `SSH_AUTH_SOCK` are kept, `agentEnv.passthrough` adds exact names, and worktree setup `run` steps get no sign-in keys. The tmux server reads its environment once, so all agents must be stopped for a change to apply to an already-running server. |
| Claude setting sources | Claude launches with `--setting-sources user` by default (a repository's own `.claude/settings*.json` is not read); `claude.settingSources` (`user`, `user,project`, `user,project,local`) is the operator's opt-in, and a rule file cannot pass the flag itself. |
| Rule `env` | A rule's `env` map is rendered like args (same placeholders and path validation) and appended as `KEY=value` after `TERM=xterm-256color` in the `env` wrapper. Keys must match `^[A-Z_][A-Z0-9_]*$`; `TERM` and keys starting with `ORKNEX_SESSION_TOKEN`/`ORKNEX_AGENT_ID` are rejected (schema and `buildLaunchCommand`); values with newline/NUL, list placeholders, `forbiddenArgs` or auto-approval modes are rejected. |
| agy identity via env file | agy cannot take per-launch MCP servers, so `orknex setup-agy` (operator CLI only, audited, refused inside a managed agent shell) registers ONE static global `orknex` server (`agy mcp add orknex -- <node> <dist/mcp.js>`) and touches no other server. Each gemini agent is launched with `ORKNEX_HOME` + `ORKNEX_MCP_ENV_FILE=<its run file>`; agy passes its env to the server, which applies the identity-file checks above. The global entry is safe because it carries no identity: an agy session Orknex did not start runs the server unauthenticated and every tool returns `AUTH_REQUIRED`; calls need the per-agent token in a `0600` file. Messages to gemini agents are nudged only when `integrations.agyMcpRegistered` is true. |
| grok identity via env file | Same design through the shared registry in `src/core/global-mcp.ts`: `orknex setup-grok` (operator-only, audited) runs `grok mcp add orknex --scope user --transport stdio -e ORKNEX_MCP_ENV_FILE=${ORKNEX_MCP_ENV_FILE} -e ORKNEX_HOME=${ORKNEX_HOME} -- <node> <dist/mcp.js>` (literal `${VAR}` references, never `--scope project`), verifies with `grok mcp list`, touches no other server. Grok agents get both variables from the rule `env`; `autoAllowMcpTools` become `--allow MCPTool(orknex__<tool>)` pairs (`{{mcpAllowRuleArgs}}`, whole argv elements only). Nudged only when `integrations.grokMcpRegistered` is true. |
| muse per-run MCP | One `-c mcpServers.orknex=<JSON>` argv element built from validated paths (no quotes/backslashes/control chars) with `--identity-file <run file>` and `"env":{"ORKNEX_HOME":"${ORKNEX_HOME}"}`; session-only, nothing written to disk. Muse loads it only in a workspace the user already trusts; Orknex never passes `--trust-workspace`. |
| Prompt explanation is advice only | `explain.ts` output is display text beside the raw redacted prompt; the approval code, the answerable check and the key press never read it. The screen is untrusted, so "high" may come from any suspicious text and "low" only from one short read-only command in a fully visible Claude Bash box. |
| Roles | Names match `ROLE_NAME_RE` (no path can be formed); role files must be small regular files. Writes are operator-CLI-only and audited; agents pass a name to `agent_start`. The text travels as an inbox message, never argv or keystrokes, and changes no permission. |
| Reading outside `ORKNEX_HOME` for usage | `usage.ts` opens only `<claude config>/projects/<folder>/<recorded session UUID>.jsonl` (`O_NOFOLLOW`, regular file; symlinked folders skipped), reads appended bytes asynchronously (1 MB chunks, 256 MB per file at most) and keeps only message id, timestamp and token counts. The panel serves a cached result refreshed at most every 30 s, never parsing inside a request. Subagent transcripts and conversations started by `/clear` are not counted. |
| Operator-only settings | Two guards, both refuse with agent identity env (`ORKNEX_AGENT_ID`, `ORKNEX_SESSION_TOKEN`, `ORKNEX_MCP_ENV_FILE`) and none is an MCP tool. **`assertHumanTerminal`** covers the operator-only settings and actions `mode`, `telegram`, `retention`, `resume`, `attach`, `issue`, `review`, `worktrees clean`, `note add/remove`, `task add/done/cancel`, `approve`/`approvals`: identity env, the orknex `$TMUX` socket (for most of them), worker-pane ancestry and a terminal are all checked, and without a terminal the command is refused. **`assertNotWorkerShell`** covers `send`, `start`, `go`, `screen`, `stop`, `reconcile`, `audit`, `setup-agy`, `setup-grok`: it refuses inside the orknex `$TMUX` socket but needs no terminal, so the operator's root Claude session and scripts keep working. `stop --reason terminal_closed` (the close-window hook, where tmux exports `$TMUX`) is checked by process ancestry instead. Limit: an agent with an unrestricted shell on the same account (including a Claude agent in `auto`, where Claude Code's safety check is the only gate) can still edit `config.json`, read `telegram.env` or detach a process to fake a terminal. |
| Telegram outbound only | Only `sendMessage` at runtime (`getUpdates` only during setup). Bodies are fixed words plus agent name, CLI, duration or reset time. After the final failed attempt a job is closed (`sent_at` set, `last_error` `gave up: …`) instead of staying pending; a quiet flush also closes exhausted rows left by a crash, and `status` does not count them as pending. The token is only in `telegram.env`; request URLs are never logged. |
| Resume | A resume is a new row, id and token launched through `startAgent`, so every launch guard applies again; only the exact recorded session id is reopened; a screen showing a looser permission mode stops the agent; a mode not verified in time is persisted (`agents.resume_pending_mode`): no wake (reconcile, `agent_send`) and no task reaches that agent until reconcile sees the expected mode in the footer (audited `resume_verified`). |
| Panel diff | `GET /api/diff` runs git with hooks, fsmonitor, external diff, textconv and repository filters disabled, on a copy of the index; contents of sensitive files are never read into the answer; output is redacted and capped. |
| Mouse scroll | Sessions run with tmux `mouse on`; before any paste or key the manager leaves copy mode (`copy-mode -q`, sends nothing to the app). |
| Descendant-only stop | `isDescendant` recursive CTE ensures agents can stop only strict descendants (bottom-up cascade); self, siblings, and ancestors return `POLICY_DENIED`. |
| Inbox isolation & framing | Agent callers can only read/ack messages where `to_agent_id = caller.id`; `inbox_read` returns `untrusted: true` and `untrustedPeerDataNotice`. `to: "operator"` writes to `operator_messages`, readable/ackable only by the operator CLI. |
| History retention | Default: nothing is deleted. `orknex retention <7-3650>` (operator-only; config `retention.days`) deletes `audit_log` rows and acknowledged messages older than that; unread messages and a few audit actions are kept, and `maybePruneExpired` runs at most once a day (throttle row `retention_prune`) from the panel tracker and `status`. The agent CLIs' own conversation histories are never touched. |
| Secret redaction | `redactSecrets` runs on `messages.body`, `operator_messages`, `agent_runs.prompt_preview`, full `capturePane` text before slicing, `audit_log`, and JSONL logs. Patterns cover tokens, API keys, Bearer/Basic headers, `.env` secrets, PEM keys, AWS secret keys, Stripe `sk|rk|pk_live|test_`, Slack `xox*-`, Google `ya29.`, and `scheme://user:pass@host` URL credentials; a PEM private key that is cut off (no END line) is masked to the end of the text, and short passwords in key/value form are masked too. |
| MCP stdout hygiene | `createLogger` writes only to `process.stderr` and `orknex.jsonl`; `src/` contains zero `console.log` calls, keeping JSON-RPC framing intact. |

### Known limits

- **Control-file deny rules are Claude-only.** The deny rules that keep agents away from `~/.orknex/config.json`, `rules/` and `run/` are enforced by Claude's own permission system; the other CLIs rely on their own approval modes.
- **The codex read-only profile confines writes and network, not reads.** An agent started with it can still read files the operator account can read.
- **Sign-in keys are shared.** Agent CLI sign-in variables kept in the agent environment (`AGENT_CLI_AUTH_ENV`) are visible to every agent.
- **Arbitrary shell on the operator account is out of scope.** Such an agent can reach the tmux socket or fake a terminal (invariant 7); each CLI's command approval is the boundary there.
- **tmux 3.3 or newer** is required (verified on 3.3a and 3.4); `init` and agent start refuse an older version.

---

## 8. Data Model & Concurrency (SQLite WAL)

`openDatabase()` enforces `0700`/`0600` permissions and sets:
`PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;`

Tables across migrations `001`–`022`:
- `001_initial`:
  - `agents`: identity, `parent_id` tree, `depth`, `cli`, `cwd`, `tmux_session`,
    `token_hash`, `status`, partial unique `idx_agents_active_name` &
    `idx_agents_active_idem` (`WHERE status NOT IN ('stopped', 'dead')`),
    `last_state_at`, `last_woken_at`, `last_notified_at`.
  - `messages`: `from_agent_id`, `from_key` (`'operator'` or `from_agent_id`),
    `from_label`, `to_agent_id`, `body`, `redacted`, `status` (`pending`/`acked`),
    `wake_status`, `UNIQUE(from_key, to_agent_id, idempotency_key)` so reused
    agent names never collide on message idempotency keys.
  - `audit_log`: append-only record of every CLI/MCP action, failed auth
    attempt, and once-per-agent `runtime_exceeded_notified` markers.
- `002_worktree`: adds `worktree_path` and `worktree_branch` columns to `agents`.
- `003_operator_messages`: adds `operator_messages` (`from_agent_id`, `from_label`,
  `body`, `redacted`, `status`, `idempotency_key`) for `to: "operator"` replies.
- `004_agent_runs`: adds `agent_runs` (`id`, `agent_id`, `agent_name`, `cli`,
  `status`, `prompt_preview`, `started_at`, `ended_at`, `duration_sec`)
  populated by `panel.ts` (`syncAgentRuns`) to power the live
  `Runs` timeline without writing passive `audit_log` rows. A run opens
  after busy persists (start = first busy observation) and closes only after
  idle persists 5 s with no older unacked task (hard cap 90 s; end = first idle
  observation), so a slow model's idle-looking pause never splits one task.
  The `Tasks` tab is derived: each two-party conversation is walked once,
  oldest first. `agent_send replyTo` (migration `006`, `messages.reply_to` /
  `operator_messages.reply_to`) links an answer explicitly; otherwise a message
  from the operator or an ancestor is always a task, and an agent's message
  answers the OLDEST open task it received (not answered, not explicitly
  answered later, not acked before it); several open tasks mark it `ESTIMATED`.
- `005_scoped_agent_idempotency`: replaces the global active `idempotency_key`
  unique index with one scoped per caller (`COALESCE(parent_id, '')`), so two
  callers reusing the same `agent_start` key never receive each other's agent.
- `006_reply_to`: nullable `messages.reply_to` / `operator_messages.reply_to`
  (+ partial indexes), set by `agent_send replyTo` to link an answer to its task.
- `007_limits`: `agents.limit_notice` / `limit_seen_at` and
  `messages.cancelled_at` / `cancel_reason` (guarded nullable `ADD COLUMN`) for
  quota notices and cancelled tasks.
- `008_panel_indexes`: read-path indexes (`idx_messages_created`,
  `idx_operator_messages_created`, `idx_operator_messages_from`) so the panel's
  task flow, feeds and operator-inbox answers never full-scan.
- `009`, `010`: stop retry reason and `agents.approval_alerted_for` (one parent
  alert per stuck-approval episode).
- `011_notification_outbox`: queued phone notifications (`dedupe_key` unique,
  attempts, next attempt).
- `012_resume`: `agents.cli_session_id`, `launch_profile`, `end_reason`,
  `resumed_from`.
- `013_limit_hold`: `agents.limit_resets_at`, `limit_hold_attempts`,
  `limit_next_try_at`, `limit_gone_at` (no longer written).
- `014_worktree_base`: `agents.worktree_base_sha`, the commit an agent's own
  worktree started from (the base of the panel's diff).
- `015_project_root`: `agents.project_root`, the project key computed once at
  start (list, status, menu and panel group by it and never run git). Grouping
  keys on the root, not its folder name (same-named repos show `parent/name`);
  an older row without it whose cwd is `<repo>/.orknex-worktrees/<id>` is
  placed under `<repo>` by path.
- `016_tasks`: `tasks` and `task_deps` for `orknex task` (dependent tasks
  released through the inbox).
- `017_worktree_port`: `agents.worktree_port`, the `ORKNEX_PORT` given by
  `worktreeSetup` (live agents' ports are skipped; a resumed agent keeps it).
- `018_approval_claims`: one key press per approval prompt for `orknex
  approve` (claim per agent + prompt digest).
- `019_agent_start_reservations`: a start reserves its slot, name and
  idempotency key before any worktree, identity file or tmux session exists;
  the insert transaction removes it, a dead starter's row is dropped.
- `020_worktree_removals`: the reservation also records the start's cwd, and a
  worktree removal holds a marker taken together with the in-use check, so a
  removal and a start/resume into the same tree never interleave.
- `021_resume_pending_mode`: `agents.resume_pending_mode`, the mode an
  unverified resume must still show before it is woken or given tasks.
- `022_project_notes`: `project_notes` for `orknex note` and MCP `note_add`.

Upgrading: all migrations only add tables or columns, so processes still running
the previous build keep working on the migrated database. Restart `orknex ui` and
running agents to give them the new behavior. Do not run a previous build's
config-writing commands (`setup-agy`, `setup-grok`) afterwards:
they drop the newer `config.json` keys.

Concurrency rules:
- Write transactions (`startAgent` slot reservation, `sendMessage`,
  `reconcileAndWake`, `maybeNotifyApproval`) use `.immediate()` so SQLite acquires
  write locks up front (respecting `busy_timeout = 5000`) instead of failing
  with `SQLITE_BUSY` on WAL snapshot upgrades.
- `listAgents` fetches agents and unread counts in one `LEFT JOIN ... GROUP BY`
  query (no N+1). The `LIMIT` is applied active-first, then newest-first, and the
  page is shown oldest-first, so a long history never hides current agents.
- `ork <cli>` ties the agent to its terminal: `armStopOnClientClose` (`src/core/tmux.ts`) sets a per-session `client-detached` hook on the isolated tmux server that runs `orknex stop <agentId>` in the background with `--reason terminal_closed` (recorded in `audit_log` meta, distinguishing it from a manual stop) unless `@orknex_keep` is set (by the rebound `Ctrl+b d`) or another client is still attached (`#{session_attached}`). The stop command's output is discarded (`>/dev/null 2>&1`): tmux would otherwise print it into whichever pane is current and freeze typing there (view-mode). Arguments are only embedded when shell-safe (`buildStopOnCloseHook`); otherwise the hook is skipped, a Turkish warning goes to stderr and the agent keeps running. Arming also unbinds the default session-switch keys (`prefix` `(`, `)`, `s`, `w`, `L`) on the isolated server so a client cannot move to another agent's session, and always embeds the resolved absolute `ORKNEX_HOME`.
- `tmuxSpawnEnv` drops `TMUX_PANE`: a pane id from the operator's own tmux names a different pane on the
  orknex server, so a detach could run another session's stop-on-close hook and stop the wrong agent.
- `orknex stop --all` (operator-only, never exposed over MCP) first prunes dead
  tmux sessions (`pruneDeadAgents`, also run before every `start`), then
  cascade-stops every remaining active agent.
- A single unreadable pane (`probeAgentPane`) never aborts `list`/`send`/
  `reconcile`: the agent is marked dead if its session is gone, otherwise the
  message is stored as `deferred_busy` and nothing is typed.
- `orknex attach` closes the SQLite connection before spawning interactive
  `tmux attach`.

---

## 9. Known Trade-offs & Failure Modes

- **Screen-scraping fragility:** TUI updates to Claude Code, Codex CLI, or Gemini
  CLI can alter bottom chrome strings. Patterns are isolated in `rules/claude.json`,
  `rules/gemini.json` and `rules/grok.json` (`chromeLines: 4`), `rules/muse.json`
  (`chromeLines: 5`; muse auto-updates) and `rules/codex.json` / `rules/evren.json`
  (`chromeLines: 6`, evren reuses the codex patterns), covered by fixture
  tests, and fail safe to `waiting_approval` on unknown prompts.
- **No required background daemon:** Deferred wakes (`deferred_busy` -> `sent`)
  and `maxRuntimeSec` notifications advance when `agent_list`, `agent_send`, or
  `orknex reconcile` runs; `orknex ui` optionally runs an in-process background
  tracker (`agent_runs` + SSE live refresh) while open on `127.0.0.1`.
- **Approval pauses:** An agent in an asking mode pauses whenever it needs
  confirmation (e.g. `Bash`, `Edit`, `Write`, `agent_start`, `agent_stop`) until
  the operator approves (`orknex approve` or `attach`). Claude agents started by
  an agent run in `auto` by default and pause only where Claude Code's own safety
  check stops them (`orknex mode yardimci sor` restores asking).
