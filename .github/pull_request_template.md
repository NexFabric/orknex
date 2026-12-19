## What and why

<!-- What changes, and the reason for it. Link the issue if there is one. -->

## How it was tested

<!-- `npm run gate`, or the targeted tests you ran. Mention anything you could not test. -->

## Checklist

- [ ] I added a user-visible change under `## [Unreleased]` in CHANGELOG.md (or the change is not user-visible).
- [ ] No safety invariant in CLAUDE.md is weakened (approvals, no raw terminal injection, redaction, read-only panel).
- [ ] No `any` in TypeScript; relative imports end in `.js`.
- [ ] Tests are isolated: own `ORKNEX_HOME` in `os.tmpdir()` and own `tmux -L orknex-test-*` socket.
- [ ] `npm run gate` passes locally.
