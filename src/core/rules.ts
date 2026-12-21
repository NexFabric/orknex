import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { resolveDefaultMcpScriptPath } from './auth.js';
import { AUTO_ALLOW_TOOL_RE, CLAUDE_SETTING_SOURCES, type ClaudeSettingSources } from './config.js';
import { OrknexError } from './errors.js';
import { evrenModelSpec, validateEvrenBaseUrl } from './evren.js';
import type { CliRule } from './types.js';

const CLI_NAME_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;

const regexStringSchema = z.string().min(1).superRefine((pattern, ctx) => {
  try {
    // Validate regex syntax eagerly so malformed rule files fail closed on load.
    new RegExp(pattern);
  } catch (err) {
    ctx.addIssue({
      code: 'custom',
      message: `Invalid regex pattern "${pattern}": ${err instanceof Error ? err.message : String(err)}`,
    });
  }
});

const RULE_ENV_KEY_RE = /^[A-Z_][A-Z0-9_]*$/;
// Identity must come only from the 0600 run file; a rule can never place a token or agent id in env.
const RESERVED_RULE_ENV_PREFIXES = ['ORKNEX_SESSION_TOKEN', 'ORKNEX_AGENT_ID'];

const ruleEnvKeySchema = z
  .string()
  .regex(RULE_ENV_KEY_RE, 'Invalid env key')
  .refine((key) => key !== 'TERM', { message: 'TERM is set by orknex' })
  .refine((key) => !RESERVED_RULE_ENV_PREFIXES.some((p) => key.startsWith(p)), {
    message: 'Agent identity env keys cannot be set by rules',
  });

export const CliRuleSchema = z.object({
  cli: z.string().regex(CLI_NAME_RE, 'Invalid cli identifier'),
  binary: z.string().min(1),
  args: z.array(z.string()),
  env: z.record(ruleEnvKeySchema, z.string()).optional(),
  supportsAllowedTools: z.boolean().default(true),
  // orknex MCP tools the server refuses for agents of this CLI (see MANDATORY_DENIED_MCP_TOOLS).
  deniedMcpTools: z.array(z.string().regex(/^[a-z_]{1,40}$/)).default([]),
  forbiddenArgs: z.array(z.string()),
  tmuxSize: z.object({
    cols: z.number().int().positive(),
    rows: z.number().int().positive(),
  }),
  startupGraceSec: z.number().nonnegative(),
  submitDelayMs: z.number().int().nonnegative(),
  chromeLines: z.number().int().positive(),
  // Optional: how to read the input box, so a wake never lands in (or submits) an operator's draft.
  composer: z
    .object({
      top: regexStringSchema,
      prompt: regexStringSchema,
      bottom: regexStringSchema,
      placeholder: z.array(regexStringSchema).default([]),
    })
    .optional(),
  wakeNudge: z.string().min(1),
  systemPromptTemplate: z.string().min(1),
  patterns: z.object({
    waitingApproval: z.array(regexStringSchema),
    busy: z.array(regexStringSchema),
    idleAll: z.array(regexStringSchema),
  }),
});

function getBundledRulesDir(): string {
  const currentFile = fileURLToPath(import.meta.url);
  return path.resolve(path.dirname(currentFile), '..', '..', 'rules');
}

/**
 * CLIs that can call MCP tools without asking the operator (muse: no per-tool approval and no per-run
 * tool filter; grok: auto-review). agent_start/agent_stop must never run unattended (invariant 1), so the
 * MCP server refuses them for these CLIs regardless of what a (possibly overridden) rule file says.
 */
export const MANDATORY_DENIED_MCP_TOOLS: Readonly<Record<string, readonly string[]>> = {
  muse: ['agent_start', 'agent_stop'],
  grok: ['agent_start', 'agent_stop'],
};

export function deniedMcpToolsFor(
  cli: string,
  rule: { deniedMcpTools?: readonly string[] } | undefined,
): Set<string> {
  const fromRule: readonly string[] = rule?.deniedMcpTools ?? [];
  const mandatory: readonly string[] = MANDATORY_DENIED_MCP_TOOLS[cli] ?? [];
  return new Set<string>([...fromRule, ...mandatory]);
}

