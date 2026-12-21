/**
 * Interactive menu opened by bare `ork`. It only reads state; every action is a normal CLI command run
 * as a child process on the same terminal, so each command's operator guard applies unchanged.
 * (The one thing it writes itself is its own language preference.)
 */
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { findPanelListenerPid } from './core/panel-owner.js';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import process from 'node:process';
import readline from 'node:readline';
import {
  countFinishedWorktrees,
  countResumableAgents,
  listResumableAgents,
  createContext,
  DEFAULT_CLAUDE_MODE,
  listRoles,
  loadCliRule,
  loadConfig,
  openUrlInBrowser,
  resolveEvrenEnvFile,
  resolveOrknexHome,
  resolveSafeWorkspaceDir,
  ruleWiresOrknexMcp,
  RETENTION_CHOICES,
  setLanguage,
  setStderrLogging,
  type AgentListItem,
  type Envelope,
  type ListTasksResult,
  type TaskItem,
  type TaskStatus,
  type MenuLanguage,
  type PendingApproval,
  type Role,
  type WorktreeListResult,
} from './core/index.js';
import { groupByProject, projectLabels, projectRootOrCwd } from './core/project.js';
import { runGit } from './core/worktree.js';
import { tmuxMissingMessage } from './core/tmux-hint.js';
import type { ProjectNote } from './core/notes.js';
import {
  detectLanguage,
  hasOrchestrator,
  headerLine,
  mainItems,
  parseKeys,
  printable,
  wrapText,
  renderScreen,
  step,
  text,
  worktreeCleanArgs,
  type Key,
  type MenuItem,
  type MenuState,
  type TextKey,
  panelPort,
} from './menu-model.js';

const TOOLS: ReadonlyArray<{ cli: string; label: TextKey }> = [
  { cli: 'claude', label: 'toolClaude' },
  { cli: 'codex', label: 'toolCodex' },
  { cli: 'gemini', label: 'toolGemini' },
  { cli: 'grok', label: 'toolGrok' },
  { cli: 'muse', label: 'toolMuse' },
  { cli: 'evren', label: 'toolEvren' },
];

/** Ctrl+C in the menu: unwinds to runMenu, which restores the terminal. */
class Quit extends Error {}

const plain = process.env.TERM === 'dumb';
const color = !plain && process.env.NO_COLOR === undefined && process.stdout.hasColors?.() === true;

let cliPath = '';
let lang: MenuLanguage = 'en';

/** Terminal width for word wrapping. */
const columns = (): number => process.stdout.columns ?? 80;
const say = (value: string): void => {
  process.stdout.write(`${wrapText(value, columns())}\n`);
};
const t = (key: TextKey, vars?: Record<string, string | number>): string => text(lang, key, vars);
const clear = (): void => {
  process.stdout.write(plain ? '\n----------------------------------------\n' : '\x1b[2J\x1b[H');
};

function restoreTerminal(): void {
  if (process.stdin.isTTY) {
    process.stdin.setRawMode(false);
  }
  if (!plain) {
    process.stdout.write('\x1b[?25h');
  }
}

/** Raw mode lasts only while waiting, so every child command gets a normal terminal. */
function readKeys(): Promise<Key[]> {
  const stdin = process.stdin;
  return new Promise((resolve) => {
    const finish = (keys: Key[]): void => {
      stdin.off('data', onData);
      stdin.off('end', onEnd);
      stdin.pause();
      stdin.setRawMode(false);
      resolve(keys);
    };
    const onData = (chunk: string): void => {
      const keys = parseKeys(chunk);
      if (keys.length > 0) {
        finish(keys);
      }
    };
    const onEnd = (): void => finish(['interrupt']);
    stdin.setRawMode(true);
    stdin.setEncoding('utf8');
    stdin.on('data', onData);
    stdin.on('end', onEnd);
    stdin.resume();
  });
}

/** Shows a list and returns the chosen id, or null for Esc / q. */
async function choose<T extends string>(
  lines: readonly string[],
  items: readonly MenuItem<T>[],
  opts: { preselect?: T; hint?: TextKey; noDigits?: boolean } = {},
): Promise<T | null> {
  let index = Math.max(0, items.findIndex((item) => item.id === opts.preselect));
  for (;;) {
    clear();
    if (!plain) {
      process.stdout.write('\x1b[?25l');
    }
    process.stdout.write(
      renderScreen({ lines, items, index, hint: t(opts.hint ?? 'hint'), numbers: opts.noDigits !== true, width: columns() }, color),
    );
    for (const key of await readKeys()) {
      if (opts.noDigits === true && typeof key === 'object') {
        continue;
      }
      const next = step(index, items.length, key);
      index = next.index;
      if (next.done === 'interrupt') {
        throw new Quit();
      }
      if (next.done !== undefined) {
        restoreTerminal();
        return next.done === 'back' ? null : (items[index]?.id ?? null);
      }
    }
  }
}

const backItem = (): MenuItem<'back'> => ({ id: 'back', label: t('back') });

async function pause(): Promise<void> {
  say(`\n${t('pressKey')}`);
  for (;;) {
    const keys = await readKeys();
    if (keys.includes('interrupt')) {
      throw new Quit();
    }
    if (keys.includes('enter') || keys.includes('back')) {
      return;
    }
  }
}

async function message(...lines: string[]): Promise<void> {
  clear();
  say(lines.join('\n'));
  await pause();
}

