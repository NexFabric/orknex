import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { OrknexError } from '../src/core/errors.js';
import { shouldNotify } from '../src/core/notify.js';
import { buildLaunchCommand, loadCliRule } from '../src/core/rules.js';
import { classifyScreen, extractChromeLines, readComposerText, showsApprovalPrompt, showsGeminiSurvey, wakeBlockedAt } from '../src/core/state.js';

const CLAUDE_IDLE_FIXTURE = [
  '  Claude Code v2.1.331',
  '  Opus 4.6 · Claude Max',
  '  ~/code/demo',
  '',
  '────────────────────────────────────────────────────────────────────────────────',
  '❯ Try "refactor ui.py"',
  '────────────────────────────────────────────────────────────────────────────────',
  '  manual mode on · ? for shortcuts',
].join('\n');

const CLAUDE_TRUST_DIALOG_FIXTURE = [
  '  Quick safety check: Is this a project you created or one you trust?',
  '',
  '  ~/code/demo',
  '',
  '  ❯ 1. Yes, I trust this folder',
  '    2. No, exit',
  '',
  '  Enter to confirm · Esc to cancel',
].join('\n');

const CLAUDE_PERMISSION_PROMPT_FIXTURE = [
  '  Bash command',
  '',
  '    touch /tmp/orknex-smoke.txt',
  '    Create an empty scratch file',
  '',
  '  Do you want to proceed?',
  '  ❯ 1. Yes',
  '    2. No',
  '',
  '  Esc to cancel · Tab to amend',
].join('\n');

const CLAUDE_BUSY_FIXTURE = [
  '  ● Reading src/core/state.ts',
  '  ✻ Thinking… (12s · ↓ 420 tokens)',
  '',
  '────────────────────────────────────────────────────────────────────────────────',
  '❯ ',
  '────────────────────────────────────────────────────────────────────────────────',
  '  esc to interrupt · ctrl+c to exit',
].join('\n');

const CLAUDE_SCROLLBACK_FALSE_POSITIVE_FIXTURE = [
  '  Earlier output quoted a trust screen:',
  '  Quick safety check: Is this a project you created or one you trust?',
  '  Do you want to proceed?',
  '  Enter to confirm · Esc to cancel',
  '  I have finished checking that text for you.',
  '',
  '────────────────────────────────────────────────────────────────────────────────',
  '❯ Try "write tests"',
  '────────────────────────────────────────────────────────────────────────────────',
  '  manual mode on · ? for shortcuts',
].join('\n');

