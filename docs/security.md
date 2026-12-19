# Security model

Safety guarantees, the per-CLI safety model and how approval prompts are handled.

[Back to README](../README.md)

---

## Safety Guarantees

- **Approvals ON by default:** Launches `claude` with explicit
  `--permission-mode manual` or `auto` as chosen with `ork mode` (rejecting
  `--dangerously-skip-permissions`, `bypassPermissions`, `dontAsk`, `acceptEdits`), launches `codex` with
  `-a on-request -s workspace-write` (rejecting bypass/never/full-access flags),
  blocks auto/yolo flags on `gemini`/`agy`, launches `grok` with
  `--permission-mode default` (overriding a global `always-approve` in
  `~/.grok/config.toml`; rejecting `--always-approve`, `--yolo` and every other
  mode) and `muse` with `--approval-mode untrusted` (rejecting `--yolo`,
  `--disable-approval`, `--disable-sandbox`, `--trust-workspace`, `never`).
  `evren` runs the same `codex` binary under the same codex guard plus a
  provider pin (see "Evren agents" below).
  See "Safety model per CLI" below: grok and muse do not ask before every
  action the way claude's manual mode does.
- **Zero raw terminal injection:** Message bodies are stored in SQLite, never
  typed into a terminal. Only the manager sends a fixed static wake nudge, and
  only when the target is verified `idle`.
- **Approval & runtime protection:** When an agent is paused on a prompt
  (`waiting_approval`), Orknex never touches its terminal and notifies you via
  macOS notification so you can inspect and approve manually. Runtime-exceeded
  alerts fire **at most once per agent** (default `maxRuntimeSec`: `28800` / 8h).
- **Tmux isolation:** All agents run on a dedicated tmux socket (`tmux -L orknex`),
  leaving your personal tmux sessions completely untouched.
- **Least-privilege identity:** Each agent gets an ephemeral
  `ork_` token injected only into its MCP server config
  (`~/.orknex/run/<id>.mcp.json`, `0600`), verified via SHA-256 +
  `timingSafeEqual`. Agents can only read/ack their own inbox and stop their own
  strict descendants.
- **Allowlist & redaction:** Working directories are `realpath`-checked against
  `allowedDirs` (and `ork` / `go` refuses sensitive dirs like `/`, `$HOME`,
  `~/.ssh`, `~/.gnupg`, `~/.aws`, `~/.config`, `~/.orknex`). Secrets (`ork_`,
  `sk-ant-`, `sk-`, `gh*_`, `AKIA`, `AIza`, JWT, Bearer/Basic headers, env
  secrets, PEM private keys) are redacted in messages, screen captures, audit
  logs, and JSONL logs.

---


### Safety model per CLI

| CLI | Launch | What still asks you |
| --- | --- | --- |
| `claude` | `--permission-mode manual` or `auto` (`ork mode`) | `manual`: every tool call outside `autoAllowMcpTools`. `auto`: only what Claude Code's own safety check stops. |
| `codex` | `-a on-request -s workspace-write` | Commands outside the workspace sandbox / network, MCP tools outside the allowlist. |
| `gemini` (`agy`) | `--settings {toolPermission:"strict",agentMode:"",allowNonWorkspaceAccess:false}` | Tool calls per agy's strict mode. |
| `grok` | `--permission-mode default` | grok's **auto-review**: safe actions (workspace edits, `curl`) run without a prompt; destructive or risky ones (e.g. `rm README.md`) stop on an approval screen. Approvals are not "every action". |
| `evren` | Same as `codex` (`-a on-request -s workspace-write`) + pinned Evren provider/model | Same as `codex`. |
| `muse` | `--approval-mode untrusted` (sandbox ON) | **Sandbox-bounded autonomy**: workspace writes and sandboxed shell commands run without a prompt; anything escaping the sandbox (e.g. writing to `$HOME`) stops on "Would you like to run the following command?". |

Orknex never answers any of these prompts (it sends no keystrokes while an
agent is `waiting_approval`), including grok's "Do you trust the contents of
this directory?" screen.

Further launch limits: `codex` and `evren` accept only `-c` overrides on a fixed allowlist, and `--add-dir`, `-p` and
`--profile` are refused outside the read-only profile. Claude launches with `--setting-sources user`, so a repository's own
Claude settings are ignored unless you set `claude.settingSources`. Agents do not inherit secret-looking environment
variables (see `agentEnv.passthrough` under Configuration). Redaction also covers cut-off private keys and short passwords.