export function loadCliRule(cli: string, home?: string): CliRule {
  if (!CLI_NAME_RE.test(cli)) {
    throw new OrknexError('VALIDATION_ERROR', `Invalid CLI rule name: "${cli}"`);
  }

  const candidates: string[] = [];
  if (home !== undefined && home.length > 0) {
    candidates.push(path.join(home, 'rules', `${cli}.json`));
  }
  candidates.push(path.join(getBundledRulesDir(), `${cli}.json`));

  const rulePath = candidates.find((candidate) => fs.existsSync(candidate));
  if (!rulePath) {
    throw new OrknexError('VALIDATION_ERROR', `CLI rule not found for "${cli}"`);
  }

  let rawJson: unknown;
  try {
    const content = fs.readFileSync(rulePath, 'utf8');
    rawJson = JSON.parse(content);
  } catch (err) {
    throw new OrknexError(
      'VALIDATION_ERROR',
      `Failed to read or parse CLI rule at ${rulePath}: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  const parsed = CliRuleSchema.safeParse(rawJson);
  if (!parsed.success) {
    throw new OrknexError('VALIDATION_ERROR', `Invalid CLI rule schema in ${rulePath}`, {
      issues: parsed.error.issues,
    });
  }

  if (parsed.data.cli !== cli) {
    throw new OrknexError(
      'VALIDATION_ERROR',
      `CLI rule mismatch in ${rulePath}: expected "${cli}", got "${parsed.data.cli}"`,
    );
  }

  return parsed.data;
}

function renderTemplate(template: string, vars: Record<string, string>): string {
  return template.replace(/\{\{([a-zA-Z0-9_]+)\}\}/g, (match, key: string) => {
    const value = vars[key];
    return value !== undefined ? value : match;
  });
}

function isForbiddenArg(arg: string, forbidden: string): boolean {
  if (arg === forbidden) {
    return true;
  }
  if (forbidden.startsWith('--')) {
    return arg.startsWith(`${forbidden}=`);
  }
  return arg.endsWith(`=${forbidden}`);
}

// Operator decision 2026-12-10: Claude children run in "auto" mode (Claude Code's classifier still blocks risky
// actions) so the operator is not asked for every command; the operator is told once when an agent starts.
// "manual" stays allowed. Modes that skip checks entirely (bypassPermissions, acceptEdits, dontAsk) stay refused.
const SAFE_CLAUDE_PERMISSION_MODES = new Set(['manual', 'auto']);

function assertSafeClaudePermissionMode(args: string[]): void {
  let hasMode = false;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i] ?? '';
    let mode: string | undefined;
    if (arg === '--permission-mode') {
      mode = args[i + 1] ?? '';
      i += 1;
    } else if (arg.startsWith('--permission-mode=')) {
      mode = arg.slice('--permission-mode='.length);
    } else {
      continue;
    }
    if (!SAFE_CLAUDE_PERMISSION_MODES.has(mode)) {
      throw new OrknexError(
        'POLICY_DENIED',
        `Unsafe Claude permission mode "${mode}": only "manual" or "auto" is allowed`,
      );
    }
    hasMode = true;
  }

  if (!hasMode) {
    throw new OrknexError(
      'POLICY_DENIED',
      'Claude launch command must explicitly specify --permission-mode manual or auto',
    );
  }
}

const FORBIDDEN_GEMINI_FLAGS = new Set([
  '--dangerously-skip-permissions',
  '--yolo',
  '-y',
  'yolo',
  'auto',
  'auto_edit',
  'accept-edits',
  'dontAsk',
]);

const FORBIDDEN_GEMINI_MODES = new Set([
  'auto',
  'accept-edits',
  'yolo',
  'auto_edit',
  'dontAsk',
]);

// agy inherits the user's global settings (`~/.gemini/antigravity-cli/settings.json`), which commonly
// carry `toolPermission: always-proceed` and `agentMode: accept-edits` (approvals off). Orknex must
// override them per session with `--settings` (session-only, never saved), and `--settings` is the
// only way: agy has no manual `--mode`. `agentMode: ""` selects the default mode (asks before edits).
const SAFE_GEMINI_TOOL_PERMISSIONS = new Set(['strict', 'request-review']);

// Any other key (e.g. a `permissions.allow` list with command(*)/mcp(*)) could pre-approve tools unattended.
const SAFE_GEMINI_SETTING_KEYS = new Set([
  'agentMode',
  'toolPermission',
  'allowNonWorkspaceAccess',
  'permissions',
]);
// Live-verified (agy 1.5.16): `strict` ignores allow lists; `request-review` honours them and, WITHOUT a
// session `permissions.allow`, falls back to the operator's global command(...) rules (python3, gh, ...)
// so those would run unattended. A session list replaces the global one. Hence request-review is only
// accepted with an explicit allow list that equals entries generated from `permissions.autoAllowMcpTools`.

function stringList(value: unknown): string[] | undefined {
  return Array.isArray(value) && value.every((x): x is string => typeof x === 'string') ? value : undefined;
}

function geminiPermissionsLists(
  settings: Record<string, unknown>,
): { allow: string[]; deny: string[] } | undefined {
  const perms = settings.permissions;
  if (perms === undefined || perms === null || typeof perms !== 'object' || Array.isArray(perms)) {
    return undefined;
  }
  const record = perms as Record<string, unknown>;
  if (Object.keys(record).some((k) => k !== 'allow' && k !== 'deny')) {
    return undefined;
  }
  const allow = stringList(record.allow);
  const deny = record.deny === undefined ? [] : stringList(record.deny);
  return allow === undefined || deny === undefined ? undefined : { allow, deny };
}

function geminiPermissionsSafe(
  settings: Record<string, unknown>,
  allowedSuffixes: readonly string[],
  readOnly: ReadOnlyLaunchParams | undefined,
): boolean {
  const roRules = readOnly !== undefined ? readOnlyGeminiRules(readOnly) : undefined;
  const allowedRules = new Set([
    ...allowedSuffixes.map((suffix) => `mcp(orknex/${suffix})`),
    ...(roRules?.allow ?? []),
  ]);
  const hasPerms = settings.permissions !== undefined;
  if (!hasPerms) {
    return settings.toolPermission !== 'request-review';
  }
  const lists = geminiPermissionsLists(settings);
  if (lists === undefined || !lists.allow.every((x) => allowedRules.has(x))) {
    return false;
  }
  // A deny list only ever narrows; it is accepted only as the exact generated read-only list.
  if (lists.deny.length === 0) {
    return true;
  }
  return roRules !== undefined && JSON.stringify(lists.deny) === JSON.stringify(roRules.deny);
}

function assertSafeGeminiSettings(
  args: string[],
  allowedSuffixes: readonly string[],
  readOnly?: ReadOnlyLaunchParams,
): void {
  const idx = args.indexOf('--settings');
  const raw = idx >= 0 ? args[idx + 1] : undefined;
  let parsed: unknown;
  try {
    parsed = raw === undefined ? undefined : JSON.parse(raw);
  } catch {
    parsed = undefined;
  }
  const settings =
    parsed !== null && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : undefined;
  if (
    settings === undefined ||
    typeof settings.toolPermission !== 'string' ||
    !SAFE_GEMINI_TOOL_PERMISSIONS.has(settings.toolPermission) ||
    settings.agentMode !== '' ||
    settings.allowNonWorkspaceAccess !== false ||
    Object.keys(settings).some((key) => !SAFE_GEMINI_SETTING_KEYS.has(key)) ||
    !geminiPermissionsSafe(settings, allowedSuffixes, readOnly)
  ) {
    throw new OrknexError(
      'POLICY_DENIED',
      'Gemini (agy) rules must pass --settings with toolPermission "strict" or "request-review", agentMode "" and allowNonWorkspaceAccess false (no other keys; request-review only with an explicit allow list of orknex read/messaging MCP tools) so global always-proceed/accept-edits settings cannot disable approvals',
    );
  }
}

function assertSafeGeminiArgs(
  args: string[],
  allowedSuffixes: readonly string[],
  readOnly?: ReadOnlyLaunchParams,
): void {
  assertSafeGeminiSettings(args, allowedSuffixes, readOnly);
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i] ?? '';
    // `--yolo=true` / `--dangerously-skip-permissions=true` are the same flag in a different spelling.
    const flagName = arg.startsWith('-') && arg.includes('=') ? arg.slice(0, arg.indexOf('=')) : arg;
    if (FORBIDDEN_GEMINI_FLAGS.has(arg) || FORBIDDEN_GEMINI_FLAGS.has(flagName)) {
      throw new OrknexError(
        'POLICY_DENIED',
        `Forbidden Gemini auto-approval argument detected: "${flagName}"`,
      );
    }
    if (arg === '--mode' || arg === '--approval-mode') {
      const mode = args[i + 1] ?? '';
      if (FORBIDDEN_GEMINI_MODES.has(mode)) {
        throw new OrknexError(
          'POLICY_DENIED',
          `Unsafe Gemini mode "${mode}" is forbidden`,
        );
      }
      i += 1;
    } else if (arg.startsWith('--mode=') || arg.startsWith('--approval-mode=')) {
      const eqIdx = arg.indexOf('=');
      const mode = eqIdx >= 0 ? arg.slice(eqIdx + 1) : '';
      if (FORBIDDEN_GEMINI_MODES.has(mode)) {
        throw new OrknexError(
          'POLICY_DENIED',
          `Unsafe Gemini mode "${mode}" is forbidden`,
        );
      }
    }
  }
}

/**
 * The executable each CLI rule may launch, compared by basename (an absolute path is fine when its
 * basename matches). A rule override must not swap in `env`, `sh` or any other wrapper that would run
 * something else with the generated, approval-gated argv.
 */
const EXPECTED_CLI_BINARIES: Readonly<Record<string, readonly string[]>> = {
  claude: ['claude'],
  codex: ['codex'],
  evren: ['codex'],
  gemini: ['agy'],
  grok: ['grok'],
  muse: ['muse'],
};

function assertExpectedBinary(rule: CliRule): void {
  const allowed = Object.hasOwn(EXPECTED_CLI_BINARIES, rule.cli) ? EXPECTED_CLI_BINARIES[rule.cli] : undefined;
  const base = path.basename(rule.binary);
  if (allowed === undefined || !allowed.includes(base) || rule.binary.trim() !== rule.binary) {
    denyPolicy(`Binary "${rule.binary}" is not allowed for CLI "${rule.cli}"`);
  }
}

const FORBIDDEN_CODEX_FLAGS = new Set([
  '--dangerously-bypass-approvals-and-sandbox',
  '--dangerously-bypass-hook-trust',
  '--approve-for-me',
  '--yolo',
  '--full-auto',
  'danger-full-access',
]);

const CODEX_CONFIG_UNSAFE_RE =
  /(?:approval_policy|sandbox_mode|sandbox_permissions|approvals_reviewer|default_permissions)/i;

/**
 * The exact `-c` overrides the launch builder generates to wire the orknex MCP server into codex.
 * Any other `-c` that mentions `mcp_servers` or an `approval_mode` is rejected, so a rule override
 * cannot point the orknex server at another command or auto-approve a tool outside the allowlist.
 */
export interface CodexMcpExpectations {
  exactOverrides: ReadonlySet<string>;
  /**
   * Set only by the read-only profile. `-a never` is accepted ONLY together with exactly this
   * Orknex-built sandbox: `-C <outDir>` (the sole writable root) and the generated
   * `sandbox_workspace_write.*` overrides (no network, no extra roots, no /tmp).
   */
  readOnlyOutDir?: string;
}

/** The generated sandbox overrides of the codex read-only profile (exact strings, see the guard). */
export function codexReadOnlyOverrides(): string[] {
  return [
    'sandbox_workspace_write.network_access=false',
    'sandbox_workspace_write.writable_roots=[]',
    'sandbox_workspace_write.exclude_slash_tmp=true',
    'sandbox_workspace_write.exclude_tmpdir_env_var=true',
  ];
}

const CODEX_TOOL_TIMEOUT_RE = /^mcp_servers\.orknex\.tool_timeout_sec=\d{1,4}$/;
/** The only harmless rule-supplied `-c` besides the generated strings: reasoning effort, nothing else. */
const CODEX_REASONING_EFFORT_RE = /^model_reasoning_effort="(?:minimal|low|medium|high)"$/;
const CODEX_MCP_KEY_RE = /mcp_servers/i;
const CODEX_APPROVAL_MODE_RE = /approval_mode/i;

function denyCodex(message: string): never {
  throw new OrknexError('POLICY_DENIED', message);
}

function assertSafeCodexConfigOverride(value: string, expected: CodexMcpExpectations): void {
  if (CODEX_CONFIG_UNSAFE_RE.test(value)) {
    denyCodex(`Codex config override of approval/sandbox policy is forbidden: "${value}"`);
  }
  if (
    expected.exactOverrides.has(value) ||
    CODEX_TOOL_TIMEOUT_RE.test(value) ||
    CODEX_REASONING_EFFORT_RE.test(value)
  ) {
    return;
  }
  if (expected.readOnlyOutDir !== undefined && /sandbox_workspace_write/i.test(value)) {
    denyCodex(`Codex read-only sandbox overrides are generated by orknex and cannot be set by rules: "${value}"`);
  }
  // TOML escapes (e.g. "mcp_servers") could spell a guarded key without matching the checks below.
  if (value.includes('\\')) {
    denyCodex(`Codex config override with escape sequences is forbidden: "${value}"`);
  }
  if (CODEX_APPROVAL_MODE_RE.test(value)) {
    denyCodex(`Codex tool approval override is only generated for autoAllowMcpTools: "${value}"`);
  }
  if (CODEX_MCP_KEY_RE.test(value)) {
    denyCodex(`Codex mcp_servers overrides are generated by orknex and cannot be set by rules: "${value}"`);
  }
  // Allowlist, not a key denylist: sandbox network/roots, shell env, notify hooks, project trust and
  // every other key could widen what the agent may do without the operator's OK.
  denyCodex(`Codex config override is not on the orknex allowlist: "${value}"`);
}

/**
 * `-a never`, `-a=never`, `--ask-for-approval never|=never` and the attached clap short form `-anever`
 * all set the same option; returns its value when `arg` is one of them.
 */
function codexShortOrLong(
  args: string[],
  i: number,
  short: string,
  long: string,
): { value: string; consumed: number } | undefined {
  const arg = args[i] ?? '';
  if (arg === short || arg === long) {
    return { value: args[i + 1] ?? '', consumed: 1 };
  }
  if (arg.startsWith(`${long}=`)) {
    return { value: arg.slice(long.length + 1), consumed: 0 };
  }
  if (arg.startsWith(short) && !arg.startsWith('--') && arg.length > short.length) {
    const rest = arg.slice(short.length);
    return { value: rest.startsWith('=') ? rest.slice(1) : rest, consumed: 0 };
  }
  return undefined;
}

function assertSafeCodexArgs(args: string[], expected: CodexMcpExpectations): void {
  let approval: string | undefined;
  let sandbox: string | undefined;
  let approvalCount = 0;
  let sandboxCount = 0;
  const cdValues: string[] = [];
  const roOverridesSeen = new Map<string, number>();
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i] ?? '';
    // `--yolo=true` is still `--yolo`: compare the flag name before any `=`.
    if (FORBIDDEN_CODEX_FLAGS.has(arg) || FORBIDDEN_CODEX_FLAGS.has(arg.split('=', 1)[0] ?? '')) {
      denyCodex(`Forbidden Codex auto-approval/sandbox bypass argument detected: "${arg}"`);
    }
    if (
      arg === '--add-dir' ||
      arg.startsWith('--add-dir=') ||
      arg === '-p' ||
      /^-p./.test(arg) ||
      arg === '--profile' ||
      arg.startsWith('--profile=')
    ) {
      denyCodex(`Codex argument is not allowed in a rule (extra writable roots or config profiles): "${arg}"`);
    }
    const approvalFlag = codexShortOrLong(args, i, '-a', '--ask-for-approval');
    const sandboxFlag = codexShortOrLong(args, i, '-s', '--sandbox');
    if (approvalFlag !== undefined) {
      approval = approvalFlag.value;
      approvalCount += 1;
      i += approvalFlag.consumed;
    } else if (sandboxFlag !== undefined) {
      sandbox = sandboxFlag.value;
      sandboxCount += 1;
      i += sandboxFlag.consumed;
    } else if (arg === '-C' || arg === '--cd') {
      cdValues.push(args[i + 1] ?? '');
      i += 1;
    } else if (arg.startsWith('--cd=') || (arg.startsWith('-C') && arg.length > 2)) {
      cdValues.push(arg.startsWith('--cd=') ? arg.slice(5) : arg.slice(2));
    } else if (arg === '-c' || arg === '--config') {
      const value = args[i + 1] ?? '';
      assertSafeCodexConfigOverride(value, expected);
      roOverridesSeen.set(value, (roOverridesSeen.get(value) ?? 0) + 1);
      i += 1;
    } else if (arg.startsWith('--config=')) {
      assertSafeCodexConfigOverride(arg.slice('--config='.length), expected);
      roOverridesSeen.set(arg.slice('--config='.length), (roOverridesSeen.get(arg.slice('--config='.length)) ?? 0) + 1);
    } else if (arg.startsWith('-c') && arg.length > 2) {
      assertSafeCodexConfigOverride(arg.slice(2), expected);
      roOverridesSeen.set(arg.slice(2), (roOverridesSeen.get(arg.slice(2)) ?? 0) + 1);
    }
  }
  // A second copy would be resolved by codex's parser (last wins or an error), not by this check.
  if (approvalCount !== 1 || sandboxCount !== 1) {
    denyCodex('Codex launch command must pass -a and -s exactly once each');
  }
  if (sandbox !== 'workspace-write') {
    denyCodex('Codex launch command must explicitly specify -s workspace-write');
  }
  if (expected.readOnlyOutDir !== undefined) {
    // `never` never escalates: a command that needs more than the sandbox fails instead of prompting.
    // It is safe only because the sandbox below is the one Orknex built: rooted at the report dir.
    if (approval !== 'never') {
      denyCodex('Codex read-only profile must specify -a never');
    }
    // `--add-dir` adds a writable root next to -C: with `-a never` that is an unprompted write outside the report dir.
    if (args.some((a) => a === '--add-dir' || a.startsWith('--add-dir='))) {
      denyCodex('Codex read-only profile must not pass --add-dir (the report dir is the only writable root)');
    }
    if (cdValues.length !== 1 || cdValues[0] !== expected.readOnlyOutDir) {
      denyCodex('Codex read-only profile must pass -C <outDir> exactly once (the only writable root)');
    }
    for (const required of codexReadOnlyOverrides()) {
      if (roOverridesSeen.get(required) !== 1) {
        denyCodex(`Codex read-only profile requires the generated override "${required}" exactly once`);
      }
    }
  } else {
    if (approval !== 'on-request') {
      denyCodex('Codex launch command must explicitly specify -a on-request');
    }
    if (cdValues.length > 0) {
      denyCodex('Codex launch command must not change its working root (-C/--cd)');
    }
  }
}

// Values embedded into TOML basic strings / argv: absolute paths with a conservative charset only.
// No quotes, backslashes, newlines or control characters, so no TOML or argument injection is possible.
const TOML_SAFE_PATH_RE = /^\/[A-Za-z0-9_./@+:,~ -]*$/;
const MCP_TOOL_SUFFIX_RE = /^[a-z][a-z_]{0,63}$/;
const AUTO_ALLOW_PREFIX = 'mcp__orknex__';

function assertTomlSafePath(name: string, value: string): string {
  if (!TOML_SAFE_PATH_RE.test(value) || value.split('/').includes('..')) {
    throw new OrknexError('POLICY_DENIED', `Unsafe characters in launch value "${name}"`);
  }
  return value;
}

/** `mcp__orknex__inbox_read` -> `inbox_read`, re-validated before it is embedded in a TOML key. */
function autoAllowToolSuffix(tool: string): string {
  if (!AUTO_ALLOW_TOOL_RE.test(tool)) {
    throw new OrknexError('POLICY_DENIED', `Forbidden entry in autoAllowMcpTools: "${tool}"`);
  }
  const suffix = tool.slice(AUTO_ALLOW_PREFIX.length);
  if (!MCP_TOOL_SUFFIX_RE.test(suffix)) {
    throw new OrknexError('POLICY_DENIED', `Forbidden entry in autoAllowMcpTools: "${tool}"`);
  }
  return suffix;
}

function denyPolicy(message: string): never {
  throw new OrknexError('POLICY_DENIED', message);
}

/** Splits `--flag value` / `--flag=value` (and `-x value` / `-x=value`) for any of `names`. */
function readFlagValue(
  args: string[],
  i: number,
  names: readonly string[],
): { matched: boolean; value: string; consumed: number } {
  const arg = args[i] ?? '';
  for (const name of names) {
    if (arg === name) {
      return { matched: true, value: args[i + 1] ?? '', consumed: 1 };
    }
    if (arg.startsWith(`${name}=`)) {
      return { matched: true, value: arg.slice(name.length + 1), consumed: 0 };
    }
  }
  return { matched: false, value: '', consumed: 0 };
}

/** Grok tool permission rule for one orknex MCP tool (Grok names MCP tools `<server>__<tool>`). */
export function grokAllowRule(toolSuffix: string): string {
  return `MCPTool(orknex__${toolSuffix})`;
}

// Flags that turn approvals off, replace the system prompt, or load agent definitions that can carry
// their own permission settings. `--permission-mode` is validated separately (only `default`).
const FORBIDDEN_GROK_FLAGS = new Set([
  '--always-approve',
  '--yolo',
  '--dangerously-skip-permissions',
  '--system-prompt-override',
  '--system-prompt',
  '--system-prompt-file',
  '--agents',
  '--agent',
  // Orknex alone picks the conversation; `--restore-code` would roll the repository back.
  '--resume',
  '--continue',
  '--session-id',
  '--fork-session',
  '--restore-code',
]);
/**
 * Claude flags a rule may never supply: approval bypasses, and the permission-shaping flags orknex
 * generates itself (a rule-supplied copy could widen tool access or swap the MCP identity).
 */
const FORBIDDEN_CLAUDE_FLAGS = new Set([
  '--dangerously-skip-permissions',
  '--allow-dangerously-skip-permissions',
  '--allowedTools',
  '--allowed-tools',
  '--disallowedTools',
  '--disallowed-tools',
  '--settings',
  '--add-dir',
  '--mcp-config',
  '--strict-mcp-config',
  '--permission-prompt-tool',
  // Agent definitions, plugins and extra settings sources can carry their own permission rules,
  // hooks or MCP servers, so they would widen what the agent may do without the operator's OK.
  '--agents',
  '--agent',
  '--plugin-dir',
  '--setting-sources',
  // Which conversation is opened is orknex's decision alone (see SESSION_FLAGS).
  ...[
    '--resume',
    '--continue',
    '--session-id',
    '--fork-session',
    '--from-pr',
    '--teleport',
  ],
]);

/** `-r`, `-c`, `-s` and their attached forms (`-r<id>`): resume, continue and session id. */
const SHORT_SESSION_FLAG_RE = /^-[rcs]/;
export const DEFAULT_CLAUDE_SETTING_SOURCES: ClaudeSettingSources = 'user';

const SESSION_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const FORBIDDEN_CLAUDE_VALUES = new Set(['bypassPermissions', 'acceptEdits', 'dontAsk']);

/** Bash deny rules every Claude agent launches with (operator-only commands). */
export const OPERATOR_ONLY_BASH_DENY: readonly string[] = [
  'Bash(orknex approve:*)',
  'Bash(ork approve:*)',
  'Bash(*orknex approve*)',
  'Bash(*ork approve*)',
  'Bash(*cli.js approve*)',
  // Operator settings: an agent in auto mode must not even try them (the CLI refuses too).
  // `issue` runs gh with the operator's GitHub login; `review` speaks as the operator; `worktrees clean` deletes.
  ...['mode', 'telegram', 'retention', 'resume', 'attach', 'issue', 'review', 'worktrees clean', 'note add', 'note remove',
    // Lifecycle, delivery and diagnostics are the operator's: an agent uses the MCP tools instead.
    'send', 'start', 'go', 'screen', 'stop', 'reconcile', 'audit', 'setup-agy', 'setup-grok'].flatMap((command) => [
    `Bash(orknex ${command}:*)`,
    `Bash(ork ${command}:*)`,
    `Bash(*orknex ${command}*)`,
    `Bash(*cli.js ${command}*)`,
  ]),
  // Agents may pick a role, never write one: a role is instructions for future agents.
  ...['add', 'edit', 'remove'].flatMap((action) => [
    `Bash(orknex roles ${action}:*)`,
    `Bash(ork roles ${action}:*)`,
    `Bash(*orknex roles ${action}*)`,
    `Bash(*cli.js roles ${action}*)`,
  ]),
  // Tasks are the operator's plan: agents may list them, never add, finish or cancel one.
  ...['add', 'done', 'cancel'].flatMap((action) => [
    `Bash(orknex task ${action}:*)`,
    `Bash(ork task ${action}:*)`,
    `Bash(*orknex task ${action}*)`,
    `Bash(*cli.js task ${action}*)`,
  ]),
  'Bash(*telegram.env*)',
  'Read(~/.orknex/telegram.env)',
  // Orknex's own control files: config.json holds allowedDirs, worktreeSetup.run (commands orknex runs) and
  // rules/ holds the wake text orknex pastes and the screen patterns that gate key
  // presses; run/ holds every live agent's session token. The Evren env file holds the gateway API key.
  ...orknexControlFileDeny('~/.orknex'),
  'Read(~/.config/evren/**)',
  'Bash(*evren-key*)',
];

/**
 * Claude permission rules that keep agents' file tools off orknex's control files under `home`
 * (`~/.orknex`, or `/<absolute ORKNEX_HOME>` — the leading `/` makes Claude read it as an absolute path).
 * No `Write(...)` entries: Claude never matches them and warns at startup; `Edit(...)` covers writing too.
 */
export function orknexControlFileDeny(home: string): string[] {
  return [
    `Edit(${home}/roles/**)`,
    `Edit(${home}/config.json*)`,
    `Edit(${home}/rules/**)`,
    `Read(${home}/run/**)`,
  ];
}

const GROK_ALLOW_FLAGS = ['--allow', '--allowedTools', '--allowed-tools'] as const;
const GROK_DENY_FLAGS = ['--deny', '--disallowedTools'] as const;
// Grok's `default` mode is the vendor's auto-review mode: it may run MCP tools without asking. These two
// orknex tools must never run unattended (CLAUDE.md invariant 1), and `--deny` rules are always enforced.
const GROK_REQUIRED_DENY_RULES = ['MCPTool(orknex__agent_start)', 'MCPTool(orknex__agent_stop)'] as const;

/**
 * grok reads `[ui] permission_mode` from ~/.grok/config.toml (commonly `always-approve`), and a CLI flag
 * overrides it for that process only, so every launch must pin `--permission-mode default`.
 * `--allow` grants are accepted only when they are the generated autoAllowMcpTools rules.
 */
function assertSafeGrokArgs(args: string[], allowedRules: ReadonlySet<string>): void {
  let hasDefaultMode = false;
  const denyRules = new Set<string>();
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i] ?? '';
    const flagName = arg.includes('=') ? arg.slice(0, arg.indexOf('=')) : arg;
    if (FORBIDDEN_GROK_FLAGS.has(flagName) || SHORT_SESSION_FLAG_RE.test(arg)) {
      denyPolicy(`Forbidden Grok argument detected: "${flagName}"`);
    }
    const mode = readFlagValue(args, i, ['--permission-mode']);
    if (mode.matched) {
      if (mode.value !== 'default') {
        denyPolicy(`Unsafe Grok permission mode "${mode.value}": only "default" is allowed`);
      }
      hasDefaultMode = true;
      i += mode.consumed;
      continue;
    }
    const allow = readFlagValue(args, i, GROK_ALLOW_FLAGS);
    if (allow.matched) {
      if (!allowedRules.has(allow.value)) {
        denyPolicy(`Grok --allow rules are generated from autoAllowMcpTools only: "${allow.value}"`);
      }
      i += allow.consumed;
      continue;
    }
    const deny = readFlagValue(args, i, GROK_DENY_FLAGS);
    if (deny.matched) {
      denyRules.add(deny.value);
      i += deny.consumed;
    }
  }
  if (!hasDefaultMode) {
    denyPolicy('Grok launch command must explicitly specify --permission-mode default');
  }
  for (const required of GROK_REQUIRED_DENY_RULES) {
    if (!denyRules.has(required)) {
      denyPolicy(`Grok launch command must hard-deny ${required} with --deny`);
    }
  }
}

/** The one per-run `-c` override that wires the orknex MCP server into muse (session-only, never saved). */
export function museMcpOverride(mcpCommand: string, mcpEntry: string, mcpConfigPath: string): string {
  const server = {
    command: assertTomlSafePath('mcpCommand', mcpCommand),
    args: [assertTomlSafePath('mcpEntry', mcpEntry), '--identity-file', assertTomlSafePath('mcpConfigPath', mcpConfigPath)],
    // Muse does not pass its own environment to MCP children; a whole-value ${VAR} reference does.
    env: { ORKNEX_HOME: '${ORKNEX_HOME}' },
  };
  return `mcpServers.orknex=${JSON.stringify(server)}`;
}

// `--trust-workspace` is forbidden too: Muse loads `-c` MCP servers only in a workspace the user already
// trusts (~/.config/muse/trust.json), and orknex must never grant that trust on the user's behalf.
const FORBIDDEN_MUSE_FLAGS = new Set([
  '--yolo',
  '--disable-approval',
  '--disable-sandbox',
  '--trust-workspace',
  '--contributor-mode',
  '--base-url',
  '--permission-profile',
  '--agents',
  '--dangerously-skip-permissions',
]);
const SAFE_MUSE_APPROVAL_MODES = new Set(['untrusted', 'on-request']);
const SAFE_MUSE_SANDBOX_NETWORK = new Set(['restricted', 'proxy-only']);
const SAFE_MUSE_PROVIDERS = new Set(['meta']);

function assertSafeMuseArgs(args: string[], exactOverride: string): void {
  let hasApprovalMode = false;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i] ?? '';
    const flagName = arg.startsWith('--') && arg.includes('=') ? arg.slice(0, arg.indexOf('=')) : arg;
    if (FORBIDDEN_MUSE_FLAGS.has(flagName)) {
      denyPolicy(`Forbidden Muse argument detected: "${flagName}"`);
    }
    const approval = readFlagValue(args, i, ['--approval-mode']);
    if (approval.matched) {
      if (!SAFE_MUSE_APPROVAL_MODES.has(approval.value)) {
        denyPolicy(`Unsafe Muse approval mode "${approval.value}": only "untrusted" or "on-request" is allowed`);
      }
      hasApprovalMode = true;
      i += approval.consumed;
      continue;
    }
    const network = readFlagValue(args, i, ['--sandbox-network']);
    if (network.matched) {
      if (!SAFE_MUSE_SANDBOX_NETWORK.has(network.value)) {
        denyPolicy(`Unsafe Muse sandbox network mode "${network.value}"`);
      }
      i += network.consumed;
      continue;
    }
    const provider = readFlagValue(args, i, ['--provider']);
    if (provider.matched) {
      if (!SAFE_MUSE_PROVIDERS.has(provider.value)) {
        denyPolicy(`Unsafe Muse provider "${provider.value}"`);
      }
      i += provider.consumed;
      continue;
    }
    const config = readFlagValue(args, i, ['-c', '--config']);
    if (config.matched || (arg.startsWith('-c') && !arg.startsWith('--') && arg.length > 2)) {
      const value = config.matched ? config.value : arg.slice(2);
      if (value !== exactOverride) {
        denyPolicy(`Muse -c overrides are generated by orknex and cannot be set by rules: "${value}"`);
      }
      i += config.consumed;
    }
  }
  if (!hasApprovalMode) {
    denyPolicy('Muse launch command must explicitly specify --approval-mode untrusted (or on-request)');
  }
}