describe('rules & buildLaunchCommand', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('loads bundled rules/claude.json', () => {
    const rule = loadCliRule('claude');
    expect(rule.cli).toBe('claude');
    expect(rule.binary).toBe('claude');
    expect(rule.chromeLines).toBe(4);
    expect(rule.startupGraceSec).toBe(15);
    expect(rule.submitDelayMs).toBe(500);
    expect(rule.forbiddenArgs).toContain('--dangerously-skip-permissions');
  });

  it('prefers <home>/rules/<cli>.json override when present', () => {
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'orknex-rule-home-'));
    tempDirs.push(tmpHome);
    const rulesDir = path.join(tmpHome, 'rules');
    fs.mkdirSync(rulesDir, { recursive: true });

    const base = loadCliRule('claude');
    const override = { ...base, startupGraceSec: 42 };
    fs.writeFileSync(path.join(rulesDir, 'claude.json'), JSON.stringify(override), 'utf8');

    const loaded = loadCliRule('claude', tmpHome);
    expect(loaded.startupGraceSec).toBe(42);
  });

  it('rejects path-traversal and invalid CLI names with VALIDATION_ERROR', () => {
    for (const badName of ['../claude', 'foo/bar', '..\\claude', '', 'CLAUDE']) {
      expect(() => loadCliRule(badName)).toThrowError(OrknexError);
      try {
        loadCliRule(badName);
      } catch (err) {
        expect(err).toBeInstanceOf(OrknexError);
        expect((err as OrknexError).code).toBe('VALIDATION_ERROR');
      }
    }
  });

  it('builds launch command with --permission-mode manual and optional --allowedTools', () => {
    const rule = loadCliRule('claude');
    const params = {
      name: 'worker',
      agentId: 'ag_1234567890ab',
      parentLabel: 'main',
      mcpConfigPath: '/tmp/ag_1234567890ab.mcp.json',
    };

    const withAllow = buildLaunchCommand(rule, params, [
      'mcp__orknex__inbox_read',
      'mcp__orknex__inbox_ack',
    ]);
    expect(withAllow.command).toBe('claude');
    expect(withAllow.args).toContain('--permission-mode');
    expect(withAllow.args[withAllow.args.indexOf('--permission-mode') + 1]).toBe('manual');
    expect(withAllow.args).toContain('--name');
    expect(withAllow.args[withAllow.args.indexOf('--name') + 1]).toBe('worker');
    expect(withAllow.args).toContain('--mcp-config');
    expect(withAllow.args[withAllow.args.indexOf('--mcp-config') + 1]).toBe(params.mcpConfigPath);
    const sysPrompt = withAllow.args[withAllow.args.indexOf('--append-system-prompt') + 1];
    expect(sysPrompt).toContain('id=ag_1234567890ab');
    expect(sysPrompt).toContain('name=worker');
    expect(sysPrompt).toContain('parent=main');
    const allowAt = withAllow.args.indexOf('--allowedTools');
    expect(withAllow.args.slice(allowAt, allowAt + 3)).toEqual([
      '--allowedTools',
      'mcp__orknex__inbox_read',
      'mcp__orknex__inbox_ack',
    ]);
    // Every Claude agent's Bash tool is denied the operator-only approve command.
    const denyAt = withAllow.args.indexOf('--disallowedTools');
    expect(denyAt).toBeGreaterThan(allowAt + 2);
    expect(withAllow.args.slice(denyAt + 1)).toContain('Bash(orknex approve:*)');

    const strict = buildLaunchCommand(rule, params, []);
    expect(strict.args).not.toContain('--allowedTools');
  });

  it('throws POLICY_DENIED if forbiddenArgs appear in built command', () => {
    const base = loadCliRule('claude');
    const params = {
      name: 'worker',
      agentId: 'ag_1234567890ab',
      parentLabel: 'main',
      mcpConfigPath: '/tmp/ag.mcp.json',
    };

    const badRules = [
      { ...base, args: [...base.args, '--dangerously-skip-permissions'] },
      { ...base, args: [...base.args, '--allow-dangerously-skip-permissions'] },
      { ...base, args: ['--permission-mode', 'bypassPermissions'] },
      { ...base, args: ['--permission-mode=bypassPermissions'] },
    ];

    for (const badRule of badRules) {
      try {
        buildLaunchCommand(badRule, params, []);
        expect.unreachable('Expected POLICY_DENIED error');
      } catch (err) {
        expect(err).toBeInstanceOf(OrknexError);
        expect((err as OrknexError).code).toBe('POLICY_DENIED');
      }
    }
  });
});

