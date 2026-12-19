import fs from 'node:fs';
import path from 'node:path';

/**
 * `tmux kill-server` leaves the socket file behind on this tmux version, so every test run used to
 * leave stale `orknex-test-*` files in the tmux socket directory. Only ever removes test sockets.
 */
export function removeTestTmuxSocket(name: string): void {
  if (!/^orknex-(test|cli-mcp)/.test(name)) {
    return;
  }
  const uid = typeof process.getuid === 'function' ? process.getuid() : 0;
  const base =
    process.env.TMUX_TMPDIR !== undefined && process.env.TMUX_TMPDIR !== ''
      ? process.env.TMUX_TMPDIR
      : '/tmp';
  try {
    fs.rmSync(path.join(base, `tmux-${uid}`, name), { force: true });
  } catch {
    // best effort
  }
}

/**
 * A minimal PATH for spawned CLI runs that still finds tmux: the operator-only guard asks tmux which
 * panes exist and refuses when tmux cannot answer, so a PATH without it no longer passes silently.
 */
export function minimalPathWithTmux(): string {
  const dirs = ['/usr/bin', '/bin'];
  for (const dir of (process.env.PATH ?? '').split(path.delimiter)) {
    if (dir.length > 0 && !dirs.includes(dir) && fs.existsSync(path.join(dir, 'tmux'))) {
      dirs.push(dir);
      break;
    }
  }
  return dirs.join(path.delimiter);
}

/** Points an orknex home at its own isolated test socket, never the operator's `orknex` server. */
export function useTestTmuxSocket(home: string, label: string): void {
  const configPath = path.join(home, 'config.json');
  const config = JSON.parse(fs.readFileSync(configPath, 'utf8')) as Record<string, unknown>;
  const socket = `orknex-test-${label}-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
  fs.writeFileSync(configPath, JSON.stringify({ ...config, tmuxSocket: socket }), { mode: 0o600 });
}
