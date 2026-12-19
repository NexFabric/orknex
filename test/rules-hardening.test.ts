import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AUTO_ALLOW_TOOL_RE, initOrknexHome, OrknexConfigSchema } from '../src/core/config.js';
import { redactSecrets } from '../src/core/redact.js';
import { buildLaunchCommand } from '../src/core/rules.js';
import type { CliRule } from '../src/core/types.js';

function rule(cli: 'claude' | 'codex' | 'gemini', args: string[]): CliRule {
  return {
    cli,
    binary: cli === 'gemini' ? 'agy' : cli === 'evren' ? 'codex' : cli,
    args,
    supportsAllowedTools: cli === 'claude',
    forbiddenArgs: [],
    systemPromptTemplate: 'x',
  } as unknown as CliRule;
}
const params = { name: 'a', agentId: 'id', parentLabel: 'p', mcpConfigPath: '/x' };
const build = (r: CliRule, tools: string[] = []) => buildLaunchCommand(r, params, tools);

describe('autoAllowMcpTools allowlist', () => {
  const ok = ['inbox_read', 'inbox_ack', 'agent_list', 'agent_screen', 'agent_send'];
  it.each(ok)('accepts %s', (n) => {
    expect(AUTO_ALLOW_TOOL_RE.test(`mcp__orknex__${n}`)).toBe(true);
    expect(() => build(rule('claude', ['--permission-mode', 'manual']), [`mcp__orknex__${n}`])).not.toThrow();
  });
  it.each([
    'Bash(*)', 'Bash(rm:*)', 'Edit(**)', 'Write(/tmp/**)', 'mcp__orknex', 'mcp__orknex__*',
    'mcp__orknex__agent_start', 'mcp__orknex__agent_stop', '--x', 'Bash', 'mcp__orknex__inbox_read ',
  ])('rejects %s in launch command', (t) => {
    expect(AUTO_ALLOW_TOOL_RE.test(t)).toBe(false);
    expect(() => build(rule('claude', ['--permission-mode', 'manual']), [t])).toThrow(/Forbidden entry/);
  });
  it('config schema rejects wildcards', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'orknex-schema-'));
    const project = fs.mkdtempSync(path.join(os.tmpdir(), 'orknex-schema-proj-'));
    try {
      const { configPath } = initOrknexHome(home, project);
      const cfg = JSON.parse(fs.readFileSync(configPath, 'utf8')) as {
        permissions: { autoAllowMcpTools: string[] };
      };
      expect(() => OrknexConfigSchema.parse(cfg)).not.toThrow();
      for (const bad of ['Bash(*)', 'mcp__orknex', 'mcp__orknex__*', 'mcp__orknex__agent_start']) {
        const mutated = { ...cfg, permissions: { ...cfg.permissions, autoAllowMcpTools: [bad] } };
        expect(() => OrknexConfigSchema.parse(mutated)).toThrow();
      }
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
      fs.rmSync(project, { recursive: true, force: true });
    }
  });
  it('init refuses to persist "/" or the orknex home itself as the first allowed dir', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'orknex-init-guard-'));
    try {
      expect(() => initOrknexHome(home, '/')).toThrow(/root/);
      expect(() => initOrknexHome(home, home)).toThrow();
      expect(fs.existsSync(path.join(home, 'config.json'))).toBe(false);
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
});

describe('codex args', () => {
  const good = ['-a', 'on-request', '-s', 'workspace-write'];
  it('accepts the shipped args', () => {
    expect(() => build(rule('codex', good))).not.toThrow();
  });
  it.each([
    [[]], [['-a', 'on-request']], [['-s', 'workspace-write']], [[...good, '--yolo']],
    [[...good, '--full-auto']], [[...good, '-c', 'approval_policy="never"']],
    [[...good, '--config', 'sandbox_mode="danger-full-access"']],
    [[...good, '--config=approval_policy=never']], [['-a', 'never', '-s', 'workspace-write']],
    [['-a', 'on-request', '-s', 'danger-full-access']], [['-a', 'on-request', '-s', 'read-only']],
  ])('rejects %j', (args) => {
    expect(() => build(rule('codex', args))).toThrow();
  });
});

describe('codex flag names with a value', () => {
  const good = ['-a', 'on-request', '-s', 'workspace-write'];
  it.each([['--full-auto=true'], ['--yolo=true'], ['--dangerously-bypass-approvals-and-sandbox=1'], ['--approve-for-me=yes']])(
    'rejects %s',
    (flag) => {
      expect(() => build(rule('codex', [...good, flag]))).toThrow(/Forbidden Codex/);
    },
  );
});

