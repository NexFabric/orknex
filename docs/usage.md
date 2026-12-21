# Usage guide

What Orknex is, prerequisites, installation, the menu, the `ork` shortcut, agent lifetime and a step-by-step first run.

[Back to README](../README.md)

---

## What it is

Orknex is a local-first multi-agent orchestrator built over `tmux`, SQLite (WAL) and MCP. It runs coding agents
(Claude Code, Codex, Gemini (`agy`), Grok, Muse and Evren) in isolated `tmux` sessions, lets them message each other
through a local inbox, and keeps every agent CLI's own approvals ON. You watch and steer everything from one terminal
and a read-only local panel.

- Runs each agent in its own isolated `tmux` session on a dedicated socket, so your own tmux sessions are untouched.
- Lets agents send messages to each other through a local inbox (SQLite, reached through MCP tools).
- Keeps each CLI's approval prompts on; you answer them yourself with `ork approvals`. For Claude you choose per role
  with `ork mode`: by default the agents you start ask, the agents they start run in Claude Code's `auto` mode.
- Shows every agent live in a local web panel bound to `127.0.0.1`, and can move pending work to another CLI when a
  quota runs out ([details](configuration.md#usage-limits)).

Read [ARCHITECTURE.md](../ARCHITECTURE.md) for the internal design.

---

## Prerequisites

- **macOS or Linux** (on Windows use WSL). macOS desktop notifications use `osascript`. Linux is supported; the test
  suite runs on Linux (Node 20, tmux). On Linux, `ork`/`go` also refuse to auto-allow system trees such as `/root`,
  `/var`, `/boot`, `/lib`, `/opt`, `/proc`, `/sys`, `/dev`, `/run` and `/srv`.
- **Node.js** `>= 20.15.0` and **npm**.
- **tmux** `>= 3.3` (verified on `3.3a`, `3.4` and `3.7b`; older versions are not supported). `npm` does not install it
  for you: `brew install tmux` / `sudo apt install tmux`.
- **git**.
- At least one agent CLI you are signed in to:
  - **Claude Code** (`claude`, verified on `v2.1.331`)
  - **Codex** (`codex`)
  - **Gemini / Antigravity** (`agy`)
  - **xAI Grok Build** (`grok`, verified on `1.0.92`)
  - **Meta Muse Code** (`muse`, verified on `1.4.25`; it auto-updates)
  - **Evren** (optional OpenAI-compatible gateway): credentials in `~/.config/evren/env`; the provider is off unless
    that file exists. It uses the `codex` binary (verified on `0.172`). See [Evren agents](configuration.md#evren-agents-optional-codex-harness-on-an-openai-compatible-gateway).

---

## Install

```bash
npm i -g @nexfabric/orknex     # puts `orknex`, `ork` and `orknex-mcp` on your PATH
ork --version                  # prints the installed version
```

To work on the code instead, run from a checkout; see [Development](development.md#run-from-a-checkout).

After you update Orknex, restart `ork ui` and your running agents: launch-time settings, the close-terminal hook and
each agent's own MCP server are fixed when an agent starts.

---

## First run: the menu (`ork`)

You do not need to remember any command. Go to your project folder in a terminal and type just `ork`.

- The first run asks for a language (Türkçe / English); change it later under **Settings**.
- Pick with the arrow keys and Enter (or press the number). `Esc` or `q`: one step back, and quit on the main screen.
- From the menu: start an agent (with or without a role), connect to one, approve or reject, bring back closed
  agents, **Usage**, open or close the web panel (the menu opens its private access link for you), stop an agent,
  look at and clean up finished copies (worktrees), **More** (roles, tasks, project notes, comments on changes),
  settings (including how long history is kept) and help.
- Pending approvals appear at the top. A plain-language explanation and risk level sit right above the buttons,
  and **Back** is preselected. Number shortcuts are off on that screen, so a repeated key never approves.
- To return from an agent to the menu press `Ctrl+b`, then `d`. Closing the window stops the agent.
- On Claude's first-run folder-trust prompt the default choice exits: pick **"Yes, I trust"** with the arrow key,
  then Enter.

The menu opens only in your own terminal; in scripts, pipes and agent shells bare `ork` prints the help. Every action
runs the normal CLI command, with the same safety checks.

The web panel opens only through the private access link (`http://127.0.0.1:4321/?k=<token>`) that `ork ui` prints and
opens; the menu opens it for you. The token is new at every start, and plain `http://127.0.0.1:4321` shows a 401 page.
The panel follows your browser's language (Turkish or English); the TR | EN switch in its header overrides it and is
remembered.

---

## Shortcut commands (`ork <cli>`)

Instead of running `init` + `start` + `attach` manually in every project folder, use `ork`. Run these in a project
folder; each one allows the folder, names the agent `orkagent<N>` and connects you directly:

```bash
ork claude                      # starts a Claude Code agent and attaches to it
ork codex                       # Codex
ork gemini                      # Gemini (agy)
ork grok                        # xAI Grok Build (run `orknex setup-grok` once for messaging)
ork muse                        # Meta Muse Code
ork gemini g --model gemini-4-hydrogen-high   # agy with a chosen model (ids: `agy models`, gemini-* only)
ork evren                       # Codex harness + Evren LLM Gateway model (default deepseek-v4.1-flash)
ork evren rev --model glm-5.3
ork claude backend --wt         # custom name, isolated git worktree

ork status                      # lists running agents
ork approvals                   # shows pending approval prompts and their codes
ork approve w1 --code <code>    # answers one from your own terminal (add --deny to reject)
ork ui                          # starts the web panel and prints its private access link (127.0.0.1:4321)
```

Give the orchestrator its own terminal window and keep it open. To free the terminal without stopping the agent,
detach with `Ctrl+b` then `d` (closing the window stops it).

---

## Agent lifetime: terminal window vs. detach

| What you do | What happens to the agent |
| --- | --- |
| Close the terminal window/tab where you ran `ork <cli>` | **The agent is stopped** and its name (`orkagent<N>`) is freed for the next launch. |
| `Ctrl+b` then `d` (on a Mac: hold `control`, press `b`, release both, press `d`) | **The agent keeps running** in the background (visible in `ork ui` / `ork status`). Re-attach with `ork attach <name>`. |
| The same agent is open in two terminals and you close one | The agent keeps running; it stops only when the last terminal closes (unless detached with `Ctrl+b d`); this holds for `ork attach <name>` terminals too. |
| Any other detach (`Ctrl+b :` then `detach`, `Ctrl+b D`, `tmux detach-client`, a dropped SSH connection) | Counts as a window close: the last client leaving **stops the agent**. Only the rebound `Ctrl+b d` keeps it. |
| Detach from one agent while others are running, also when you launched from inside your own tmux | Only that terminal's agent is affected; detaching never stops another agent. |
| `ork <cli> --no-attach` / `ork start` | No terminal is tied to it; it runs until `ork stop <name>` or `ork stop --all`. |
| `ork stop <name>` / `ork stop --all` | Stops one agent (and its descendants) or every active agent. |

The mouse wheel scrolls the conversation inside an agent's terminal (tmux mouse mode); hold **Option** while
dragging to select text. A plain drag copies the selection and shows "✓ Copied" on the bottom line.

---

## Step by step with `orknex` commands (for scripts)

1. **Initialize `~/.orknex` and allowlist your project folder:**
   ```bash
   orknex init --cwd /path/to/your/project --json
   ```

2. **Start a root agent (`main`):**
   ```bash
   orknex start --cwd /path/to/your/project --name main --json
   ```

3. **Attach to the agent (first time in a folder, accept Claude's trust prompt):**
   ```bash
   orknex attach main
   ```
   On Claude's folder-trust prompt the default choice exits: pick **"Yes, I trust"** with the arrow key,
   then press Enter. Do not close that window: it would stop the agent. Detach with `Ctrl+b` then `d`.

4. **Check status of all running agents:**
   ```bash
   orknex list --json
   ```

5. **Send a message from the operator CLI:**
   ```bash
   orknex send --to main --body "Call inbox_read and summarize the repo." --idempotency-key task-1 --json
   ```

6. **Inspect an agent's redacted screen:**
   ```bash
   orknex screen main --lines 30 --json
   ```

7. **View the append-only audit log:**
   ```bash
   orknex audit --limit 20 --json
   ```

8. **Open the Orknex Stage panel (`127.0.0.1`, read-only):**
   ```bash
   orknex ui
   # Prints and opens a private link (http://127.0.0.1:4321/?k=<token>) in your browser (Ctrl+C to stop).
   # Tabs Tasks (who gave which task to whom, its state and the reply), Changes (the selected agent's
   # code changes, read-only) and Messages; Runs and Audit log under "More". Approval strip on top,
   # keyboard shortcuts (`0`–`6`, `C`).
   ```

9. **Stop an agent (cascade-stops any active child/grandchild agents):**
   ```bash
   orknex stop main --json
   ```

---

## Documentation

- [CHANGELOG.md](../CHANGELOG.md): what changed in each version.
- [RULES.md](../RULES.md): one-page rules guide: roles, per-CLI safety, who may call which tool (+ Turkish operator cheat sheet).
- [ARCHITECTURE.md](../ARCHITECTURE.md): system diagrams, state machine, safe-wake flow, security model, and SQLite concurrency.
- [SPEC-phase1.md](../SPEC-phase1.md): original Phase 1 design (historical; current rules are in RULES.md and ARCHITECTURE.md).
- [CONTRIBUTING.md](../CONTRIBUTING.md): setup, the merge gate, and the rules for code changes.
- [SECURITY.md](../SECURITY.md): supported versions, private vulnerability reporting, and known limits.
- [CODE_OF_CONDUCT.md](../CODE_OF_CONDUCT.md): community standards (Contributor Covenant 2.1).

**A folder is refused at start.** tmux cannot open a folder whose path contains `#[` or ends with `;`; rename it.