/**
 * The exact `-c` overrides that point the Codex harness of an `evren` agent at the Evren gateway.
 * The key is never in them: Codex runs `<node> <cli.js> evren-key` and uses its stdout as the bearer token.
 */
export function evrenProviderOverrides(
  nodePath: string,
  orknexCli: string,
  baseUrl: string,
  spec: { contextWindow: number; compactLimit: number },
): string[] {
  const cmd = assertTomlSafePath('mcpCommand', nodePath);
  const cli = assertTomlSafePath('orknexCli', orknexCli);
  const url = validateEvrenBaseUrl(baseUrl);
  if (url !== baseUrl) {
    throw new OrknexError('POLICY_DENIED', 'Unsafe launch value "evrenBaseUrl"');
  }
  return [
    'model_provider="evren"',
    `model_providers.evren={name="Evren",base_url="${url}",wire_api="responses",auth={command="${cmd}",args=["${cli}","evren-key"]}}`,
    `model_context_window=${assertIntegerVar('evrenContextWindow', String(spec.contextWindow))}`,
    `model_auto_compact_token_limit=${assertIntegerVar('evrenCompactLimit', String(spec.compactLimit))}`,
  ];
}

// Flags that would switch an evren agent to another provider, a local model or a config profile.
const FORBIDDEN_EVREN_FLAGS = new Set(['--oss', '--local-provider', '-p', '--profile']);
// Any non-generated `-c` touching the provider, credentials, endpoint, model or profile is refused.
const EVREN_PROVIDER_KEY_RE =
  /(model_provider|base_url|env_key|bearer|http_headers|headers|auth|api_key|profile|oss|wire_api|query_params|model_context_window|model_auto_compact|openai|chatgpt|^\s*["']?model["']?\s*=)/i;
// Environment that could redirect Codex or hand it a credential.
const EVREN_FORBIDDEN_ENV_RE = /^(OPENAI_|CODEX_|EVREN_)|(API_KEY|TOKEN|SECRET|BASE_URL)/;

interface EvrenExpectations {
  model: string;
  providerOverrides: readonly string[];
  envFile: string;
}

function configValueAt(args: string[], i: number): { value: string; consumed: number } | undefined {
  const arg = args[i] ?? '';
  if (arg === '-c' || arg === '--config') {
    return { value: args[i + 1] ?? '', consumed: 1 };
  }
  if (arg.startsWith('--config=')) {
    return { value: arg.slice('--config='.length), consumed: 0 };
  }
  if (arg.startsWith('-c') && !arg.startsWith('--') && arg.length > 2) {
    return { value: arg.slice(2), consumed: 0 };
  }
  return undefined;
}

/**
 * evren = the codex guard (already applied) + a provider pin: exactly one `-m <model>`, each generated
 * provider/context override exactly once, and nothing else that touches the provider, endpoint,
 * credentials, profile or model metadata (in argv or in the rule's env).
 */
function assertSafeEvrenArgs(args: string[], env: Record<string, string>, expected: EvrenExpectations): void {
  const seen = new Map<string, number>();
  let modelCount = 0;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i] ?? '';
    const flagName = arg.startsWith('--') && arg.includes('=') ? arg.slice(0, arg.indexOf('=')) : arg;
    if (FORBIDDEN_EVREN_FLAGS.has(flagName) || /^-p./.test(arg)) {
      denyPolicy(`Forbidden Evren provider/profile argument detected: "${flagName}"`);
    }
    const model = readFlagValue(args, i, ['-m', '--model']);
    if (model.matched || (arg.startsWith('-m') && arg.length > 2 && !arg.startsWith('--'))) {
      const value = model.matched ? model.value : arg.slice(2);
      if (value !== expected.model) {
        denyPolicy(`Evren model is set by orknex only: "${value}"`);
      }
      modelCount += 1;
      i += model.consumed;
      continue;
    }
    const config = configValueAt(args, i);
    if (config !== undefined) {
      if (expected.providerOverrides.includes(config.value)) {
        seen.set(config.value, (seen.get(config.value) ?? 0) + 1);
      } else if (!config.value.startsWith('mcp_servers.orknex.') && EVREN_PROVIDER_KEY_RE.test(config.value)) {
        denyPolicy(`Evren provider/model overrides are generated by orknex and cannot be set by rules: "${config.value}"`);
      }
      i += config.consumed;
    }
  }
  if (modelCount !== 1) {
    denyPolicy('Evren launch command must pass the model exactly once with -m');
  }
  for (const override of expected.providerOverrides) {
    if (seen.get(override) !== 1) {
      denyPolicy('Evren launch command must pin the generated provider, endpoint and context overrides exactly once');
    }
  }
  for (const [key, value] of Object.entries(env)) {
    if (key === 'ORKNEX_EVREN_ENV_FILE') {
      if (value !== expected.envFile) {
        denyPolicy('ORKNEX_EVREN_ENV_FILE is set by orknex only');
      }
    } else if (EVREN_FORBIDDEN_ENV_RE.test(key)) {
      denyPolicy(`Forbidden env key for an Evren agent: "${key}"`);
    }
  }
}

