import { execFileSync } from 'node:child_process';

/**
 * Finds the process that listens on the panel port, only so the operator can be told which command closes it.
 * Nothing here signals a process; the operator runs the suggested command in their own terminal.
 * Returns null when lsof is missing, nothing listens, or the listener does not look like an Orknex panel.
 */
export function findPanelListenerPid(port: number): number | null {
  try {
    const out = execFileSync('lsof', ['-nP', `-iTCP:${String(port)}`, '-sTCP:LISTEN', '-t'], {
      encoding: 'utf8',
      timeout: 2000,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const pid = Number(out.split('\n')[0]?.trim());
    if (!Number.isInteger(pid) || pid <= 1) {
      return null;
    }
    const command = execFileSync('ps', ['-o', 'command=', '-p', String(pid)], {
      encoding: 'utf8',
      timeout: 2000,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    return /\bui\b/.test(command) && /orknex|cli\.js/.test(command) ? pid : null;
  } catch {
    return null;
  }
}
