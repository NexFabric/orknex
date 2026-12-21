# Command reference

Every CLI command and MCP tool, with the JSON output format.

[Back to README](../README.md)

---

## CLI Command Reference

Every command except `attach` and `ui` supports `--json` for structured machine output:
- Success: `{ "ok": true, "requestId": "req_...", "data": { ... } }`
- Error (exits `1`): `{ "ok": false, "requestId": "req_...", "error": { "code": "...", "message": "..." } }`

Plain-text (non-`--json`) output, notifications and `--help` follow the language chosen in the menu (Turkish or English;
without a saved choice, your system locale decides). `--json` keys and values never change with the language.

| Command | Arguments & Flags | Purpose |
| --- | --- | --- |
| `ork <cli>` / `orknex go` | `<claude\|codex\|gemini\|grok\|muse\|evren> [name] [--model <id>] [--cwd <dir>] [--wt\|--worktree] [--worktree-branch <branch>] [--role <role>] [--no-attach] [--json]` | Quick launcher: auto-inits `~/.orknex`, auto-prunes dead tmux sessions, safely auto-allows safe project folders, auto-names (`orkagent<N>`, reusing stopped/dead names), starts, and attaches. **Closing the terminal window stops the agent**: closing the last terminal attached to the agent stops it, however it was attached (`ork attach` included); only `Ctrl+b` then `d` keeps it running. `--no-attach` never ties a terminal to the agent. |
| `orknex init` | `[--cwd <dir>] [--json]` | Create `~/.orknex/` (`0700`), `config.json` (`0600`), and SQLite DB. Defaults `--cwd` to current directory. |
| `orknex start` | `--cwd <dir> [--cli claude\|gemini\|codex\|grok\|muse\|evren] [--model <id>] [--name <name>] [--role <role>] [--worktree] [--worktree-branch <branch>] [--read-only [--web-domains <a,b>]] (read-only: claude and gemini only) [--idempotency-key <key>] [--json]` | Validate allowlist/limits and start an agent (optionally in an isolated git worktree). |
| `orknex list` | `[--include-stopped\|--all] [--limit <n>] [--no-reconcile] [--json]` | Reconcile live tmux states, trigger deferred wakes, and list agents with `unreadCount`, grouped under their project (the main repo of a worktree agent; `--json` adds `project` and `projectRoot`). `--no-reconcile` is a read-only listing (no reconcile, wake or stop). |
| `orknex status` | `[--watch] [--interval <sec>] [--include-stopped\|--all] [--json]` | Show live status view (with `--watch` auto-refresh and `waiting_approval` highlight; an approval row points to `ork approvals`). |
| `orknex roles` | `[list \| show <role> \| add [name] \| edit <role> \| remove <role>] [--json]` | List and manage agent roles; start with one via `--role <role>` on `ork <cli>`. See [Agent roles (Turkish guide)](rehber.tr.md#ajan-rolleri-ork-roles). |
| `orknex usage` | `[--json]` | Tokens per agent today and in the last 7 days, from local Claude, Codex and Grok records (Gemini: not measurable; Muse, Evren: not measured). See [Usage (Turkish guide)](rehber.tr.md#kullanım-hangi-ajan-ne-kadar-harcadı-ork-usage). |
| `orknex issue` | `<number\|url> [--cli <cli>] [--name <n>] [--role <r>] [--model <id>] [--wt\|--worktree] [--cwd <dir>] [--no-attach] [--json]` | Start an agent from a GitHub issue: reads it read-only with `gh issue view --json` (a URL must be exactly `https://github.com/<owner>/<repo>/issues/<n>`), starts the agent (name `issue-<n>`, branch `issue-<n>` with `--wt`) and delivers the issue through the inbox wrapped as `<untrusted-github-issue-<random hex>>` data (a fresh tag per message, so the issue text cannot fake its end). A CLI not wired to the inbox (gemini before `orknex setup-agy`, grok before `orknex setup-grok`) is refused before `gh` runs. Nothing is written to GitHub. Operator terminal only; audited as `issue_start` (never the body). Menu: More → Tasks → "Give a GitHub issue to an agent as a task" (shown only when `gh auth status` succeeds). |
| `orknex review` | `<id\|name> [--comment <path>:<line> "<text>" ...] [--interactive] [--json]` | Show the agent's worktree diff with a line-number gutter (`12` new side, `-7` removed line) and send line comments as ONE inbox message (never typed into the pane). Every reference is checked against the current diff first; one bad reference sends nothing. A hunk whose lines do not match its `@@` counts (a masked multi-line secret, a cut patch) is marked in the gutter and cannot be commented on. Operator terminal only; audited as `review_feedback` (count only). Menu: More → "Comment on changes" (shown while an agent is open). The web panel stays read-only. |
| `orknex task` | `add "<title>" --to <agent> [--after <id,...>] [--body <text>\|--body-file <path>] \| list \| done <id> \| cancel <id> [--json]` | Task dependencies: a task waits until every task it depends on is done, then its text goes to its agent through the inbox. A cancelled dependency blocks its dependents; a task for a stopped agent (or one not wired to the inbox, `AGENT_NOT_WIRED`) stays ready and is listed, and a verified `orknex resume` sends it to the resumed agent. A [quota handoff](configuration.md#usage-limits) keeps a transferred task sent under its new owner. If no eligible agent takes it, or its agent stops or dies, a cancelled pending delivery returns the task to ready. Cancelling a sent task withdraws its unread message and always sends the agent a short "cancelled" note (it may already have read it). `list` works anywhere; the rest is operator terminal only, audited (`task_add`, `task_done`, `task_cancel`, `task_sent`). Menu: More → Tasks. |
| `orknex note` | `[list \| add "<text>" \| remove <id>] [--json]` | Project notes for the current folder: every agent of the project reads them, wrapped as untrusted data. `list` works anywhere; `add` and `remove` are operator terminal only and audited (`note_add`, `note_remove`). Agents can also add one through the MCP tool `note_add`, which is never auto-allowed. Menu: More → Project notes. |
| `orknex worktrees` | `[clean] [--path <p>]... [--json]` | List agent worktrees (state, branch, clean/dirty, commits found on no other branch). `clean` removes only worktrees of stopped/dead agents (no live agent working inside them) that are clean, hold no git-ignored files other than `node_modules` and unchanged `worktreeSetup.copy` files, and whose commits (HEAD reflog included) exist on another local branch; the checks run again right before removal; everything else is kept with its reason. Never `--force`; a branch is deleted only with `git branch -d`. `clean` is operator terminal only, audited as `worktree_cleanup`. Menu: "Look at and clean up finished copies ({worktrees})" (the number of copies is filled in). |
| `orknex send` | `--to <id\|name\|operator> --body <text> --idempotency-key <key> [--json]` | Redact and store message in target's SQLite inbox (or `operator_messages` when `--to operator`); wake agent targets if `idle`. A message is stored even when its wake fails: the result carries the message id, `wakeStatus` (`deferred_busy` or `target_dead`) and `wakeError`, and the failure is audited as `agent_wake`. |
| `orknex inbox` | `[--as <id\|name>] [--limit <n>] [--json]` | Read pending messages for the **operator inbox** (omit `--as`) or inspect a specific agent's inbox (`--as <id\|name>`). Needs your own terminal: refused in agent panes and in processes without a terminal (the panel's `Messages` tab needs no command). Each message shows its delivery state (`cancelled` (withdrawn, never read), `read`, `delivered`, `waiting_busy`, `held_approval`, `target_gone`, `stuck` after `limits.stuckMessageSec`); `--json` adds `delivery`. |
| `orknex search` | `<text> [--limit <n>] [--json]` | Find past messages whose body contains the text (case-insensitive, literal, newest first, secrets redacted). Operator only: needs your own terminal, like `inbox`. |
| `orknex ack` | `--message-id <id> [--as <id\|name>] [--json]` | Mark a pending message as `acked` in the **operator inbox** (omit `--as`) or a specific agent's inbox (`--as <id\|name>`). |
| `orknex screen` | `<id\|name> [--lines <n>] [--passive] [--json]` | Capture tail lines of an active agent's tmux pane, redacted for secrets. `--passive` reads without status writes or dead marking. |
| `orknex stop` | `<id\|name> [--reason <reason>] \| --all [--json]` | Stop an agent (and cascade-stop active descendants bottom-up) or `--all` active agents, cleaning clean git worktrees. |
| `orknex resume` | `<id\|name> \| --all [--json]` | Reopen ended `claude`/`codex`/`gemini`/`grok` agents with their old conversation as new agents. Operator terminal only; see [Resume after a restart (Turkish guide)](rehber.tr.md#yeniden-başlatmadan-sonra-devam-ork-resume). A resumed agent is not woken, and its tasks wait as `RESUME_UNVERIFIED`, until its mode is confirmed (audited as `resume_verified`). |
| `orknex mode` | `[<root\|child> <manual\|auto>] [--json]` | Show or set the Claude permission mode for operator-started (`root`) / agent-started (`child`) agents. Default `root manual`, `child auto` (the Turkish words `ana`/`yardimci`/`sor`/`otomatik` also work); applies to agents started afterwards. Changing it needs your own terminal. See [Claude approval mode (Turkish guide)](rehber.tr.md#claude-onay-modu-ork-mode). |
| `orknex telegram` | `setup [--chat-id <id>] \| test \| off \| status [--json]` | Outbound-only phone notifications. Operator terminal only. See [Telegram notifications (Turkish guide)](rehber.tr.md#telegram-bildirimi-ork-telegram). |
| `orknex retention` | `[<days 7-3650>\|forever] [--json]` | Show or set how long history is kept (audit rows and read messages). Default: forever. A number deletes older rows, automatically at most once a day (from the `orknex ui` tracker and `status`); unread messages are never deleted. `ork retention forever` keeps everything again (the Turkish word `hep` also works). Config key `retention.days`; menu: Settings → History. Operator terminal only. See [History (Turkish guide)](rehber.tr.md#geçmiş-kayıtlar-ne-kadar-saklansın-ork-retention). |
| `orknex reconcile` | `[--json]` | Reconcile live tmux states, flush `deferred_busy` wakes, clean dead configs. |
| `orknex attach` | `<id\|name>` | Attach interactively to the agent's tmux session (`Ctrl+b` then `d` detaches). Operator only: needs your own terminal, refused inside agent panes. |
| `orknex approvals` | `[--json]` | List agents waiting for an approval: the redacted prompt box and a 6-character code. |
| `orknex approve` | `<id\|name> --code <code> [--deny] [--json]` | Answer that prompt without attaching (`1` / `Escape`), only if it is still exactly what you read. Operator only; see below. |
| `orknex audit` | `[--limit <n>] [--json]` | Print recent entries from `audit_log` (`1..1000`, default `50`). |
| `orknex setup-agy` | `[--remove] [--json]` | One-time, operator-only: register (add-or-update) the static `orknex` MCP server in agy's global list (`agy mcp add orknex -- <node> <dist/mcp.js>`), verify it with `agy mcp list`, and set `integrations.agyMcpRegistered`. `--remove` runs `agy mcp remove orknex` and clears the flag. Other agy servers are never touched; refused inside a managed agent shell. |
| `orknex setup-grok` | `[--remove] [--json]` | Same for grok: `grok mcp add orknex --scope user --transport stdio -e 'ORKNEX_MCP_ENV_FILE=${ORKNEX_MCP_ENV_FILE}' -e 'ORKNEX_HOME=${ORKNEX_HOME}' -- <node> <dist/mcp.js>` (user scope `~/.grok/config.toml`, never `--scope project`), verified with `grok mcp list`, sets `integrations.grokMcpRegistered`. `--remove` runs `grok mcp remove orknex --scope user`. Other grok servers are never touched; refused inside a managed agent shell. |
| `orknex ui` | `[--port <n>] [--no-open]` | Starts the read-only 127.0.0.1 Orknex Stage panel (default port 4321); prints and opens a private link; the plain URL answers 401; a new token at every start. See [Orknex Stage](#orknex-stage) below. |

### Orknex Stage

`orknex ui` prints and opens a private access link `http://127.0.0.1:<port>/?k=<token>`. The token is new at every start
and kept only in memory; the link sets a `SameSite=Strict` cookie, and without it the page answers 401 and `/api/*` is
refused. Cross-site requests to `/api/*` are refused too (opening the page from a link is allowed).

- **Header:** the "Menu" button opens a list with a button that copies `orknex stop --all` (also: show stopped agents, pause animation).
- **Stage:** the orchestrator occupies the central station, with up to six agents around it; additional agents appear in
  the team list. Desk nameplates show the desk number and the full name (cut with `…` only when it does not fit); only
  occupied desks appear. CLI colors and accessories stay fixed. Project, role, branch and run times are under Details.
- **Right column:** one plain line about the selected agent; collapsed task rows (open tasks first, then the 5 newest
  under "Answered", older ones behind "show older (N)"; unmasked tasks show a short heading, with the full instruction
  inside); tabs Tasks / Changes / Messages (Runs and Audit log under "More"); the live terminal and technical details
  stay closed until opened.
- **Approval strip:** shows the selected waiting agent's question (otherwise the oldest pending one). Its main copy button
  gives `orknex approve <name> --code <code>` (or `orknex approvals` when there is no code), with attach as a second
  button. The panel itself never acts: it stays read-only.
- **State:** the tab title shows "(N) Approval needed" while agents wait for approval, and a "Stale data" or
  "Disconnected" state replaces a false "Live" when data stops.

**Operator-only commands.** These refuse to run inside an agent pane or with an agent identity in the environment, and
every Claude agent's Bash tool is denied them at launch: `send`, `start`, `go` (and bare `ork <cli> <name>`), `screen`,
`stop`, `reconcile`, `audit`, `setup-agy`, `setup-grok`, `retention`, plus `mode`, `telegram`, `resume`, `attach`, `issue`,
`review`, `worktrees clean`, `note add|remove`, `task add|done|cancel` and `approve`. Agents use the MCP tools below
instead. An unknown command prints one short line with a "did you mean" hint instead of the full help. `init` and agent
start refuse a `tmux` older than 3.3, and a missing agent CLI is reported (`<cli> was not found…`) instead of a window
that closes at once.

---

## MCP Tools Reference (for Managed Agents)

Orknex wires `orknex-mcp` into spawned **`claude`** agents via `--mcp-config` and
into **`codex`** agents via session-scoped `-c mcp_servers.orknex.*` overrides
(nothing is written to `~/.codex/config.toml`). Both receive the wake nudge and
can call `inbox_read` / `inbox_ack` / `agent_send` / `agent_list` /
`agent_screen`. **`gemini`** (`agy`) agents are wired the same way after the
one-time `orknex setup-agy` (see below); until then `agent_send` to them stores
the message with `wakeStatus: "not_attempted"` plus a `note` that says to run
`orknex setup-agy`, and never nudges them. **`grok`** agents work like agy:
messages are only stored (note: run `orknex setup-grok`) until the one-time
`orknex setup-grok`. **`muse`** agents get the server per run through one
session-only `-c mcpServers.orknex={...}` override (nothing is written to
disk), so no setup is needed — but Muse loads `-c` MCP servers only in a
workspace you already trust in Muse (`~/.config/muse/trust.json`); Orknex never
passes `--trust-workspace`, so in an untrusted folder Muse shows its own trust
flow (the agent waits for you) and the orknex tools are missing until trusted.
**`evren`** agents are codex agents (same binary, same `-c mcp_servers.orknex.*`
wiring), so they are woken right away with no setup.

Known and harmless: an `evren` codex pane shows `⚠ 2 warnings`. Codex cannot read the
gateway's model list ("failed to refresh available models") and does not know the model
("Unknown model … fallback model metadata"); it then runs on fallback metadata with the
context window orknex passes. They are not silenced on purpose: that would need a codex
`model_catalog_json` whose schema is tied to the codex version.

### MCP tools

| Tool | Inputs | Behavior |
| --- | --- | --- |
| `agent_start` | `{ cwd, cli?, name?, idempotencyKey?, worktree?, model?, role?, readOnly?, webDomains? }` | Spawn a child agent (`depth = caller.depth + 1`, `cli`: `claude\|gemini\|codex\|grok\|muse\|evren`; `model` for `claude`, `gemini` and `evren`) inside `allowedDirs` and, for an agent caller, inside its own project (`OUTSIDE_PROJECT` otherwise, also when a planted `.git` gitdir file would resolve the child to another project; read-only-profile agents are refused). `webDomains` is operator-only (an agent passing it gets `POLICY_DENIED`). |
| `agent_list` | `{ includeStopped?, limit? }` | Reconcile live states and list managed agents + unread counts. An agent sees only itself, its parent, its descendants and agents of its own project (other projects' agents are not listed). |
| `agent_send` | `{ to, body, idempotencyKey, replyTo? }` | Send a redacted message to an active agent inbox (safe-waking if `idle`) or to `to: "operator"` (`operator_messages`). Reaches only the operator, itself, its parent, its descendants and agents of its own project; any other target answers `AGENT_NOT_FOUND`, the same as an unknown name. Reusing an `idempotencyKey` with a different body is refused (`VALIDATION_ERROR`). `replyTo` = the `messageId` you are answering (must be a message that recipient sent you); it links the answer to its task in the panel's `Tasks` tab. Reusing an `idempotencyKey` with a different `replyTo` is refused. A message is stored even when its wake fails (see `orknex send`). |
| `inbox_read` | `{ limit? }` | Read pending messages addressed to **this agent only** (`untrusted: true`). |
| `inbox_ack` | `{ messageId }` | Acknowledge a message belonging to **this agent only**. |
| `note_add` | `{ body }` | Add a project note that every later agent of the project sees (untrusted data). Agents that ask you before running tools only: Claude in `manual` mode, Codex, Gemini, Evren (not read-only agents; Grok and Muse are refused); never auto-allowed. |
| `agent_screen` | `{ agent, lines? }` | Read redacted terminal tail lines and classified status of an active agent: the caller itself, its parent or a descendant (`POLICY_DENIED` otherwise). |
| `agent_stop` | `{ agent }` | Bottom-up cascade-stop a **strict descendant** of this agent (`POLICY_DENIED` otherwise). |