export function codexApproveOverride(toolSuffix: string): string {
  return `mcp_servers.orknex.tools.${toolSuffix}.approval_mode="approve"`;
}

// Model alias (`opus`) or full id; must not look like a flag.
const CLAUDE_MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

// agy model ids as printed by `agy models` (`gemini-4-hydrogen-high`, `gemini-3.8-flash-low`); gemini-* only.
const GEMINI_MODEL_RE = /^gemini-[a-z0-9][a-z0-9.-]{0,56}$/;

export interface LaunchParams {
  name: string;
  agentId: string;
  parentLabel: string;
  mcpConfigPath: string;
  /** Interpreter for the orknex MCP server; defaults to process.execPath. */
  mcpCommand?: string;
  /** Absolute path of dist/mcp.js; defaults to resolveDefaultMcpScriptPath(). */
  mcpEntry?: string;
  /** ORKNEX_HOME of the agent; defaults to the parent of the run directory holding mcpConfigPath. */
  orknexHome?: string;
  /** Absolute path of dist/cli.js (the `evren-key` auth command); defaults to cli.js next to mcpEntry. */
  orknexCli?: string;
  /** Evren gateway settings; required for the `evren` rule. Never carries the API key. */
  evren?: EvrenLaunchParams;
  /** Claude model alias or id (`opus`, `sonnet`, `claude-opus-5-5`); appended as `--model` after the safety checks. */
  claudeModel?: string;
  /** agy model id (`gemini-4-hydrogen-high`); appended as one `--model` after the safety checks. */
  geminiModel?: string;
  /** gemini only: agy's log for this agent, where its conversation id is read from for resume. */
  agyLogFile?: string;
  /** Claude only: the operator's chosen permission mode (`orknex mode`); absent = the rule file's. */
  claudeMode?: 'manual' | 'auto';
  /**
   * Claude only: which settings files Claude loads (`--setting-sources`), from the operator config
   * `claude.settingSources`. Absent = `user`, so a repository's `.claude/settings*.json` can never
   * pre-allow tools or add hooks for an agent launched inside it.
   */
  claudeSettingSources?: ClaudeSettingSources;
  /** claude and grok: UUID for a NEW conversation, so `orknex resume` can find it later. */
  sessionId?: string;
  /** claude and grok: reopen exactly this conversation (never "the latest one"). */
  resumeSessionId?: string;
  /**
   * Read-only analysis profile (operator, 2026-11-26): reads inside the agent cwd, web reads on the
   * listed domains and writes ONLY inside `outDir` run unattended; shell commands and repo writes are
   * denied. claude, gemini and codex.
   */
  readOnly?: ReadOnlyLaunchParams;
}