**Parent alert for a stuck approval.** When a child agent stays in `waiting_approval` for 20 seconds
(`limits.approvalAlertSec`, default 20), its parent *agent* gets ONE system message from `orknex` (agent name,
cli, how long, the first prompt line from the redacted screen, labelled untrusted); the normal wake mechanism wakes
the parent when it is idle. It is sent again only after the child left `waiting_approval` and re-entered it. An
operator parent keeps today's behaviour (panel + notification). The alert never answers the prompt.

**Read-only analysis profile (operator decision, 2026-11-26).** `orknex start --read-only [--web-domains a.com,b.com]`
(MCP `agent_start` `readOnly` / `webDomains`), `claude`, `gemini` and `codex` only (`grok` is refused, see below).
The approval mode stays (`manual` / `request-review`); Orknex only pre-allows a generated, validated list:

| CLI | Runs without a prompt | Denied |
|---|---|---|
| `claude` | `Read(//<cwd>/**)` (also Grep/Glob), `Read`/`Edit(//<outDir>/**)`, `WebSearch`, `WebFetch(domain:<d>)` | `Bash`, `NotebookEdit`, `Edit(//<cwd>/**)` (covers Write) |
| `gemini` | `read(<cwd>)`, `read(<outDir>)`, `write_file(<outDir>)`, `read_url(<d>)` (agy matches a directory only in this bare form) | `command(*)`, `write_file(<cwd>)`, `mcp(<server>/*)` for every other agy MCP server (agy deny beats allow) |

| `codex` | Launches `-a never -s workspace-write -C <outDir>` with `sandbox_workspace_write.{network_access=false, writable_roots=[], exclude_slash_tmp=true, exclude_tmpdir_env_var=true}`: nothing prompts, escalations fail inside the sandbox, only `outDir` is writable, no network (`webDomains` refused); the repo stays readable, name its path in the task | repo writes, network, anything outside the sandbox |

`outDir` is `~/.orknex/out/<agentId>` (outside the repo, `0700`, returned by `start`); domains are plain hostnames
(max 10, no wildcards). Anything else (reads outside the cwd, other domains) still prompts the human.

**Why no read-only profile for `grok`** (checked live on the installed grok, 2026-11-26): `--permission-mode dontAsk`
refuses shell commands instead of prompting, but grok's file-edit tool still writes anywhere (outside the cwd and
outside an `Edit(...)` allow rule), and its `--sandbox` profiles cannot name a custom report directory without a global
`sandbox.toml`. There is no safe way to limit writes without prompts, and the bypass flags stay forbidden, so
`agent_start readOnly` is refused for grok. Grok reviewers can stall on approval prompts: give them read/grep-only
tasks (the parent alert above tells the orchestrator when one is stuck), or use claude/codex/gemini for read-only reviews.

Identity: Claude passes `ORKNEX_AGENT_ID` / `ORKNEX_SESSION_TOKEN` to the MCP
process from the `0600` run file. Codex only gets the run file's path
(`dist/mcp.js --identity-file <home>/run/<agentId>.mcp.json`, or
`ORKNEX_MCP_ENV_FILE`), so the token is never in an argv or a process
environment listing; the server accepts the file only if it is a regular file
(no symlink) owned by the current user, mode `0600`, named `ag_<id>.mcp.json`
and located directly in `<ORKNEX_HOME>/run/`. agy gets the same path through
`ORKNEX_MCP_ENV_FILE` (rule `env`). grok gets it through `ORKNEX_MCP_ENV_FILE` too; muse through
`--identity-file` inside its `-c` override (muse does not pass its own
environment to MCP children, so only `ORKNEX_HOME` is forwarded, as a
`${ORKNEX_HOME}` reference). For codex, each entry in
`permissions.autoAllowMcpTools` becomes
`-c mcp_servers.orknex.tools.<tool>.approval_mode="approve"`; every other tool
still asks the operator.

