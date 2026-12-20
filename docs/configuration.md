# Configuration and setup

Per-agent setup (Evren, agy, grok), the config file, usage limits and custom CLI rules.

[Back to README](../README.md)

---

## Configuration file (`~/.orknex/config.json`)

Set `ORKNEX_HOME` to override `~/.orknex`.

This sample shows many keys; `ork init` writes only the basic ones. `language` and `retention` are normally set from the menu.

```json
{
  "version": 1,
  "tmuxSocket": "orknex",
  "allowedDirs": [
    "/path/to/your/project"
  ],
  "limits": {
    "maxAgents": 4,
    "maxDepth": 2,
    "maxRuntimeSec": 28800,
    "onRuntimeExceeded": "notify",
    "maxMessageBytes": 16384,
    "maxScreenLines": 200,
    "wakeDebounceSec": 2,
    "approvalAlertSec": 20,
    "stuckMessageSec": 600,
    "maxMessagesPerMinute": 30
  },
  "permissions": {
    "autoAllowMcpTools": [
      "mcp__orknex__inbox_read",
      "mcp__orknex__inbox_ack",
      "mcp__orknex__agent_list",
      "mcp__orknex__agent_screen",
      "mcp__orknex__agent_send"
    ]
  },
  "notifications": {
    "macos": true,
    "debounceSec": 60,
    "onDone": true,
    "doneMinBusySec": 60
  },
  "worktreeSetup": {
    "/path/to/your/project": {
      "copy": [".env.local"],
      "run": [["npm", "ci"]],
      "port": true
    }
  },
  "worktreeSetupPortRange": [41000, 41999],
  "worktreeSetupTimeoutSec": 600,
  "defaultCli": "claude",
  "language": "tr",
  "claude": { "settingSources": "user" },
  "agentEnv": { "passthrough": [] },
  "retention": { "days": 90 },
  "integrations": {
    "agyMcpRegistered": false,
    "grokMcpRegistered": false
  }
}
```

Notes:
- **Ranges (validated on load):** `tmuxSocket` only letters, digits, `.`, `_`, `-`; `limits.maxAgents` ≥ 1; `limits.maxDepth` ≥ 0;
  `limits.maxMessagesPerMinute` 1–10000; `worktreeSetupTimeoutSec` 1–7200; `worktreeSetupPortRange` two ports from 1024 to 65535
  with `from` ≤ `to`; `worktreeSetup` per repo: at most 100 `copy` entries and 50 `run` steps of at most 200 arguments, each up
  to 8192 characters. `defaultCli` is currently informational (the CLI is always chosen at start). `notifications.telegram.enabled`
  is written by `ork telegram`, not edited by hand.
- **`allowedDirs`:** Add every project directory agents are permitted to run in.
  Symlinks escaping these directories and `..` traversals are rejected.
- **`permissions.autoAllowMcpTools`:** An allowlist. Only the exact names
  `mcp__orknex__inbox_read`, `inbox_ack`, `agent_list`, `agent_screen`,
  and `agent_send` are accepted; anything else (wildcards,
  `Bash(...)`, `Edit`, `Write`, the bare `mcp__orknex`, `agent_start`,
  `agent_stop`) is rejected and always stays under manual approval. Set to `[]`
  to require approval for every MCP call.
- **`limits.onRuntimeExceeded`:** `'notify'` alerts the operator **at most once
  per agent** after `maxRuntimeSec` (default `28800`s / 8h); `'stop'`
  automatically cascade-stops expired agents on reconcile.
- **`integrations.agyMcpRegistered`:** Set only by `orknex setup-agy`
  (default `false`; older config files without it keep working). While false,
  gemini agents are never nudged.
- **`integrations.grokMcpRegistered`:** Set only by `orknex setup-grok`
  (default `false`). While false, grok agents are never nudged.
- **`notifications.onDone` / `doneMinBusySec`:** "Done" notification (macOS and Telegram) when an agent
  goes straight from busy to idle after at least `doneMinBusySec` (default 60). Not after an approval prompt, a
  usage-limit stop, or for stopped/dead agents. It never uses up the approval alert's debounce slot. The body
  holds only name, CLI, event and duration.
