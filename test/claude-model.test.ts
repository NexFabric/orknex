import { describe, expect, it } from 'vitest';
import { buildLaunchCommand, loadCliRule } from '../src/core/rules.js';

const PARAMS = {
  name: 'orch',
  agentId: 'ag_abc',
  parentLabel: 'operator',
  mcpConfigPath: '/h/run/ag_abc.mcp.json',
  mcpCommand: '/usr/bin/node',
  mcpEntry: '/repo/dist/mcp.js',
  orknexHome: '/h',
};
const ALLOW = ['mcp__orknex__inbox_read', 'mcp__orknex__agent_send'];

describe('claude --model', () => {
  it('appends --model after the safety checks and keeps manual permission mode', () => {
    const cmd = buildLaunchCommand(loadCliRule('claude'), { ...PARAMS, claudeModel: 'opus' }, ALLOW);
    expect(cmd.args.slice(-2)).toEqual(['--model', 'opus']);
    const i = cmd.args.indexOf('--permission-mode');
    expect(cmd.args[i + 1]).toBe('manual');
  });

  // Agents already running during an upgrade keep the old code, which refuses "auto", but read this
  // file fresh from disk. The operator's mode is applied by the code, so the file must stay "manual".
  it('ships the bundled rule as manual and applies the chosen mode on top', () => {
    const rule = loadCliRule('claude');
    expect(rule.args[rule.args.indexOf('--permission-mode') + 1]).toBe('manual');
    const { args } = buildLaunchCommand(rule, { ...PARAMS, claudeMode: 'auto' }, ALLOW);
    expect(args[args.indexOf('--permission-mode') + 1]).toBe('auto');
  });

  it('applies the chosen mode over an equals-form or repeated mode flag in the rule file', () => {
    const base = loadCliRule('claude');
    const i = base.args.indexOf('--permission-mode');
    const withEquals = { ...base, args: [...base.args.slice(0, i), '--permission-mode=auto', ...base.args.slice(i + 2)] };
    const doubled = { ...base, args: [...base.args, '--permission-mode', 'auto'] };
    for (const rule of [withEquals, doubled]) {
      const { args } = buildLaunchCommand(rule, { ...PARAMS, claudeMode: 'manual' }, ALLOW);
      const modes = args.flatMap((a, k) =>
        a === '--permission-mode' ? [args[k + 1]] : a.startsWith('--permission-mode=') ? [a.slice(18)] : [],
      );
      expect(modes).toEqual(['manual']);
    }
  });

  it('omits --model by default', () => {
    expect(buildLaunchCommand(loadCliRule('claude'), PARAMS, ALLOW).args).not.toContain('--model');
  });

  it('rejects ids that look like flags or contain odd characters', () => {
    for (const bad of ['--dangerously-skip-permissions', '-x', 'opus; rm', 'a b', '', 'x'.repeat(65)]) {
      expect(() => buildLaunchCommand(loadCliRule('claude'), { ...PARAMS, claudeModel: bad }, ALLOW)).toThrow();
    }
  });

  it('a fresh init writes autoAllowMcpTools with the messaging plumbing but never agent_start/agent_stop', async () => {
    const fs = await import('node:fs');
    const os = await import('node:os');
    const path = await import('node:path');
    const { initOrknexHome, loadConfig } = await import('../src/core/config.js');
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'orknex-test-claude-model-'));
    try {
      const home = path.join(root, 'home'); // must not exist yet
      const proj = path.join(root, 'proj');
      fs.mkdirSync(proj);
      initOrknexHome(home, proj);
      const allowed = loadConfig(home).permissions.autoAllowMcpTools;
      expect(allowed).toEqual(
        expect.arrayContaining([
          'mcp__orknex__inbox_read',
          'mcp__orknex__inbox_ack',
          'mcp__orknex__agent_list',
          'mcp__orknex__agent_screen',
          'mcp__orknex__agent_send',
        ]),
      );
      expect(allowed.some((t) => /agent_start|agent_stop|Bash|Edit|Write/.test(t))).toBe(false);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
