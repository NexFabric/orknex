import { describe, expect, it } from 'vitest';
import { buildStopOnCloseHook } from '../src/core/tmux.js';

describe('buildStopOnCloseHook', () => {
  const argv = ['/usr/local/bin/node', '/opt/orknex/dist/cli.js', 'stop', 'ag_abc123', '--json'];

  it('keeps the agent on a deliberate detach or while another client is attached', () => {
    const hook = buildStopOnCloseHook(argv);
    expect(hook).toContain('#{||:#{@orknex_keep},#{session_attached}}');
    expect(hook).toContain("'set-option -u @orknex_keep'");
  });

  it('otherwise runs the stop command in the background, with the isolated home', () => {
    const hook = buildStopOnCloseHook(argv, '/tmp/orknex-home');
    expect(hook).toContain(
      "run-shell -b 'ORKNEX_HOME=/tmp/orknex-home /usr/local/bin/node /opt/orknex/dist/cli.js stop ag_abc123 --json >/dev/null 2>&1'",
    );
  });

  it('accepts the audit reason flag', () => {
    expect(buildStopOnCloseHook([...argv, '--reason', 'terminal_closed'])).toContain(
      'stop ag_abc123 --json --reason terminal_closed >/dev/null',
    );
  });

  it('discards the command output so tmux never shows it in another pane', () => {
    expect(buildStopOnCloseHook(argv)).toContain('>/dev/null 2>&1');
  });

  it('refuses to embed arguments that are not shell-safe', () => {
    expect(buildStopOnCloseHook([...argv.slice(0, 4), 'x; rm -rf ~'])).toBeNull();
    expect(buildStopOnCloseHook(["/path/with space/node", ...argv.slice(1)])).toBeNull();
    expect(buildStopOnCloseHook(argv, "/tmp/home'quote")).toBeNull();
    expect(buildStopOnCloseHook([])).toBeNull();
  });
});