- **`notifications.macos`:** desktop alerts through `osascript`; the default is `true` only on macOS (`false` on Linux).
- **`language`:** `"tr"` or `"en"`, set by the menu. When none is saved, the UI follows the locale (`LC_ALL`, `LC_MESSAGES`,
  `LANG`): `tr*` gives Turkish, anything else English.
- **`claude.settingSources`:** which Claude Code settings files a Claude agent reads: `"user"` (default: a repository's own
  `.claude/settings*.json` is ignored), `"user,project"` or `"user,project,local"`. Applies to agents started afterwards.
- **`permissions.claudeMode`:** `{ "root": "manual|auto", "child": "manual|auto" }`, set with `ork mode` (default: agents you start `manual`, agents they start `auto`). Applies to agents started afterwards; changing it is refused inside any agent shell and audited as `mode_change`.
- **`agentEnv.passthrough`:** exact environment variable names an agent may inherit. Secret-looking variables (names with
  `TOKEN`, `SECRET`, `PASSWORD`, `API_KEY`, `AUTH`, `COOKIE` and similar, or starting with `AWS_`, `GH_`, `GITHUB_`,
  `GITLAB_`) are stripped before the orknex tmux server starts; the CLI sign-in
  variables (`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY`, `XAI_API_KEY` and the like) and `SSH_AUTH_SOCK` are
  kept, and those sign-in keys are therefore visible to every agent. Worktree setup `run` steps get none of the sign-in
  keys. The tmux server reads the environment once: stop all agents so it restarts for a change to apply.
- **`retention.days`:** absent = history is kept forever (default); `7`–`3650` deletes audit rows and read messages
  older than that, at most once a day. Set it with `ork retention` or the menu (Settings → History), not by hand.
- **Concurrent changes:** a config change made while another command is saving waits up to 5 s for `config.json.lock`, then fails with "being changed by another command".
- **`limits.stuckMessageSec`:** a message still unread after this many seconds (default 600) is shown as
  stuck in `inbox`, `status` and the panel.
- **`worktreeSetup`:** setup of a fresh `--worktree`, keyed by the repo root. It lives **only in this operator
  config** and is never read from the repository, so a cloned repo cannot run commands on your machine. Keys must
  be inside `allowedDirs`. `copy`: relative regular files from the main checkout (no `..`, `.git` or symlinks on
  either side; contents never logged). `run`: argv arrays, no shell, one time budget
  (`worktreeSetupTimeoutSec`), agent tokens and every `ORKNEX_*` variable removed from the environment, output
  written to private temp files (a process a step leaves running in the background does not hold the start) and
  redacted into the log; on timeout the step's whole process group is killed (a descendant that starts its own
  session survives). `port`: a free port from `worktreeSetupPortRange` (free on 127.0.0.1, ::1 and both wildcard
  addresses, and not held by a live agent), given to the agent and the run steps as `ORKNEX_PORT`; a resumed agent
  gets the same port back. A failure stops the start and **keeps** the worktree for inspection; audited as
  `worktree_setup` with the worktree path and branch. Setup runs synchronously, so a long step also holds the
  command (or MCP call) that started the agent.

---

## One-time setup (agy, grok)

### agy

agy cannot take an MCP server per launch (`--settings` rejects `mcpServers`), so
the operator registers ONE static server once:

```bash
orknex setup-agy          # agy mcp add orknex -- <node> <repo>/dist/mcp.js
orknex setup-agy --remove # undo (agy mcp remove orknex)
```

The global entry holds no identity. Each managed agy agent is launched with
`ORKNEX_HOME` and `ORKNEX_MCP_ENV_FILE=<home>/run/<agentId>.mcp.json` in its
environment; agy passes its environment to the MCP server, which loads the
identity from that `0600` file. Any agy session that Orknex did not start runs
the server without identity, and every tool call returns `AUTH_REQUIRED`.
Re-run `orknex setup-agy` after moving the repo or changing Node (it updates
the entry). Agents started before the setup need a restart.