/** Tells a child command that a menu user reads its output (see `applyHumanOutputSettings` in cli.ts). */
const childEnv = (): NodeJS.ProcessEnv => ({ ...process.env, ORKNEX_MENU_LANG: lang });

/** Runs `orknex <args>` on this terminal. Ctrl+C there ends that command, not the menu. */
async function runCli(args: string[]): Promise<number> {
  restoreTerminal();
  const ignore = (): void => {};
  process.on('SIGINT', ignore);
  const result = spawnSync(process.execPath, [cliPath, ...args], { stdio: 'inherit', env: childEnv() });
  // The signal is delivered on a later loop turn than the blocking call.
  await new Promise((resolve) => setTimeout(resolve, 50));
  process.off('SIGINT', ignore);
  return result.status ?? 1;
}

async function runAndShow(args: string[]): Promise<void> {
  clear();
  await runCli(args);
  await pause();
}

function readCli<T>(args: string[]): { data: T } | { error: string } {
  const result = spawnSync(process.execPath, [cliPath, ...args, '--json'], {
    encoding: 'utf8',
    stdio: ['inherit', 'pipe', 'pipe'],
    env: childEnv(),
    // Long task lists pass the 1 MB default and would reach the parser cut off.
    maxBuffer: 64 * 1024 * 1024,
  });
  try {
    const envelope = JSON.parse(result.stdout.trim().split('\n').pop() ?? '') as Envelope<T>;
    return envelope.ok ? { data: envelope.data } : { error: envelope.error.message };
  } catch {
    return { error: printable(result.stderr || result.stdout || 'unknown error').trim() };
  }
}

const hasConfig = (): boolean => fs.existsSync(path.join(resolveOrknexHome(), 'config.json'));

interface Overview extends MenuState {
  agents: AgentListItem[];
  error?: string;
}

function loadOverview(): Overview {
  const empty: Overview = { agents: [], open: 0, waiting: 0, resumable: 0 };
  if (!hasConfig()) {
    return empty;
  }
  const status = readCli<{ agents: AgentListItem[] }>(['status']);
  if ('error' in status) {
    return { ...empty, error: status.error };
  }
  const agents = status.data.agents;
  let resumable = 0;
  let resumableNames = '';
  let worktrees = 0;
  try {
    const ctx = createContext();
    try {
      const closed = listResumableAgents(ctx);
      resumable = closed.length;
      resumableNames = closed.length > 4 ? `${closed.slice(0, 4).join(', ')} …` : closed.join(', ');
      worktrees = countFinishedWorktrees(ctx);
    } finally {
      ctx.close();
    }
  } catch {
    // The "bring back" item is simply not offered.
  }
  return {
    agents,
    open: agents.length,
    waiting: agents.filter((a) => a.status === 'waiting_approval' && !a.limitNotice).length,
    resumable,
    resumableNames,
    worktrees,
  };
}

function isExecutable(binary: string): boolean {
  const candidates = binary.includes('/')
    ? [binary]
    : (process.env.PATH ?? '').split(path.delimiter).filter(Boolean).map((dir) => path.join(dir, binary));
  return candidates.some((file) => {
    try {
      fs.accessSync(file, fs.constants.X_OK);
      return fs.statSync(file).isFile();
    } catch {
      return false;
    }
  });
}

let githubReadyCache: boolean | undefined;

/**
 * The GitHub CLI is installed and signed in. `gh auth status` may contact GitHub (up to a few seconds
 * offline), so it runs once per menu session, not on every redraw of the Tasks screen.
 */
function githubReady(): boolean {
  if (githubReadyCache !== undefined) {
    return githubReadyCache;
  }
  githubReadyCache = false;
  if (isExecutable('gh')) {
    try {
      execFileSync('gh', ['auth', 'status'], { stdio: 'ignore', timeout: 4000 });
      githubReadyCache = true;
    } catch {
      // Not signed in, offline or gh failed: the entry stays hidden for this menu session.
    }
  }
  return githubReadyCache;
}

function installedTools(): Array<{ cli: string; label: TextKey }> {
  return TOOLS.filter(({ cli }) => {
    try {
      // evren runs the codex binary and also needs its own key file.
      if (cli === 'evren' && !fs.existsSync(resolveEvrenEnvFile())) {
        return false;
      }
      return isExecutable(loadCliRule(cli, resolveOrknexHome()).binary);
    } catch {
      return false;
    }
  });
}

/** A separate copy (worktree) needs a git repository with at least one commit. */
function canUseWorktree(folder: string): boolean {
  try {
    runGit(['-C', folder, 'rev-parse', '--verify', '--quiet', 'HEAD']);
    return true;
  } catch {
    return false;
  }
}

