# Security Policy

## Supported versions

Only the latest `0.x` minor release receives security fixes. Older minor releases are not patched; upgrade to the
latest one (`npm i -g @nexfabric/orknex@latest`). `ork --version` prints the version you have.

## Reporting a vulnerability

Please do not open a public issue for a security problem.

Report it privately with GitHub's **"Report a vulnerability"** button on the repository's
[Security tab](https://github.com/NexFabric/orknex/security/advisories/new) (a private security advisory). Only the
maintainers can see it until a fix is ready.

Include, if you can:

- the Orknex version (`ork --version`), your OS, `tmux -V` and `node -v`;
- the agent CLI involved (Claude Code, Codex, Gemini `agy`, Grok, Muse or Evren) and its version;
- the steps to reproduce, with a minimal project or command sequence;
- what an attacker could do, and what you expected the boundary to be.

Please remove API keys, tokens and private file contents from anything you send.

We aim to acknowledge a report within a few days and to keep you updated while we work on a fix. We will credit
you in the advisory if you wish.

## Scope and threat model

Orknex is a **local, single-user tool**. It runs on your own machine, under your own account. Its safety rests on
three things:

- Each agent CLI keeps its own approval mode ON (Claude Code `manual` or `auto` per role, Codex
  `on-request`, Grok auto-review, Muse `untrusted`). Orknex never launches them with a flag that skips their approvals.
- Orknex answers an approval prompt only when you run the operator command with the matching code.
- Message bodies travel only through the SQLite inbox. The only text Orknex types into an agent's terminal is a fixed
  wake-up nudge, sent when that agent is idle.

An agent that can run arbitrary shell commands on your account can always reach the tmux socket or fake a terminal.
This is a documented limit of the design, not a vulnerability by itself. The boundary there is each CLI's own
command approval.

## Known limits

These are documented, and they are not yet fixed:

- Control-file deny rules (for example the Orknex config, `rules/` and `run/` folders) are enforced for Claude
  agents only. Other CLIs rely on their own approval modes.
- The Codex read-only profile confines writes, not reads: an agent in that profile can still read files on disk.
- Agent CLI sign-in keys (for example `ANTHROPIC_API_KEY`) that are present in your environment are shared by
  every agent that inherits them.

The local web panel (`ork ui`) listens only on `127.0.0.1`, is read-only, and needs the one-time access link that
`ork ui` prints and opens for that run.