| Tool | Inputs | Behavior |
| --- | --- | --- |
| `agent_start` | `{ cwd, cli?, name?, idempotencyKey?, worktree?, model?, role?, readOnly?, webDomains? }` | Spawn a child agent (`depth = caller.depth + 1`, `cli`: `claude\|gemini\|codex\|grok\|muse\|evren`; `model` only for `evren`) inside `allowedDirs` and, for an agent caller, inside its own project (`OUTSIDE_PROJECT` otherwise, also when a planted `.git` gitdir file would resolve the child to another project; read-only-profile agents are refused). `webDomains` is operator-only (an agent passing it gets `POLICY_DENIED`). |
| `agent_list` | `{ includeStopped?, limit? }` | Reconcile live states and list managed agents + unread counts. An agent sees only itself, its parent, its descendants and agents of its own project (other projects' agents are not listed). |
| `agent_send` | `{ to, body, idempotencyKey, replyTo? }` | Send a redacted message to an active agent inbox (safe-waking if `idle`) or to `to: "operator"` (`operator_messages`). Reaches only the operator, itself, its parent, its descendants and agents of its own project; any other target answers `AGENT_NOT_FOUND`, the same as an unknown name. Reusing an `idempotencyKey` with a different body is refused (`VALIDATION_ERROR`). `replyTo` = the `messageId` you are answering (must be a message that recipient sent you); it links the answer to its task in the panel's `Görevler` tab. Reusing an `idempotencyKey` with a different `replyTo` is refused. |
| `inbox_read` | `{ limit? }` | Read pending messages addressed to **this agent only** (`untrusted: true`). |
| `inbox_ack` | `{ messageId }` | Acknowledge a message belonging to **this agent only**. |
| `note_add` | `{ body }` | Add a project note that every later agent of the project sees (untrusted data). Claude agents launched in `manual` mode only; never auto-allowed. |
| `agent_screen` | `{ agent, lines? }` | Read redacted terminal tail lines and classified status of an active agent: the caller itself, its parent or a descendant (`POLICY_DENIED` otherwise). |
| `agent_stop` | `{ agent }` | Bottom-up cascade-stop a **strict descendant** of this agent (`POLICY_DENIED` otherwise). |

---


## Handling Approval Prompts (`waiting_approval`)

When an agent hits a permission or workspace trust prompt:
1. `orknex list --json` shows `"status": "waiting_approval"`.
2. Any `agent_send` targeting that agent stores the message safely in SQLite
   with `"wakeStatus": "blocked_approval"`, sends **zero keystrokes** to tmux,
   and triggers a macOS notification.
3. Either answer it without attaching:
   ```bash
   orknex approvals                         # shows the prompt box and a code
   orknex approve <name> --code <code>     # or add --deny
   ```
   The key (`1` / `Escape`) is pressed only if the prompt is still byte-identical
   (code bound to the agent, full digest re-checked) and ends in one numbered menu
   whose row 1 is a one-time `Yes` (exactly `Yes`, `Yes, proceed`, `Yes, allow once`, `Yes, allow access`, `Yes, allow tool call` or `Yes, just this once`; a first row granting a standing permission, such as don't ask again / always / switch to / auto mode / session-wide, is refused) with a `No` row; anything else stays for `attach`. Session-wide, "trust this folder" and "remember" answers must be given in the agent's own window (`ork attach <name>`). The
   command is refused inside worker sessions (process ancestry, then the
   terminal; fail-closed), every Claude agent's Bash tool is denied it at launch,
   and from the root orchestrator's own Claude Code (`! …`) it works only while
   that session is in **manual mode**. Audited as `operator_approve`.
   In `ork ui` the approval strip shows the selected waiting agent’s question (otherwise the oldest pending one); its main copy
   button gives the `orknex approve <name> --code <code>` line (or `orknex approvals`
   when there is no code) — paste it into a separate terminal. Attach is a second
   button; attaching and answering by hand is the manual fallback:
   ```bash
   orknex attach <name>
   ```
   The menu (right above its buttons), `ork approvals` and the panel show a plain sentence and a risk
   level (Düşük / Dikkat / Yüksek) with the prompt. **Türkçe:** bu yalnızca bir tavsiye; hiçbir şeyi onaylamaz,
   asıl soru hep altında durur. Emin olunamayan her şey "Dikkat" olur. It is computed by local
   rules (`src/core/explain.ts`, no model, no network), never changes what can be approved, and
   says "low" only for one short read-only command in a fully visible Claude Bash prompt.
4. Detach with `Ctrl+b` then `d`. Next time `orknex list` or `orknex reconcile`
   runs (once the agent returns to `idle`), pending messages with
   `wake_status` `deferred_busy` **or** `blocked_approval` are re-delivered with
   one wake nudge. A message whose nudge was skipped by `wakeDebounceSec` also
   stays `deferred_busy` until a later reconcile nudges it.

---