export interface ReadOnlyLaunchParams {
  /** Absolute, canonical agent working directory (reads allowed, writes denied). */
  cwd: string;
  /** Absolute report directory outside the repo (the only place the agent may write). */
  outDir: string;
  /** Hostnames the agent may fetch without a prompt (claude WebFetch / agy read_url). */
  webDomains: string[];
  /**
   * agy only: the operator's other MCP servers (browser, cloud, ...). In agy a deny rule beats an allow
   * rule (live-verified), so `mcp(*)` would also block orknex messaging; each server is denied by name.
   */
  geminiDenyMcpServers?: string[];
}

const MCP_SERVER_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

export const READ_ONLY_MAX_WEB_DOMAINS = 10;
const READ_ONLY_DOMAIN_RE = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
// Permission rules embed these paths verbatim: no glob/rule metacharacters, no traversal.
const READ_ONLY_PATH_RE = /^\/[A-Za-z0-9_./@+-]+$/;

function assertReadOnlyParams(ro: ReadOnlyLaunchParams): void {
  for (const [label, value] of [['cwd', ro.cwd], ['outDir', ro.outDir]] as const) {
    if (!READ_ONLY_PATH_RE.test(value) || value.split('/').includes('..') || value === '/') {
      denyPolicy(`Read-only ${label} must be a plain absolute path`);
    }
  }
  const cwdPrefix = ro.cwd.endsWith('/') ? ro.cwd : `${ro.cwd}/`;
  if (ro.outDir === ro.cwd || ro.outDir.startsWith(cwdPrefix)) {
    denyPolicy('Read-only outDir must be outside the agent cwd');
  }
  for (const server of ro.geminiDenyMcpServers ?? []) {
    if (!MCP_SERVER_NAME_RE.test(server) || server === 'orknex') {
      denyPolicy(`Invalid MCP server name "${server}" in read-only deny list`);
    }
  }
  if (ro.webDomains.length > READ_ONLY_MAX_WEB_DOMAINS) {
    denyPolicy(`Read-only profile accepts at most ${READ_ONLY_MAX_WEB_DOMAINS} web domains`);
  }
  for (const domain of ro.webDomains) {
    if (!READ_ONLY_DOMAIN_RE.test(domain)) {
      denyPolicy(`Invalid read-only web domain "${domain}"`);
    }
  }
}