### grok

grok has no per-session MCP flag either, so the same design applies:

```bash
orknex setup-grok          # grok mcp add orknex --scope user ... -- <node> <repo>/dist/mcp.js
orknex setup-grok --remove # undo (grok mcp remove orknex --scope user)
```

The entry's env values are literal `${ORKNEX_MCP_ENV_FILE}` / `${ORKNEX_HOME}`
references that grok expands at launch from its own environment (grok also
passes its environment to the MCP child); each managed grok agent is launched
with both variables set by the rule `env`. Other grok sessions get
`AUTH_REQUIRED`. Each `permissions.autoAllowMcpTools` entry becomes
`--allow MCPTool(orknex__<tool>)` on the launch; nothing else is allowed.

---

## Evren agents (optional: Codex harness on an OpenAI-compatible gateway)

This provider is optional and off unless its env file exists (see **Credentials** below). No account or key is built in;
the default model list is in `src/core/evren.ts`. Evren is an OpenAI-compatible gateway; any such provider works
the same way.

`ork evren [name] [--model <id>]` (or `orknex start --cli evren --model <id>`,
MCP `agent_start` with `cli: "evren", model`) launches the `codex` TUI with its
normal approvals and sandbox (`-a on-request -s workspace-write`), but the model
is served by the **Evren LLM Gateway** (OpenAI-compatible, Responses API)
instead of OpenAI. Everything is passed as session-only `-c` overrides; nothing
is written to `~/.codex`.

- **Credentials:** `~/.config/evren/env` (or `ORKNEX_EVREN_ENV_FILE`) with
  `EVREN_BASE_URL=https://...` and `EVREN_API_KEY=...` (`export` and quotes are
  fine; the file is parsed, never sourced). It must be a regular file owned by
  you, readable by owner only (`chmod 600`). The base URL must be
  `https://` with a plain host (no credentials, query or fragment).
- **Secret model:** the key is never in argv, the tmux/agent environment, rules,
  `audit_log`, logs or screens. The provider override is
  `auth={command="<node>",args=["<dist/cli.js>","evren-key"]}`: Codex runs the
  internal `orknex evren-key` command and uses its stdout as the bearer token.
  `evren-key` prints only the key, refuses a terminal stdout, refuses inside a
  shell carrying an orknex agent identity, and writes errors as one non-secret
  line to stderr (exit 1). It writes no audit entry.
- **Models** (tool-capable on Evren): `deepseek-v4.1-flash` (**default**), `glm-5.3`,
  `qwen3.8-flash-next`, `gemma-4-31b`, `qwen3-vl-30b`. Codex has no metadata
  for these ids, so Orknex also passes `model_context_window` and
  `model_auto_compact_token_limit` (80% of the window) from a static table;
  another well-formed id (`^[a-z0-9][a-z0-9._-]{0,39}$`) is accepted with a
  131072-token window.
- **Default model:** set `"integrations": { "evrenModel": "glm-5.3" }` in
  `~/.orknex/config.json` (absent = `deepseek-v4.1-flash`); `--model` overrides
  it per launch. `--model` is rejected for every other CLI.
- **Data leaves the machine:** Evren is a third-party gateway (evren-llmapi).
  Prompts, file contents and tool output the agent
  reads are sent to it. Never use `evren` agents on secrets, credentials or
  customer data.
- If the env file, base URL or key is missing, `agent_start` fails with a
  `VALIDATION_ERROR` before anything is launched.

---

## Usage limits

Keep `orknex ui` running for continuous monitoring. The tracker and normal reconcile calls
confirm a recognized CLI quota banner after 5 seconds outside busy mode. This includes agy's
individual quota warning above its error ID and running subagents. The operator inbox and macOS
notification report the limit and any automatic transfers. Telegram, when enabled, receives
the agent name, CLI, fixed event and optional validated reset time or countdown.