describe('state classifier (Claude v2.1.331 fixtures)', () => {
  it('blocks a pre-paste wake once the pane becomes busy', () => {
    const claude = loadCliRule('claude');
    const pane = `Working (esc to interrupt)\n${'─'.repeat(20)}\n❯ \n  ? for shortcuts`;
    expect(wakeBlockedAt(pane, claude, 'before_paste')).toBe(true);
  });
  const rule = loadCliRule('claude');

  it('classifies live idle screen as idle', () => {
    expect(
      classifyScreen({
        paneText: CLAUDE_IDLE_FIXTURE,
        hasSession: true,
        dbStatus: 'starting',
        rule,
        ageSec: 30,
      }),
    ).toBe('idle');
  });

  it('classifies live workspace trust dialog as waiting_approval', () => {
    expect(
      classifyScreen({
        paneText: CLAUDE_TRUST_DIALOG_FIXTURE,
        hasSession: true,
        dbStatus: 'starting',
        rule,
        ageSec: 3,
      }),
    ).toBe('waiting_approval');
  });

  it('classifies tool permission prompt as waiting_approval', () => {
    expect(
      classifyScreen({
        paneText: CLAUDE_PERMISSION_PROMPT_FIXTURE,
        hasSession: true,
        dbStatus: 'busy',
        rule,
        ageSec: 40,
      }),
    ).toBe('waiting_approval');
  });

  it('classifies busy screen (esc to interrupt) as busy', () => {
    expect(
      classifyScreen({
        paneText: CLAUDE_BUSY_FIXTURE,
        hasSession: true,
        dbStatus: 'idle',
        rule,
        ageSec: 25,
      }),
    ).toBe('busy');
  });

  it('[Test #10] ignores approval text in scrollback above bottom chromeLines', () => {
    const chrome = extractChromeLines(CLAUDE_SCROLLBACK_FALSE_POSITIVE_FIXTURE, rule.chromeLines);
    expect(chrome).not.toContain('Quick safety check:');
    expect(chrome).not.toContain('Esc to cancel');
    expect(
      classifyScreen({
        paneText: CLAUDE_SCROLLBACK_FALSE_POSITIVE_FIXTURE,
        hasSession: true,
        dbStatus: 'busy',
        rule,
        ageSec: 60,
      }),
    ).toBe('idle');
  });

  it('classifies blank/loading screen within startupGraceSec as starting', () => {
    expect(
      classifyScreen({
        paneText: '\n\n   Loading Claude...\n',
        hasSession: true,
        dbStatus: 'starting',
        rule,
        ageSec: 15,
      }),
    ).toBe('starting');
  });

  it('fails safe to waiting_approval on unknown prompt after startupGraceSec', () => {
    expect(
      classifyScreen({
        paneText: 'Unexpected modal prompt\nPress a key',
        hasSession: true,
        dbStatus: 'idle',
        rule,
        ageSec: 16,
      }),
    ).toBe('waiting_approval');
  });

  it('classifies missing tmux session as dead unless dbStatus is stopped', () => {
    expect(
      classifyScreen({
        paneText: '',
        hasSession: false,
        dbStatus: 'idle',
        rule,
        ageSec: 20,
      }),
    ).toBe('dead');

    expect(
      classifyScreen({
        paneText: '',
        hasSession: false,
        dbStatus: 'stopped',
        rule,
        ageSec: 20,
      }),
    ).toBe('stopped');
  });
});

describe('shouldNotify debounce', () => {
  it('allows first notification when lastNotifiedAt is null', () => {
    expect(shouldNotify(null, 60, new Date('2026-11-24T00:00:00Z'))).toBe(true);
  });

  it('suppresses notifications inside debounce window and allows after elapsed', () => {
    const last = '2026-11-24T00:00:00.000Z';
    expect(shouldNotify(last, 60, new Date('2026-11-24T00:00:30.000Z'))).toBe(false);
    expect(shouldNotify(last, 60, new Date('2026-11-24T00:00:59.999Z'))).toBe(false);
    expect(shouldNotify(last, 60, new Date('2026-11-24T00:01:00.000Z'))).toBe(true);
    expect(shouldNotify(last, 60, new Date('2026-11-24T00:02:00.000Z'))).toBe(true);
  });

  it('returns true if lastNotifiedAt is unparseable', () => {
    expect(shouldNotify('not-a-date', 60, new Date('2026-11-24T00:00:00.000Z'))).toBe(true);
  });
});

describe('launch command hardening', () => {
  it('rejects dangerous autoAllowMcpTools and Claude permission modes other than manual/auto', () => {
    const baseRule = loadCliRule('claude');
    expect(() =>
      buildLaunchCommand(
        baseRule,
        { name: 'w', agentId: 'ag_1', parentLabel: 'op', mcpConfigPath: '/tmp/m.json' },
        ['Bash'],
      ),
    ).toThrowError(OrknexError);

    expect(() =>
      buildLaunchCommand(
        baseRule,
        { name: 'w', agentId: 'ag_1', parentLabel: 'op', mcpConfigPath: '/tmp/m.json' },
        ['--permission-mode'],
      ),
    ).toThrowError(OrknexError);

    for (const mode of ['bypassPermissions', 'acceptEdits', 'dontAsk', 'plan']) {
      const unsafeRule = {
        ...baseRule,
        args: baseRule.args.map((a) => (a === 'manual' ? mode : a)),
      };
      expect(() =>
        buildLaunchCommand(
          unsafeRule,
          { name: 'w', agentId: 'ag_1', parentLabel: 'op', mcpConfigPath: '/tmp/m.json' },
          [],
        ),
      ).toThrowError(OrknexError);
    }
    const autoRule = {
      ...baseRule,
      args: baseRule.args.map((a) => (a === 'manual' ? 'auto' : a)),
    };
    expect(() =>
      buildLaunchCommand(
        autoRule,
        { name: 'w', agentId: 'ag_1', parentLabel: 'op', mcpConfigPath: '/tmp/m.json' },
        [],
      ),
    ).not.toThrow();
  });
});

