# Changelog

All notable changes to Orknex are recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses
[Semantic Versioning](https://semver.org/spec/v2.0.0.html). Until 1.0.0, a minor bump (0.x.0) may change
behaviour or configuration; a patch bump (0.x.y) only fixes things.

How a release is cut (see README → "Releases"): add the changes under `## [Unreleased]` as you merge them, then
move them under a new `## [x.y.z] - YYYY-MM-DD` heading in the same commit as `npm version x.y.z`, which writes
`package.json` and creates the `vx.y.z` git tag. A test refuses a `package.json` version that has no heading here.

## [Unreleased]

### Added

- SECURITY.md, CONTRIBUTING.md, CODE_OF_CONDUCT.md, issue forms and a pull-request template; README starts with an
  English quick start.

- History retention: keep everything (default) or delete audit rows and answered messages older than a chosen
  number of days, from the menu (Settings → History) or `orknex retention`.

### Security

- The local web panel needs the one-time access link `ork ui` prints; other local programs can no longer read it.
- Codex `-c` settings are limited to a fixed allowlist; `--add-dir` and profiles are refused outside the read-only profile.

- Agents can no longer pick web domains for a read-only child, move a child into another project with a planted
  `.git` file, or see and message agents of other projects.
- Commands that act as the operator (`send`, `start`, `screen`, `stop`, …) refuse to run inside agent windows.
- Approving a prompt from the terminal accepts only one-time "Yes" answers; session-wide or "trust this folder"
  answers must be given in the agent's own window.
- Claude agents ignore a repository's own Claude settings unless the operator opts in (`claude.settingSources`).
- Agents and worktree setup steps no longer inherit secret-looking environment variables
  (opt-in: `agentEnv.passthrough`).
- Better redaction of cut-off private keys and short passwords; log lines are stripped of terminal controls.
- A reused idempotency key with a different message body is refused instead of silently dropped.

### Changed

- The web panel picks its language per browser (a saved choice, else the browser's language, else the Orknex language) and has
  a TR | EN switch in the header; the choice lives only in a browser cookie.
- Unknown commands print one short line (with a "did you mean" hint) instead of the full help.
- tmux 3.3 or newer is required; older versions are refused with an upgrade hint.

- Starting an agent whose CLI is not installed now says so, instead of opening a window that closes at once.

- The interface language follows the system locale when none is saved (Turkish for `tr*`, otherwise English).
- The web panel follows the same language (saved setting, else the system locale) instead of being Turkish only.
- macOS desktop notifications are on by default only on macOS; more Linux system folders are refused for auto-allow.
- `orknex-mcp` reports the package version; package metadata (repository, homepage, bugs) added.

## [0.1.0] - 2026-12-16

First tracked version. Everything below was built before versioning started.

### Added

- Multi-agent orchestration over an isolated `tmux` socket with SQLite (WAL) state: `orknex` / `ork` CLI,
  `orknex-mcp` stdio MCP server and an interactive menu.
- Agent CLIs: `claude`, `gemini`/`agy`, `codex`, `grok`, `muse` and `evren`, each launched only with its approval
  mode on (unsafe flags refused).
- Inbox messaging between agents through SQLite only; a fixed wake nudge is pasted only into a verified idle agent.
- Operator approvals from the terminal (`orknex approvals`, `orknex approve --code`), never through MCP.
- Read-only analysis profile (`start --read-only`) for claude, gemini and codex.
- Roles (including advisor, tester and reviewer), tasks with dependencies, project notes, GitHub issue intake and
  review comments delivered through the inbox.
- Git worktrees per agent with operator-configured setup (copy, run, port) and safe cleanup.
- Usage-limit detection and handoff of pending inbox work across CLIs; resume after restart.
- Read-only local web panel (`orknex ui`, bound to 127.0.0.1) and outbound-only Telegram notifications.
- Secret redaction and terminal-control stripping on every stored message, audit row and log.
