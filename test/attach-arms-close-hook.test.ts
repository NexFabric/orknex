import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  createContext,
  generateRequestId,
  initOrknexHome,
  startAgent,
  type TmuxClient,
} from '../src/core/index.js';

const CLI_PATH = path.resolve('dist/cli.js');

describe('orknex attach', () => {
  it('ties an agent that was started without a terminal to the attaching window', () => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'orknex-attach-')));
    try {
      const home = path.join(root, 'home');
      initOrknexHome(home, root);
      const tmux: TmuxClient = {
        newSession: () => {},
        hasSession: () => true,
        capturePane: () => '',
        sendWakeNudge: () => {},
        sendApprovalChoice: () => {},
        killSession: () => {},
        attachSession: () => 0,
      };
      const ctx = createContext({ home, tmux, notifier: { notify: () => {} } });
      const started = startAgent(
        ctx,
        { kind: 'operator', id: 'operator', label: 'operator', depth: -1 },
        { cwd: root, name: 'w1' },
        generateRequestId(),
      );
      ctx.close();

      // A stub `tmux` on PATH records every call, so no tmux server is touched.
      const bin = path.join(root, 'bin');
      const log = path.join(root, 'tmux.log');
      fs.mkdirSync(bin);
      fs.writeFileSync(path.join(bin, 'tmux'), `#!/bin/sh\necho "$@" >> '${log}'\n`, { mode: 0o755 });
      const env = { PATH: `${bin}:/usr/bin:/bin`, HOME: root, ORKNEX_HOME: home };

      // Without a terminal and from an agent identity the command is refused before it touches tmux.
      const noTty = spawnSync(process.execPath, [CLI_PATH, 'attach', 'w1'], { env, encoding: 'utf8' });
      expect(noTty.status).not.toBe(0);
      expect(`${noTty.stdout}${noTty.stderr}`).toContain('needs your own terminal');
      const asAgent = spawnSync(process.execPath, [CLI_PATH, 'attach', 'w1'], {
        env: { ...env, ORKNEX_AGENT_ID: 'agt_x' },
        encoding: 'utf8',
      });
      expect(asAgent.status).not.toBe(0);
      expect(`${asAgent.stdout}${asAgent.stderr}`).toContain('operator-only');
      // Only the pane inventory ran: no hook was armed and nothing was attached.
      const refusedCalls = fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '';
      expect(refusedCalls).not.toContain('set-hook');
      expect(refusedCalls).not.toContain(' attach -t ');

      // The operator's own terminal: run under a pseudo-terminal (`script`).
      const argv = [process.execPath, CLI_PATH, 'attach', 'w1'];
      const quoted = argv.map((a) => `'${a.replace(/'/g, `'\\''`)}'`).join(' ');
      const res =
        process.platform === 'darwin'
          ? spawnSync('script', ['-q', '/dev/null', ...argv], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
          : spawnSync('script', ['-qec', quoted, '/dev/null'], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

      expect(res.status).toBe(0);
      const calls = fs.readFileSync(log, 'utf8').split('\n');
      const hookAt = calls.findIndex((c) => c.includes('set-hook') && c.includes('client-detached'));
      const attachAt = calls.findIndex((c) => c.includes(' attach -t '));
      expect(calls[hookAt]).toContain(`stop ${started.agentId} --json --reason terminal_closed`);
      expect(attachAt).toBeGreaterThan(hookAt);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
