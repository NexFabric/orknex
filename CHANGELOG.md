# Changelog

All notable changes to Orknex are recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses
[Semantic Versioning](https://semver.org/spec/v2.0.0.html). Until 1.0.0, a minor bump (0.x.0) may change
behaviour or configuration; a patch bump (0.x.y) only fixes things.

How a release is cut (see docs/development.md → "Releases and versions"): add the changes under `## [Unreleased]` as you merge them, then
move them under a new `## [x.y.z] - YYYY-MM-DD` heading in the same commit as `npm version x.y.z --no-git-tag-version`,
which writes `package.json`; the `vx.y.z` tag is created by hand after the merge. A test refuses a `package.json` version that has no heading here.

## [Unreleased]

## [0.2.5] - 2026-12-21

### Changed

- The front page now says plainly that Claude agents in auto mode act without asking on what Claude Code judges safe, and that some other agent CLIs do not ask before every action.

## [0.2.4] - 2026-12-21

### Fixed

- Agents now always start in the exact folder given, also when its name has special characters. Updating is recommended.
- Role instructions follow your system language when no language has been chosen yet, instead of always being Turkish.
- `orknex approve` answers only prompts it can show in full; longer or partly masked ones, and Codex prompts, are answered in the agent window.
- Folder names that tmux would misread are refused.
- Safety fixes in worktree clean-up, operator-only commands and on-screen folder names. Updating is strongly recommended.
- The read-only profile is no longer offered for Codex, because it could not be guaranteed. Claude and Gemini keep it.
- The web panel's sign-in is no longer sent to other local servers.
- Read-only Claude agents no longer inherit your own allow rules or MCP servers.
- The menu no longer fails on very long task lists or when the panel closes by itself.
- A retried task is no longer lost after history clean-up; restart notices mark quoted task text as untrusted.
- Better "did you mean" for swapped letters.
- The web panel link is described correctly: it is private and works until the panel is stopped.

## [0.2.3] - 2026-12-20

### Changed

- `ork --help` now lists `ork init`, the command the first-run message points to.
- Turkish help: the last English placeholders are translated; the panel line says the address and that `ork ui` prints the sign-in link.
- README links are full GitHub links, so they also work on npmjs.com.
- Menu: long lines wrap at word boundaries to the terminal width; "Approvals" on a fresh setup says nothing is waiting instead of an error; the first-run language picker hint is bilingual and says Esc quits.
- `ork ui` prints a plain "Orknex Stage: <link> (view-only …)" line in the chosen language and no raw log lines; `ork` commands no longer print raw log lines either (the log file keeps them).
- Clearer messages: missing tmux (no internal code, no `sudo` when running as root), operator-only refusals in the chosen language, Evren key-file and Telegram setup errors in both languages with the fix to apply.
- Web panel: the Runs, Messages and Audit log tabs show their own empty text again (they showed the Tasks text while an agent was busy); labels for every audit action; the approval explanation follows the panel language; copy buttons are disabled until an agent is selected.
- Phone notifications follow the language chosen in Orknex, not the system language.
- Agents get clearer, English-only tool descriptions and notices (what each tool does, who it reaches, that message bodies are data, which agents may write project notes).
- One word per idea in the app and docs: "stopped" (durdu), "disconnected" (koptu), "helper agent", "comments" for review.

## [0.2.2] - 2026-12-20

### Changed

- Running `ork status`, `ork approvals` or `ork usage` before the first setup now says "Orknex is not set up yet" and how to fix it (`ork init`), instead of a raw file error. Error messages no longer end with an internal code, and option errors are shown in the chosen language.
- More output follows the chosen language: `ork init`, `ork reconcile`, `ork audit`, `ork review --interactive`. One word per idea everywhere: "helper agent" (yardımcı ajan), "disconnected" (koptu), "copy (worktree)" (kopya), "comments" (yorum).
- Help and menu wording: `ork mode` usage shows `root|child manual|auto` in English; review is called "comments" everywhere; clearer Turkish help, hints ("Enter ile seç") and role aliases shown in `ork roles`; several Turkish grammar fixes; panel labels in sentence case.
- The menu row for finished copies is now "Look at and clean up finished copies".
- Documentation: one ordered usage guide, English UI labels in English docs, precise approval wording (agent-started Claude agents use `auto` mode by default), the Turkish guide in formal "siz", README screenshot at the top.
- Website: requirements before the install command, Telegram mentioned as the only optional outbound message, better phone layout, Turkish wording fixes; the share card lists all six agent tools.
- Turkish guide: the missing menu rows, how to return to an agent, every `ork <tool>` shortcut, which tool asks about what, a data warning for Evren, the Telegram "work done" message. Architecture notes brought up to date with the code.

## [0.2.1] - 2026-12-20

### Changed

- README: the menu example now matches a fresh install, the first-run language question is mentioned, and a screenshot of Orknex Stage (the web panel) and a link to the website were added.
- Website: share card image, Turkish title, install snippet and footer, `?lang=en|tr` links, clearer approval wording, accessibility fixes.
- The command reference names the worktrees menu item as the menu shows it.

## [0.2.0] - 2026-12-20

### Changed

- Documentation: config ranges, install-from-source label, one-time panel link, more topics in the Turkish guide; the site gets a favicon and share tags.
- Every remaining Turkish-only message now follows the chosen language: desktop and Telegram notifications, the output of `start`, `send`, `inbox`, `search`, `approvals`, `telegram`, `setup-agy` / `setup-grok`, `mode`, and the quota texts. A test keeps English output free of Turkish.
- `ork --help` headings, the title and the `evren-key` note now follow the chosen language; the help lists `list --no-reconcile` and `screen --passive`.
- The command reference documents `orknex note` and now holds the MCP tool table (it was inside the security page).

## [0.1.5] - 2026-12-20

### Changed

- `README-TR.md` is now the Turkish twin of the README (same sections, same order; the name `README-TR.md` keeps npm from picking it as the package page). The detailed Turkish guide moved to `docs/rehber.tr.md`.

### Fixed

- The Turkish "no AI tool found" hint now points at `docs/rehber.tr.md`.

## [0.1.4] - 2026-12-20

### Fixed

- `ork ui` and the menu now say where an already open panel is, why its access link cannot be shown again, and how to close it (for example `kill <pid>`), instead of a bare error or "started somewhere else".

## [0.1.3] - 2026-12-20

### Changed

- The README now leads with the `ork` menu and a short "Why Orknex" section.
- The one-page site lists Evren and starts with the menu.

### Fixed

- The Turkish "no AI tool found" hint pointed at a README section that moved; it now points at `GUIDE.tr.md`.

## [0.1.2] - 2026-12-20

### Fixed

- The npm page showed the Turkish guide instead of the main README. The Turkish guide is now `GUIDE.tr.md`.

### Changed

- The README is now a short front page (install, quick start, links). The command reference, configuration, security details and development notes moved to `docs/`.

## [0.1.1] - 2026-12-19

### Changed

- The README is shorter and fits the npm page: the Turkish guide moved to `README-TR.md`, and the top now has badges, an early-release note and a short glossary.

## [0.1.0] - 2026-12-19

First public release.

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

- SECURITY.md, CONTRIBUTING.md, CODE_OF_CONDUCT.md, issue forms and a pull-request template; README starts with an
  English quick start.

- History retention: keep everything (default) or delete audit rows and answered messages older than a chosen
  number of days, from the menu (Settings → History) or `orknex retention`.

### Security

- The local web panel is opened with a one-time access link that `ork ui` prints.
- Codex `-c` settings are limited to a fixed allowlist; `--add-dir` and profiles are refused outside the read-only profile.
- Agents may only start read-only children with operator-chosen web domains, stay inside their own project and see
  only the agents of that project.
- Commands that act as the operator (`send`, `start`, `screen`, `stop`, …) refuse to run inside agent windows.
- Approving a prompt from the terminal accepts only one-time "Yes" answers; session-wide or "trust this folder"
  answers must be given in the agent's own window.
- Claude agents ignore a repository's own Claude settings unless the operator opts in (`claude.settingSources`).
- Agents and worktree setup steps do not inherit secret-looking environment variables (opt-in: `agentEnv.passthrough`).
- Redaction covers private keys (including cut-off ones) and short passwords; log lines are stripped of terminal controls.
- Idempotency keys are bound to the message body: reusing a key with a different body is refused.

### Changed

- The web panel picks its language per browser (a saved choice, else the browser's language, else the Orknex language) and has
  a TR | EN switch in the header; the choice lives only in a browser cookie.
- Unknown commands print one short line (with a "did you mean" hint) instead of the full help.
- `<command> --help` shows only that command's lines instead of the whole help.
- tmux 3.3 or newer is required; older versions are refused with an upgrade hint.

- Starting an agent whose CLI is not installed now says so, instead of opening a window that closes at once.

- The interface language follows the system locale when none is saved (Turkish for `tr*`, otherwise English).
- The web panel follows the same language (saved setting, else the system locale) instead of being Turkish only.
- macOS desktop notifications are on by default only on macOS; more Linux system folders are refused for auto-allow.
- `orknex-mcp` reports the package version; package metadata (repository, homepage, bugs) added.