describe('Claude background-task panel', () => {
  const box = [
    '✻ Ionizing… (15s · ↓ 1.1k tokens)',
    '─────────────────────────────────────────────────────────────── orchestrator ─',
    '❯ ',
    '────────────────────────────────────────────────────────────────────────────────',
  ];
  const panel = [
    '  ⏺ main',
    '  ◯ general-purpose  Patching campaign-generation.ts service      2m 29s · ↓ 123.5k tokens',
    '  ◯ general-purpose  Inspecting campaign-constants.ts entries      2m 29s · ↓ 114.8k tokens',
    '  ◯ general-purpose  Applying p2 export patch                      2m 29s · ↓ 133.3k tokens',
  ];
  const classify = (paneText: string) =>
    classifyScreen({ paneText, hasSession: true, dbStatus: 'busy', rule: loadCliRule('claude'), ageSec: 999 });

  it('classifies a busy orchestrator with running subagents as busy, not waiting_approval', () => {
    const pane = [...box, '  ⏵⏵ auto mode on (shift+tab to cycle) · esc to interrupt · ↓ to manage', ...panel].join('\n');
    expect(classify(pane)).toBe('busy');
  });

  it('classifies an idle orchestrator with background subagents as idle', () => {
    const pane = [...box, '  ⏵⏵ auto mode on (shift+tab to cycle) · ↓ to manage', ...panel].join('\n');
    expect(classify(pane)).toBe('idle');
  });

  it('strips the panel when it is headed by the "enter to view" hint', () => {
    const pane = [
      ...box,
      '  manual mode on · ? for shortcuts',
      '  enter to view · x to stop · ctrl+x ctrl+k to stop all agents',
      '  ⏺ main',
      '❯ ◯ general-purpose  Verifying ai-derive-worker.ts edits      1m 47s · ↓ 111.0k tokens',
    ].join('\n');
    expect(classify(pane)).toBe('idle');
  });

  it('still reports a real approval prompt above nothing else', () => {
    expect(classify(CLAUDE_PERMISSION_PROMPT_FIXTURE)).toBe('waiting_approval');
  });

  it('does not strip bullet rows without the panel main row', () => {
    const pane = [...box, '  manual mode on · ? for shortcuts', '  ◯ something  odd', '  ◯ other  odd'].join('\n');
    expect(classify(pane)).toBe('waiting_approval');
  });
});

describe('Claude focused task panel (status line hidden)', () => {
  it('is idle when the panel has focus and only the composer box remains above it', () => {
    const pane = [
      '✻ Waiting for 3 background agents to finish',
      '─────────────────────────────────────────────────────────────── orchestrator ─',
      '❯ ',
      '────────────────────────────────────────────────────────────────────────────────',
      '  enter to view · x to stop · ctrl+x ctrl+k to stop all agents',
      '  ● main',
      '  ◯ general-purpose  Editing generation-slice.ts minimum prompt length   4m 27s · ↓ 142.5k tokens',
      '  ◯ general-purpose  Editing SavedProjectsPicker.error.test.tsx          4m 27s · ↓ 136.9k tokens',
      '❯ ◯ general-purpose  Editing export-snapshot-eligibility.ts              4m 27s · ↓ 152.6k tokens',
    ].join('\n');
    const status = classifyScreen({ paneText: pane, hasSession: true, dbStatus: 'busy', rule: loadCliRule('claude'), ageSec: 999 });
    expect(status).toBe('idle');
  });

  it('still reports an approval prompt that sits above the panel', () => {
    const pane = [CLAUDE_PERMISSION_PROMPT_FIXTURE, '  ● main', '  ◯ general-purpose  Doing work   1m · ↓ 1k tokens'].join('\n');
    const status = classifyScreen({ paneText: pane, hasSession: true, dbStatus: 'busy', rule: loadCliRule('claude'), ageSec: 999 });
    expect(status).toBe('waiting_approval');
  });
});

