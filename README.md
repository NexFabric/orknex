# Orknex

**Just orchestration. No office politics.**

[![npm](https://img.shields.io/npm/v/@nexfabric/orknex)](https://www.npmjs.com/package/@nexfabric/orknex) [![license: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

> **Early release (0.x).** Commands and settings may still change between minor versions; see the [changelog](CHANGELOG.md).

Türkçe: [GUIDE.tr.md](GUIDE.tr.md)

In this documentation, the *operator* is you: the person at the terminal who starts agents and answers their approval prompts. *Orknex Stage* is the local web panel (`ork ui`).

Orknex is a local-first multi-agent orchestrator built on `tmux`, SQLite and MCP. It runs coding agents (Claude Code, Codex, Gemini `agy`, Grok, Muse and Evren) in isolated `tmux` sessions and lets them message each other through a SQLite inbox, while every CLI's own approvals stay ON. You watch and steer everything from one terminal and a read-only local panel.

- Each agent runs in its own `tmux` session on a dedicated socket; your own tmux sessions are untouched.
- Agents exchange messages through a SQLite inbox and MCP tools.
- Approval prompts stay on; you answer them yourself with `ork approvals`.
- A local web panel (`ork ui`, bound to `127.0.0.1`) shows every agent live.
- Pending work can move to another CLI when a quota runs out.
- An `ork` menu means you do not need to remember commands.

> Orknex is an independent project. It is not affiliated with, endorsed by or sponsored by Anthropic, OpenAI,
> Google, xAI, Meta or any other vendor of the agent tools it can start; all product names belong to their owners.

## Requirements

macOS or Linux (on Windows use WSL), Node.js `>= 20.15.0`, `tmux` **3.3 or newer**
(`brew install tmux` / `sudo apt install tmux`; `npm` does not install it for you), git, and at least one agent CLI you
are signed in to. Details: [docs/usage.md](docs/usage.md).

## Install

```bash
npm i -g @nexfabric/orknex     # puts `orknex`, `ork` and `orknex-mcp` on your PATH
```

To work on the code instead, see [docs/development.md](docs/development.md).

## Quick start (5 minutes)

In a project folder:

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

Typing just `ork` opens this menu, so you do not need to remember any command (shown here in English; the menu follows your language setting):

```text
No agents are open.

> 1. Start a new agent
  2. Approvals
  3. Bring back closed agents
  4. Review and clean up finished copies
  5. Usage
  6. Open the web panel
  7. More: roles, tasks, notes, comments
  8. Settings
  9. Help
  a. Quit

Move with ↑↓ and press Enter, or press the number or letter at the start of the row. q: quit
```

## Documentation

| File | What is in it |
| --- | --- |
| [docs/usage.md](docs/usage.md) | Menu, `ork` shortcut, agent lifetime, prerequisites, step-by-step first run |
| [docs/commands.md](docs/commands.md) | CLI command and MCP tool reference |
| [docs/configuration.md](docs/configuration.md) | Config file, per-agent setup, usage limits, custom CLI rules |
| [docs/security.md](docs/security.md) | Safety guarantees, per-CLI safety model, approval prompts |
| [docs/development.md](docs/development.md) | Build, tests, troubleshooting, releases and versions |
| [GUIDE.tr.md](GUIDE.tr.md) | Türkçe rehber |
| [CHANGELOG.md](CHANGELOG.md) | What changed in each version |
| [RULES.md](RULES.md) | One-page rules guide: roles, per-CLI safety, tool permissions |
| [ARCHITECTURE.md](ARCHITECTURE.md) | System diagrams, state machine, security model |
| [SPEC-phase1.md](SPEC-phase1.md) | Phase 1 technical specification |

## Security

Approvals are never switched off: Orknex refuses launch flags that bypass a CLI's own approvals, never types message
bodies into a terminal, gives each agent least-privilege access, and redacts secrets in logs and screen captures. The
web panel is read-only and reachable only through a one-time local link. Details: [docs/security.md](docs/security.md).
To report a vulnerability, see [SECURITY.md](SECURITY.md).

## Contributing

Fork the repository and open a pull request; see [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[MIT](LICENSE)
