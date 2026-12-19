import { describe, expect, it } from 'vitest';
import { buildLaunchCommand } from '../src/core/rules.js';
import type { CliRule } from '../src/core/types.js';

function rule(cli: string, args: string[], env?: Record<string, string>): CliRule {
  return {
    cli,
    binary: cli === 'gemini' ? 'agy' : cli === 'evren' ? 'codex' : cli,
    args,
    env,
    supportsAllowedTools: cli === 'claude',
    forbiddenArgs: [],
    systemPromptTemplate: 'x',
  } as unknown as CliRule;
}
const params = {
  name: 'a',
  agentId: 'id',
  parentLabel: 'p',
  mcpConfigPath: '/home/u/.orknex/run/id.mcp.json',
  mcpCommand: '/usr/bin/node',
  mcpEntry: '/opt/orknex/dist/mcp.js',
};
const HOME = '/home/u/.orknex';
const build = (r: CliRule) => buildLaunchCommand(r, params, []);
const CLAUDE_OK = ['--permission-mode', 'manual'];
const CODEX_OK = ['-a', 'on-request', '-s', 'workspace-write'];

describe('pinned MCP identity env', () => {
  it('accepts the generated values (as the shipped grok/gemini rules set them)', () => {
    const r = rule('claude', CLAUDE_OK, { ORKNEX_HOME: '{{orknexHome}}', ORKNEX_MCP_ENV_FILE: '{{mcpConfigPath}}' });
    expect(build(r).env).toEqual({ ORKNEX_HOME: HOME, ORKNEX_MCP_ENV_FILE: params.mcpConfigPath });
  });
  it.each([
    [{ ORKNEX_MCP_ENV_FILE: '/home/u/.orknex/run/other.mcp.json' }],
    [{ ORKNEX_MCP_ENV_FILE: '/tmp/x' }],
    [{ ORKNEX_HOME: '/tmp/other-home' }],
    [{ ORKNEX_HOME: '{{orknexHome}}', ORKNEX_MCP_ENV_FILE: '{{orknexHome}}' }],
  ])('rejects %j', (env: Record<string, string>) => {
    expect(() => build(rule('claude', CLAUDE_OK, env))).toThrow(/set by orknex only/);
    expect(() => build(rule('codex', CODEX_OK, env))).toThrow(/set by orknex only/);
  });
});

describe('claude agent/plugin/settings-source flags', () => {
  it.each([
    ['--agents', '{"x":{"description":"d","prompt":"p"}}'],
    ['--agent', 'reviewer'],
    ['--plugin-dir', '/tmp/plugins'],
    ['--setting-sources', 'user,project,local'],
  ])('rejects %s (separate and =value forms)', (flag, value) => {
    expect(() => build(rule('claude', [...CLAUDE_OK, flag, value]))).toThrow(/Forbidden Claude launch argument/);
    expect(() => build(rule('claude', [...CLAUDE_OK, `${flag}=${value}`]))).toThrow(/Forbidden Claude launch argument/);
  });
  it('still accepts the plain manual launch', () => {
    expect(() => build(rule('claude', CLAUDE_OK))).not.toThrow();
  });
});

describe('gemini flags with =value', () => {
  const SAFE = ['--settings', '{"agentMode":"","toolPermission":"strict","allowNonWorkspaceAccess":false}'];
  it.each(['--yolo=true', '--yolo=', '--dangerously-skip-permissions=true', '-y=true'])('rejects %s', (flag) => {
    expect(() => build(rule('gemini', [...SAFE, flag]))).toThrow(/Forbidden Gemini/);
  });
  it('accepts safe settings alone', () => {
    expect(() => build(rule('gemini', SAFE))).not.toThrow();
  });
});

describe('codex attached short values and repeats', () => {
  it.each([
    [['-anever', '-s', 'workspace-write']],
    [['-a', 'on-request', '-sdanger-full-access']],
    [['-a', 'on-request', '-sread-only']],
    [['-a=never', '-s', 'workspace-write']],
    [['-a', 'on-request', '-s', 'workspace-write', '-a', 'never']],
    [['-a', 'on-request', '-s', 'workspace-write', '-anever']],
    [['-a', 'on-request', '-s', 'workspace-write', '-s', 'danger-full-access']],
    [['-a', 'on-request', '-s', 'workspace-write', '--sandbox=workspace-write']],
    [['-a', 'on-request', '-s', 'workspace-write', '--ask-for-approval', 'on-request']],
  ])('rejects %j', (args: string[]) => {
    expect(() => build(rule('codex', args))).toThrow();
  });
  it.each([
    [['-aon-request', '-sworkspace-write']],
    [['--ask-for-approval=on-request', '--sandbox', 'workspace-write']],
    [CODEX_OK],
  ])('accepts %j', (args: string[]) => {
    expect(() => build(rule('codex', args))).not.toThrow();
  });
});