describe('Claude task panel wrapped in a narrow pane', () => {
  it('strips rows whose timer wrapped onto its own line', () => {
    const pane = [
      '─────────────────────────────────────────── orchestrator ─',
      '❯ ',
      '──────────────────────────────────────────────────────────',
      '  ⏵⏵ auto mode on (shift+tab to cycle) · ↓ to manage',
      '  ● main',
      '  ◯ general-purpose  Running TypeScript type check on project',
      '10m 22s · ↓ 200.0k tokens',
      '  ◯ general-purpose  Running campaign R3 tests and typecheck',
      '10m 22s · ↓ 177.8k tokens',
    ].join('\n');
    const status = classifyScreen({ paneText: pane, hasSession: true, dbStatus: 'busy', rule: loadCliRule('claude'), ageSec: 999 });
    expect(status).toBe('idle');
  });
});

describe('Claude task panel with queued-message suffix', () => {
  const rule = loadCliRule('claude');
  const status = (lines: string[]) =>
    classifyScreen({ paneText: lines.join('\n'), hasSession: true, dbStatus: 'busy', rule, ageSec: 999 });
  const composer = [
    '──────────────────────────────────── orchestrator ─',
    '❯ ',
    '────────────────────────────────────────────────────',
  ];

  it.each(['⏵⏵', '▸▸', '»'])('is busy when the timer line ends in "· 1 queued" (mode glyph %s)', (glyph) => {
    const pane = [
      ...composer,
      `  ${glyph} auto mode on (shift+tab to cycle) · esc to interrupt · ↓ to manage`,
      '  ● main',
      '  ◯ general-purpose  Running show.js helper script',
      '4m 16s · ↓ 209.2k tokens · 1 queued',
      '  ◯ general-purpose  Writing new fashion-studio-pack tests',
      '4m 16s · ↓ 176.9k tokens',
      '  ◯ general-purpose  Editing gemini-imagen-rules.ts via script',
      '4m 16s · ↓ 177.7k tokens',
    ];
    expect(status(pane)).toBe('busy');
  });

  it('is busy on a wide pane where the timer text trails the row', () => {
    const pane = [
      ...composer,
      '  ⏵⏵ auto mode on (shift+tab to cycle) · esc to interrupt · ↓ to manage',
      '  ● main',
      '  ◯ general-purpose  Running show.js helper script          4m 16s · ↓ 209.2k tokens · 1 queued',
      '  ◯ general-purpose  Writing new tests                      4m 16s · ↓ 176.9k tokens',
    ];
    expect(status(pane)).toBe('busy');
  });

  it('accepts other trailing segments but still requires the token counter', () => {
    const pane = [
      ...composer,
      '  ⏵⏵ auto mode on (shift+tab to cycle) · esc to interrupt · ↓ to manage',
      '  ● main',
      '  ◯ general-purpose  Working',
      '1h 2m 3s · ↓ 1.2k tokens · 2 queued · 1 pending',
    ];
    expect(status(pane)).toBe('busy');
  });

  it('still detects a genuine approval prompt above a panel with queued suffixes', () => {
    const pane = [
      CLAUDE_PERMISSION_PROMPT_FIXTURE,
      '  ● main',
      '  ◯ general-purpose  Doing work',
      '1m 2s · ↓ 1k tokens · 1 queued',
    ];
    expect(status(pane)).toBe('waiting_approval');
    expect(showsApprovalPrompt(pane.join('\n'), rule)).toBe(true);
  });
});