async function newAgent(agents: readonly AgentListItem[]): Promise<void> {
  const tools = installedTools();
  if (tools.length === 0) {
    await message(t('newNone'));
    return;
  }
  // A live agent already holding the name would make the start fail every time, so ask as usual then.
  const asOrchestrator = !hasOrchestrator(agents) && !agents.some((a) => a.name === 'orchestrator');
  const cli = await choose(
    [t('newTitle'), ...(asOrchestrator ? [t('newAsOrchestrator')] : [])],
    [...tools.map((x) => ({ id: x.cli, label: t(x.label) })), backItem()],
  );
  const tool = tools.find((x) => x.cli === cli);
  if (tool === undefined) {
    return;
  }
  let folder: string;
  try {
    folder = resolveSafeWorkspaceDir(resolveOrknexHome(), process.cwd());
  } catch {
    await message(t('newBadFolder'), `  ${process.cwd()}`, '', t('newBadFolderNext'));
    return;
  }
  if (asOrchestrator) {
    clear();
    const model = tool.cli === 'claude' ? ['--model', 'opus'] : [];
    if ((await runCli(['go', tool.cli, 'orchestrator', ...model])) !== 0) {
      await pause();
    }
    return;
  }
  const withRoles = canReceiveRole(tool.cli);
  let role: Role | undefined;
  if (withRoles) {
    const all = listRoles(resolveOrknexHome(), lang);
    // "No role" is first, so just pressing Enter behaves as before.
    const picked = await choose([t('newRoleTitle')], [{ id: 'none', label: t('roleNone') }, ...roleItems(all), backItem()]);
    if (picked === null || picked === 'back') {
      return;
    }
    role = all.find((r) => `role:${r.name}` === picked);
  }
  const withCopy = canUseWorktree(folder);
  const confirmed = await choose(
    [
      t('newConfirm', { tool: t(tool.label) }),
      `  ${folder}`,
      ...(role !== undefined ? [t('newRoleChosen', { name: roleLabel(role) })] : []),
      ...(withRoles ? [] : [t('newRoleUnavailable')]),
      t('newConfirmNote'),
      ...(withCopy ? ['', t('newCopyNote')] : ['', t('newNoWorktree')]),
      '',
      t('leaveHint'),
      t('closeWarning'),
    ],
    [{ id: 'start', label: t('newStart') }, ...(withCopy ? [{ id: 'copy', label: t('newStartCopy') }] : []), backItem()],
  );
  if (confirmed !== 'start' && confirmed !== 'copy') {
    return;
  }
  clear();
  // A clean exit means the operator left the agent on purpose: go straight back to the menu.
  const flags = [...(role !== undefined ? ['--role', role.name] : []), ...(confirmed === 'copy' ? ['--wt'] : [])];
  if ((await runCli(['go', tool.cli, ...flags])) !== 0) {
    await pause();
  }
}

/** One typed line in cooked mode. Null: empty, Ctrl+C or Ctrl+D. */
async function askLine(question: string): Promise<string | null> {
  restoreTerminal();
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  // Esc goes back, like in every other menu screen (readline alone ignores it).
  const onKey = (_text: string | undefined, key: { name?: string } | undefined): void => {
    if (key?.name === 'escape') {
      rl.close();
    }
  };
  process.stdin.on('keypress', onKey);
  try {
    const answer = await new Promise<string | null>((resolve) => {
      rl.on('SIGINT', () => resolve(null));
      rl.on('close', () => resolve(null));
      rl.question(`${question} `, (value) => resolve(value));
    });
    const trimmed = answer?.trim() ?? '';
    return trimmed.length > 0 ? trimmed : null;
  } finally {
    process.stdin.off('keypress', onKey);
    rl.close();
  }
}

