# Contributing to Orknex

Thanks for helping. Orknex is small on purpose: a local, safe orchestrator over `tmux`, SQLite and MCP. Changes
that keep it small and keep its safety guarantees are the easiest to merge.

## Requirements

- Node.js `>= 20.15.0`
- tmux `3.3` or newer (verified on `3.3a`, `3.4` and `3.7b`)
- git
- macOS or Linux (Windows users: WSL)

## Setup

```bash
npm ci
npm run build
```

## The merge gate

Run the gate before you open or update a pull request:

```bash
npm run gate        # typecheck + the full test suite
```

The same checks run in CI on pull requests and on `main`. Please run targeted tests while you work, and the gate
once before you push.

## Rules for code changes

These come from [CLAUDE.md](./CLAUDE.md), the project contract. Read it before a non-trivial change.

- **TypeScript strict, zero `any`.** Use `unknown`, generics or real types. Relative imports end in `.js`
  (`module: NodeNext`).
- **Process calls use argument arrays only.** `tmux`, `git`, `gh` and `osascript` are run with `execFile` /
  `execFileSync` / `spawnSync`, never through a shell.
- **Test isolation.** Every test uses its own `ORKNEX_HOME` under `os.tmpdir()` and its own
  `tmux -L orknex-test-*` socket, killed in `afterAll`. Never touch the default tmux server (`tmux ls`).
- **Do not weaken the invariants.** The security guarantees are listed in CLAUDE.md under
  "Non-Negotiable Invariants" (approvals stay on, no raw terminal injection, least privilege, redaction, read-only
  web panel, outbound-only Telegram). A change that relaxes one needs an explicit discussion in the issue first.
- **Keep changes scoped.** Fix one thing per pull request; open a separate issue for unrelated cleanup.
- **Comments explain why,** not what.

## Changelog

Add every user-visible change under `## [Unreleased]` in [CHANGELOG.md](./CHANGELOG.md). Maintainers turn that
section into a version when they release; the steps are in docs/development.md under "Releases and versions".

## Pull requests

Use the pull request template. A pull request needs:

- a short description of what changed and why;
- how you tested it (`npm run gate`, or the targeted tests you ran);
- a changelog entry if the change is visible to users.

## AI coding agents

If you work on this repository with an AI coding agent, point it at [CLAUDE.md](./CLAUDE.md)
(`AGENTS.md` is a link to the same file). It is the contract those agents follow.

## Security

Do not report vulnerabilities in a public issue or pull request. See [SECURITY.md](./SECURITY.md).

## Conduct

Participation is governed by the [Code of Conduct](./CODE_OF_CONDUCT.md).