/** Claude rules: `//` prefixes an absolute path; Read rules also cover Grep/Glob, Edit rules cover Write. */
export function readOnlyClaudeRules(ro: ReadOnlyLaunchParams): { allow: string[]; deny: string[] } {
  return {
    allow: [
      `Read(/${ro.cwd}/**)`,
      `Read(/${ro.outDir}/**)`,
      `Edit(/${ro.outDir}/**)`,
      'WebSearch',
      ...ro.webDomains.map((d) => `WebFetch(domain:${d})`),
    ],
    deny: ['Bash', 'NotebookEdit', `Edit(/${ro.cwd}/**)`],
  };
}

/**
 * agy rules (live-verified agy 1.5.17, 2026-11-26): `read(dir)`, `read_url(domain)`, `write_file(dir)`.
 * A path rule matches the directory and everything below it ONLY in the bare form; `dir/*` and `dir/**`
 * silently match nothing (an allow would prompt, a deny would not block).
 */
export function readOnlyGeminiRules(ro: ReadOnlyLaunchParams): { allow: string[]; deny: string[] } {
  return {
    allow: [
      `read(${ro.cwd})`,
      `read(${ro.outDir})`,
      `write_file(${ro.outDir})`,
      ...ro.webDomains.map((d) => `read_url(${d})`),
    ],
    deny: [
      'command(*)',
      `write_file(${ro.cwd})`,
      ...(ro.geminiDenyMcpServers ?? []).map((server) => `mcp(${server}/*)`),
    ],
  };
}

export interface EvrenLaunchParams {
  model: string;
  baseUrl: string;
  envFile: string;
}

// Placeholders that expand to zero or more WHOLE argv elements. They must be the entire arg
// (e.g. "{{mcpAutoApproveArgs}}"); embedding one inside a longer string is rejected.
const LIST_PLACEHOLDER_RE = /^\{\{([a-zA-Z0-9_]+)\}\}$/;
const LIST_VAR_NAMES = new Set(['mcpAutoApproveArgs', 'mcpAllowRuleArgs']);
// Placeholders whose values are embedded in codex TOML overrides; validated before substitution.
const TOML_PATH_VARS = new Set(['mcpCommand', 'mcpEntry', 'mcpConfigPath', 'orknexHome', 'orknexCli', 'evrenEnvFile']);
const INTEGER_VAR_RE = /^[1-9]\d{0,8}$/;
// Evren placeholders are embedded in TOML too; each is re-validated right before substitution.
const VALIDATED_VARS: Readonly<Record<string, (key: string, value: string) => string>> = {
  evrenModel: (_key, value) => evrenModelSpec(value).model,
  evrenBaseUrl: (_key, value) => {
    if (validateEvrenBaseUrl(value) !== value) {
      throw new OrknexError('POLICY_DENIED', 'Unsafe launch value "evrenBaseUrl"');
    }
    return value;
  },
  evrenContextWindow: (key, value) => assertIntegerVar(key, value),
  evrenCompactLimit: (key, value) => assertIntegerVar(key, value),
};