describe('rule binary allowlist', () => {
  const withBinary = (r: CliRule, binary: string): CliRule => ({ ...r, binary }) as CliRule;
  const codexGood = ['-a', 'on-request', '-s', 'workspace-write'];
  it('accepts the expected basename, also as an absolute path', () => {
    expect(() => build(withBinary(rule('claude', ['--permission-mode', 'manual']), '/opt/bin/claude'))).not.toThrow();
    expect(() => build(withBinary(rule('codex', codexGood), '/usr/local/bin/codex'))).not.toThrow();
    const geminiSettings = ['--settings', '{"agentMode":"","toolPermission":"strict","allowNonWorkspaceAccess":false}'];
    expect(() => build(withBinary(rule('gemini', geminiSettings), '/opt/homebrew/bin/agy'))).not.toThrow();
  });
  it.each([
    ['claude', 'env'], ['claude', '/usr/bin/env'], ['claude', 'sh'], ['claude', '/bin/sh'], ['claude', 'codex'],
    ['claude', 'claude '], ['claude', '/tmp/claude/node'], ['codex', 'claude'], ['gemini', 'gemini'], ['codex', 'bash'],
  ] as const)('rejects %s with binary %j', (cli, binary) => {
    const args = cli === 'codex' ? codexGood : cli === 'claude' ? ['--permission-mode', 'manual'] : ['--mode', 'default'];
    expect(() => build(withBinary(rule(cli, args), binary))).toThrow(/not allowed for CLI/);
  });
  it('rejects env with an identity env file as its first argument', () => {
    const r = withBinary(rule('claude', ['ORKNEX_MCP_ENV_FILE=/tmp/x.env', 'claude', '--permission-mode', 'manual']), 'env');
    expect(() => build(r)).toThrow(/not allowed for CLI/);
  });
  it('rejects a CLI without an expected binary', () => {
    expect(() => build({ ...rule('claude', []), cli: 'qwen', binary: 'qwen' } as unknown as CliRule)).toThrow(/not allowed/);
  });
});

describe('gemini args', () => {
  // Each case is wrapped once more: it.each spreads a bare array into separate callback arguments.
  it.each([[['--yolo']], [['-y']], [['--mode=auto']], [['--mode', 'auto']], [['--approval-mode=yolo']]])(
    'rejects %j',
    (a: string[]) => {
      expect(() => build(rule('gemini', a))).toThrow();
    },
  );
  const SAFE_SETTINGS = ['--settings', '{"agentMode":"","toolPermission":"strict","allowNonWorkspaceAccess":false}'];
  it('accepts the session settings that force approvals on', () => {
    expect(() => build(rule('gemini', SAFE_SETTINGS))).not.toThrow();
    expect(() =>
      build(rule('gemini', ['--settings', '{"agentMode":"","toolPermission":"request-review","allowNonWorkspaceAccess":false,"permissions":{"allow":["mcp(orknex/inbox_read)"]}}']), ['mcp__orknex__inbox_read']),
    ).not.toThrow();
  });
  it('rejects request-review without an explicit allow list (global command rules would leak)', () => {
    expect(() =>
      build(rule('gemini', ['--settings', '{"agentMode":"","toolPermission":"request-review","allowNonWorkspaceAccess":false}'])),
    ).toThrow();
  });
  it.each([
    [[]],
    [['--settings', '{"agentMode":"accept-edits","toolPermission":"strict","allowNonWorkspaceAccess":false}']],
    [['--settings', '{"agentMode":"","toolPermission":"always-proceed","allowNonWorkspaceAccess":false}']],
    [['--settings', '{"agentMode":"","toolPermission":"strict","allowNonWorkspaceAccess":true}']],
    [['--settings', '{"agentMode":"","toolPermission":"strict"}']],
    [['--settings', 'not json']],
  ])('rejects missing or unsafe settings %j', (a: string[]) => {
    expect(() => build(rule('gemini', a))).toThrow();
  });
});

describe('redaction additions', () => {
  const secrets: Array<[string, string]> = [
    ['aws_secret_access_key=wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY', 'wJalrXUtnFEMI'],
    ['key sk_live_abcdefghij1234567890', 'sk_live_abc'],
    ['key sk_test_abcdefghij1234567890', 'sk_test_abc'],
    ['xoxb-123456789012-abcdefghijkl', 'xoxb-1234'],
    ['xoxp-123456789012-abcdefghijkl', 'xoxp-1234'],
    ['curl -H "X: Bearer abcdef1234567890abcdef"', 'abcdef1234567890'],
    ['postgres://admin:hunter2pass@db.example.com/x', 'hunter2pass'],
    ['token ya29.a0AfH6SMBabcdefghijklmnopqrstuv', 'a0AfH6SMB'],
  ];
  it.each(secrets)('redacts %s', (input, leaked) => {
    const r = redactSecrets(input);
    expect(r.redacted).toBe(true);
    expect(r.text).not.toContain(leaked);
  });
  it.each([
    'https://example.com/path', 'user@example.com', 'Bearer of bad news', 'sk_live is a prefix',
    'postgres://localhost:5432/db', 'the ya29 value', 'xoxo hugs',
  ])('leaves %s unchanged', (s) => {
    expect(redactSecrets(s)).toEqual({ text: s, redacted: false });
  });
});
