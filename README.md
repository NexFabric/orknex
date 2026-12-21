# Orknex

**Just orchestration. No office politics.**

[![npm](https://img.shields.io/npm/v/@nexfabric/orknex)](https://www.npmjs.com/package/@nexfabric/orknex) [![license: MIT](https://img.shields.io/badge/license-MIT-blue)](https://github.com/NexFabric/orknex/blob/main/LICENSE)

> **Early release (0.x).** Commands and settings may still change between minor versions; see the [changelog](https://github.com/NexFabric/orknex/blob/main/CHANGELOG.md).

**🇹🇷 Türkçe okumak için: [README-TR.md](https://github.com/NexFabric/orknex/blob/main/README-TR.md)** · Website: [nexfabric.github.io/orknex](https://nexfabric.github.io/orknex/)

Run several AI coding agents (Claude Code, Codex, Gemini, Grok, Muse, Evren) side by side from one terminal. Each agent
works in its own `tmux` session, they can message each other, and you stay in charge: you choose when your agents have to ask.

<p align="center"><img src="https://raw.githubusercontent.com/NexFabric/orknex/main/docs/images/panel-stage.png" width="620" alt="Orknex Stage, the local web panel: an orchestrator agent at the centre hands tasks to four agents (Gemini, Grok, Claude Sonnet, Claude Haiku)"></p>

## Why Orknex

- **One place for all your agents.** Start, watch and stop them from a single menu: type `ork`.
- **Your approvals stay on.** Orknex refuses launch flags that skip a CLI's own approval prompts, and when an agent asks, Orknex never answers for you. For Claude agents you pick the mode: in `manual` they ask you before actions that need permission; in `auto` Claude Code approves what it judges safe and does it without asking. By default agents you start are `manual` and helpers started by agents are `auto` (change it in **Settings** or with `ork mode`). Other CLIs follow their own rules; Grok and Muse do not ask before every action.
- **Local first.** Orknex itself runs only on your machine (`tmux`, SQLite, MCP). The web panel listens on `127.0.0.1` and is read-only.
- **Messages go through a local inbox.** Their text is never typed into a terminal; only a short, fixed wake-up nudge is.
- **Quota ran out?** Pending work can move to another CLI.

## Install

```bash
npm i -g @nexfabric/orknex     # puts `orknex`, `ork` and `orknex-mcp` on your PATH
```

You need macOS or Linux (on Windows use WSL), Node.js `>= 20.15.0`, `tmux` **3.3 or newer**
(`brew install tmux` / `sudo apt install tmux`; `npm` does not install it for you), git, and at least one agent CLI
you are signed in to. Details: [docs/usage.md](https://github.com/NexFabric/orknex/blob/main/docs/usage.md). To work on the code instead, see [docs/development.md](https://github.com/NexFabric/orknex/blob/main/docs/development.md).

## Quick start

Go to your project folder in a terminal and type:

```bash
ork
```

The first time, it asks which language you want (English or Turkish). Then it opens a menu, so you do not need to remember any command:

```text
No agents are open.

> 1. Start a new agent
  2. Approvals
  3. Usage
  4. Open the web panel
  5. More: roles, tasks, notes, comments
  6. Settings
  7. Help
  8. Quit

Move with ↑↓ and press Enter, or press the number or letter at the start of the row. q: quit
```

1. Choose **Start a new agent**, pick the AI you use, and confirm. The agent opens in this folder.
2. When an agent asks for permission, it shows up under **Approvals** with a plain-language explanation. You decide.
3. Choose **Open the web panel** to watch every agent live in your browser.

More rows appear once there is something to show (for example **Connect to an agent** and **Stop an agent** while agents are open).

Press `Ctrl+b`, then `d`, to leave an agent and return to the menu. Closing the terminal window stops the agent.

Prefer commands? The menu runs the same ones:

```bash
ork claude w1                   # starts a Claude Code agent named w1 and attaches to it
ork status                      # lists running agents
ork ui                          # starts the web panel and prints its private access link
ork approvals                   # shows pending approval prompts and their codes
ork approve w1 --code <code>    # answers one from your own terminal (add --deny to reject)
ork --version                   # prints the installed version
```

In this documentation, the *operator* is you: the person at the terminal who starts agents and answers their approval prompts. *Orknex Stage* is the local web panel (`ork ui`).

## Documentation

| File | What is in it |
| --- | --- |
| [docs/usage.md](https://github.com/NexFabric/orknex/blob/main/docs/usage.md) | Menu, `ork` shortcut, agent lifetime, prerequisites, step-by-step first run |
| [docs/commands.md](https://github.com/NexFabric/orknex/blob/main/docs/commands.md) | CLI command and MCP tool reference |
| [docs/configuration.md](https://github.com/NexFabric/orknex/blob/main/docs/configuration.md) | Config file, per-agent setup, usage limits, custom CLI rules |
| [docs/security.md](https://github.com/NexFabric/orknex/blob/main/docs/security.md) | Safety guarantees, per-CLI safety model, approval prompts |
| [docs/development.md](https://github.com/NexFabric/orknex/blob/main/docs/development.md) | Build, tests, troubleshooting, releases and versions |
| [README-TR.md](https://github.com/NexFabric/orknex/blob/main/README-TR.md) | Turkish version of this page |
| [docs/rehber.tr.md](https://github.com/NexFabric/orknex/blob/main/docs/rehber.tr.md) | Detailed Turkish guide: step-by-step install, first 10 minutes, roles, approval mode, Telegram, history |
| [CHANGELOG.md](https://github.com/NexFabric/orknex/blob/main/CHANGELOG.md) | What changed in each version |
| [RULES.md](https://github.com/NexFabric/orknex/blob/main/RULES.md) | One-page rules guide: roles, per-CLI safety, tool permissions (ends with a Turkish summary) |
| [ARCHITECTURE.md](https://github.com/NexFabric/orknex/blob/main/ARCHITECTURE.md) | System diagrams, state machine, security model |
| [SPEC-phase1.md](https://github.com/NexFabric/orknex/blob/main/SPEC-phase1.md) | Original Phase 1 design (historical; current rules are in RULES.md and ARCHITECTURE.md) |

## Security

Orknex never launches an agent CLI with a flag that skips its own approval system. Claude agents you start ask before
actions that need permission; Claude agents started by an agent run in Claude Code's `auto` mode unless you change it with `ork mode`, doing what it judges safe without asking.
Message text is never typed into a terminal, every agent gets the least access it needs, and secrets are masked in
logs and screen captures. The web panel is read-only and opens only through a private local link. Details: [docs/security.md](https://github.com/NexFabric/orknex/blob/main/docs/security.md).
To report a vulnerability, see [SECURITY.md](https://github.com/NexFabric/orknex/blob/main/SECURITY.md).

## Contributing

Fork the repository and open a pull request; see [CONTRIBUTING.md](https://github.com/NexFabric/orknex/blob/main/CONTRIBUTING.md).

## License

[MIT](https://github.com/NexFabric/orknex/blob/main/LICENSE)

---

Orknex is an independent project. It is not affiliated with, endorsed by or sponsored by Anthropic, OpenAI,
Google, xAI, Meta or any other vendor of the agent tools it can start; all product names belong to their owners.