describe('Gemini (agy) feedback survey footer', () => {
  const rule = loadCliRule('gemini');
  const SURVEY = [
    "How's the CLI experience so far? Help us improve:",
    ' [1] Good  [2] Fine  [3] Bad  [0] Skip',
    '',
    '? for shortcuts                                                                      Orchestrator · Gemini 4 Neon · high',
  ];
  const classify = (lines: string[]) =>
    classifyScreen({ paneText: lines.join('\n'), hasSession: true, dbStatus: 'idle', rule, ageSec: 999 });

  it('is idle, may be skipped, but a paste or Enter into the survey itself is withheld', () => {
    const pane = ['  Bu iş bitti — yeni tura geçerken /clear at.', '', ...SURVEY];
    expect(classify(pane)).toBe('idle');
    expect(showsGeminiSurvey(pane.join('\n'), rule)).toBe(true);
    expect(wakeBlockedAt(pane.join('\n'), rule, 'before_paste')).toBe(true);
    expect(wakeBlockedAt(pane.join('\n'), rule, 'before_enter')).toBe(true);
  });

  it('never offers the Skip key while an approval prompt or spinner sits above the survey', () => {
    const prompt = ['Do you want to proceed?', '  1. Yes', '  2. No'];
    expect(showsGeminiSurvey([...prompt, ...SURVEY].join('\n'), rule)).toBe(false);
    expect(showsGeminiSurvey(['Thinking... (esc to cancel)', ...SURVEY].join('\n'), rule)).toBe(false);
    expect(showsGeminiSurvey(SURVEY.join('\n'), loadCliRule('claude'))).toBe(false);
  });

  it('reports an approval prompt above the survey to the before-Enter check', () => {
    const prompt = ['Do you want to proceed?', '  1. Yes', '  2. No'];
    expect(showsApprovalPrompt([...prompt, ...SURVEY].join('\n'), rule)).toBe(true);
    expect(showsApprovalPrompt(['done', ...SURVEY].join('\n'), rule)).toBe(false);
  });

  it('is idle when the effort word wrapped onto its own line', () => {
    const wrapped = [...SURVEY.slice(0, 3), '? for shortcuts                                           Orchestrator · Gemini 4 Neon ·', 'high'];
    expect(classify(['done', '', ...wrapped])).toBe('idle');
  });

  it('only applies to the gemini rule', () => {
    const status = classifyScreen({
      paneText: SURVEY.join('\n'), hasSession: true, dbStatus: 'idle', rule: loadCliRule('claude'), ageSec: 999,
    });
    expect(status).toBe('waiting_approval');
  });

  it('does not match a lookalike that is not at the bottom or has altered options', () => {
    expect(classify([...SURVEY, 'Do you want to proceed?', '  1. Yes  2. No', 'Enter to confirm'])).toBe('waiting_approval');
    expect(classify([SURVEY[0] as string, ' [1] Good  [2] Fine  [3] Bad  [9] Erase all', '', SURVEY[3] as string])).toBe('waiting_approval');
  });

  it('still reports a real approval prompt shown above the survey', () => {
    const prompt = ['Do you want to proceed?', '  1. Yes', '  2. No'];
    expect(classify([...prompt, ...SURVEY])).toBe('waiting_approval');
  });

  it('still reports a real approval prompt (no survey)', () => {
    expect(classify(['Allow once', 'Allow always', 'Deny', 'Enter to confirm'])).toBe('waiting_approval');
  });

  it('keeps a busy agent busy above the survey', () => {
    expect(classify(['Thinking... (esc to cancel)', ...SURVEY])).toBe('busy');
  });
});