function assertIntegerVar(name: string, value: string): string {
  if (!INTEGER_VAR_RE.test(value)) {
    throw new OrknexError('POLICY_DENIED', `Launch value "${name}" must be a positive integer`);
  }
  return value;
}

function renderArgs(
  ruleArgs: string[],
  vars: Record<string, string>,
  listVars: Record<string, string[]>,
): string[] {
  const out: string[] = [];
  for (const arg of ruleArgs) {
    const whole = LIST_PLACEHOLDER_RE.exec(arg);
    const wholeKey = whole?.[1];
    if (wholeKey !== undefined && LIST_VAR_NAMES.has(wholeKey)) {
      out.push(...(listVars[wholeKey] ?? []));
      continue;
    }
    for (const listName of LIST_VAR_NAMES) {
      if (arg.includes(`{{${listName}}}`)) {
        throw new OrknexError(
          'VALIDATION_ERROR',
          `Placeholder {{${listName}}} must be a whole launch argument`,
        );
      }
    }
    out.push(
      arg.replace(/\{\{([a-zA-Z0-9_]+)\}\}/g, (match, key: string) => {
        const value = vars[key];
        if (value === undefined) {
          return match;
        }
        if (TOML_PATH_VARS.has(key)) {
          return assertTomlSafePath(key, value);
        }
        const validate = VALIDATED_VARS[key];
        return validate !== undefined ? validate(key, value) : value;
      }),
    );
  }
  return out;
}

function renderEnv(
  ruleEnv: Record<string, string> | undefined,
  vars: Record<string, string>,
): Record<string, string> {
  const out: Record<string, string> = {};
  if (ruleEnv === undefined) {
    return out;
  }
  for (const [key, template] of Object.entries(ruleEnv)) {
    // Re-validated here because a CliRule can also be built in code without the schema.
    const keyCheck = ruleEnvKeySchema.safeParse(key);
    if (!keyCheck.success) {
      throw new OrknexError('POLICY_DENIED', `Forbidden env key in launch rule: "${key}"`);
    }
    // Same expansion and path validation as a single argument; list placeholders are rejected there.
    const [value] = renderArgs([template], vars, {});
    if (value === undefined || /[\n\r\0]/.test(value)) {
      throw new OrknexError('POLICY_DENIED', `Invalid env value in launch rule: "${key}"`);
    }
    out[key] = value;
  }
  return out;
}

