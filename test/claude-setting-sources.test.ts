import { describe, expect, it } from 'vitest';
import { OrknexConfigSchema } from '../src/core/config.js';
import { buildLaunchCommand, loadCliRule, OPERATOR_ONLY_BASH_DENY } from '../src/core/rules.js';

const PARAMS = {
  name: 'orch',
  agentId: 'ag_abc',
  parentLabel: 'operator',
  mcpConfigPath: '/h/run/ag_abc.mcp.json',
  mcpCommand: '/usr/bin/node',
  mcpEntry: '/repo/dist/mcp.js',
  orknexHome: '/h',
};
const ALLOW = ['mcp__orknex__inbox_read'];
const UUID = '123e4567-e89b-42d3-a456-426614174000';

function sources(args: string[]): string[] {
  const out: string[] = [];
  args.forEach((a, i) => {
    if (a === '--setting-sources') out.push(args[i + 1] ?? '');
  });
  return out;
}

describe('claude --setting-sources', () => {
  const claude = loadCliRule('claude');

  it('is generated on every launch path and defaults to user', () => {
    expect(sources(buildLaunchCommand(claude, PARAMS, ALLOW).args)).toEqual(['user']);
    expect(sources(buildLaunchCommand(claude, { ...PARAMS, sessionId: UUID }, ALLOW).args)).toEqual(['user']);
    expect(sources(buildLaunchCommand(claude, { ...PARAMS, resumeSessionId: UUID }, ALLOW).args)).toEqual(['user']);
    const ro = { cwd: '/work/repo', outDir: '/h/out/ag_abc', webDomains: [] as string[] };
    // Read-only loads no settings file and no other MCP server, whatever the operator chose.
    const args = buildLaunchCommand(claude, { ...PARAMS, readOnly: ro, claudeSettingSources: 'user,project' }, ALLOW).args;
    expect(sources(args)).toEqual(['']);
    expect(args).toContain('--strict-mcp-config');
  });

  it('takes the operator choice from the allowlist only', () => {
    expect(sources(buildLaunchCommand(claude, { ...PARAMS, claudeSettingSources: 'user,project' }, ALLOW).args)).toEqual([
      'user,project',
    ]);
    expect(() =>
      buildLaunchCommand(claude, { ...PARAMS, claudeSettingSources: 'project' as never }, ALLOW),
    ).toThrow();
  });

  it('refuses the flag from a rule file in every spelling', () => {
    for (const extra of [['--setting-sources', 'user,project,local'], ['--setting-sources=project']]) {
      expect(() => buildLaunchCommand({ ...claude, args: [...claude.args, ...extra] }, PARAMS, ALLOW)).toThrow();
    }
  });

  it('config accepts only allowlisted values', () => {
    const base = {
      version: 1, tmuxSocket: 's', allowedDirs: [],
      limits: { maxAgents: 1, maxDepth: 1, maxRuntimeSec: 1, onRuntimeExceeded: 'notify', maxMessageBytes: 1, maxScreenLines: 1, wakeDebounceSec: 0 },
      permissions: { autoAllowMcpTools: [] }, notifications: { macos: false, debounceSec: 0 }, defaultCli: 'claude',
    };
    expect(OrknexConfigSchema.safeParse({ ...base, claude: { settingSources: 'user,project,local' } }).success).toBe(true);
    expect(OrknexConfigSchema.safeParse({ ...base, claude: { settingSources: 'project' } }).success).toBe(false);
    expect(OrknexConfigSchema.safeParse({ ...base, agentEnv: { passthrough: ['MY_TOKEN'] } }).success).toBe(true);
    expect(OrknexConfigSchema.safeParse({ ...base, agentEnv: { passthrough: ['A=B'] } }).success).toBe(false);
  });

  it('denies the operator-only lifecycle commands to agent shells', () => {
    for (const c of ['send', 'start', 'go', 'screen', 'stop', 'reconcile', 'audit', 'setup-agy', 'setup-grok']) {
      expect(OPERATOR_ONLY_BASH_DENY).toContain(`Bash(orknex ${c}:*)`);
      expect(OPERATOR_ONLY_BASH_DENY).toContain(`Bash(ork ${c}:*)`);
      expect(OPERATOR_ONLY_BASH_DENY).toContain(`Bash(*orknex ${c}*)`);
      expect(OPERATOR_ONLY_BASH_DENY).toContain(`Bash(*cli.js ${c}*)`);
    }
  });
});
