# Usage guide

Overview, the menu, the `ork` shortcut, agent lifetime, prerequisites, installation from source and a step-by-step first run.

[Back to README](../README.md)

---

Orknex is a local-first multi-agent orchestrator: it runs coding agents (Claude Code, Codex, Gemini `agy`,
Grok, Muse and Evren) in isolated `tmux` sessions, lets them message each other through a SQLite inbox and MCP, and
keeps every CLI's own approvals ON. You watch and steer everything from one terminal and a read-only local panel.

- Runs each agent in its own isolated `tmux` session on a dedicated socket, so your own tmux sessions are untouched.
- Lets agents send messages to each other through a SQLite inbox and MCP tools.
- Keeps each CLI's approval prompts on; you answer them yourself with `ork approvals`.
- Shows every agent live in a local web panel bound to `127.0.0.1`, and can move pending work to another CLI when a quota runs out ([details](configuration.md#usage-limits)).


## Quick start

**Requirements:** macOS or Linux (on Windows use WSL), Node.js `>= 20.15.0`, `tmux` **3.3 or newer**
(`brew install tmux` / `sudo apt install tmux`; `npm` does not install it for you), git, and at least one agent CLI you
are signed in to.

**Install:**

```bash
npm i -g @nexfabric/orknex     # puts `orknex`, `ork` and `orknex-mcp` on your PATH
```

To work on the code instead, install from a checkout of this repository:

```bash
npm ci && npm run build
npm link
```

Then, in a project folder:

```bash
ork --version                   # prints the installed version
ork                             # opens the menu (language, start an agent, approvals, web panel)
ork claude w1                   # starts a Claude Code agent named w1 and attaches to it
ork status                      # lists running agents
ork ui                          # starts the web panel and prints its one-time access link
ork approvals                   # shows pending approval prompts and their codes
ork approve w1 --code <code>    # answers one from your own terminal (add --deny to reject)
```

Detach from an agent with `Ctrl+b` then `d`; closing the terminal window stops the agent.

The web panel opens only through the one-time access link (`http://127.0.0.1:4321/?k=<token>`) that `ork ui` prints and
opens; the menu opens it for you. The token is new at every start, and plain `http://127.0.0.1:4321` shows a 401 page.
The panel speaks Turkish or English per browser: the TR | EN switch in its header (kept only in a browser cookie), else the browser's language, else the interface language (saved menu language, else the system locale).

More: [Quick Start (`ork` Shortcut)](#quick-start-ork-shortcut), [CLI Command Reference](commands.md#cli-command-reference),
[Safety Guarantees](security.md#safety-guarantees), [Prerequisites](#prerequisites).


---

A small, safe multi-agent orchestrator built over `tmux`, SQLite (WAL), and MCP
so coding agents (Claude Code, Codex CLI, Gemini `agy`, xAI Grok Build `grok` and
Meta Muse Code `muse`, plus the optional `evren` provider: the Codex harness on an OpenAI-compatible gateway) can run in isolated
tmux sessions, exchange messages, and be monitored live while keeping each CLI's
**approvals ON** (for Claude you choose per role with `ork mode`: by default the agents
you start ask, the agents they start run in `auto`).

> Read [ARCHITECTURE.md](../ARCHITECTURE.md) for the internal design,
> or [SPEC-phase1.md](../SPEC-phase1.md) for the technical spec.

---


## The easy way: the menu (`ork`)

You do not need to remember any command. Go to your project folder in a terminal and type just `ork`.

- The first run asks for a language (Türkçe / English); change it later under **Settings**.
- Pick with the arrow keys and Enter (or press the number). `Esc` or `q`: one step back, and quit on the main screen.
- From the menu: start an agent (with or without a role), connect to one, approve or reject, bring back closed
  agents, **Usage**, open or close the web panel (the menu opens its one-time access link for you), stop an agent, clean up finished copies (worktrees), **More** (roles, tasks, project notes, comments on changes), settings (including how long history is kept) and help.
- Pending approvals appear at the top. A plain-language explanation and risk level sit right above the buttons,
  and **Back** is preselected. Number shortcuts are off on that screen, so a repeated key never approves.
- To return from an agent to the menu press `Ctrl+b`, then `d`. Closing the window stops the agent.

The menu opens only in your own terminal; in scripts, pipes and agent shells bare `ork` prints the help as
before. Every action runs the normal CLI command, with the same safety checks.

---

## Quick Start (`ork` Shortcut)

Instead of running `init` + `start` + `attach` manually in every project folder, use `ork`:

```bash
# Terminal 1 (inside project A) -> auto-allows folder, names orkagent1, connects directly
ork claude

# Terminal 2 (inside project B) -> auto-allows folder, names orkagent2, connects directly
ork codex

# Terminal 3 (optional Gemini/agy, or custom name / isolated git worktree)
ork gemini
ork grok          # xAI Grok Build (run `orknex setup-grok` once for messaging)
ork muse          # Meta Muse Code
ork gemini g --model gemini-4-hydrogen-high   # agy with a chosen model (ids: `agy models`, gemini-* only)
ork evren         # Codex harness + Evren LLM Gateway model (default deepseek-v4.1-flash)
ork evren rev --model glm-5.3
ork claude backend --wt

# Watch all running agents in your browser (prints and opens a one-time link to 127.0.0.1:4321)
ork ui
```

Give the orchestrator its own terminal window and keep it open. On Claude's first-run folder-trust prompt
the default choice exits — pick **"Yes, I trust"** with the arrow key, then Enter. To free the terminal
without stopping the agent, detach with `Ctrl+b` then `d` (closing the window stops it).

### Agent lifetime: terminal window vs. detach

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
dragging to select text. A plain drag copies the selection and shows "✓ Copied" on the bottom line. This applies to agents started after the update.

Only agents launched after this behavior shipped carry the close-terminal hook; agents that were already running keep the old behavior until restarted. The same holds for every launch-time setting (e.g. the `--disallowedTools` deny of the approve command and the hard-coded Claude/Gemini launch guards) and for each agent's own MCP server: after an update restart `ork ui` and the agents. Limit detection and task cancellation run in `ork ui` / the CLI.

---


## Prerequisites

- **Node.js** `>= 20.15.0`
- **npm**
- **tmux** `>= 3.3` (the minimum; verified on `3.3a`, `3.4` and `3.7b`). Older versions are not supported.
- **Claude Code CLI** (`claude`, verified on `v2.1.331`)
- **Codex CLI** (`codex`, optional)
- **Gemini / Antigravity CLI** (`agy`, optional)
- **xAI Grok Build** (`grok`, optional, verified on `1.0.92`)
- **Meta Muse Code** (`muse`, optional, verified on `1.4.25`; it auto-updates)
- **Optional OpenAI-compatible gateway (`evren` provider)**: credentials in `~/.config/evren/env`; the provider is off unless that file exists (only for `evren` agents; uses the `codex` binary, verified on `0.172`)
- macOS or Linux (macOS desktop notifications use `osascript`). `tmux` 3.3 or newer. The test suite and the gate are verified on Linux (Debian, Node 20, tmux); a run with real agent CLIs on a Linux machine is still pending. On Linux, `ork`/`go` also refuse to auto-allow system trees such as `/root`, `/var`, `/boot`, `/lib`, `/opt`, `/proc`, `/sys`, `/dev`, `/run` and `/srv`.

---

## Installation from source (contributors)

Most people only need `npm i -g @nexfabric/orknex` (see the README). To run a checkout instead:

```bash
cd /path/to/orknex
npm install
npm run build

# Link the CLI, short `ork` alias, and MCP server onto PATH
mkdir -p ~/.local/bin
ln -sf "$(pwd)/dist/cli.js" ~/.local/bin/orknex
ln -sf "$(pwd)/dist/cli.js" ~/.local/bin/ork
ln -sf "$(pwd)/dist/mcp.js" ~/.local/bin/orknex-mcp

# Verify
which orknex ork orknex-mcp
orknex --help
```

If `orknex --help` says "command not found", close and reopen the terminal; if it still fails, `~/.local/bin`
is not on your `PATH` (add `export PATH="$HOME/.local/bin:$PATH"` to your shell profile).

---

## Quickstart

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
   On Claude's folder-trust prompt the default choice exits — pick **"Yes, I trust"** with the arrow key,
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

8. **Open the Orknex Stage dashboard (`127.0.0.1`, read-only):**
   ```bash
   orknex ui
   # Prints and opens a one-time link (http://127.0.0.1:4321/?k=<token>) in your browser (Ctrl+C to stop)
   # Tabs `Görevler` (who gave which task to whom, its state and the reply),
   # `Değişiklikler` (the selected agent's code changes, read-only) and `Mesajlar`;
   # `Çalışmalar` and `Denetim kaydı` under "Diğer". Approval strip on top,
   # keyboard shortcuts (`1`–`6`, `C`)
   ```

9. **Stop an agent (cascade-stops any active child/grandchild agents):**
   ```bash
   orknex stop main --json
   ```

---

---

## Documentation Index

- [CHANGELOG.md](../CHANGELOG.md) — what changed in each version.
- [RULES.md](../RULES.md) — one-page rules guide: roles, per-CLI safety, who may call which tool (+ Turkish operator cheat sheet).
- [ARCHITECTURE.md](../ARCHITECTURE.md) — system diagrams, state machine, safe-wake flow, security model, and SQLite concurrency.
- [SPEC-phase1.md](../SPEC-phase1.md) — Phase 1 technical specification, Zod schemas, SQLite DDL, and verification checklist.
- [CONTRIBUTING.md](../CONTRIBUTING.md) — setup, the merge gate, and the rules for code changes.
- [SECURITY.md](../SECURITY.md) — supported versions, private vulnerability reporting, and known limits.
- [CODE_OF_CONDUCT.md](../CODE_OF_CONDUCT.md) — community standards (Contributor Covenant 2.1).