Orknex moves unanswered pending requests to idle workers with a different CLI, the same project
and parent, compatible read-only access, a wired inbox and no visible quota or approval prompt.
The same working directory is preferred. Both workers can also be roots. A target must have no live children or pending messages. No new process is started. The original sender, task
dependencies and delivery key are preserved, so a second limit can move the job onward without
cycling back. Only inbox work moves, not conversation history or local files. Acknowledged
messages, replies and internal notifications are never forwarded. With no eligible target,
the original cancellation rules apply. Tracked tasks return to ready for delivery on recovery,
and senders are told about undelivered requests. New messages to a limited agent are refused
until its banner disappears.

Stopping an agent (or its session dying) also cancels the tasks it never finished: senders are told, you get a
note for the tasks you gave it, and the panel shows `CANCELLED · AGENT CLOSED`.

---

## Custom CLI rules

Default rules live in [rules/claude.json](../rules/claude.json),
[rules/gemini.json](../rules/gemini.json),
[rules/codex.json](../rules/codex.json), [rules/grok.json](../rules/grok.json),
[rules/muse.json](../rules/muse.json) and [rules/evren.json](../rules/evren.json). To customize patterns or prompts
without modifying the repo, copy them to `~/.orknex/rules/<cli>.json`.

Orknex enforces programmatic launch guardrails even with custom overrides:
- Any argument matching `forbiddenArgs` is rejected with `POLICY_DENIED`.
- For `claude`, `--permission-mode` must be `manual` or `auto`.
- For `codex`, `-a on-request -s workspace-write` is mandatory (rejecting bypass/never/full-access flags); the only exception is the read-only profile, where Orknex itself builds `-a never` + `-C <outDir>` + the generated `sandbox_workspace_write.*` overrides and the guard requires exactly that set and refuses `--add-dir`.
- For `gemini` (`agy`), `--dangerously-skip-permissions`, `--mode=auto`, `--mode=accept-edits`, `--yolo`, and `-y` are rejected.
- For `grok`, `--permission-mode default` is mandatory; `--always-approve`, `--yolo`, any other `--permission-mode`, `--system-prompt-override`/`--system-prompt-file`, `--agent`/`--agents`, and any `--allow`/`--allowedTools` rule that is not a generated `MCPTool(orknex__<tool>)` are rejected. `{{mcpAllowRuleArgs}}` expands to those `--allow` pairs and must be a whole argument.
- For `evren`, everything the `codex` guard enforces applies, and the rule must contain exactly one `-m <model>` and each generated provider override (`model_provider="evren"`, `model_providers.evren={...auth={command=...}}`, `model_context_window`, `model_auto_compact_token_limit`) exactly once; any other `-c` touching the provider, `base_url`, `env_key`, bearer tokens, `http_headers`, `auth`, `profile`, `oss`, `model`, context limits or `openai`/`chatgpt` endpoints, plus `--oss`, `--local-provider`, `-p`/`--profile`, `OPENAI_*`/`CODEX_*`/`EVREN_*`/`*API_KEY*`/`*TOKEN*` env keys and a foreign `ORKNEX_EVREN_ENV_FILE` are rejected. New placeholders: `{{evrenModel}}`, `{{evrenBaseUrl}}`, `{{evrenContextWindow}}`, `{{evrenCompactLimit}}`, `{{orknexCli}}`, `{{evrenEnvFile}}` (all validated before substitution).
- For `muse`, `--approval-mode untrusted` (or `on-request`) is mandatory; `--yolo`, `--disable-approval`, `--disable-sandbox`, `--trust-workspace`, `--contributor-mode`, `--base-url`, `--permission-profile`, `--agents`, `--sandbox-network enabled`, `--provider` other than `meta`, and every `-c` other than the exact generated `mcpServers.orknex={...}` override are rejected.
- A rule may set an `env` map for the agent process (template values like
  `{{mcpConfigPath}}`, `{{orknexHome}}`). Keys must match `^[A-Z_][A-Z0-9_]*$`;
  `TERM` and keys starting with `ORKNEX_SESSION_TOKEN` / `ORKNEX_AGENT_ID` are
  rejected, values with newlines/NUL or auto-approval modes (`yolo`, ...) are
  rejected with `POLICY_DENIED`.