/** Asks for the issue and the AI, then runs `orknex issue`, whose own guards and checks apply. */
async function issueAgent(): Promise<void> {
  const tools = installedTools();
  if (tools.length === 0) {
    await message(t('newNone'));
    return;
  }
  let folder: string;
  try {
    folder = resolveSafeWorkspaceDir(resolveOrknexHome(), process.cwd());
  } catch {
    await message(t('newBadFolder'), `  ${process.cwd()}`, '', t('newBadFolderNext'));
    return;
  }
  clear();
  say(t('issueNote'));
  say(`  ${folder}\n`);
  const ref = await askLine(t('issueAsk'));
  if (ref === null) {
    return;
  }
  const cli = await choose(
    [t('issueCliTitle', { ref: printable(ref.replace(/^#/, '')) }), '', t('leaveHint'), t('closeWarning')],
    [...tools.map((x) => ({ id: x.cli, label: t(x.label) })), backItem()],
  );
  if (cli === null || cli === 'back') {
    return;
  }
  clear();
  // `--` keeps whatever was typed a positional, never an option.
  if ((await runCli(['issue', '--cli', cli, '--', ref])) !== 0) {
    await pause();
  }
}

const ROLE_LABELS: Readonly<Record<string, TextKey>> = {
  tester: 'roleTester',
  reviewer: 'roleReviewer',
  coder: 'roleCoder',
  advisor: 'roleAdvisor',
};

/** The first line of a role's own text, so a role the operator wrote says what it does. */
function roleSummary(role: Role): string {
  const first = role.instructions.split('\n').map((line) => line.trim()).find((line) => line.length > 0) ?? '';
  return first.length > 60 ? `${first.slice(0, 57)}...` : first;
}

const roleLabel = (role: Role): string => {
  const known = ROLE_LABELS[role.name];
  if (known) {
    return t(known);
  }
  const summary = printable(roleSummary(role));
  return summary === '' ? role.name : `${role.name}: ${summary}`;
};

/** Menu ids are prefixed so a role may be called "back" or "add". */
const roleItems = (roles: readonly Role[]): MenuItem[] =>
  roles.map((r) => ({ id: `role:${r.name}`, label: roleLabel(r) }));

/** Whether this tool's agents can read an inbox, which is how a role reaches them. */
function canReceiveRole(cli: string): boolean {
  try {
    const rule = loadCliRule(cli, resolveOrknexHome());
    // Before the first start there is no config; gemini and grok need a one-time setup recorded there.
    return hasConfig() ? ruleWiresOrknexMcp(rule, loadConfig()).wired : cli !== 'gemini' && cli !== 'grok';
  } catch {
    return false;
  }
}

async function roles(): Promise<void> {
  for (;;) {
    const all = listRoles(resolveOrknexHome(), lang);
    const removable = all.filter((r) => r.custom);
    const picked = await choose(
      [t('rolesTitle')],
      [
        ...roleItems(all),
        { id: 'add', label: t('rolesAdd') },
        ...(removable.length > 0 ? [{ id: 'remove', label: t('rolesRemove') }] : []),
        backItem(),
      ],
    );
    if (picked === null || picked === 'back') {
      return;
    }
    if (!hasConfig() && (picked === 'add' || picked === 'remove')) {
      await message(t('rolesNeedsSetup'));
    } else if (picked === 'add') {
      await runAndShow(['roles', 'add']);
    } else if (picked === 'remove') {
      const target = await choose([t('rolesRemoveTitle')], [...roleItems(removable), backItem()]);
      const role = removable.find((r) => `role:${r.name}` === target);
      if (role !== undefined) {
        await confirmRemoveRole(role);
      }
    } else {
      const role = all.find((r) => `role:${r.name}` === picked);
      if (role !== undefined) {
        await showRole(role);
      }
    }
  }
}

async function showRole(role: Role): Promise<void> {
  const picked = await choose(
    [
      roleLabel(role),
      '',
      ...role.instructions.split('\n').map((line) => `  │ ${printable(line)}`),
      ...(role.name === 'reviewer' || role.name === 'advisor' ? ['', t('rolesReviewerNote')] : []),
    ],
    [
      backItem(),
      { id: 'edit', label: t('rolesEdit') },
      ...(role.custom ? [{ id: 'remove', label: t(role.builtin ? 'rolesRestore' : 'rolesDelete') }] : []),
    ],
  );
  if (picked !== 'edit' && picked !== 'remove') {
    return;
  }
  if (!hasConfig()) {
    await message(t('rolesNeedsSetup'));
  } else if (picked === 'edit') {
    await runAndShow(['roles', 'edit', role.name]);
  } else {
    await confirmRemoveRole(role);
  }
}

async function confirmRemoveRole(role: Role): Promise<void> {
  const confirmed = await choose(
    [t(role.builtin ? 'rolesRestoreConfirm' : 'rolesDeleteConfirm', { name: role.name })],
    [
      { id: 'no', label: t('stopNo') },
      { id: 'yes', label: t('yes') },
    ],
  );
  if (confirmed === 'yes') {
    await runAndShow(['roles', 'remove', role.name]);
  }
}

const STATUS_TEXT: Readonly<Record<string, TextKey>> = {
  idle: 'statusIdle',
  busy: 'statusBusy',
  waiting_approval: 'statusWaiting',
  starting: 'statusStarting',
};

function agentItems(agents: readonly AgentListItem[]): MenuItem[] {
  // Grouped by project (stored key, no git here); the project name leads each row.
  // Keyed by the project root, so two repos with the same folder name stay apart.
  const rootOf = (a: AgentListItem): string => projectRootOrCwd({ project_root: a.projectRoot, cwd: a.cwd });
  const labels = projectLabels(agents.map(rootOf));
  const ordered = groupByProject(agents, rootOf).flatMap((g) => g.items);
  return ordered.map((a) => {
    const state = a.limitNotice ? t('statusLimit') : STATUS_TEXT[a.status] ? t(STATUS_TEXT[a.status]!) : a.status;
    const kind = a.role ? `${a.cli}, ${a.role}` : a.cli;
    return { id: a.id, label: `${labels.get(rootOf(a)) ?? path.basename(a.cwd)} › ${a.name} (${kind}) · ${state}` };
  });
}

async function attach(name: string): Promise<void> {
  clear();
  if ((await runCli(['attach', name])) !== 0) {
    await pause();
  }
}

async function connect(agents: readonly AgentListItem[]): Promise<void> {
  const id = await choose([t('connectTitle')], [...agentItems(agents), backItem()]);
  const agent = agents.find((a) => a.id === id);
  if (agent === undefined) {
    return;
  }
  const confirmed = await choose(
    [`${agent.name} (${agent.cli})`, `  ${agent.cwd}`, '', t('leaveHint'), t('closeWarning')],
    [{ id: 'go', label: t('connectGo') }, backItem()],
  );
  if (confirmed === 'go') {
    await attach(agent.name);
  }
}

async function approvals(agents: readonly AgentListItem[] = []): Promise<void> {
  clear();
  if (!hasConfig()) {
    await message(t('approvalsNone'));
    return;
  }
  const result = readCli<PendingApproval[]>(['approvals']);
  if ('error' in result) {
    await message(t('errorGeneric'), result.error);
    return;
  }
  // An agent that hit its usage limit is not asking for approval; the main screen does not count it either.
  const limited = new Set(agents.filter((a) => a.limitNotice).map((a) => a.id));
  const pending = result.data.filter((p) => !limited.has(p.agentId));
  if (pending.length === 0) {
    await message(t('approvalsNone'));
    return;
  }
  for (const [i, p] of pending.entries()) {
    // The explanation goes right above the buttons: in a small window the top scrolls out of sight.
    const lines = [
      ...p.prompt.split('\n').map((line) => `  │ ${printable(line)}`),
      '',
      t('approvalsTitle', { name: `${p.name} (${p.cli})`, index: i + 1, total: pending.length }),
      `  ${printable(p.explanation.summary)}`,
      `  ${printable(p.explanation.risk)}`,
    ];
    const skip = i < pending.length - 1 ? [{ id: 'skip', label: t('approvalsSkip') }] : [];
    const items =
      p.code === null
        ? [{ id: 'connect', label: t('approvalsConnect') }, ...skip, backItem()]
        : [
            { id: 'approve', label: t('approvalsApprove') },
            { id: 'deny', label: t('approvalsReject') },
            ...skip,
            backItem(),
          ];
    // "Back" is preselected so a repeated Enter never approves anything.
    // No number shortcuts here: a repeated or typed-ahead "1" must never approve.
    const picked = await choose(p.code === null ? [...lines, '', t('approvalsElsewhere')] : lines, items, {
      preselect: 'back',
      hint: 'hintNoNumbers',
      noDigits: true,
    });
    if (picked === null || picked === 'back') {
      return;
    }
    if (picked === 'connect') {
      await attach(p.name);
    } else if (picked !== 'skip' && p.code !== null) {
      await runAndShow(['approve', p.name, '--code', p.code, ...(picked === 'deny' ? ['--deny'] : [])]);
    }
  }
}

const TASK_STATUS_TEXT: Readonly<Record<TaskStatus, TextKey>> = {
  waiting: 'taskWaiting',
  ready: 'taskReady',
  sent: 'taskSent',
  done: 'taskDone',
  cancelled: 'taskCancelled',
};

const taskLabel = (task: TaskItem): string =>
  `${task.id} · ${t(TASK_STATUS_TEXT[task.status])} · ${printable(task.agentName ?? '-')} · ${printable(task.title)}`;

const isOpenTask = (task: TaskItem): boolean => task.status !== 'done' && task.status !== 'cancelled';

/** Lists tasks and offers add / mark done. Every change is the normal `task` command (its guard applies). */
async function tasks(agents: readonly AgentListItem[]): Promise<void> {
  for (;;) {
    clear();
    const result = hasConfig() ? readCli<ListTasksResult>(['task', 'list']) : { data: { tasks: [] } };
    if ('error' in result) {
      await message(t('errorGeneric'), result.error);
      return;
    }
    const all = result.data.tasks;
    const open = all.filter(isOpenTask);
    const lines = [t('tasksTitle'), ''];
    if (all.length === 0) {
      lines.push(t('tasksNone'));
    }
    for (const task of all.slice(0, 15)) {
      lines.push(`  ${taskLabel(task)}`);
      if (task.dependsOn.length > 0) {
        lines.push(`      ↳ ${task.dependsOn.map((d) => `${d.id} (${t(TASK_STATUS_TEXT[d.status])})`).join(', ')}`);
      }
      if (task.blockedReason === 'cancelled_dependency') {
        lines.push(`      ${t('taskBlockedCancelled')}`);
      } else if (task.blockedReason === 'agent_not_active') {
        lines.push(`      ${t('taskAgentGone')}`);
      }
    }
    if (all.length > 15) {
      lines.push(t('tasksMore', { n: String(all.length - 15) }));
    }
    const picked = await choose(lines, [
      { id: 'add', label: t('tasksAdd') },
      ...(githubReady() ? [{ id: 'issue', label: t('tasksIssue') }] : []),
      ...(open.length > 0 ? [{ id: 'done', label: t('tasksDone') }] : []),
      backItem(),
    ]);
    if (picked === null || picked === 'back') {
      return;
    }
    if (picked === 'add') {
      await addTaskFlow(agents, open);
    } else if (picked === 'issue') {
      await issueAgent();
    } else {
      const id = await choose([t('tasksDoneTitle')], [...open.map((task) => ({ id: task.id, label: taskLabel(task) })), backItem()]);
      if (id !== null && id !== 'back') {
        await runAndShow(['task', 'done', id]);
      }
    }
  }
}

async function addTaskFlow(agents: readonly AgentListItem[], open: readonly TaskItem[]): Promise<void> {
  if (agents.length === 0) {
    await message(t('tasksNoAgents'));
    return;
  }
  const agentId = await choose([t('tasksAgentTitle')], [...agentItems(agents), backItem()]);
  const agent = agents.find((a) => a.id === agentId);
  if (agent === undefined) {
    return;
  }
  let after: string[] = [];
  if (open.length > 0) {
    const dep = await choose(
      [t('tasksAfterTitle')],
      [
        { id: 'none', label: t('tasksAfterNone') },
        ...open.map((task) => ({ id: task.id, label: t('tasksAfterItem', { task: taskLabel(task) }) })),
        backItem(),
      ],
    );
    if (dep === null || dep === 'back') {
      return;
    }
    after = dep === 'none' ? [] : ['--after', dep];
  }
  // The command itself asks for the title and the details on this terminal.
  await runAndShow(['task', 'add', '--to', agent.id, ...after]);
}

/** The notes of this folder's project. Add and delete run the normal `note` command (its guard applies). */
async function notes(): Promise<void> {
  if (!hasConfig()) {
    await message(t('notesNeedsSetup'));
    return;
  }
  for (;;) {
    const result = readCli<{ notes: ProjectNote[] }>(['note', 'list']);
    if ('error' in result) {
      await message(t('errorGeneric'), result.error);
      return;
    }
    const all = result.data.notes;
    const label = (n: ProjectNote): string => printable(`${n.byOperator ? t('notesByYou') : n.author}: ${n.body.replace(/\n/g, ' ')}`);
    const picked = await choose(
      [t('notesTitle'), '', ...(all.length === 0 ? [t('notesNone')] : all.map((n) => `  • ${label(n)}`))],
      [
        { id: 'add', label: t('notesAdd') },
        ...(all.length > 0 ? [{ id: 'remove', label: t('notesRemove') }] : []),
        backItem(),
      ],
    );
    if (picked === null || picked === 'back') {
      return;
    }
    if (picked === 'add') {
      clear();
      const text = await askLine(t('notesAsk'));
      if (text !== null) {
        // `--` keeps whatever was typed a positional, never an option.
        await runAndShow(['note', 'add', '--', text]);
      }
    } else {
      const id = await choose([t('notesRemoveTitle')], [...all.map((n) => ({ id: n.id, label: label(n).slice(0, 80) })), backItem()]);
      if (id !== null && id !== 'back') {
        await runAndShow(['note', 'remove', id]);
      }
    }
  }
}

async function resume(resumable: number, names: string): Promise<void> {
  const picked = await choose(
    [t('resumeTitle', { resumable, names })],
    [{ id: 'go', label: t('resumeGo') }, backItem()],
  );
  if (picked === 'go') {
    await runAndShow(['resume', '--all']);
  }
}

/** Lists what `worktrees clean` would remove and runs it only after a yes. */
async function worktrees(): Promise<void> {
  const res = readCli<WorktreeListResult>(['worktrees']);
  if ('error' in res) {
    await message(t('errorGeneric'), res.error);
    return;
  }
  const removable = res.data.worktrees.filter((w) => w.keepReason === undefined);
  const kept = res.data.worktrees.filter(
    (w) => w.keepReason !== undefined && w.keepReason !== 'missing' && w.keepReason !== 'agent_running',
  ).length;
  const keptLine = kept > 0 ? ['', t('worktreesKept', { kept })] : [];
  if (removable.length === 0) {
    await message(t('worktreesNone'), ...keptLine);
    return;
  }
  const confirmed = await choose(
    [
      t('worktreesTitle'),
      ...removable.map((w) => printable(`  ${w.name} · ${w.branch ?? '-'} · ${w.path}`)),
      ...keptLine,
      '',
      t('worktreesConfirm'),
    ],
    [
      { id: 'no', label: t('stopNo') },
      { id: 'yes', label: t('worktreesGo') },
    ],
  );
  if (confirmed === 'yes') {
    // Exactly the confirmed list: a worktree that became removable while the dialog was open stays.
    await runAndShow(worktreeCleanArgs(removable));
  }
}

async function review(agents: readonly AgentListItem[]): Promise<void> {
  const withTree = agents.filter((a) => a.worktreePath !== null);
  if (withTree.length === 0) {
    await message(t('reviewNone'));
    return;
  }
  const id = await choose([t('reviewTitle')], [...agentItems(withTree), backItem()]);
  const agent = withTree.find((a) => a.id === id);
  if (agent !== undefined) {
    // The CLI shows the numbered diff and asks file:line, text and a final yes/no itself.
    await runAndShow(['review', agent.name, '--interactive']);
  }
}

async function stop(agents: readonly AgentListItem[]): Promise<void> {
  const all = agents.length > 1 ? [{ id: 'all', label: t('stopAll') }] : [];
  const id = await choose([t('stopTitle')], [...agentItems(agents), ...all, backItem()]);
  const agent = agents.find((a) => a.id === id);
  if (agent === undefined && id !== 'all') {
    return;
  }
  const confirmed = await choose(
    [agent === undefined ? t('stopConfirmAll') : t('stopConfirm', { name: agent.name })],
    [
      { id: 'no', label: t('stopNo') },
      { id: 'yes', label: t('stopYes') },
    ],
  );
  if (confirmed === 'yes') {
    await runAndShow(['stop', agent === undefined ? '--all' : agent.name]);
  }
}

function panelIsUp(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port, path: '/health', timeout: 700 }, (res) => {
      let body = '';
      res.on('data', (chunk: Buffer) => {
        body += chunk.toString('utf8');
      });
      res.on('end', () => resolve(body.includes('"checks"') && body.includes('"db"')));
    });
    req.on('timeout', () => req.destroy());
    req.on('error', () => resolve(false));
  });
}

const panelPidFile = (): string => path.join(resolveOrknexHome(), 'run', 'menu-ui.pid');

/** The panel this menu started, if that process is still it (a recycled pid is never signalled). */
function ownPanelPid(): number | null {
  try {
    const pid = Number(fs.readFileSync(panelPidFile(), 'utf8').trim());
    if (!Number.isInteger(pid) || pid <= 1) {
      return null;
    }
    const command = execFileSync('ps', ['-o', 'command=', '-p', String(pid)], { encoding: 'utf8' });
    return command.includes(`${cliPath} ui --no-open`) ? pid : null;
  } catch {
    return null;
  }
}

/** Access URL (with the per-start token) of the panel this menu process started; the server keeps no other copy. */
let panelAccessUrl: string | null = null;

/** Starts a detached panel and reads its access URL from the first stdout line; null when it never came up. */
async function startPanel(port: number): Promise<boolean> {
  // Every start has a new token; a URL left from an earlier panel of this menu would open a 401 page.
  panelAccessUrl = null;
  // Detached, so it neither blocks the menu nor dies with it. stdout is a pipe only to learn the token URL.
  const child = spawn(process.execPath, [cliPath, 'ui', '--no-open', '--port', String(port)], {
    detached: true,
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  let out = '';
  child.stdout.on('data', (chunk: Buffer) => {
    if (panelAccessUrl === null) {
      out += chunk.toString('utf8');
      const m = /(http:\/\/127\.0\.0\.1:\d+\/\?k=[0-9a-f]{64})/.exec(out);
      if (m?.[1] !== undefined) {
        panelAccessUrl = m[1];
      }
    }
  });
  child.unref();
  let up = false;
  for (let i = 0; i < 30 && !(up && panelAccessUrl !== null) && child.exitCode === null; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 200));
    up = await panelIsUp(port);
  }
  if (!(up && panelAccessUrl !== null)) {
    child.kill();
    return false;
  }
  child.stdout.destroy();
  fs.mkdirSync(path.dirname(panelPidFile()), { recursive: true, mode: 0o700 });
  fs.writeFileSync(panelPidFile(), `${child.pid}\n`, { mode: 0o600 });
  return true;
}

/** Where an already running panel lives and how to close it, without ever signalling it from here. */
function elsewhereText(port: number): string {
  const pid = findPanelListenerPid(port);
  const how = pid === null ? t('panelStopCtrlC') : t('panelStopKill', { pid: String(pid) });
  return t('panelElsewhere', { url: `http://127.0.0.1:${port}`, how });
}

async function panel(): Promise<void> {
  if (!hasConfig()) {
    await message(t('panelNeedsSetup'));
    return;
  }
  const port = panelPort();
  const url = `http://127.0.0.1:${port}`;
  clear();
  if (await panelIsUp(port)) {
    if (panelAccessUrl === null) {
      // A running panel's token is unknown here (memory-only by design): restart our own, never someone else's.
      const old = ownPanelPid();
      if (old === null) {
        await message(elsewhereText(port));
        return;
      }
      try {
        process.kill(old, 'SIGTERM');
      } catch {
        // Exited by itself.
      }
      fs.rmSync(panelPidFile(), { force: true });
      for (let i = 0; i < 25 && (await panelIsUp(port)); i += 1) {
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
    }
  }
  if (!(await panelIsUp(port))) {
    if (!(await startPanel(port))) {
      await message(t('panelFailed', { port: String(port) }));
      return;
    }
  }
  if (panelAccessUrl !== null) {
    openUrlInBrowser(panelAccessUrl);
  }
  const pid = ownPanelPid();
  const lines = [
    t('panelOpened', { url }),
    '',
    ...(pid === null ? [elsewhereText(port)] : [t('panelStarted'), t('panelHowStop')]),
  ];
  const picked = await choose(lines, [backItem(), ...(pid === null ? [] : [{ id: 'close', label: t('panelClose') }])]);
  if (picked === 'close' && pid !== null) {
    try {
      process.kill(pid, 'SIGTERM');
    } catch {
      // Already gone while this screen was open: closed is what was asked for.
    }
    fs.rmSync(panelPidFile(), { force: true });
    panelAccessUrl = null;
    await message(t('panelClosed'));
  }
}

async function pickLanguage(preselect: MenuLanguage, firstRun = false): Promise<MenuLanguage | null> {
  const lines = ['Dil seçin / Choose your language'];
  if (firstRun) lines.unshift('Sadece orkestrasyon. / Just orchestration.', '');
  return choose<MenuLanguage>(
    lines,
    [
      { id: 'tr', label: 'Türkçe' },
      { id: 'en', label: 'English' },
    ],
    { preselect, hint: firstRun ? 'hintLangFirst' : 'hintLang' },
  );
}

/** Without a config yet (nothing ever started) the choice is kept for this run and saved later. */
function saveLanguage(): void {
  if (hasConfig() && loadConfig().language !== lang) {
    setLanguage(resolveOrknexHome(), lang);
  }
}

async function more(agents: readonly AgentListItem[]): Promise<void> {
  for (;;) {
    const picked = await choose(
      t('moreTitle').split('\n'),
      [
        { id: 'roles', label: t('menuRoles') },
        { id: 'tasks', label: t('menuTasks') },
        { id: 'notes', label: t('menuNotes') },
        ...(agents.length > 0 ? [{ id: 'review', label: t('menuReview') }] : []),
        backItem(),
      ],
    );
    if (picked === 'roles') {
      await roles();
    } else if (picked === 'tasks') {
      await tasks(agents);
    } else if (picked === 'notes') {
      await notes();
    } else if (picked === 'review') {
      await review(agents);
    } else {
      return;
    }
  }
}

async function settings(): Promise<void> {
  let preselect = 'root';
  for (;;) {
    if (!hasConfig()) {
      const picked = await choose(
        [t('settingsTitle').split('\n')[0] ?? '', '', t('settingsNeedsSetup')],
        [{ id: 'language', label: t('settingsLanguage') }, backItem()],
      );
      if (picked !== 'language') {
        return;
      }
      lang = (await pickLanguage(lang)) ?? lang;
      continue;
    }
    const config = loadConfig();
    const modes = config.permissions.claudeMode ?? DEFAULT_CLAUDE_MODE;
    const telegram = config.notifications.telegram?.enabled === true;
    const keepDays = config.retention?.days ?? null;
    const mode = (m: 'manual' | 'auto'): string => t(m === 'auto' ? 'modeAuto' : 'modeAsk');
    const picked: string | null = await choose(
      t('settingsTitle').split('\n'),
      [
        { id: 'root', label: t('settingsRoot', { value: mode(modes.root) }) },
        { id: 'child', label: t('settingsChild', { value: mode(modes.child) }) },
        { id: 'telegram', label: t('settingsTelegram', { value: t(telegram ? 'on' : 'off') }) },
        {
          id: 'retention',
          label: t('settingsRetention', {
            value: keepDays === null ? t('retentionForever') : t('retentionDaysValue', { days: String(keepDays) }),
          }),
        },
        { id: 'language', label: t('settingsLanguage') },
        backItem(),
      ],
      { preselect },
    );
    if (picked === null || picked === 'back') {
      return;
    }
    preselect = picked;
    if (picked === 'root' || picked === 'child') {
      const current = modes[picked];
      const value = await choose(
        [t('modeTitle'), t('modeNote')],
        [{ id: 'sor', label: t('modeChooseAsk') }, { id: 'otomatik', label: t('modeChooseAuto') }, backItem()],
        { preselect: current === 'auto' ? 'otomatik' : 'sor' },
      );
      if (value === 'sor' || value === 'otomatik') {
        await runAndShow(['mode', picked === 'root' ? 'ana' : 'yardimci', value]);
      }
    } else if (picked === 'telegram') {
      const value = await choose(
        [
          t('telegramTitle'),
          '',
          t('telegramIntro'),
          '',
          t('telegramStep1'),
          t('telegramStep2'),
          t('telegramStep3'),
          t('telegramStep4'),
          '',
          t('telegramWhen'),
        ],
        [
          { id: 'setup', label: t('telegramSetup') },
          ...(telegram
            ? [
                { id: 'test', label: t('telegramTest') },
                { id: 'off', label: t('telegramOff') },
              ]
            : []),
          backItem(),
        ],
      );
      if (value === 'off') {
        // Turning it off deletes the saved token, so ask first (the default answer is "no").
        const sure = await choose(
          [t('telegramOffConfirm')],
          [
            { id: 'no', label: t('stopNo') },
            { id: 'yes', label: t('telegramOffYes') },
          ],
        );
        if (sure === 'yes') {
          await runAndShow(['telegram', 'off']);
        }
      } else if (value !== null && value !== 'back') {
        await runAndShow(['telegram', value]);
      }
    } else if (picked === 'retention') {
      const value = await choose(
        [t('retentionTitle'), '', ...t('retentionNote').split('\n')],
        [
          { id: 'hep', label: t('retentionChooseForever') },
          // A value set with `ork retention <days>` stays visible and selectable.
          ...[...new Set([...RETENTION_CHOICES, ...(keepDays === null ? [] : [keepDays])])]
            .sort((a, b) => a - b)
            .map((days) => ({ id: String(days), label: t('retentionChooseDays', { days: String(days) }) })),
          backItem(),
        ],
        { preselect: keepDays === null ? 'hep' : String(keepDays) },
      );
      if (value !== null && value !== 'back') {
        await runAndShow(['retention', value]);
      }
    } else if (picked === 'language') {
      lang = (await pickLanguage(lang)) ?? lang;
      saveLanguage();
    }
  }
}

async function help(): Promise<void> {
  // The command list is long, so it gets its own screen instead of scrolling the short help away.
  const picked = await choose(
    [t('helpTitle'), '', ...t('helpBody').split('\n')],
    [backItem(), { id: 'commands', label: t('helpCommands') }],
  );
  if (picked === 'commands') {
    await runAndShow(['--help']);
  }
}

async function mainLoop(): Promise<void> {
  const saved = hasConfig() ? loadConfig().language : undefined;
  if (saved === undefined) {
    lang = detectLanguage(process.env);
    const picked = await pickLanguage(lang, true);
    if (picked === null) {
      return;
    }
    lang = picked;
  } else {
    lang = saved;
  }

  for (;;) {
    saveLanguage();
    const overview = loadOverview();
    const items = mainItems(overview, lang);
    const lines = [
      headerLine(overview, lang),
      ...(isExecutable('tmux') ? [] : [tmuxMissingMessage(lang)]),
      ...(overview.error ? [`${t('errorGeneric')} ${overview.error}`] : []),
    ];
    const picked = await choose(lines, items, { hint: 'hintMain' });
    switch (picked) {
      case null:
      case 'quit':
        return;
      case 'new':
        await newAgent(overview.agents);
        break;
      case 'more':
        await more(overview.agents);
        break;
      case 'usage':
        if (hasConfig()) {
          await runAndShow(['usage']);
        } else {
          await message(t('usageNeedsSetup'));
        }
        break;
      case 'connect':
        await connect(overview.agents);
        break;
      case 'approvals':
        await approvals(overview.agents);
        break;
      case 'resume':
        await resume(overview.resumable, overview.resumableNames ?? '');
        break;
      case 'worktrees':
        await worktrees();
        break;
      case 'panel':
        await panel();
        break;
      case 'stop':
        await stop(overview.agents);
        break;
      case 'settings':
        await settings();
        break;
      case 'help':
        await help();
        break;
    }
  }
}

export async function runMenu(cliEntry: string): Promise<number> {
  cliPath = cliEntry;
  setStderrLogging(false);
  const onSignal = (): void => {
    restoreTerminal();
    process.exit(1);
  };
  process.on('SIGTERM', onSignal);
  process.on('SIGHUP', onSignal);
  process.on('exit', restoreTerminal);
  try {
    await mainLoop();
  } catch (err) {
    if (!(err instanceof Quit)) {
      throw err;
    }
  } finally {
    restoreTerminal();
    process.off('SIGTERM', onSignal);
    process.off('SIGHUP', onSignal);
  }
  say(`\n${t('goodbye')}`);
  return 0;
}
