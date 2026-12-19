import { describe, expect, it } from 'vitest';
import { buildLaunchCommand, loadCliRule, type ReadOnlyLaunchParams } from '../src/core/rules.js';

const PARAMS = {
  name: 'ro',
  agentId: 'ag_ro',
  parentLabel: 'operator',
  mcpConfigPath: '/h/run/ag_ro.mcp.json',
  mcpCommand: '/usr/bin/node',
  mcpEntry: '/repo/dist/mcp.js',
  orknexHome: '/h',
};
const ALLOW = ['mcp__orknex__inbox_read', 'mcp__orknex__agent_send'];
const RO: ReadOnlyLaunchParams = {
  cwd: '/work/repo',
  outDir: '/h/out/ag_ro',
  webDomains: ['developers.google.com', 'www.schafer.com.tr'],
};

function flagValues(args: string[], flag: string): string[] {
  const i = args.indexOf(flag);
  const out: string[] = [];
  for (let j = i + 1; j < args.length && !args[j]!.startsWith('--'); j += 1) out.push(args[j]!);
  return out;
}

describe('read-only profile — claude', () => {
  const cmd = buildLaunchCommand(loadCliRule('claude'), { ...PARAMS, readOnly: RO }, ALLOW);

  it('keeps manual permission mode', () => {
    expect(cmd.args[cmd.args.indexOf('--permission-mode') + 1]).toBe('manual');
  });

  it('pre-allows only scoped reads, report writes and listed web domains', () => {
    const allowed = flagValues(cmd.args, '--allowedTools');
    expect(allowed).toEqual([
      ...ALLOW,
      'Read(//work/repo/**)',
      'Read(//h/out/ag_ro/**)',
      'Edit(//h/out/ag_ro/**)',
      'WebSearch',
      'WebFetch(domain:developers.google.com)',
      'WebFetch(domain:www.schafer.com.tr)',
    ]);
    expect(allowed.some((t) => /^(Bash|Write|Edit\(\/\/work)/.test(t) || t === 'WebFetch')).toBe(false);
  });

  it('denies shell, notebooks and every write inside the repo', () => {
    const denied = flagValues(cmd.args, '--disallowedTools');
    expect(denied).toEqual(expect.arrayContaining(['Bash', 'NotebookEdit', 'Edit(//work/repo/**)']));
  });

  it('does not use --add-dir (it would stop on a trust screen; the Edit rule is enough)', () => {
    expect(cmd.args).not.toContain('--add-dir');
  });

  it('launches unchanged without the profile', () => {
    const plain = buildLaunchCommand(loadCliRule('claude'), PARAMS, ALLOW);
    expect(plain.args).not.toContain('--add-dir');
    // No Read rule is ALLOWED; the deny list after --disallowedTools may name files agents must not read.
    const allowedPart = plain.args.slice(0, plain.args.indexOf('--disallowedTools'));
    expect(allowedPart.some((a) => a.startsWith('Read('))).toBe(false);
  });
});

describe('read-only profile — gemini (agy)', () => {
  const cmd = buildLaunchCommand(loadCliRule('gemini'), { ...PARAMS, readOnly: RO }, ALLOW);
  const settings = JSON.parse(cmd.args[cmd.args.indexOf('--settings') + 1]!) as {
    agentMode: string;
    toolPermission: string;
    allowNonWorkspaceAccess: boolean;
    permissions: { allow: string[]; deny: string[] };
  };

  it('uses request-review with only generated allow rules and a command deny', () => {
    expect(settings.toolPermission).toBe('request-review');
    expect(settings.agentMode).toBe('');
    expect(settings.allowNonWorkspaceAccess).toBe(false);
    expect(settings.permissions.allow).toEqual([
      'mcp(orknex/inbox_read)',
      'mcp(orknex/agent_send)',
      'read(/work/repo)',
      'read(/h/out/ag_ro)',
      'write_file(/h/out/ag_ro)',
      'read_url(developers.google.com)',
      'read_url(www.schafer.com.tr)',
    ]);
    expect(settings.permissions.deny).toEqual(['command(*)', 'write_file(/work/repo)']);
    expect(flagValues(cmd.args, '--add-dir')).toEqual(['/h/out/ag_ro']);
  });

  it('still rejects a hand-written request-review rule with extra allow entries', () => {
    const rule = loadCliRule('gemini');
    const tampered = {
      ...rule,
      args: [
        '--settings',
        JSON.stringify({
          agentMode: '',
          toolPermission: 'request-review',
          allowNonWorkspaceAccess: false,
          permissions: { allow: ['read(/work/repo)'], deny: ['command(*)', 'write_file(/work/repo)'] },
        }),
      ],
    };
    // Without the read-only profile those rules are not generated, so they are refused.
    expect(() => buildLaunchCommand(tampered, PARAMS, ALLOW)).toThrow(/toolPermission/);
  });
});

describe('read-only profile — agy MCP server denies', () => {
  it('denies each other MCP server by name and keeps orknex allowed', () => {
    const cmd = buildLaunchCommand(
      loadCliRule('gemini'),
      { ...PARAMS, readOnly: { ...RO, geminiDenyMcpServers: ['chrome-devtools', 'claude-in-chrome'] } },
      ALLOW,
    );
    const settings = JSON.parse(cmd.args[cmd.args.indexOf('--settings') + 1]!) as {
      permissions: { allow: string[]; deny: string[] };
    };
    expect(settings.permissions.deny).toEqual([
      'command(*)',
      'write_file(/work/repo)',
      'mcp(chrome-devtools/*)',
      'mcp(claude-in-chrome/*)',
    ]);
    expect(settings.permissions.allow).toContain('mcp(orknex/inbox_read)');
  });

  it.each(['orknex', '*', 'a/b', 'x)'])('refuses server name %s', (bad) => {
    expect(() =>
      buildLaunchCommand(loadCliRule('gemini'), { ...PARAMS, readOnly: { ...RO, geminiDenyMcpServers: [bad] } }, ALLOW),
    ).toThrow(/MCP server name/);
  });
});

describe('read-only profile — guards', () => {
  const claude = loadCliRule('claude');
  it.each([
    ['grok', 'grok'],
    ['muse', 'muse'],
  ])('is refused for %s', (cli) => {
    expect(() => buildLaunchCommand(loadCliRule(cli), { ...PARAMS, readOnly: RO }, ALLOW)).toThrow(/Read-only profile/);
  });

  it('refuses an outDir inside the repo', () => {
    expect(() =>
      buildLaunchCommand(claude, { ...PARAMS, readOnly: { ...RO, outDir: '/work/repo/out' } }, ALLOW),
    ).toThrow(/outside the agent cwd/);
  });

  it.each(['/work/../etc', 'relative/path', '/work/repo*', '/work/re po', '/work/(x)', '/'])(
    'refuses unsafe path %s',
    (bad) => {
      expect(() => buildLaunchCommand(claude, { ...PARAMS, readOnly: { ...RO, cwd: bad } }, ALLOW)).toThrow();
    },
  );

  it.each(['*', 'localhost', 'a.com/path', 'x.com)', 'EVIL..com', '-a.com'])('refuses domain %s', (bad) => {
    expect(() =>
      buildLaunchCommand(claude, { ...PARAMS, readOnly: { ...RO, webDomains: [bad] } }, ALLOW),
    ).toThrow(/web domain/);
  });

  it('refuses more than 10 domains', () => {
    const many = Array.from({ length: 11 }, (_, i) => `d${i}.example.com`);
    expect(() => buildLaunchCommand(claude, { ...PARAMS, readOnly: { ...RO, webDomains: many } }, ALLOW)).toThrow(
      /at most 10/,
    );
  });

});

describe('read-only profile — codex', () => {
  const cmd = buildLaunchCommand(loadCliRule('codex'), { ...PARAMS, readOnly: RO }, ALLOW);
  const flagVals = (flag: string): string[] =>
    cmd.args.flatMap((a, i) => (a === flag ? [cmd.args[i + 1] ?? ''] : []));

  it('uses approval never, workspace-write and a working root of outDir', () => {
    expect(flagVals('-a')).toEqual(['never']);
    expect(flagVals('-s')).toEqual(['workspace-write']);
    expect(flagVals('-C')).toEqual([RO.outDir]);
  });

  it('adds the generated sandbox overrides: no network, no extra roots, no /tmp', () => {
    const overrides = flagVals('-c');
    for (const o of [
      'sandbox_workspace_write.network_access=false',
      'sandbox_workspace_write.writable_roots=[]',
      'sandbox_workspace_write.exclude_slash_tmp=true',
      'sandbox_workspace_write.exclude_tmpdir_env_var=true',
    ]) {
      expect(overrides.filter((x) => x === o)).toHaveLength(1);
    }
    expect(cmd.args).not.toContain('on-request');
    expect(cmd.args).not.toContain('danger-full-access');
  });

  it('leaves non-read-only codex launches unchanged (on-request, no -C)', () => {
    const plain = buildLaunchCommand(loadCliRule('codex'), PARAMS, ALLOW);
    expect(plain.args.slice(0, 4)).toEqual(['-a', 'on-request', '-s', 'workspace-write']);
    expect(plain.args).not.toContain('-C');
    expect(plain.args.some((a) => a.startsWith('sandbox_workspace_write'))).toBe(false);
  });

  it('refuses `never` in a normal launch, even from a rule override', () => {
    const rule = loadCliRule('codex');
    expect(() => buildLaunchCommand({ ...rule, args: ['-a', 'never', ...rule.args.slice(2)] }, PARAMS, ALLOW)).toThrow(
      /on-request/,
    );
  });

  it('refuses `never` without the outDir root even in the read-only profile', () => {
    const rule = loadCliRule('codex');
    const ro = { ...PARAMS, readOnly: RO };
    // Rule already says never and a foreign -C: the builder cannot find on-request to replace.
    expect(() => buildLaunchCommand({ ...rule, args: ['-a', 'never', ...rule.args.slice(2)] }, ro, ALLOW)).toThrow(
      /on-request/,
    );
    // Foreign second -C or a hand-written sandbox override cannot ride along.
    expect(() => buildLaunchCommand({ ...rule, args: [...rule.args, '-C', '/work/repo'] }, ro, ALLOW)).toThrow(/-C/);
    expect(() =>
      buildLaunchCommand({ ...rule, args: [...rule.args, '-c', 'sandbox_workspace_write.network_access=true'] }, ro, ALLOW),
    ).toThrow(/sandbox/);
    expect(() =>
      buildLaunchCommand({ ...rule, args: [...rule.args, '-c', 'sandbox_workspace_write.writable_roots=["/"]'] }, ro, ALLOW),
    ).toThrow(/sandbox/);
    // An extra writable root from a copied rule would be writable without a prompt under `-a never`.
    expect(() => buildLaunchCommand({ ...rule, args: [...rule.args, '--add-dir', '/work/repo'] }, ro, ALLOW)).toThrow(
      /--add-dir/,
    );
    expect(() => buildLaunchCommand({ ...rule, args: [...rule.args, '--add-dir=/work/repo'] }, ro, ALLOW)).toThrow(
      /--add-dir/,
    );
  });

  it('refuses a user-supplied -C in a normal launch', () => {
    const rule = loadCliRule('codex');
    expect(() => buildLaunchCommand({ ...rule, args: [...rule.args, '-C', '/'] }, PARAMS, ALLOW)).toThrow(/-C/);
  });

  it('still forbids the bypass flags in the read-only profile', () => {
    const rule = loadCliRule('codex');
    for (const bad of ['--dangerously-bypass-approvals-and-sandbox', '--yolo', 'danger-full-access']) {
      expect(() =>
        buildLaunchCommand({ ...rule, args: [...rule.args, bad] }, { ...PARAMS, readOnly: RO }, ALLOW),
      ).toThrow();
    }
  });

  it('rejects evren with the read-only profile', () => {
    expect(() => buildLaunchCommand(loadCliRule('evren'), { ...PARAMS, readOnly: RO }, ALLOW)).toThrow();
  });
});
