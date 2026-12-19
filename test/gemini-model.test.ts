import { describe, expect, it } from 'vitest';
import { buildLaunchCommand, loadCliRule } from '../src/core/rules.js';

const PARAMS = {
  name: 'g',
  agentId: 'ag_abc',
  parentLabel: 'operator',
  mcpConfigPath: '/h/run/ag_abc.mcp.json',
  mcpCommand: '/usr/bin/node',
  mcpEntry: '/repo/dist/mcp.js',
  orknexHome: '/h',
};
const ALLOW = ['mcp__orknex__inbox_read', 'mcp__orknex__agent_send'];

describe('gemini (agy) --model', () => {
  it('appends exactly one --model and keeps the strict settings', () => {
    const cmd = buildLaunchCommand(loadCliRule('gemini'), { ...PARAMS, geminiModel: 'gemini-4-hydrogen-high' }, ALLOW);
    expect(cmd.args.slice(-2)).toEqual(['--model', 'gemini-4-hydrogen-high']);
    expect(cmd.args.filter((a) => a === '--model')).toHaveLength(1);
    const settings = JSON.parse(cmd.args[cmd.args.indexOf('--settings') + 1] ?? '{}');
    expect(settings.toolPermission).toBe('strict');
  });

  it('omits --model by default', () => {
    expect(buildLaunchCommand(loadCliRule('gemini'), PARAMS, ALLOW).args).not.toContain('--model');
  });

  it('works with the read-only profile', () => {
    const cmd = buildLaunchCommand(
      loadCliRule('gemini'),
      { ...PARAMS, geminiModel: 'gemini-3.8-flash-low', readOnly: { cwd: '/work/repo', outDir: '/h/out/ag_ro', webDomains: [] } },
      ALLOW,
    );
    expect(cmd.args.slice(-2)).toEqual(['--model', 'gemini-3.8-flash-low']);
  });

  it('rejects unsafe or non-gemini ids', () => {
    for (const bad of ['--yolo', '-x', 'gemini-', 'gemini-4 hydrogen', 'gemini-4;rm', 'claude-opus-5-5-high', 'Gemini-4', '', `gemini-${'a'.repeat(60)}`]) {
      expect(() => buildLaunchCommand(loadCliRule('gemini'), { ...PARAMS, geminiModel: bad }, ALLOW)).toThrow();
    }
  });

  it('a rule override that smuggles a second --model through args is not how the model is set', () => {
    const rule = loadCliRule('gemini');
    const cmd = buildLaunchCommand(rule, { ...PARAMS, geminiModel: 'gemini-4-neon-medium' }, ALLOW);
    expect(cmd.args.filter((a) => a === '--model')).toHaveLength(1);
  });

  it('is ignored for other CLIs (the launcher only passes it for gemini)', () => {
    expect(buildLaunchCommand(loadCliRule('claude'), { ...PARAMS, geminiModel: 'gemini-4-neon-medium' }, ALLOW).args).not.toContain('--model');
  });
});