export function buildLaunchCommand(
  rule: CliRule,
  params: LaunchParams,
  autoAllowMcpTools: string[],
): { command: string; args: string[]; env: Record<string, string> } {
  assertExpectedBinary(rule);
  const toolSuffixes = autoAllowMcpTools.map(autoAllowToolSuffix);

  const mcpCommand = params.mcpCommand ?? process.execPath;
  const mcpEntry = params.mcpEntry ?? resolveDefaultMcpScriptPath();
  const orknexHome = params.orknexHome ?? path.dirname(path.dirname(params.mcpConfigPath));
  const orknexCli = params.orknexCli ?? path.join(path.dirname(mcpEntry), 'cli.js');

  const baseVars: Record<string, string> = {
    name: params.name,
    agentId: params.agentId,
    parentLabel: params.parentLabel,
    mcpConfigPath: params.mcpConfigPath,
    mcpCommand,
    mcpEntry,
    orknexHome,
    orknexCli,
  };
  if (rule.cli === 'evren' && params.evren === undefined) {
    throw new OrknexError('VALIDATION_ERROR', 'Evren launch requires the Evren gateway settings');
  }
  const evrenSpec = params.evren !== undefined ? evrenModelSpec(params.evren.model) : undefined;
  if (params.evren !== undefined && evrenSpec !== undefined) {
    baseVars.evrenModel = evrenSpec.model;
    baseVars.evrenBaseUrl = params.evren.baseUrl;
    baseVars.evrenEnvFile = params.evren.envFile;
    baseVars.evrenContextWindow = String(evrenSpec.contextWindow);
    baseVars.evrenCompactLimit = String(evrenSpec.compactLimit);
  }

  const systemPrompt = renderTemplate(rule.systemPromptTemplate, baseVars);
  const allVars: Record<string, string> = {
    ...baseVars,
    systemPrompt,
  };

  const approveOverrides = toolSuffixes.map(codexApproveOverride);
  const allowRules = toolSuffixes.map(grokAllowRule);
  const args = renderArgs(rule.args, allVars, {
    mcpAutoApproveArgs: approveOverrides.flatMap((override) => ['-c', override]),
    mcpAllowRuleArgs: allowRules.flatMap((rule) => ['--allow', rule]),
  });

  const env = renderEnv(rule.env, allVars);
  // The MCP identity file and home are wired by orknex; a rule may set them only to this agent's own
  // values, never point the MCP server at another agent's run file or another orknex home.
  const pinnedEnv: Readonly<Record<string, string>> = {
    ORKNEX_MCP_ENV_FILE: params.mcpConfigPath,
    ORKNEX_HOME: orknexHome,
  };
  for (const [key, expected] of Object.entries(pinnedEnv)) {
    if (Object.hasOwn(env, key) && env[key] !== expected) {
      denyPolicy(`${key} is set by orknex only`);
    }
  }
  // An env value must not smuggle in an auto-approval mode the argv checks would reject.
  for (const [key, value] of Object.entries(env)) {
    const trimmed = value.trim();
    if (
      rule.forbiddenArgs.some((forbidden) => isForbiddenArg(trimmed, forbidden)) ||
      FORBIDDEN_GEMINI_MODES.has(trimmed) ||
      FORBIDDEN_GEMINI_FLAGS.has(trimmed)
    ) {
      throw new OrknexError('POLICY_DENIED', `Forbidden value in launch env "${key}"`);
    }
  }

  if (rule.cli === 'claude') {
    // Hard-coded, so a home rule override cannot drop them (forbiddenArgs is overridable).
    let mcpConfigSeen = 0;
    for (let i = 0; i < args.length; i += 1) {
      const arg = args[i] ?? '';
      const flag = arg.split('=')[0] ?? arg;
      // The one generated `--mcp-config <this agent's run file>` from the rule template is allowed.
      if (arg === '--mcp-config' && args[i + 1] === params.mcpConfigPath && mcpConfigSeen === 0) {
        mcpConfigSeen += 1;
        i += 1;
        continue;
      }
      if (FORBIDDEN_CLAUDE_FLAGS.has(flag) || FORBIDDEN_CLAUDE_VALUES.has(arg) || SHORT_SESSION_FLAG_RE.test(arg)) {
        denyPolicy(`Forbidden Claude launch argument "${flag}"`);
      }
    }
  }
  if (rule.cli === 'gemini') {
    const settingsFlags = args.filter((a) => a === '--settings' || a.startsWith('--settings='));
    if (settingsFlags.length !== 1 || settingsFlags[0] !== '--settings') {
      denyPolicy('Gemini (agy) rules must pass exactly one "--settings <json>" (no second copy, no --settings= form)');
    }
  }

  const readOnly = params.readOnly;
  if (readOnly !== undefined) {
    if (rule.cli !== 'claude' && rule.cli !== 'gemini' && rule.cli !== 'codex') {
      denyPolicy(`Read-only profile is only supported for claude and gemini, not ${rule.cli}`);
    }
    assertReadOnlyParams(readOnly);
  }
  const claudeRo = readOnly !== undefined && rule.cli === 'claude' ? readOnlyClaudeRules(readOnly) : undefined;
  const allowedTools = autoAllowMcpTools;
  const allowedWithRo = claudeRo !== undefined ? [...allowedTools, ...claudeRo.allow] : allowedTools;
  if (rule.supportsAllowedTools !== false && allowedWithRo.length > 0) {
    args.push('--allowedTools', ...allowedWithRo);
  }
  // The read-only profile keeps "manual": its allow/deny lists already avoid prompts, and anything outside
  // them must be refused or asked, never decided by the auto-mode classifier.
  const forcedMode = claudeRo !== undefined ? 'manual' : rule.cli === 'claude' ? params.claudeMode : undefined;
  if (forcedMode !== undefined) {
    // Every spelling the guard accepts (`--permission-mode X` and `--permission-mode=X`, any number of
    // times) is dropped and one forced flag is appended, so a rule file can never keep another mode.
    // The forced flag takes the place of the first one, so positional arguments keep their order.
    const kept: string[] = [];
    let placed = false;
    for (let i = 0; i < args.length; i += 1) {
      const arg = args[i] ?? '';
      const separated = arg === '--permission-mode';
      if (separated || arg.startsWith('--permission-mode=')) {
        if (separated) i += 1;
        if (!placed) kept.push('--permission-mode', forcedMode);
        placed = true;
        continue;
      }
      kept.push(arg);
    }
    if (!placed) kept.push('--permission-mode', forcedMode);
    args.splice(0, args.length, ...kept);
  }
  if (rule.cli === 'claude') {
    // `orknex approve` is the human's key press: no Claude agent's Bash tool may run it, not even the
    // root orchestrator whose session also carries the operator's `!` commands.
    // The same control-file rules again for the real ORKNEX_HOME by absolute path (it need not be ~/.orknex).
    const homeDeny = path.isAbsolute(orknexHome)
      ? [
          ...orknexControlFileDeny(`/${orknexHome}`),
          `Read(/${orknexHome}/telegram.env)`,
        ]
      : [];
    args.push('--disallowedTools', ...OPERATOR_ONLY_BASH_DENY, ...homeDeny, ...(claudeRo?.deny ?? []));
  }
  if (readOnly !== undefined && rule.cli === 'gemini') {
    // Replace the rule's session settings with request-review + the generated lists only; the
    // settings guard below re-checks the result, so nothing else can be pre-approved.
    const idx = args.indexOf('--settings');
    const roRules = readOnlyGeminiRules(readOnly);
    args[idx + 1] = JSON.stringify({
      agentMode: '',
      toolPermission: 'request-review',
      allowNonWorkspaceAccess: false,
      permissions: {
        allow: [...toolSuffixes.map((suffix) => `mcp(orknex/${suffix})`), ...roRules.allow],
        deny: roRules.deny,
      },
    });
  }
  if (readOnly !== undefined && rule.cli === 'gemini') {
    // agy needs the report dir in its workspace; claude does not (its absolute Edit rule is enough),
    // and claude's --add-dir would stop on a "trust this directory?" screen at every launch.
    args.push('--add-dir', readOnly.outDir);
  }

  if (readOnly !== undefined && rule.cli === 'codex') {
    // Approval policy `never` + a sandbox whose only writable root is the report dir: commands that
    // need more fail inside the sandbox instead of stopping on a prompt only the operator could answer.
    // Codex can still read the repo (the sandbox limits writes); the task message names its path.
    const a = args.findIndex((x) => x === '-a');
    if (a < 0 || args[a + 1] !== 'on-request') {
      denyCodex('Codex rule must contain "-a on-request" for the read-only profile to replace it');
    }
    args[a + 1] = 'never';
    args.push('-C', readOnly.outDir);
    for (const override of codexReadOnlyOverrides()) {
      args.push('-c', override);
    }
  }

  for (const arg of args) {
    for (const forbidden of rule.forbiddenArgs) {
      if (isForbiddenArg(arg, forbidden)) {
        throw new OrknexError(
          'POLICY_DENIED',
          `Forbidden argument detected in launch command: "${forbidden}"`,
        );
      }
    }
  }

  if (rule.cli === 'claude') {
    assertSafeClaudePermissionMode(args);
  } else if (rule.cli === 'gemini') {
    assertSafeGeminiArgs(args, toolSuffixes, readOnly);
  } else if (rule.cli === 'codex' || rule.cli === 'evren') {
    const exactOverrides = new Set<string>(approveOverrides);
    if (readOnly !== undefined && rule.cli === 'codex') {
      for (const override of codexReadOnlyOverrides()) {
        exactOverrides.add(override);
      }
    }
    // Only the generated wiring is accepted; the paths are validated while rendering, but they are
    // validated again here because these strings are built independently of the rule's args.
    const cmd = assertTomlSafePath('mcpCommand', mcpCommand);
    const entry = assertTomlSafePath('mcpEntry', mcpEntry);
    const cfg = assertTomlSafePath('mcpConfigPath', params.mcpConfigPath);
    const home = assertTomlSafePath('orknexHome', orknexHome);
    exactOverrides.add(`mcp_servers.orknex.command="${cmd}"`);
    exactOverrides.add(`mcp_servers.orknex.args=["${entry}","--identity-file","${cfg}"]`);
    exactOverrides.add(`mcp_servers.orknex.env={ORKNEX_HOME="${home}"}`);
    if (rule.cli === 'evren' && params.evren !== undefined && evrenSpec !== undefined) {
      const provider = evrenProviderOverrides(cmd, assertTomlSafePath('orknexCli', orknexCli), params.evren.baseUrl, evrenSpec);
      for (const override of provider) {
        exactOverrides.add(override);
      }
      assertSafeCodexArgs(args, { exactOverrides });
      assertSafeEvrenArgs(args, env, {
        model: evrenSpec.model,
        providerOverrides: provider,
        envFile: assertTomlSafePath('evrenEnvFile', params.evren.envFile),
      });
    } else {
      assertSafeCodexArgs(args, {
        exactOverrides,
        ...(readOnly !== undefined && rule.cli === 'codex' ? { readOnlyOutDir: readOnly.outDir } : {}),
      });
    }
  } else if (rule.cli === 'grok') {
    assertSafeGrokArgs(args, new Set(allowRules));
  } else if (rule.cli === 'muse') {
    assertSafeMuseArgs(args, museMcpOverride(mcpCommand, mcpEntry, params.mcpConfigPath));
  }

  if (rule.cli === 'claude') {
    // Generated like --model, after the guard (which refuses the flag from rule files). Every launch path
    // (fresh, read-only, resume) ends here, so none can start without it.
    const sources = params.claudeSettingSources ?? DEFAULT_CLAUDE_SETTING_SOURCES;
    if (!(CLAUDE_SETTING_SOURCES as readonly string[]).includes(sources)) {
      denyPolicy(`Invalid Claude setting sources "${sources}"`);
    }
    if (readOnly !== undefined) {
      // Read-only must not inherit allow rules or MCP servers from the operator's own settings either.
      args.push('--setting-sources', '', '--strict-mcp-config');
    } else {
      args.push('--setting-sources', sources);
    }
  }

  if (rule.cli === 'claude' && params.claudeModel !== undefined) {
    if (!CLAUDE_MODEL_RE.test(params.claudeModel)) {
      denyPolicy(`Invalid Claude model "${params.claudeModel}"`);
    }
    args.push('--model', params.claudeModel);
  }

  if (rule.cli === 'gemini' && params.geminiModel !== undefined) {
    if (!GEMINI_MODEL_RE.test(params.geminiModel)) {
      denyPolicy(`Invalid Gemini model "${params.geminiModel}": use an agy model id such as gemini-4-hydrogen-high`);
    }
    args.push('--model', params.geminiModel);
  }

  if (rule.cli === 'gemini' && params.agyLogFile !== undefined) {
    args.push('--log-file', params.agyLogFile);
  }

  // Appended after the safety checks (which refuse these flags from rule files), like --model.
  if (params.sessionId !== undefined || params.resumeSessionId !== undefined) {
    // codex and agy choose their own ids, so they only ever take one to resume.
    const resumeOnly = rule.cli === 'codex' || rule.cli === 'gemini';
    if (rule.cli !== 'claude' && rule.cli !== 'grok' && !(resumeOnly && params.sessionId === undefined)) {
      denyPolicy(`Session ids are not supported for ${rule.cli}`);
    }
    if (params.sessionId !== undefined && params.resumeSessionId !== undefined) {
      denyPolicy('A launch either starts a new session or resumes one, not both');
    }
    const id = params.resumeSessionId ?? params.sessionId ?? '';
    if (!SESSION_UUID_RE.test(id)) {
      denyPolicy('Session id must be a lowercase UUID');
    }
    if (rule.cli === 'codex') {
      // A subcommand after the flags: the approval and sandbox flags above still apply to it.
      args.push('resume', id);
    } else if (rule.cli === 'gemini') {
      args.push('--conversation', id);
    } else {
      args.push(params.resumeSessionId !== undefined ? '--resume' : '--session-id', id);
    }
  }

  return {
    command: rule.binary,
    args,
    env,
  };
}
