# Development and troubleshooting

Typecheck, build, tests, troubleshooting tips, and how releases and versions work.

[Back to README](../README.md)

---

## Run from a checkout

```bash
npm ci && npm run build && npm link   # puts `orknex`, `ork` and `orknex-mcp` on your PATH from this checkout
```

If `orknex --help` says "command not found", close and reopen the terminal and check that npm's global bin folder is on
your `PATH`.

## Development, Testing & Troubleshooting

```bash
# Typecheck (strict mode, no `any`)
npm run typecheck

# Build dist/cli.js and dist/mcp.js
npm run build

# Run full test suite (builds first, then runs all Vitest suites including isolated tmux E2E)
npm test
```

Troubleshooting tips:
- **See what every agent did:** `orknex audit --limit 50 --json`
- **Inspect runtime/MCP stderr logs:** `tail -n 50 ~/.orknex/logs/orknex.jsonl`
- **Agent exited unexpectedly:** run `orknex reconcile --json` to mark dead
  sessions and clean up ephemeral `~/.orknex/run/*.mcp.json` files.
- **Inspect isolated tmux directly:** `tmux -L orknex ls` (completely separate
  from `tmux ls`).
- **Can't type in an agent's terminal:** the pane is probably in tmux view-mode
  (`[0/0]` in the corner). Press `q`, or run
  `tmux -L orknex send-keys -t =<session>: -X cancel`. The close-terminal hook
  discards its output so this should no longer happen.
- **An agent got the wrong number (`orkagent3` instead of `orkagent1`):** an older
  agent is still running. List with `ork status` and free names with `ork stop <name>`
  or `ork stop --all`.

### Releases and versions

Orknex follows [Semantic Versioning](https://semver.org/); `ork --version` prints the installed version and
[CHANGELOG.md](../CHANGELOG.md) says what changed in each one.

1. While working, add each user-visible change under `## [Unreleased]` in `CHANGELOG.md`.
2. To release, rename that section to `## [x.y.z] - YYYY-MM-DD`, add a fresh empty `## [Unreleased]` above it,
   then run `npm version x.y.z --no-git-tag-version` (or `patch` / `minor`): it updates `package.json` and
   `package-lock.json`. `npm run gate` refuses a version with no changelog heading.
3. Open a pull request with that commit (`main` is protected). After it is merged, tag the merge commit
   (`git tag -a vx.y.z`, `git push origin vx.y.z`), then publish a GitHub release for the tag. The publish
   workflow refuses a release whose tag does not match `package.json`.

---