describe('wake never merges into an operator draft (claude composer)', () => {
  const claude = loadCliRule('claude');
  const bar = '─'.repeat(120);
  const screen = (composer: string[]): string =>
    ['⏺ Done.', '', bar, ...composer, bar, '  ⏸ manual mode on · ? for shortcuts'].join('\n');

  it('reads an empty box, a placeholder, a draft and a wrapped nudge', () => {
    expect(readComposerText(screen(['❯ ']), claude)).toBe('');
    expect(readComposerText(screen(['❯\u00a0']), claude)).toBe('');
    expect(readComposerText(screen(['❯ Try "fix lint errors"']), claude)).toBe('');
    expect(readComposerText(screen(['❯ please also run the', '  migration tests']), claude)).toBe(
      'please also run the migration tests',
    );
    expect(readComposerText('no box here', claude)).toBeNull();
    expect(readComposerText(screen(['❯ x']), loadCliRule('codex'))).toBeNull();
  });

  it('reads the box when Claude writes the session name into its top border (--name)', () => {
    const named = (composer: string): string =>
      [`${'─'.repeat(109)} issue-85 ─`, composer, bar, '  ⏸ manual mode on · ? for shortcuts'].join('\n');
    expect(readComposerText(named('❯\u00a0Try "refactor agents.ts"'), claude)).toBe('');
    expect(wakeBlockedAt(named('❯ '), claude, 'before_paste')).toBe(false);
    expect(wakeBlockedAt(named('❯ half-written instruction'), claude, 'before_paste')).toBe(true);
  });

  it('does not take the CLI\'s own dimmed next-prompt suggestion for an operator draft', () => {
    const e = '\u001b';
    const styled = (composer: string): string =>
      [`${e}[2m${bar}${e}[0m`, composer, `${e}[2m${bar}${e}[0m`, '  ⏸ manual mode on · ? for shortcuts'].join('\n');
    const strip = (text: string): string => text.replace(/\u001b\[[0-9;]*m/g, '');
    const suggestion = styled(`${e}[39m❯\u00a0${e}[2mfinish the pending changes${e}[0m`);
    expect(wakeBlockedAt(strip(suggestion), claude, 'before_paste')).toBe(true);
    expect(wakeBlockedAt(strip(suggestion), claude, 'before_paste', suggestion)).toBe(false);
    // Typed text is drawn at normal intensity, also when a dim suggestion follows it.
    const typed = styled(`${e}[39m❯\u00a0my own draft${e}[2m finish${e}[0m`);
    expect(wakeBlockedAt(strip(typed), claude, 'before_paste', typed)).toBe(true);
  });

  it('does not read a colour parameter 2 as dim, so a coloured draft still blocks the wake', () => {
    const e = '\u001b';
    const pane = (body: string): string =>
      [`${'─'.repeat(100)}`, `❯\u00a0${body}`, `${'─'.repeat(100)}`, '  ⏸ manual mode on · ? for shortcuts'].join('\n');
    const strip = (text: string): string => text.replace(/\u001b\[[0-9;]*m/g, '');
    for (const draft of [
      `${e}[38;2;200;100;50mmy draft${e}[0m`,
      `${e}[38;5;2mmy draft${e}[0m`,
      `${e}[48;2;1;2;3mmy draft${e}[0m`,
      `${e}[1mmy draft${e}[0m`,
    ]) {
      expect(wakeBlockedAt(strip(pane(draft)), claude, 'before_paste', pane(draft))).toBe(true);
    }
    // Dim combined with other codes, and reset forms, are still understood.
    for (const suggestion of [`${e}[1;2mfinish it${e}[0m`, `${e}[2;38;5;240mfinish it${e}[0m`, `${e}[2mfinish${e}[22m ${e}[2mit${e}[m`]) {
      expect(wakeBlockedAt(strip(pane(suggestion)), claude, 'before_paste', pane(suggestion))).toBe(false);
    }
    // Dim text followed by a normal-intensity draft is a draft.
    const mixed = `${e}[2mfinish${e}[22m typed`;
    expect(wakeBlockedAt(strip(pane(mixed)), claude, 'before_paste', pane(mixed))).toBe(true);
  });

  it('reads the box under other border labels and refuses a border that is not one', () => {
    const labelled = (label: string): string =>
      [`${'─'.repeat(90)} ${label} ─`, '❯ ', '─'.repeat(100), '  ⏸ manual mode on · ? for shortcuts'].join('\n');
    for (const label of ['issue-85', 'my agent (2)', 'güvenlikçi', 'a'.repeat(100)]) {
      expect(readComposerText(labelled(label), claude)).toBe('');
    }
    expect(readComposerText(labelled('a'.repeat(200)), claude)).toBeNull();
    // Ordinary text that merely starts with dashes is not a box border.
    const notBorder = ['──────────── just a sentence about dashes', '❯ ', '─'.repeat(100)].join('\n');
    expect(readComposerText(notBorder, claude)).toBeNull();
  });

  it('pastes only into an empty box', () => {
    expect(wakeBlockedAt(screen(['❯ ']), claude, 'before_paste')).toBe(false);
    expect(wakeBlockedAt(screen(['❯ Try "fix lint errors"']), claude, 'before_paste')).toBe(false);
    // The idle chrome still matches with a draft in the box, so the classifier alone would paste.
    const draft = screen(['❯ half-written instruction to the agent']);
    expect(classifyScreen({ paneText: draft, hasSession: true, dbStatus: 'idle', rule: claude, ageSec: 99 })).toBe('idle');
    expect(wakeBlockedAt(draft, claude, 'before_paste')).toBe(true);
  });

  it('presses Enter only when the box holds exactly the nudge', () => {
    const words = claude.wakeNudge.split(' ');
    const half = Math.floor(words.length / 2);
    const wrapped = screen([`❯ ${words.slice(0, half).join(' ')}`, `  ${words.slice(half).join(' ')}`]);
    expect(wakeBlockedAt(wrapped, claude, 'before_enter')).toBe(false);
    const merged = screen([`❯ my draft ${claude.wakeNudge}`]);
    expect(wakeBlockedAt(merged, claude, 'before_enter')).toBe(true);
    // A box that does not show the paste (or no readable box) keeps the approval-only rule.
    expect(wakeBlockedAt(screen(['❯ ']), claude, 'before_enter')).toBe(false);
  });
});
