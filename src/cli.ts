#!/usr/bin/env node
import { assertTmuxVersion, onPath, tmuxMissingMessage, type TmuxHintLang } from './core/tmux-hint.js';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import {
  createContext,
  formatUsageHuman,
  loadUsageRows,
  UsageReader,
  ensureAllowedWorkspaceDir,
  buildIssueMessage,
  fetchGithubIssue,
  parseIssueRef,
  redactSecrets,
  isCommandAvailable,
  stripTerminalControls,
  stripTerminalControlsLine,
  repoUrlOf,
  resolveSafeWorkspaceDir,
  validateBranchName,
  generateRequestId,
  inboxAck,
  inboxRead,
  loadReviewView,
  renderReviewGutter,
  resolveComments,
  searchMessages,
  sendReviewFeedback,
  addTask,
  cancelTask,
  finishTask,
  listTasks,
  type TaskDelivery,
  type TaskItem,
  type TaskStatus,
  initOrknexHome,
  loadCliRule,
  loadConfig,
  liveAgentCliForSession,
  setAgyMcpRegistered,
  setGrokMcpRegistered,
  setClaudeMode,
  setRetentionDays,
  retentionDays,
  pruneExpired,
  maybePruneExpired,
  RETENTION_MIN_DAYS,
  RETENTION_MAX_DAYS,
  resumeAgents,
  listAgentWorktrees,
  cleanAgentWorktrees,
  type WorktreeKeepReason,
  type WorktreeListItem,
  type WorktreeListResult,
  type WorktreeCleanResult,
  countResumableAgents,
  type ResumeAgentsResult,
  DEFAULT_CLAUDE_MODE,
  type ClaudeMode,
  type ClaudeModeConfig,
  setupAgyMcp,
  setupGrokMcp,
  findRole,
  listRoles,
  normalizeRoleName,
  removeRole,
  ROLE_MAX_BYTES,
  roleMessageKey,
  saveRole,
  spawnRoleDelivery,
  type Role,
  listAgents,
  listAuditLogs,
  listPendingApprovals,
  operatorAnswerPrompt,
  markAgentDead,
  openDatabase,
  openUrlInBrowser,
  OrknexError,
  pruneDeadAgents,
  readAgentScreen,
  readAgentScreenReadOnly,
  RealTmuxClient,
  reconcileAndWake,
  addNote,
  listNotes,
  removeNote,
  deriveProjectRoot,
  resolveAgent,
  resolveOrknexHome,
  sendMessage,
  ruleWiresOrknexMcp,
  SUPPORTED_CLIS,
  startAgent,
  startPanelServer,
  stopAgent,
  stopAllAgents,
  pick,
  setStderrLogging,
  setUiLanguage,
  languageFromEnv,
  toErrorResponse,
  writeAuditLog,
  type AgentListItem,
  type AuditLogRow,
  type CallerContext,
  type Envelope,
  type InboxReadResult,
  type DeliveryState,
  annotateInboxDelivery,
  countStuckMessagesByAgent,
  deliveryLabel,
  type ListAgentsResult,
  type MenuLanguage,
  type OrknexContext,
  type OperatorApproveResult,
  type PendingApproval,
  type ReadAgentScreenResult,
  type ReconcileResult,
  type SendMessageResult,
  type StartAgentResult,
  type StopAgentResult,
  type StopAllAgentsResult,
  type SetupGlobalMcpResult,
} from './core/index.js';
import { readEvrenApiKey } from './core/evren.js';
import { findPanelListenerPid } from './core/panel-owner.js';
import { isNoTmuxServerError } from './core/tmux.js';
import { groupByProject, projectLabelOf, projectLabels, projectRootOrCwd } from './core/project.js';
import { panelPort } from './menu-model.js';
import {
  assertTelegramChatId,
  assertTelegramToken,
  disableTelegram,
  enableTelegram,
  flushTelegramOutbox,
  generatePairingCode,
  hasDueNotifications,
  httpsTelegramTransport,
  pairTelegramChat,
  readTelegramCredentials,
  sendTelegramText,
  telegramStatus,
  telegramTestText,
  type TelegramStatus,
} from './core/telegram.js';

const OPERATOR_CALLER: CallerContext = {
  kind: 'operator',
  id: 'operator',
  label: 'operator',
  depth: -1,
};

// Functions, not constants: the language is only known after the config is read.
function dailyHelp(): string {
  return pick(
    `Günlük kullanım:
  ork ui                                  Canlı web paneli
  ork claude orchestrator --model opus    Orkestratör başlat
  ork claude testim --role testci         Hazır rolle ajan başlat (roller: ork roles)
  ork codex w1 --no-attach                Yardımcı ajan başlat (pencereye bağlanmadan)
  ork status                              Kim ne yapıyor
  ork usage                               Hangi ajan ne kadar kullandı
  ork approvals                           Onay bekleyenler ve kodları
  ork approve <isim> --code <kod>         O soruyu onayla
  ork inbox                               Gelen mesajlar
  ork search <kelime>                     Geçmiş mesajlarda ara
  ork review <isim>                       Ajanın değişikliklerine satır satır yorum yaz
  ork stop --all                          Hepsini durdur
  ork resume --all                        Yeniden başlatmadan sonra geri getir
  ork send --to orchestrator --body "…" --idempotency-key gorev-1
                                          (gorev-1 yerine her mesaja benzersiz bir ad ver)
Pencereyi kapatmak ajanı durdurur; açık kalsın istiyorsan Ctrl+b sonra d, ya da --no-attach.
`,
    `Everyday use:
  ork ui                                  Live web panel
  ork claude orchestrator --model opus    Start an orchestrator
  ork claude my-tests --role tester       Start an agent with a role (see: ork roles)
  ork codex w1 --no-attach                Start a helper agent (without connecting to its window)
  ork status                              Who is doing what
  ork usage                               How much each agent has used
  ork approvals                           What is waiting for approval, with codes
  ork approve <name> --code <code>        Approve that question
  ork inbox                               Incoming messages
  ork search <text>                       Search past messages
  ork review <name>                       Write line-by-line comments on an agent's changes
  ork stop --all                          Stop all agents
  ork resume --all                        Bring them back after a restart
  ork send --to orchestrator --body "…" --idempotency-key task-1
                                          (give every message its own name instead of task-1)
Closing the window stops the agent; to keep it running press Ctrl+b then d, or use --no-attach.
`,
  );
}

/** `<command> --help`: only that command's lines of the full help (the full help when the command is unknown). */
export function commandHelpText(command: string, fullHelp: string): string {
  const escaped = command.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const own = new RegExp(`^ {2}(ork )?${escaped}(\\s|$)`);
  const lines = fullHelp.split('\n').filter((line) => own.test(line));
  return lines.length === 0 ? fullHelp : `${lines.join('\n')}\n\n${pick('Tüm komutlar için: ork --help', 'All commands: ork --help')}\n`;
}

function orknexHelp(): string {
  return `Orknex — ${pick('yerel çok ajanlı orkestratör', 'local multi-agent orchestrator')}

${dailyHelp()}
${pick('Tüm komutlar', 'All commands')}:

${pick('Kullanım', 'Usage')}:
  ${pick('orknex <komut> [seçenekler]', 'orknex <command> [options]')}

${pick('Komutlar', 'Commands')}:
  init       [--cwd <dir>] [--json]   ${pick('Orknex klasörünü ve ayarlarını oluştur', 'Create the Orknex home and config')}
  go         [claude|codex|gemini|grok|muse|evren] [name] [--role <role>] [--model <id>] [--cwd <dir>] [--wt|--worktree] [--worktree-branch <branch>] [--no-attach] [--json]   ${pick('Ajan başlat ve pencereye bağlan', 'Start an agent and attach to it')}
  issue      <number|url> [--cli <cli>] [--name <name>] [--role <role>] [--model <id>] [--wt|--worktree] [--cwd <dir>] [--no-attach] [--json]   ${pick('GitHub issue\'sunu okuyup (gh, salt okunur) ajan başlat; issue ilk mesaj olur (sadece operatör)', 'Read a GitHub issue (gh, read-only) and start an agent with it as the first message (operator only)')}
  start      --cwd <dir> [--cli claude|gemini|codex|grok|muse|evren] [--role <role>] [--model <id>] [--name <name>] [--worktree] [--worktree-branch <branch>] [--read-only [--web-domains <a,b>]] [--idempotency-key <key>] [--json]   ${pick('Ajanı bağlanmadan başlat (betikler için)', 'Start an agent without attaching (for scripts)')}
  list       [--include-stopped|--all] [--limit <n>] [--no-reconcile] [--json]   ${pick('Ajanları listele', 'List agents')}
  status     [--watch] [--interval <sec>] [--include-stopped|--all] [--json]   ${pick('Kim ne yapıyor göster', 'Show who is doing what')}
  send       --to <id|name> --body <text> --idempotency-key <key> [--json]   ${pick('Bir ajana mesaj gönder', 'Send a message to an agent')}
  inbox      [--as <id|name>] [--limit <n>] [--json]   ${pick('Gelen mesajları oku (sadece operatör)', 'Read incoming messages (operator only)')}
  search     <text> [--limit <n>] [--json]   ${pick('Metni içeren eski mesajları bul (sadece operatör)', 'Find past messages containing the text (operator only)')}
  review     <id|name> [--comment <path>:<line> "<text>" ... | --interactive] [--json]   ${pick('Ajanın değişikliklerini satır numaralarıyla göster; --comment ile satıra yorum yaz, --interactive ile terminalde tek tek yaz (sadece operatör)', 'Show an agent\'s changes with line numbers; --comment sends line comments to it, --interactive lets you type them one by one (operator only)')}
  ack        --message-id <id> [--as <id|name>] [--json]   ${pick('Mesajı okundu işaretle', 'Mark a message as read')}
  screen     <id|name> [--lines <n>] [--passive] [--json]   ${pick('Ajanın ekranını göster (şifreler gizli)', 'Show an agent\'s current screen (secrets hidden)')}
  approvals  [--json]   ${pick('Onay bekleyen ajanları, soruyu ve kodunu göster', 'Show agents waiting for an approval, the prompt and its code')}
  approve    <id|name> --code <code> [--deny] [--json]   ${pick('O soruyu cevapla (sadece operatör; kod okuduğunla aynı olmalı)', 'Answer that prompt (operator only; the code must match what you read)')}
  stop       <id|name> [--reason <reason>] | --all [--json]   ${pick('Bir ajanı ya da hepsini durdur', 'Stop one agent or all of them')}
  resume     <id|name> | --all [--json]   ${pick('Biten claude/codex/gemini/grok ajanlarını konuşmasıyla geri aç (sadece operatör)', 'Reopen ended claude/codex/gemini/grok agents with their conversation (operator only)')}
  worktrees  [clean [--path <p> ...]] [--json]   ${pick('Ajan kopyalarını (worktree) listele; clean: bitmiş, temiz ve başka dalda olanları sil (sadece operatör; --path ile sadece o yollar)', 'List agent worktrees; clean: remove finished ones that are clean and fully on other branches (operator only; --path limits it to those paths)')}
  mode       [<${pick('ana|yardimci', 'root|child')}> <${pick('sor|otomatik', 'manual|auto')}>] [--json]   ${pick('Claude onay modunu göster ya da değiştir (değiştirmek sadece operatör)', 'Show or set the Claude approval mode (changing it is operator-only)')}
  usage      [--json]   ${pick('Her ajanın bugün ve son 7 günde harcadığı token (Claude, Codex, Grok)', 'Tokens each agent used today and in the last 7 days (Claude, Codex, Grok)')}
  roles      [list | show <role> | add [name] | edit <role> | remove <role>] [--json]   ${pick('Ajan rolleri (ekle/değiştir/sil sadece operatör)', 'Agent roles (add/edit/remove are operator-only)')}
  note       [list | add "<text>" | remove <id>] [--json]   ${pick('Proje notları: bu klasördeki ajanların hepsi okur (ekle/sil sadece operatör)', 'Project notes: every agent of this folder reads them (add/remove are operator-only)')}
  task       [list] [--json]   ${pick('Görevleri, sıralarını ve durumlarını göster', 'Show tasks, their order and state')}
  task       add "<title>" --to <id|name> [--after <taskId>[,<taskId>...]] [--body <text> | --body-file <path>] [--json]   ${pick('Görev ekle; --after ile verilenler bitince ajana gönderilir (sadece operatör)', 'Add a task; sent to the agent once the --after tasks are done (operator only)')}
  task       done <taskId> | cancel <taskId> [--json]   ${pick('Görevi bitti / iptal işaretle; sırası gelenler gönderilir (sadece operatör)', 'Mark a task done / cancelled; the next ones are sent (operator only)')}
  reconcile  [--json]   ${pick('Çökme ya da yeniden başlatma sonrası ajan durumlarını yeniden kontrol et', 'Re-check agent states after a crash or restart')}
  attach     <id|name>   ${pick('Çalışan ajanın penceresine bağlan (sadece operatör)', 'Attach to a running agent\'s window (operator only)')}
  audit      [--limit <n>] [--json]   ${pick('İşlem kaydını göster (kim ne yaptı)', 'Show the action log (who did what)')}
  setup-agy  [--remove] [--json]   ${pick('Tek seferlik: orknex MCP sunucusunu agy\'ye kaydet (ya da kaldır)', 'One-time: register (or remove) the orknex MCP server in agy')}
  setup-grok [--remove] [--json]   ${pick('Tek seferlik: orknex MCP sunucusunu grok\'a kaydet (ya da kaldır)', 'One-time: register (or remove) the orknex MCP server in grok')}
  retention  [<${pick("gün", "days")} 7-3650>|${pick("hep", "forever")}] [--json]   ${pick('Geçmiş kayıtlar ne kadar saklanır (varsayılan: hep; sadece operatör)', 'How long the history is kept (default: forever; operator-only)')}
  telegram   setup [--chat-id <id>] | test | off | status   ${pick('Telefona giden bildirimler (sadece operatör)', 'Outbound phone notifications (operator-only)')}
  ui         [--port <n>] [--no-open]   ${pick('Canlı web panelini aç', 'Open the live web panel')}

  ${pick('(evren-key dahili bir komuttur: Codex, Evren API anahtarını almak için çalıştırır; terminale yazdırmayı reddeder.)', '(evren-key is internal: Codex runs it to fetch the Evren API key; it refuses to print to a terminal.)')}

${pick('Seçenekler', 'Options')}:
  -h, --help ${pick('Bu yardımı göster', 'Show this help message')}
  --json     ${pick('Makine tarafından okunur JSON çıktısı ver', 'Output machine-readable JSON envelope')}
`;
}

function orkHelp(): string {
  return pick(
    `Ork — Tek komutla Orknex ajan başlatıcı

${dailyHelp()}
Tüm komutlar:

Hızlı Başlat:
  ork claude [isim] [--wt]   Claude Code başlat ve ona bağlan (isim ve klasör izni otomatik)
  ork codex  [isim] [--wt]   Codex CLI başlat ve ona bağlan (isim ve klasör izni otomatik)
  ork gemini [isim] [--wt]   Gemini (agy) başlat ve ona bağlan (isim ve klasör izni otomatik)
  ork grok   [isim] [--wt]   Grok Build başlat ve ona bağlan (isim ve klasör izni otomatik)
  ork muse   [isim] [--wt]   Muse Code başlat ve ona bağlan (isim ve klasör izni otomatik)
  ork claude [isim] [--model opus|sonnet|<id>]   Claude Code; orkestratör için --model opus önerilir
  ork gemini [isim] [--model gemini-4-hydrogen-high]   agy; model: agy models listesindeki gemini-* kimliği
  ork evren  [isim] [--model <id>] [--wt]   Codex arayüzü + Evren LLM modeli (varsayılan deepseek-v4.1-flash)
  ork claude [isim] --role testci            Rolle başlat (testci, inceleyici, kodlayici, danisman ya da kendi rolün)
  ork issue 42 [--cli codex] [--wt]   GitHub issue #42 ile ajan başlat (dal: issue-42; GitHub'a yazmaz)

Roller:
  ork roles                  Rolleri listele
  ork roles show <rol>       Rolün ne yaptığını oku
  ork roles add              Yeni rol ekle (adını ve ne yapacağını sorar)
  ork roles edit <rol>       Rolü değiştir
  ork roles remove <rol>     Rolü sil (hazır rolde: ilk haline döndür)

Görevler:
  ork task                   Görevleri ve sıralarını listele
  ork task add "<başlık>" --to <isim> [--after <görev>,<görev>] [--body <metin>]
                             Görev ekle; --after verilenler bitince ajanın gelen kutusuna gider
  ork task done <görev>      Görev bitti; ona bağlı görevler gönderilir
  ork task cancel <görev>    Görevi iptal et (ona bağlı görevler bekler)

Yönetim:
  ork init                   Orknex ayarlarını oluştur (ilk seferde bu klasöre de izin verir)
  ork ui                     Canlı web paneli aç (127.0.0.1:${panelPort()}; ork ui giriş bağlantısını yazar)
  ork status [--watch]       Ajan durumlarını listele / canlı izle
  ork attach <isim>          Çalışan ajana bağlan (çıkmak için: Ctrl+b d)
  ork approvals              Onay bekleyen ajanları, soruyu ve onay kodunu göster
  ork approve <isim> --code <kod> [--deny]   O soruyu onayla / reddet (sadece operatör)
  ork send --to <isim> --body <mesaj> --idempotency-key <anahtar>
  ork stop <isim>            Ajanı durdur
  ork stop --all             Tüm çalışan ajanları durdur
  ork resume <isim>          Kapanan ajanı eski konuşmasıyla geri getir (claude, codex, gemini, grok)
  ork resume --all           Yeniden başlatmada kapananların hepsini geri getir
  ork worktrees              Ajan kopyalarını (worktree) listele
  ork worktrees clean        Bitmiş ajanların temiz kopyalarını sil (işi olanlar kalır)
  ork setup-agy [--remove]   Gemini (agy) için tek seferlik orknex MCP kurulumu
  ork setup-grok [--remove]  Grok için tek seferlik orknex MCP kurulumu
  ork mode                   Claude onay modunu göster
  ork mode <ana|yardimci> <sor|otomatik>   Modu değiştir (ana: senin açtığın, yardimci: ajanın açtığı)
  ork telegram setup|test|off|status   Telefona Telegram bildirimi (sadece giden)
  ork retention              Geçmiş kayıtlar ne kadar saklanıyor (varsayılan: hep)
  ork retention <gün>|hep    Bu kadar günden eskileri sil, ya da hep sakla
`,
    `Ork — start Orknex agents with one command

${dailyHelp()}
All commands:

Quick start:
  ork claude [name] [--wt]   Start Claude Code and connect (name and folder permission are automatic)
  ork codex  [name] [--wt]   Start Codex CLI and connect
  ork gemini [name] [--wt]   Start Gemini (agy) and connect
  ork grok   [name] [--wt]   Start Grok Build and connect
  ork muse   [name] [--wt]   Start Muse Code and connect
  ork claude [name] [--model opus|sonnet|<id>]   Claude Code; --model opus is recommended for the orchestrator
  ork gemini [name] [--model gemini-4-hydrogen-high]   agy; model: a gemini-* id from \`agy models\`
  ork evren  [name] [--model <id>] [--wt]   Codex interface + an Evren LLM model (default deepseek-v4.1-flash)
  ork claude [name] --role tester            Start with a role (tester, reviewer, coder, advisor or your own)
  ork issue 42 [--cli codex] [--wt]   Start an agent on GitHub issue #42 (branch: issue-42; never writes to GitHub)

Roles:
  ork roles                  List roles
  ork roles show <role>      Read what a role does
  ork roles add              Add a role (asks for its name and what it should do)
  ork roles edit <role>      Change a role
  ork roles remove <role>    Delete a role (a ready-made one goes back to its original text)

Tasks:
  ork task                   List tasks and their order
  ork task add "<title>" --to <name> [--after <task>,<task>] [--body <text>]
                             Add a task; it goes to the agent's inbox once the --after tasks are done
  ork task done <task>       The task is done; the tasks after it are sent
  ork task cancel <task>     Cancel a task (the tasks after it keep waiting)

Manage:
  ork init                   Create the Orknex settings (the first time it also allows this folder)
  ork ui                     Open the live web panel (127.0.0.1:${panelPort()}; ork ui prints the sign-in link)
  ork status [--watch]       List agent states / watch live
  ork attach <name>          Connect to a running agent (leave with: Ctrl+b d)
  ork approvals              Show waiting agents, their question and the approval code
  ork approve <name> --code <code> [--deny]   Approve / deny that question (operator only)
  ork send --to <name> --body <message> --idempotency-key <key>
  ork stop <name>            Stop an agent
  ork stop --all             Stop all running agents
  ork resume <name>          Bring a closed agent back with its conversation (claude, codex, gemini, grok)
  ork resume --all           Bring back everything that closed in a restart
  ork worktrees              List agent worktrees
  ork worktrees clean        Remove finished agents' clean worktrees (anything with work stays)
  ork setup-agy [--remove]   One-time orknex MCP setup for Gemini (agy)
  ork setup-grok [--remove]  One-time orknex MCP setup for Grok
  ork mode                   Show the Claude approval mode
  ork mode <root|child> <manual|auto>   Change it (root: started by you, child: started by an agent)
  ork telegram setup|test|off|status   Telegram notifications on your phone (outbound only)
  ork retention              How long the history is kept (default: forever)
  ork retention <days>|forever   Delete what is older than that, or keep everything
`,
  );
}

interface CommandSpec {
  readonly booleanFlags: ReadonlySet<string>;
  readonly valueFlags: ReadonlySet<string>;
  /** Repeatable flags that take two values each (`--comment <ref> <text>`). */
  readonly pairFlags?: ReadonlySet<string>;
  /** Repeatable flags that take one value each (`--path <p> --path <q>`). */
  readonly listFlags?: ReadonlySet<string>;
}

const COMMAND_SPECS: Readonly<Record<string, CommandSpec>> = {
  usage: {
    booleanFlags: new Set(['json', 'help']),
    valueFlags: new Set(),
  },
  roles: {
    booleanFlags: new Set(['json', 'help']),
    valueFlags: new Set(),
  },
  task: {
    booleanFlags: new Set(['json', 'help']),
    valueFlags: new Set(['to', 'after', 'body', 'body-file']),
  },
  // Internal: the short-lived background step that wakes a new agent so it reads its role.
  'role-deliver': {
    booleanFlags: new Set(),
    valueFlags: new Set(),
  },
  resume: {
    booleanFlags: new Set(['json', 'help', 'all']),
    valueFlags: new Set(),
  },
  worktrees: {
    booleanFlags: new Set(['json', 'help']),
    valueFlags: new Set(),
    listFlags: new Set(['path']),
  },
  mode: {
    booleanFlags: new Set(['json', 'help']),
    valueFlags: new Set(),
  },
  telegram: {
    booleanFlags: new Set(['json', 'help']),
    valueFlags: new Set(['chat-id']),
  },
  retention: {
    booleanFlags: new Set(['json', 'help']),
    valueFlags: new Set(),
  },
  init: {
    booleanFlags: new Set(['json', 'help']),
    valueFlags: new Set(['cwd']),
  },
  note: {
    booleanFlags: new Set(['json', 'help']),
    valueFlags: new Set(),
  },
  go: {
    booleanFlags: new Set(['json', 'help', 'worktree', 'wt', 'no-attach']),
    valueFlags: new Set(['cwd', 'worktree-branch', 'model', 'role']),
  },
  issue: {
    booleanFlags: new Set(['json', 'help', 'worktree', 'wt', 'no-attach']),
    valueFlags: new Set(['cwd', 'cli', 'name', 'model', 'role']),
  },
  start: {
    booleanFlags: new Set(['json', 'help', 'worktree', 'read-only']),
    valueFlags: new Set(['cwd', 'cli', 'name', 'idempotency-key', 'worktree-branch', 'model', 'web-domains', 'role']),
  },
  list: {
    booleanFlags: new Set(['json', 'help', 'include-stopped', 'all', 'no-reconcile']),
    valueFlags: new Set(['limit']),
  },
  status: {
    booleanFlags: new Set(['json', 'help', 'watch', 'include-stopped', 'all']),
    valueFlags: new Set(['interval']),
  },
  send: {
    booleanFlags: new Set(['json', 'help']),
    valueFlags: new Set(['to', 'body', 'idempotency-key']),
  },
  inbox: {
    booleanFlags: new Set(['json', 'help']),
    valueFlags: new Set(['as', 'limit']),
  },
  search: {
    booleanFlags: new Set(['json', 'help']),
    valueFlags: new Set(['limit']),
  },
  review: {
    booleanFlags: new Set(['json', 'help', 'interactive']),
    valueFlags: new Set([]),
    pairFlags: new Set(['comment']),
  },
  ack: {
    booleanFlags: new Set(['json', 'help']),
    valueFlags: new Set(['message-id', 'as']),
  },
  screen: {
    booleanFlags: new Set(['json', 'help', 'passive']),
    valueFlags: new Set(['lines']),
  },
  approvals: {
    booleanFlags: new Set(['json', 'help']),
    valueFlags: new Set([]),
  },
  approve: {
    booleanFlags: new Set(['json', 'help', 'deny']),
    valueFlags: new Set(['code']),
  },
  stop: {
    booleanFlags: new Set(['json', 'help', 'all']),
    valueFlags: new Set(['reason']),
  },
  reconcile: {
    booleanFlags: new Set(['json', 'help']),
    valueFlags: new Set([]),
  },
  attach: {
    booleanFlags: new Set(['help']),
    valueFlags: new Set([]),
  },
  audit: {
    booleanFlags: new Set(['json', 'help']),
    valueFlags: new Set(['limit']),
  },
  'setup-agy': {
    booleanFlags: new Set(['json', 'help', 'remove']),
    valueFlags: new Set([]),
  },
  'setup-grok': {
    booleanFlags: new Set(['json', 'help', 'remove']),
    valueFlags: new Set([]),
  },
  ui: {
    booleanFlags: new Set(['help', 'no-open']),
    valueFlags: new Set(['port']),
  },
};

interface ParsedArgs {
  flags: Map<string, string | boolean>;
  positionals: string[];
  pairs: Map<string, Array<[string, string]>>;
  lists: Map<string, string[]>;
}

function parseCommandArgs(command: string, args: readonly string[]): ParsedArgs {
  const spec = COMMAND_SPECS[command];
  if (!spec) {
    throw new OrknexError('VALIDATION_ERROR', `Unknown command: ${command}`);
  }

  const flags = new Map<string, string | boolean>();
  const positionals: string[] = [];
  const pairs = new Map<string, Array<[string, string]>>();
  const lists = new Map<string, string[]>();

  for (let i = 0; i < args.length; i += 1) {
    const token = args[i];
    if (token === undefined) {
      continue;
    }

    if (token === '--') {
      for (let j = i + 1; j < args.length; j += 1) {
        const rest = args[j];
        if (rest !== undefined) {
          positionals.push(rest);
        }
      }
      break;
    }

    if (token === '-h') {
      flags.set('help', true);
      continue;
    }

    if (token.startsWith('--')) {
      const eqIndex = token.indexOf('=');
      const flagName = eqIndex >= 0 ? token.slice(2, eqIndex) : token.slice(2);
      const inlineValue = eqIndex >= 0 ? token.slice(eqIndex + 1) : undefined;

      if (spec.booleanFlags.has(flagName)) {
        if (inlineValue !== undefined) {
          throw new OrknexError('VALIDATION_ERROR', `Flag --${flagName} does not take a value`);
        }
        flags.set(flagName, true);
        continue;
      }

      if (spec.pairFlags?.has(flagName)) {
        const first = args[i + 1];
        const second = args[i + 2];
        if (inlineValue !== undefined || first === undefined || second === undefined) {
          throw new OrknexError('VALIDATION_ERROR', `--${flagName} needs two values: --${flagName} <path>:<line> "<text>"`);
        }
        pairs.set(flagName, [...(pairs.get(flagName) ?? []), [first, second]]);
        i += 2;
        continue;
      }

      if (spec.listFlags?.has(flagName)) {
        const value = inlineValue ?? args[i + 1];
        if (value === undefined) {
          throw new OrknexError('VALIDATION_ERROR', `Missing value for --${flagName}`);
        }
        lists.set(flagName, [...(lists.get(flagName) ?? []), value]);
        if (inlineValue === undefined) {
          i += 1;
        }
        continue;
      }

      if (spec.valueFlags.has(flagName)) {
        if (inlineValue !== undefined) {
          flags.set(flagName, inlineValue);
          continue;
        }
        const nextToken = args[i + 1];
        if (nextToken === undefined) {
          throw new OrknexError('VALIDATION_ERROR', `Missing value for --${flagName}`);
        }
        flags.set(flagName, nextToken);
        i += 1;
        continue;
      }

      throw new OrknexError('VALIDATION_ERROR', `Unknown option --${flagName} for command ${command}`);
    }

    if (token.startsWith('-') && token.length > 1) {
      throw new OrknexError('VALIDATION_ERROR', `Unknown option ${token} for command ${command}`);
    }

    positionals.push(token);
  }

  return { flags, positionals, pairs, lists };
}

function getStringFlag(flags: Map<string, string | boolean>, name: string): string | undefined {
  const val = flags.get(name);
  return typeof val === 'string' ? val : undefined;
}

function getBooleanFlag(flags: Map<string, string | boolean>, name: string): boolean {
  return flags.get(name) === true;
}

function requireStringFlag(flags: Map<string, string | boolean>, name: string): string {
  const val = getStringFlag(flags, name);
  if (val === undefined || val.length === 0) {
    throw new OrknexError('VALIDATION_ERROR', `Missing required flag --${name}`);
  }
  return val;
}

function parseOptionalIntFlag(
  flags: Map<string, string | boolean>,
  name: string,
): number | undefined {
  const raw = getStringFlag(flags, name);
  if (raw === undefined) {
    return undefined;
  }
  if (!/^-?\d+$/.test(raw.trim())) {
    throw new OrknexError('VALIDATION_ERROR', `Invalid integer for --${name}: ${raw}`);
  }
  const parsed = Number.parseInt(raw.trim(), 10);
  if (!Number.isSafeInteger(parsed)) {
    throw new OrknexError('VALIDATION_ERROR', `Out-of-range integer for --${name}: ${raw}`);
  }
  return parsed;
}

function requirePositional(positionals: readonly string[], index: number, label: string): string {
  const val = positionals[index];
  if (val === undefined || val.trim().length === 0) {
    throw new OrknexError('VALIDATION_ERROR', `Missing required argument <${label}>`);
  }
  return val;
}

function rejectExtraPositionals(positionals: readonly string[], maxAllowed: number): void {
  if (positionals.length > maxAllowed) {
    throw new OrknexError(
      'VALIDATION_ERROR',
      `Unexpected positional argument: ${positionals[maxAllowed]}`,
    );
  }
}

function writeSuccess<T>(jsonMode: boolean, requestId: string, data: T, humanText: string): void {
  if (jsonMode) {
    const envelope: Envelope<T> = { ok: true, requestId, data };
    process.stdout.write(`${JSON.stringify(envelope)}\n`);
    return;
  }
  if (humanText.length > 0) {
    process.stdout.write(humanText.endsWith('\n') ? humanText : `${humanText}\n`);
  }
}

function writeError(jsonMode: boolean, requestId: string, err: unknown): void {
  const envelope = toErrorResponse(err, requestId);
  if (jsonMode) {
    process.stdout.write(`${JSON.stringify(envelope)}\n`);
    return;
  }
  if (!envelope.ok) {
    // Remote/agent text can reach an error message: no terminal control bytes on the operator's screen.
    process.stderr.write(`${stripTerminalControls(humanErrorText(envelope.error.code, envelope.error.message))}\n`);
  }
}

/** Edit distance (Levenshtein) between two short strings. */
export function editDistance(a: string, b: string): number {
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  let before: number[] = [];
  for (let i = 1; i <= a.length; i += 1) {
    const row = [i];
    for (let j = 1; j <= b.length; j += 1) {
      // Two swapped neighbours ("stauts") count as one slip, not two.
      const swapped = i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1];
      row[j] = Math.min(
        swapped ? (before[j - 2] ?? 0) + 1 : Number.MAX_SAFE_INTEGER,
        (prev[j] ?? 0) + 1,
        (row[j - 1] ?? 0) + 1,
        (prev[j - 1] ?? 0) + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
    before = prev;
    prev = row;
  }
  return prev[b.length] ?? 0;
}

/** The known command nearest to `name` within edit distance 2, or null. */
export function closestCommand(name: string, known: readonly string[]): string | null {
  let best: string | null = null;
  let bestDistance = 3;
  for (const candidate of known) {
    const d = editDistance(name.toLowerCase(), candidate);
    if (d < bestDistance) {
      best = candidate;
      bestDistance = d;
    }
  }
  return best;
}

/** Turkish, actionable first line; the code goes last. Unknown cases keep the original message. */
function humanErrorText(code: string, message: string): string {
  const text = humanErrorTextWithCode(code, message);
  // A validation error is the operator's typo, not a failure worth a code; JSON envelopes keep it.
  return code === 'VALIDATION_ERROR' && text.endsWith(` [${code}]`) ? text.slice(0, -` [${code}]`.length) : text;
}

function humanErrorTextWithCode(code: string, message: string): string {
  const unknown = /^Unknown command: (.*)$/.exec(message);
  if (unknown !== null) {
    const name = unknown[1] ?? '';
    const near = closestCommand(name, Object.keys(COMMAND_SPECS));
    const hint = near === null ? '' : ` ${pick(`Bunu mu demek istedin: ${near}?`, `Did you mean: ${near}?`)}`;
    return `${pick(`Bu komutu tanımıyorum: ${name}.`, `Unknown command: ${name}.`)}${hint} ${pick('Komutlar için', 'See')}: ork --help [${code}]`;
  }
  if (/^Expected a command before option/.test(message)) {
    return `${pick('Önce bir komut yaz.', 'Give a command first.')} ${pick('Komutlar için', 'See')}: ork --help [${code}]`;
  }
  const missing = /^Missing required flag --(.+)$/.exec(message);
  if (missing?.[1] === 'idempotency-key') {
    return `${pick('Her mesaja benzersiz bir ad ver: --idempotency-key gorev-1', 'Give every message a unique name: --idempotency-key task-1')} [${code}]`;
  }
  if (missing?.[1] !== undefined) {
    return `${pick(`Eksik seçenek: --${missing[1]} gerekli. Yardım için`, `Missing option: --${missing[1]} is required. For help`)}: ork --help [${code}]`;
  }
  const missingArg = /^Missing required argument <(.+)>$/.exec(message);
  if (missingArg?.[1] !== undefined) {
    return `${pick(`Eksik bilgi: ${missingArg[1]} gerekli. Yardım için`, `Missing argument: ${missingArg[1]} is required. For help`)}: ork --help [${code}]`;
  }
  const unknownOption = /^Unknown option (.+) for command (.+)$/.exec(message);
  if (unknownOption !== null) {
    return pick(
      `Bu seçeneği tanımıyorum: ${unknownOption[1]} (${unknownOption[2]} komutunda). Yardım için: ork --help`,
      `Unknown option: ${unknownOption[1]} (for ${unknownOption[2]}). For help: ork --help`,
    ) + ` [${code}]`;
  }
  const noValue = /^Flag --(.+) does not take a value$/.exec(message);
  if (noValue !== null) {
    return pick(`--${noValue[1]} bir değer almaz.`, `--${noValue[1]} does not take a value.`) + ` [${code}]`;
  }
  const missingValue = /^Missing value for --(.+)$/.exec(message);
  if (missingValue !== null) {
    return pick(`--${missingValue[1]} için bir değer gerekli.`, `A value is required for --${missingValue[1]}.`) + ` [${code}]`;
  }
  const badInt = /^Invalid integer for --(.+): (.*)$/.exec(message);
  if (badInt !== null) {
    return pick(`--${badInt[1]} bir sayı olmalı: ${badInt[2]}`, `--${badInt[1]} must be a whole number: ${badInt[2]}`) + ` [${code}]`;
  }
  const badRange = /^Out-of-range integer for --(.+): (.*)$/.exec(message);
  if (badRange !== null) {
    return pick(`--${badRange[1]} izin verilen aralığın dışında: ${badRange[2]}`, `--${badRange[1]} is outside the allowed range: ${badRange[2]}`) + ` [${code}]`;
  }
  switch (code) {
    case 'AGENT_NOT_FOUND':
    case 'NOT_FOUND':
      return `${pick('Böyle bir ajan yok. Listeyi görmek için', 'There is no such agent. To see the list')}: ork status [${code}]`;
    case 'AGENT_LIMIT_REACHED':
      return `${pick('Bu ajanın kotası dolu; kota açılana kadar ona mesaj gönderilmez. Başka bir ajana ver', 'This agent is at its usage limit; messages cannot be sent until it clears. Give it to another agent')} [${code}]`;
    case 'AGENT_NOT_ACTIVE':
      return `${pick('Bu ajan kapalı. Geri getirmek için: ork resume <isim> (ya da menüden "Kapanan ajanları geri getir")', 'This agent is closed. Bring it back with: ork resume <name>')} [${code}]`;
    case 'TMUX_ERROR':
      return /ENOENT/.test(message)
        ? tmuxMissingMessage(pick('tr', 'en') as TmuxHintLang)
        : `${message} [${code}]`;
    case 'POLICY_DENIED':
      return /[ğüşıöçĞÜŞİÖÇ]/.test(message) || /is operator-only/.test(message)
        ? `${message} [${code}]`
        : `${pick('Bu işleme izin yok', 'Not allowed')}: ${message} [${code}]`;
    default:
      return `${message} [${code}]`;
  }
}

const STATUS_TR: Readonly<Record<string, string>> = {
  idle: 'boşta',
  busy: 'çalışıyor',
  waiting_approval: 'onay bekliyor',
  starting: 'başlıyor',
  stopped: 'durdu',
  dead: 'koptu',
};

const STATUS_EN: Readonly<Record<string, string>> = {
  idle: 'idle',
  busy: 'working',
  waiting_approval: 'waiting for approval',
  starting: 'starting',
  stopped: 'stopped',
  dead: 'disconnected',
};

function limitNoticeOf(agent: AgentListItem): string | undefined {
  return agent.limitNotice ?? undefined;
}

/** One human row shape for status and list: name, cli, state, unread, parent. Ids/depth stay in --json. */
export function formatAgentRow(agent: AgentListItem, all: readonly AgentListItem[] = []): string {
  const parent = agent.parentId === null ? undefined : all.find((a) => a.id === agent.parentId);
  const status = pick(STATUS_TR[agent.status] ?? agent.status, STATUS_EN[agent.status] ?? agent.status);
  let row = `${agent.name} · ${agent.cli} · ${status} · ${pick('okunmamış', 'unread')} ${agent.unreadCount}`;
  if (agent.role) {
    row += ` · ${pick('rol', 'role')}: ${agent.role}`;
  }
  if (parent !== undefined) {
    row += ` · ${pick(`yardımcısı: ${parent.name}`, `helper of ${parent.name}`)}`;
  }
  const notice = limitNoticeOf(agent);
  if (notice !== undefined) {
    row += ` · ${pick('KOTA DOLDU', 'USAGE LIMIT REACHED')}: ${notice}`;
  }
  if (agent.runtimeExceeded) {
    row += ` · ${pick('süre doldu', 'time is up')}`;
  }
  if (agent.status === 'waiting_approval' && notice === undefined) {
    row += ` · ${pick('Sonraki', 'Next')}: ork approvals`;
  }
  // Names, roles and notices can come from a pane: printed without control bytes.
  return stripTerminalControlsLine(row);
}

export function formatStartHuman(res: StartAgentResult): string {
  const dedup = res.deduplicated
    ? pick(' (aynı istek, yeni ajan açılmadı)', ' (same request, no new agent was started)')
    : '';
  const status = pick(STATUS_TR[res.status] ?? res.status, STATUS_EN[res.status] ?? res.status);
  const lines = [
    `${pick('Ajan başladı', 'Agent started')}: ${res.name} (${res.agentId})${dedup}`,
    `  ${pick('durum', 'state')}: ${status}`,
    `  ${pick('klasör', 'folder')}: ${stripTerminalControlsLine(res.cwd)}`,
  ];
  if (res.worktreeBranch) {
    lines.push(`  ${pick('dal', 'branch')}: ${res.worktreeBranch}`);
  }
  if (res.outDir) {
    lines.push(`  ${pick(`salt okunur; rapor klasörü: ${res.outDir}`, `read-only; report folder: ${res.outDir}`)}`);
  }
  if (res.role) {
    lines.push(`  ${pick('rol', 'role')}: ${res.role}`);
  }
  if (res.notice) {
    lines.push(`  ${pick('not', 'note')}: ${res.notice}`);
  }
  lines.push(`  ${pick('bağlan', 'attach')}: orknex attach ${res.name}`);
  return lines.join('\n');
}

const MODE_ROLES = new Map<string, keyof ClaudeModeConfig>([
  ['ana', 'root'],
  ['root', 'root'],
  ['yardimci', 'child'],
  ['yardımcı', 'child'],
  ['child', 'child'],
]);
const MODE_VALUES = new Map<string, ClaudeMode>([
  ['sor', 'manual'],
  ['manual', 'manual'],
  ['otomatik', 'auto'],
  ['auto', 'auto'],
]);

function formatModeHuman(modes: ClaudeModeConfig): string {
  const label = (m: ClaudeMode): string =>
    m === 'auto' ? pick('otomatik', 'works without asking') : pick('her şeyi sorar', 'asks about everything');
  return [
    `${pick('Ana ajan (senin açtığın)', 'Main agent (started by you)')}: ${label(modes.root)}`,
    `${pick('Yardımcı ajan (ajanın açtığı)', 'Helper agent (started by an agent)')}: ${label(modes.child)}`,
  ].join('\n');
}

/**
 * Agents under a heading per project. No git here: the
 * project comes from the stored key, or from the cwd for a row that predates it.
 */
function groupedAgentLines(
  agents: readonly AgentListItem[],
  render: (a: AgentListItem) => string,
): string[] {
  // Grouped by the project ROOT (two repos named alike stay apart); the heading is its label.
  const rootOf = (a: AgentListItem): string => projectRootOrCwd({ project_root: a.projectRoot, cwd: a.cwd });
  const labels = projectLabels(agents.map(rootOf));
  const lines: string[] = [];
  for (const group of groupByProject(agents, rootOf)) {
    lines.push(stripTerminalControlsLine(`▸ ${labels.get(group.project) ?? projectLabelOf(group.project)} (${group.items.length})`));
    for (const a of group.items) {
      lines.push(`  ${render(a)}`);
    }
  }
  return lines;
}

export function formatListHuman(res: ListAgentsResult): string {
  if (res.agents.length === 0) {
    return pick('Ajan yok.', 'No agents.');
  }
  return groupedAgentLines(res.agents, (a) => formatAgentRow(a, res.agents)).join('\n');
}

function worktreeKeepText(reason: WorktreeKeepReason): string {
  switch (reason) {
    case 'missing':
      return pick('klasör yok', 'folder is gone');
    case 'agent_running':
      return pick('ajan hâlâ çalışıyor', 'agent is still running');
    case 'outside_allowed_dirs':
      return pick('izin verilen klasörlerin dışında', 'outside the allowed folders');
    case 'not_agent_worktree':
      return pick('orknex ajan kopyası değil', 'not an orknex agent worktree');
    case 'dirty':
      return pick('kaydedilmemiş değişiklik var', 'has uncommitted changes');
    case 'ignored_files':
      return pick('git\'in yok saydığı dosyalarda iş var', 'has work in git-ignored files');
    case 'unique_commits':
      return pick('başka dalda olmayan commit var', 'has commits on no other branch');
    case 'git_error':
      return pick('git kontrol edemedi', 'git could not check it');
  }
}

function worktreeLine(w: WorktreeListItem): string {
  const state =
    w.clean === null ? '-' : w.clean ? pick('temiz', 'clean') : pick('değişiklik var', 'dirty');
  const unique = w.uniqueCommits === null ? '-' : String(w.uniqueCommits);
  return `  ${w.name} · ${w.status} · ${w.branch ?? '-'} · ${state} · ${pick('özgün commit', 'unique commits')}: ${unique}\n    ${w.path}`;
}

export function formatWorktreesHuman(res: WorktreeListResult): string {
  if (res.worktrees.length === 0) {
    return pick('Ajan kopyası (worktree) yok.', 'There are no agent worktrees.');
  }
  const lines = res.worktrees.map(
    (w) => `${worktreeLine(w)}\n    ${w.keepReason === undefined ? pick('silinebilir', 'can be removed') : `${pick('kalır', 'stays')}: ${worktreeKeepText(w.keepReason)}`}`,
  );
  lines.push(
    res.removable > 0
      ? pick(`Silinebilecek: ${res.removable}. Silmek için: ork worktrees clean`, `Removable: ${res.removable}. To remove them: ork worktrees clean`)
      : pick('Silinebilecek kopya yok.', 'Nothing to remove.'),
  );
  return lines.join('\n');
}

export function formatWorktreeCleanHuman(res: WorktreeCleanResult): string {
  const lines: string[] = [];
  for (const w of res.removed) {
    const branch = w.branch === null
      ? ''
      : w.branchDeleted
        ? ` · ${pick('dal silindi', 'branch deleted')}: ${w.branch}`
        : ` · ${pick('dal kaldı', 'branch kept')}: ${w.branch} (${w.branchKept === 'not_merged' ? pick('birleştirilmemiş', 'not merged') : w.branchKept === 'missing' ? pick('dal yok', 'no branch') : pick('git hatası', 'git error')})`;
    lines.push(`${pick('Silindi', 'Removed')}: ${w.name} · ${w.path}${branch}`);
  }
  for (const w of res.kept) {
    lines.push(`${pick('Kaldı', 'Kept')}: ${w.name} · ${w.path} · ${w.keepReason === undefined ? '-' : worktreeKeepText(w.keepReason)}`);
  }
  return lines.length > 0 ? lines.join('\n') : pick('Ajan kopyası (worktree) yok.', 'There are no agent worktrees.');
}

export function formatResumeHuman(res: ResumeAgentsResult): string {
  const lines: string[] = [];
  for (const a of res.resumed) {
    const tasks =
      a.unfinishedTasks > 0 ? ` · ${pick('yarım kalan görev', 'unfinished tasks')}: ${a.unfinishedTasks}` : '';
    lines.push(`${pick('Geri geldi', 'Back')}: ${a.name} (${a.cli})${tasks} · ${pick('bağlan', 'connect')}: ork attach ${a.name}`);
    if (!a.modeVerified) {
      lines.push(
        pick(
          '  dikkat: izin modu doğrulanamadı (ekranda bir soru olabilir). Bağlanıp alt satırı kontrol et; ajan kendiliğinden uyandırılmadı.',
          '  careful: the permission mode could not be checked (there may be a question on screen). Connect and check the bottom line; the agent was not woken up.',
        ),
      );
    }
  }
  for (const s of res.skipped) {
    lines.push(`${pick('Atlandı', 'Skipped')}: ${s.reason}`);
  }
  lines.push(...formatTaskDeliveries(res.taskDeliveries));
  return lines.length > 0 ? lines.join('\n') : pick('Geri getirilecek ajan yok.', 'There is no agent to bring back.');
}

export function formatStatusHuman(res: ListAgentsResult, resumable = 0): string {
  const resumeHint =
    resumable > 0
      ? `\n${pick(`${resumable} ajan kapandı. Geri getirmek için`, `Closed agents: ${resumable}. To bring them back`)}: ork resume --all`
      : '';
  const isTty = Boolean(process.stdout.isTTY);
  const activeCount = res.agents.filter(
    (a) => a.status !== 'stopped' && a.status !== 'dead',
  ).length;
  const approvalCount = res.agents.filter((a) => a.status === 'waiting_approval').length;
  const header = `${pick('Orknex Durum', 'Orknex Status')} · ${pick('aktif', 'active')} ${activeCount} · ${pick('onay bekleyen', 'waiting for approval')} ${approvalCount} · ${new Date().toLocaleTimeString()}`;
  if (res.agents.length === 0) {
    return `${header}\n${pick('Ajan yok.', 'No agents.')}${resumeHint}`;
  }
  const rows = groupedAgentLines(res.agents, (a) => {
    const line = formatAgentRow(a, res.agents);
    if (isTty && a.status === 'waiting_approval') {
      return `\x1b[33;1m${line}\x1b[0m`;
    }
    return line;
  });
  const waiting = res.agents.some((a) => a.status === 'waiting_approval' && limitNoticeOf(a) === undefined);
  const lines = [header, '─'.repeat(Math.min(80, header.length))];
  if (waiting) {
    lines.push(pick('Onay bekleyen var. Sonraki: ork approvals', 'Something is waiting for approval. Next: ork approvals'));
  }
  lines.push(...rows);
  const stuckAgents = res.agents.filter((a) => (a.stuckMessages ?? 0) > 0);
  if (stuckAgents.length > 0) {
    lines.push(
      `${pick('Takılan mesaj (uzun süredir okunmadı)', 'Stuck messages (unread for a long time)')}: ${stuckAgents.map((a) => `${a.name} ${a.stuckMessages}`).join(', ')}`,
    );
  }
  if (res.agents.some((a) => a.runtimeExceeded)) {
    lines.push(pick('Bildirim bir kez gitti. Durdurmak için: ork stop <isim>', 'A notification was sent once. To stop: ork stop <name>'));
  }
  return `${lines.join('\n')}${resumeHint}`;
}

export function formatSendHuman(res: SendMessageResult): string {
  const dedup = res.deduplicated
    ? pick(' (aynı mesaj daha önce gönderilmişti)', ' (the same message was already sent)')
    : '';
  const head = pick(`${res.toName} ajanına mesaj kaydedildi.`, `Message saved for agent ${res.toName}.`);
  let result: string;
  switch (res.wakeStatus) {
    case 'sent':
      result = pick('Mesaj iletildi, ajan uyandırıldı.', 'Message delivered, the agent was woken up.');
      break;
    case 'deferred_busy':
      result = pick(
        'Mesaj duruyor; ajan çalışıyor, boşalınca iletilecek.',
        'Message is waiting; the agent is busy and will get it when it is free.',
      );
      break;
    case 'blocked_approval':
      result = pick(
        'Mesaj duruyor; ajan onay bekliyor. Sonraki: ork approvals',
        'Message is waiting; the agent is waiting for approval. Next: ork approvals',
      );
      break;
    case 'target_dead':
      result = pick('Ajan kapalı; mesaj iletilemedi.', 'The agent is closed; the message could not be delivered.');
      break;
    default:
      result = pick(
        'Mesaj kaydedildi, ajan uyandırılmadı (bu ajan orknex MCP ile kurulu olmayabilir; Gemini/Grok için: ork setup-agy / ork setup-grok).',
        'Message saved, the agent was not woken up (this agent may not have the orknex MCP set up; for Gemini/Grok: ork setup-agy / ork setup-grok).',
      );
  }
  return `${head} ${result}${dedup}`;
}

export function formatInboxHuman(
  res: Omit<InboxReadResult, 'messages'> & { messages: Array<InboxReadResult['messages'][number] & { delivery?: DeliveryState }> },
): string {
  if (res.messages.length === 0) {
    return stripTerminalControlsLine(pick(`Gelen kutusu boş (${res.agentId}).`, `Inbox is empty (${res.agentId}).`));
  }
  const lines = [
    stripTerminalControlsLine(
      pick(
        `Gelen kutusu (${res.agentId}, ${res.messages.length} mesaj):`,
        `Inbox (${res.agentId}, ${res.messages.length} messages):`,
      ),
    ),
  ];
  for (const msg of res.messages) {
    const delivery = msg.delivery !== undefined ? ` · [${deliveryLabel(msg.delivery)}]` : '';
    // The body is the sender's text (another agent's): stored stripped, stripped again for rows from before that.
    lines.push(
      `- ${stripTerminalControlsLine(`${msg.messageId} · ${msg.from} · ${msg.createdAt}`)}${delivery}: ${stripTerminalControls(msg.body)}`,
    );
  }
  return lines.join('\n');
}

function formatScreenHuman(res: ReadAgentScreenResult): string {
  return [
    stripTerminalControlsLine(`[${res.name} (${res.agentId}) status=${res.status} lines=${res.lines}]`),
    stripTerminalControls(res.text),
  ]
    .filter((part) => part.length > 0)
    .join('\n');
}

/**
 * True when `--json` is a real option: not after `--`, and not the value of a value flag
 * (e.g. `--reason --json`). Used before full parsing (errors need the output mode too).
 */
export function hasJsonFlag(args: readonly string[]): boolean {
  const spec = args[0] !== undefined ? COMMAND_SPECS[args[0]] : undefined;
  for (let i = 1; i < args.length; i += 1) {
    const token = args[i];
    if (token === undefined || token === '--') {
      return false;
    }
    if (token === '--json') {
      return true;
    }
    if (token.startsWith('--') && !token.includes('=') && spec?.valueFlags.has(token.slice(2)) === true) {
      i += 1;
    }
  }
  return false;
}

export function formatStopHuman(res: StopAgentResult): string {
  const suffix = res.alreadyStopped ? pick(' (zaten durmuştu)', ' (it was already stopped)') : '';
  const desc =
    res.stoppedDescendants.length > 0
      ? ` · ${pick('yardımcılar', 'helpers')}: ${res.stoppedDescendants.join(', ')}`
      : '';
  return stripTerminalControlsLine(`${res.name} ${pick('durdu', 'stopped')} (${res.agentId})${suffix}${desc}`);
}

export function formatStopAllHuman(res: StopAllAgentsResult): string {
  const names = res.stopped.flatMap((s) => [s.name, ...s.stoppedDescendants]);
  if (names.length === 0 && res.markedDead.length === 0) {
    return pick('Durdurulacak ajan yok.', 'There is no agent to stop.');
  }
  const cleaned = pick(
    `${res.markedDead.length} kopuk oturum temizlendi`,
    `Broken sessions cleaned up: ${res.markedDead.length}`,
  );
  if (names.length === 0) {
    return `${cleaned}.`;
  }
  const deadSuffix = res.markedDead.length > 0 ? ` (${cleaned})` : '';
  return `${pick(`${res.totalStopped} ajan durdu`, `Agents stopped: ${res.totalStopped}`)}: ${names.join(', ')}${deadSuffix}`;
}

/**
 * `ork <cli>` ties the agent to its terminal: when the terminal window closes (tmux loses the client)
 * tmux itself stops the agent, whatever terminal app or signal was involved. `Ctrl+b d` keeps it.
 */
function armStopOnTerminalClose(tmuxSocket: string, tmuxSession: string, agentId: string): void {
  const script = process.argv[1];
  if (script === undefined) {
    return;
  }
  const stopArgv = [process.execPath, script, 'stop', agentId, '--json', '--reason', 'terminal_closed'];
  let armed = false;
  try {
    armed = new RealTmuxClient(tmuxSocket).armStopOnClientClose({
      session: tmuxSession,
      stopArgv,
      orknexHome: resolveOrknexHome(),
    });
  } catch {
    // Best-effort: without the hook the agent simply keeps running when the terminal closes.
  }
  if (!armed) {
    process.stderr.write(
      pick(
        'Uyarı: pencere kapanınca durdurma kurulamadı (yol boşluk/özel karakter içeriyor); ajan açık kalır, `ork stop` ile durdur.\n',
        'Warning: automatic stop when the window closes could not be set up (the path has spaces or special characters); the agent stays open, stop it with `ork stop`.\n',
      ),
    );
  }
}

function reconcileAgentAfterAttach(agentId: string, requestId: string): void {
  try {
    withContext((ctx) => {
      const agent = resolveAgent(ctx.db, agentId, true);
      if (agent && !ctx.tmux.hasSession(agent.tmux_session)) {
        markAgentDead(ctx, agent, requestId, ctx.now().toISOString());
      }
    });
  } catch {
    // Best-effort post-attach cleanup; never mask the attach exit code.
  }
}

function formatReconcileHuman(res: ReconcileResult): string {
  return pick(
    `Kontrol edildi: ${res.reconciled}; uyandırılan: ${res.woken.length}; koptu olarak işaretlenen: ${res.markedDead.length}`,
    `Checked: ${res.reconciled}; woken: ${res.woken.length}; marked disconnected: ${res.markedDead.length}`,
  );
}

function formatAuditHuman(entries: readonly AuditLogRow[]): string {
  if (entries.length === 0) {
    return pick('İşlem kaydı boş.', 'The action log is empty.');
  }
  return entries
    .map(
      (entry) =>
        stripTerminalControlsLine(
          `${entry.timestamp}  ${entry.action}  ${pick('kim', 'who')}=${entry.caller_id}  ${pick('hedef', 'target')}=${entry.target_id ?? '-'}  ${pick('sonuç', 'result')}=${entry.outcome}${entry.error_code ? `  ${pick('hata', 'error')}=${entry.error_code}` : ''}`,
        ),
    )
    .join('\n');
}

function formatSetupGlobalMcpHuman(res: SetupGlobalMcpResult, label: string, agentKind: string): string {
  const others = res.otherServers.length > 0 ? res.otherServers.join(', ') : pick('yok', 'none');
  const lines: string[] = [];
  switch (res.action) {
    case 'added':
      lines.push(pick(`${label} için orknex MCP sunucusu eklendi.`, `The orknex MCP server was added for ${label}.`));
      break;
    case 'updated':
      lines.push(
        pick(`${label} içindeki orknex MCP sunucusu güncellendi.`, `The orknex MCP server in ${label} was updated.`),
      );
      lines.push(`  ${pick('Eski', 'Previous')}: ${res.previousDetail ?? '-'}`);
      break;
    case 'unchanged':
      lines.push(
        pick(
          `${label} içindeki orknex MCP sunucusu zaten güncel, değişiklik yapılmadı.`,
          `The orknex MCP server in ${label} is already up to date; nothing was changed.`,
        ),
      );
      break;
    case 'removed':
      lines.push(
        pick(`orknex MCP sunucusu ${label} listesinden kaldırıldı.`, `The orknex MCP server was removed from the ${label} list.`),
      );
      break;
    case 'absent':
      lines.push(
        pick(
          `orknex MCP sunucusu ${label} listesinde zaten yoktu.`,
          `The orknex MCP server was not in the ${label} list.`,
        ),
      );
      break;
  }
  if (res.ranArgs !== null) {
    lines.push(`  ${pick('Çalıştırılan', 'Ran')}: ${label} ${res.ranArgs.join(' ')}`);
  }
  lines.push(`  ${pick('Dokunulmayan diğer sunucular', 'Other servers left untouched')}: ${others}`);
  lines.push(
    res.registered
      ? pick(
          `  Yeni başlatılan ${agentKind} ajanları artık orknex mesajlarını okuyabilir.`,
          `  Newly started ${agentKind} agents can now read orknex messages.`,
        )
      : pick(
          `  ${agentKind} ajanlarına giden mesajlar yalnızca saklanır, ajan uyandırılmaz.`,
          `  Messages to ${agentKind} agents are only stored; the agent is not woken up.`,
        ),
  );
  return lines.join('\n');
}

/** The one refusal text for every operator-only guard. */
function operatorOnlyText(command: string): string {
  return pick(
    `${command} yalnızca operatör içindir, ajan oturumunda çalışmaz.`,
    `${command} is operator-only and cannot run inside an agent session.`,
  );
}

// A managed agent's shell carries its identity env; global integrations are operator-only.
function assertOperatorShell(command: string): void {
  if (
    process.env.ORKNEX_AGENT_ID !== undefined ||
    process.env.ORKNEX_SESSION_TOKEN !== undefined ||
    process.env.ORKNEX_MCP_ENV_FILE !== undefined
  ) {
    throw new OrknexError('POLICY_DENIED', operatorOnlyText(command));
  }
}

/**
 * Stricter than assertOperatorShell for `orknex mode` and the other operator-only settings: a Claude agent's Bash tool does not
 * carry the identity env (its MCP identity lives in a file), but it does run inside the isolated orknex
 * tmux server, whose socket path tmux exports as $TMUX.
 */
function assertNotInsideOrknexTmux(command: string, tmuxSocket: string): void {
  const tmuxEnv = process.env.TMUX;
  if (tmuxEnv === undefined || tmuxEnv.length === 0) {
    return;
  }
  const socketPath = tmuxEnv.split(',')[0] ?? '';
  if (path.basename(socketPath) === tmuxSocket) {
    throw new OrknexError('POLICY_DENIED', operatorOnlyText(command));
  }
}

/**
 * Worker-pane guard for the commands that act with the operator's identity (send, start, go, stop,
 * screen, reconcile, audit, setup-*): refused in a managed agent's shell and inside the orknex tmux
 * server, but NOT gated on a terminal, so the operator's root Claude session and scripts keep working.
 * `viaProcessAncestry` is for the stop-on-close hook: tmux `run-shell` exports $TMUX, so the env check
 * would refuse it; there the process tree decides instead (the hook has no orknex pane above it).
 */
function assertNotWorkerShell(command: string, opts: { viaProcessAncestry?: boolean } = {}): void {
  assertOperatorShell(command);
  const { tmuxSocket } = loadConfig();
  if (opts.viaProcessAncestry !== true) {
    assertNotInsideOrknexTmux(command, tmuxSocket);
  }
  // The process tree also catches a shell that dropped $TMUX (`env -u TMUX`). Without tmux there are no panes.
  if (findTmux() !== null && ancestorPaneSession(listOrknexPanes(command, tmuxSocket).sessionByPid) !== undefined) {
    throw new OrknexError('POLICY_DENIED', operatorOnlyText(command));
  }
}

/**
 * `orknex approve` presses a key in an agent pane, so it runs only where the HUMAN types: a normal
 * terminal, or the root Claude orchestrator's own session (the operator's `!` commands run there;
 * that orchestrator's Bash tool is denied the command at launch). Inside any other orknex-managed
 * session (a worker) it is refused, whatever the CLI.
 */
/**
 * Operator powers (approve, acting as another agent) run only where the
 * HUMAN types. Refused in every worker pane (process ancestry, then the controlling tty; fail-closed
 * when neither an orknex pane nor a terminal is found). In the root Claude orchestrator's session the
 * operator's `!` and the model's Bash are the same process tree: allowed only in manual mode, where
 * every model command needs the human's OK (`rootNeedsManualMode`, default true).
 * Limit (documented): an agent with an unrestricted shell on the operator's account can always reach
 * the tmux socket or fake a terminal; each CLI's own command approval is the real boundary there.
 */
/**
 * `ps` is resolved to an absolute path so a PATH an agent controls cannot substitute it in the operator gate
 * (/bin/ps on macOS and Linux procps, /usr/bin/ps as the fallback).
 */
function psBinary(): string {
  return ['/bin/ps', '/usr/bin/ps'].find((candidate) => fs.existsSync(candidate)) ?? '/bin/ps';
}

function runQuiet(cmd: string, args: string[]): string | null {
  try {
    return execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  } catch {
    return null;
  }
}

interface OrknexPaneInventory {
  sessionByPid: Map<number, string>;
  sessionByTty: Map<string, string>;
}

/**
 * Pane pid and pane tty of every orknex session. No server means no panes; any other failure leaves
 * the inventory unknown, and an unknown inventory must not read as "not inside a worker" (fail closed).
 */
/** tmux from PATH, else from its usual places: a trimmed PATH must not switch the pane checks off. */
function findTmux(): string | null {
  if (isCommandAvailable('tmux', process.env.PATH)) {
    return 'tmux';
  }
  const usual = ['/opt/homebrew/bin/tmux', '/usr/local/bin/tmux', '/usr/bin/tmux', '/bin/tmux'];
  return usual.find((file) => fs.existsSync(file)) ?? null;
}

function listOrknexPanes(command: string, tmuxSocket: string): OrknexPaneInventory {
  const tmux = findTmux();
  if (tmux === null) {
    throw new OrknexError('POLICY_DENIED', `${command} needs tmux to verify where it runs, and tmux was not found. Install tmux, then try again`);
  }
  // Also ask where the server is without TMUX_TMPDIR, so changing that variable cannot hide the panes.
  const { TMUX_TMPDIR: tmpdir, ...plainEnv } = process.env;
  const envs: NodeJS.ProcessEnv[] = tmpdir === undefined ? [process.env] : [process.env, plainEnv];
  let paneList = '';
  for (const env of envs) {
    try {
      paneList += execFileSync(tmux, ['-L', tmuxSocket, 'list-panes', '-a', '-F', '#{pane_pid} #{pane_tty} #{session_name}'], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        env,
      });
    } catch (err) {
      const stderr = (err as { stderr?: unknown }).stderr;
      if (!isNoTmuxServerError(typeof stderr === 'string' ? stderr : '')) {
        throw new OrknexError('POLICY_DENIED', `${command} could not list the orknex panes to verify where it runs; try again`);
      }
    }
  }
  const sessionByPid = new Map<number, string>();
  const sessionByTty = new Map<string, string>();
  for (const line of paneList.split('\n')) {
    const match = /^(\d+) (\S+) (\S+)$/.exec(line.trim());
    if (match?.[1] && match[2] && match[3]) {
      sessionByPid.set(Number(match[1]), match[3]);
      sessionByTty.set(match[2].replace(/^\/dev\//, ''), match[3]);
    }
  }
  return { sessionByPid, sessionByTty };
}

/** The orknex pane session above this process by process ancestry (not $TMUX/$TMUX_PANE, which can be faked). */
function ancestorPaneSession(sessionByPid: ReadonlyMap<number, string>): string | undefined {
  let pid = process.pid;
  for (let hop = 0; hop < 64 && pid > 1; hop += 1) {
    const session = sessionByPid.get(pid);
    if (session !== undefined) {
      return session;
    }
    const parent = Number((runQuiet(psBinary(), ['-o', 'ppid=', '-p', String(pid)]) ?? '').trim());
    if (!Number.isInteger(parent) || parent <= 0 || parent === pid) {
      break;
    }
    pid = parent;
  }
  return undefined;
}

function assertHumanTerminal(
  command: string,
  tmuxSocket: string,
  ctx: OrknexContext,
  opts: { rootNeedsManualMode?: boolean; requireTerminal?: boolean; refuseRoot?: boolean } = {},
): void {
  assertOperatorShell(command);
  const rootNeedsManualMode = opts.rootNeedsManualMode ?? true;
  // Only key presses (approve) also refuse a process with no orknex pane above it and no terminal;
  // scripts and tests run the other operator commands headless.
  const requireTerminal = opts.requireTerminal ?? false;
  const run = runQuiet;
  const { sessionByPid, sessionByTty } = listOrknexPanes(command, tmuxSocket);
  const sessionRule = (session: string): void => {
    const row = ctx.db
      .prepare("SELECT cli, depth FROM agents WHERE tmux_session = ? AND status NOT IN ('stopped', 'dead')")
      .get(session) as { cli: string; depth: number } | undefined;
    if (opts.refuseRoot || row === undefined || row.cli !== 'claude' || row.depth !== 0) {
      throw new OrknexError('POLICY_DENIED', operatorOnlyText(command));
    }
    if (!rootNeedsManualMode) {
      return;
    }
    // In the root orchestrator's session the operator's `!` and the model's Bash tool are the same
    // process tree. Only in manual mode does every model command already need the human's OK, so
    // only then can a run here not be the model approving on its own. Fail closed otherwise.
    const pane = run('tmux', ['-L', tmuxSocket, 'capture-pane', '-p', '-t', `=${session}:`]) ?? '';
    const chrome = pane
      .split('\n')
      .filter((line) => line.trim().length > 0)
      .slice(-6)
      .join('\n');
    if (!/manual mode on/i.test(chrome) || /(auto mode|accept edits|bypass permissions|plan mode) on/i.test(chrome)) {
      throw new OrknexError(
        'POLICY_DENIED',
        pick(
          `Bu oturumda "${command}" için alt satır "manual mode on" olmalı (shift+tab ile değiştir). Ya da kendi terminalinde çalıştır.`,
          `To run "${command}" in this session the bottom line must say "manual mode on" (change with shift+tab). Or run it in your own terminal.`,
        ),
      );
    }
  };
  // 1. Process ancestry (not $TMUX/$TMUX_PANE, which an agent can unset or fake).
  const ancestorSession = ancestorPaneSession(sessionByPid);
  if (ancestorSession !== undefined) {
    sessionRule(ancestorSession);
    return;
  }
  // 2. No orknex pane above us. A double-forked or reparented worker process lands here too, so this
  //    is fail-closed: only a real terminal that is not an orknex pane counts as the operator's.
  if (!requireTerminal) {
    return;
  }
  const tty = (run(psBinary(), ['-o', 'tty=', '-p', String(process.pid)]) ?? '').trim();
  if (tty.length === 0 || tty === '??' || tty === '?') {
    throw new OrknexError('POLICY_DENIED', `${command} needs your own terminal (no terminal is attached to this process)`);
  }
  const paneSession = sessionByTty.get(tty.replace(/^\/dev\//, ''));
  if (paneSession !== undefined) {
    sessionRule(paneSession);
  }
}

interface OperatorStartOptions {
  targetDir: string;
  cli: string;
  /** Default: the next free `orkagentN`. */
  name?: string;
  model?: string;
  role?: string;
  worktree?: string | true;
}

interface OperatorStartOutcome<T> {
  started: StartAgentResult;
  tmuxSocket: string;
  tmuxSession: string;
  autoAllowed: boolean;
  extra: T;
}

/**
 * The `go` start path (folder auto-allow, prune, start, role delivery), shared with `issue`.
 * `afterStart` runs in the same context right after the start, e.g. to send the first message.
 */
function startForOperator<T>(
  requestId: string,
  opts: OperatorStartOptions,
  afterStart: (ctx: OrknexContext, started: StartAgentResult) => T,
): OperatorStartOutcome<T> {
  const home = resolveOrknexHome();
  const allowRes = ensureAllowedWorkspaceDir(home, opts.targetDir);
  return withContext((ctx) => {
    if (allowRes.added) {
      writeAuditLog(ctx.db, {
        requestId,
        callerId: OPERATOR_CALLER.id,
        action: 'auto_allow_dir',
        targetId: allowRes.canonicalDir,
        outcome: 'ok',
        meta: { initialized: allowRes.initialized },
      });
    }
    pruneDeadAgents(ctx, requestId);
    const agentName = opts.name ?? pickNextAutoAgentName(ctx.db);
    const started = startAgent(
      ctx,
      OPERATOR_CALLER,
      {
        cwd: allowRes.canonicalDir,
        cli: opts.cli,
        name: agentName,
        ...(opts.model !== undefined ? { model: opts.model } : {}),
        ...(opts.role !== undefined ? { role: opts.role } : {}),
        ...(opts.worktree !== undefined ? { worktree: opts.worktree } : {}),
      },
      requestId,
    );
    if (started.role !== undefined || started.notesMessageId !== undefined) {
      spawnRoleDelivery(fileURLToPath(import.meta.url), ctx.home, started.agentId, started.role === undefined ? started.notesMessageId : undefined);
    }
    const extra = afterStart(ctx, started);
    return {
      started,
      tmuxSocket: ctx.config.tmuxSocket,
      tmuxSession: `orknex-${started.agentId}`,
      autoAllowed: allowRes.added,
      extra,
    };
  });
}

function attachToStarted(outcome: OperatorStartOutcome<unknown>, requestId: string): number {
  const note = outcome.autoAllowed
    ? ` · ${pick('klasör eklendi', 'folder added')} (${outcome.started.cwd})`
    : '';
  process.stdout.write(
    `▶ ${outcome.started.name} (${outcome.started.cli}${outcome.started.role ? `, ${pick('rol', 'role')}: ${outcome.started.role}` : ''}) ${pick('başlatıldı', 'started')}${note} · Panel: http://127.0.0.1:${panelPort()} · ${pick('Çıkış', 'Leave')}: Ctrl+b d\n`,
  );
  armStopOnTerminalClose(outcome.tmuxSocket, outcome.tmuxSession, outcome.started.agentId);
  let exitCode = 1;
  try {
    exitCode = new RealTmuxClient(outcome.tmuxSocket).attachSession(outcome.tmuxSession);
  } finally {
    reconcileAgentAfterAttach(outcome.started.agentId, requestId);
  }
  return exitCode;
}

interface IssueStartResult extends StartAgentResult {
  issue: { number: number; url: string; state: string; title: string };
  messageId: string;
  wakeStatus: SendMessageResult['wakeStatus'];
  truncated: boolean;
  warning?: string;
}

/**
 * `orknex issue <n|url>`: reads the issue with the operator's own `gh` (read-only), starts an agent
 * the `go` way and gives it the issue as its first inbox message, wrapped as untrusted data.
 * Operator-only: it uses the operator's GitHub credentials.
 */
async function runIssue(
  positionals: readonly string[],
  flags: Map<string, string | boolean>,
  jsonMode: boolean,
  requestId: string,
): Promise<number> {
  rejectExtraPositionals(positionals, 1);
  const ref = parseIssueRef(requirePositional(positionals, 0, 'number|url'));
  assertOperatorShell('issue');
  const home = resolveOrknexHome();
  const rawTargetDir = getStringFlag(flags, 'cwd') ?? process.cwd();
  if (!fs.existsSync(path.join(home, 'config.json'))) {
    // First use: create the home the way the first `go` does, so the guards below can read the config.
    ensureAllowedWorkspaceDir(home, rawTargetDir);
  }
  assertNotInsideOrknexTmux('issue', loadConfig().tmuxSocket);
  withContext((ctx) => assertHumanTerminal('issue', ctx.config.tmuxSocket, ctx, { requireTerminal: true }));

  const rawCli = getStringFlag(flags, 'cli') ?? 'claude';
  const cli = rawCli === 'agy' ? 'gemini' : rawCli;
  // The issue goes to the inbox: refuse before starting anything when this CLI cannot read it.
  withContext((ctx) => {
    if (!(SUPPORTED_CLIS as readonly string[]).includes(cli)) {
      return;
    }
    if (!ruleWiresOrknexMcp(loadCliRule(cli, ctx.home), ctx.config).wired) {
      const setup = cli === 'gemini' ? 'orknex setup-agy' : cli === 'grok' ? 'orknex setup-grok' : undefined;
      throw new OrknexError(
        'VALIDATION_ERROR',
        setup !== undefined
          ? pick(
              `${rawCli} henüz orknex mesajlarını alamıyor. Önce bir kez \`${setup}\` çalıştır.`,
              `${rawCli} cannot receive orknex messages yet. Run \`${setup}\` once first.`,
            )
          : pick(
              `${rawCli} orknex mesajlarını alamıyor (kural dosyası MCP ayarını vermiyor).`,
              `${rawCli} cannot receive orknex messages (its rule passes no MCP config).`,
            ),
      );
    }
  });
  const worktree = getBooleanFlag(flags, 'worktree') || getBooleanFlag(flags, 'wt');
  const branch = `issue-${ref.number}`;
  if (worktree) {
    validateBranchName(branch);
  }
  const name = getStringFlag(flags, 'name') ?? `issue-${ref.number}`;
  const model = getStringFlag(flags, 'model');
  const role = getStringFlag(flags, 'role');
  const noAttach = getBooleanFlag(flags, 'no-attach');

  // Validate the folder before gh runs there; nothing is written until the issue has been read.
  const targetDir = resolveSafeWorkspaceDir(home, rawTargetDir);
  const issue = await fetchGithubIssue(ref, targetDir);
  const message = buildIssueMessage(issue, loadConfig().limits.maxMessageBytes);
  const closed = issue.state.toUpperCase() !== 'OPEN';
  const warning = closed
    ? pick(`Uyarı: issue #${issue.number} kapalı (${issue.state}); yine de başlatılıyor.`, `Warning: issue #${issue.number} is closed (${issue.state}); starting anyway.`)
    : undefined;
  if (warning !== undefined) {
    // stderr, so a --json stdout stays one envelope.
    process.stderr.write(`${warning}\n`);
  }

  const outcome = startForOperator(
    requestId,
    {
      targetDir,
      cli,
      name,
      ...(model !== undefined ? { model } : {}),
      ...(role !== undefined ? { role } : {}),
      ...(worktree ? { worktree: branch } : {}),
    },
    (ctx, started) => {
      const sent = sendMessage(
        ctx,
        OPERATOR_CALLER,
        { to: started.agentId, body: message.body, idempotencyKey: `issue-${issue.number}-${started.agentId}` },
        requestId,
      );
      writeAuditLog(ctx.db, {
        requestId,
        callerId: OPERATOR_CALLER.id,
        action: 'issue_start',
        targetId: started.agentId,
        outcome: 'ok',
        meta: {
          number: issue.number,
          repoUrl: repoUrlOf(issue.url),
          agentId: started.agentId,
          state: issue.state,
          messageId: sent.messageId,
          truncated: message.truncated,
          redacted: message.redacted,
        },
      });
      if (sent.wakeStatus === 'deferred_busy' || sent.wakeStatus === 'blocked_approval') {
        spawnRoleDelivery(fileURLToPath(import.meta.url), ctx.home, started.agentId, sent.messageId);
      }
      return sent;
    },
  );

  const result: IssueStartResult = {
    ...outcome.started,
    issue: { number: issue.number, url: issue.url, state: issue.state, title: redactSecrets(issue.title).text },
    messageId: outcome.extra.messageId,
    wakeStatus: outcome.extra.wakeStatus,
    truncated: message.truncated,
    ...(warning !== undefined ? { warning } : {}),
  };
  if (jsonMode || noAttach) {
    writeSuccess(
      jsonMode,
      requestId,
      result,
      `${formatStartHuman(outcome.started)}\n${pick('İlk mesaj (issue', 'First message (issue')} #${issue.number}) ${pick('gelen kutusuna bırakıldı', 'left in the inbox')}${message.truncated ? pick(' (kısaltıldı)', ' (truncated)') : ''}`,
    );
    return 0;
  }
  return attachToStarted(outcome, requestId);
}

const ROLE_DELIVERY_TIMEOUT_MS = 10 * 60_000;

/**
 * Runs the normal reconcile until the new agent has been woken for its role message (or it ended).
 * It only does what `ork status` does; the wake keeps every usual guard (never into a question).
 */
async function deliverRole(agentId: string, messageId?: string): Promise<void> {
  setStderrLogging(false);
  if (messageId !== undefined && !/^msg_[0-9a-f]{16}$/.test(messageId)) {
    throw new OrknexError('VALIDATION_ERROR', 'Invalid message id');
  }
  const deadline = Date.now() + ROLE_DELIVERY_TIMEOUT_MS;
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    const waiting = withContext((ctx) => {
      const pending = ctx.db.prepare(
        `SELECT 1 FROM messages m JOIN agents a ON a.id = m.to_agent_id
         WHERE m.to_agent_id = ?
           AND ((m.idempotency_key = ? AND m.from_key = 'system') OR m.id = ?)
           AND m.status = 'pending'
           AND m.wake_status IN ('deferred_busy', 'blocked_approval') AND a.status NOT IN ('stopped', 'dead')`,
      );
      const params = [agentId, roleMessageKey(agentId), messageId ?? ''] as const;
      if (pending.get(...params) === undefined) {
        return false;
      }
      reconcileAndWake(ctx, generateRequestId());
      return pending.get(...params) !== undefined;
    });
    if (!waiting) {
      return;
    }
  }
}

/** Asks for lines on the terminal. `until` returns false to keep reading. Null: Ctrl+C / Ctrl+D. */
function readLines(lines: AsyncIterator<string>) {
  return async (): Promise<string | null> => {
    const next = await lines.next();
    return next.done === true ? null : next.value;
  };
}

/** Lines up to the first empty one. Null when cancelled. */
async function readBlock(nextLine: () => Promise<string | null>): Promise<string | null> {
  const block: string[] = [];
  for (;;) {
    const line = await nextLine();
    if (line === null) {
      return null;
    }
    if (line.trim().length === 0) {
      return block.join('\n');
    }
    block.push(line);
    if (Buffer.byteLength(block.join('\n'), 'utf8') > ROLE_MAX_BYTES) {
      return block.join('\n');
    }
  }
}

async function withPrompt<T>(fn: (nextLine: () => Promise<string | null>) => Promise<T>): Promise<T> {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  rl.on('SIGINT', () => rl.close());
  try {
    return await fn(readLines(rl[Symbol.asyncIterator]()));
  } finally {
    rl.close();
  }
}

/** Same guard as `mode`: a role is instructions for future agents, so no agent may write one. */
function assertRoleWriter(action: string): void {
  const command = `roles ${action}`;
  assertOperatorShell(command);
  assertNotInsideOrknexTmux(command, loadConfig().tmuxSocket);
  withContext((ctx) => assertHumanTerminal(command, ctx.config.tmuxSocket, ctx, { requireTerminal: true }));
}

function auditRole(action: 'role_add' | 'role_edit' | 'role_remove', name: string, requestId: string): void {
  withContext((ctx) =>
    writeAuditLog(ctx.db, { requestId, callerId: OPERATOR_CALLER.id, action, targetId: name, outcome: 'ok', meta: {} }),
  );
}

const ROLE_TR_ALIASES: Readonly<Record<string, string>> = {
  tester: 'testci',
  reviewer: 'inceleyici',
  coder: 'kodlayici',
  advisor: 'danisman',
};

/** Turkish list only: the built-in role names are English, so show the Turkish alias that also works. */
function roleAliasHint(name: string): string {
  const alias = ROLE_TR_ALIASES[name];
  return alias !== undefined ? pick(` (${alias})`, '') : '';
}

function roleNote(role: Role): string {
  const kind = role.builtin
    ? role.custom
      ? pick('hazır rol, sen değiştirdin', 'ready-made, changed by you')
      : pick('hazır rol', 'ready-made')
    : pick('senin rolün', 'yours');
  const honest =
    role.name === 'reviewer' || role.name === 'advisor'
      ? ` · ${pick('değiştirmemesi sadece talimat, kilit değil', 'changing nothing is an instruction, not a lock')}`
      : '';
  return `${kind}${honest}`;
}

async function runRoles(positionals: readonly string[], jsonMode: boolean, requestId: string): Promise<number> {
  rejectExtraPositionals(positionals, 2);
  const [action = 'list', nameArg] = positionals;
  const home = resolveOrknexHome();
  let language: MenuLanguage = languageFromEnv(process.env);
  try {
    language = loadConfig().language ?? language;
  } catch {
    // Nothing started yet: reading the ready-made roles still works.
  }
  const existing = (): Role => {
    const wanted = requirePositional(positionals, 1, pick('rol', 'role'));
    const role = findRole(home, wanted, language);
    if (role === null) {
      throw new OrknexError('VALIDATION_ERROR', pick(`"${wanted}" adında bir rol yok. Liste için: ork roles`, `There is no role named "${wanted}". See: ork roles`));
    }
    return role;
  };

  if (action === 'list') {
    rejectExtraPositionals(positionals, 1);
    const roles = listRoles(home, language);
    const rows = roles.map((r) => `${r.name}${roleAliasHint(r.name)} · ${roleNote(r)}`);
    writeSuccess(
      jsonMode,
      requestId,
      { roles: roles.map(({ name, builtin, custom }) => ({ name, builtin, custom })) },
      [...rows, '', `${pick('Rolle ajan başlat', 'Start an agent with a role')}: ork claude --role ${pick('testci', 'tester')}`].join('\n'),
    );
    return 0;
  }
  if (action === 'show') {
    const role = existing();
    writeSuccess(jsonMode, requestId, role, `${role.name} · ${roleNote(role)}\n\n${role.instructions}`);
    return 0;
  }
  if (action === 'remove') {
    const role = existing();
    assertRoleWriter('remove');
    if (!removeRole(home, role.name)) {
      throw new OrknexError('VALIDATION_ERROR', pick(`"${role.name}" hazır bir rol, silinemez.`, `"${role.name}" is a ready-made role and cannot be deleted.`));
    }
    auditRole('role_remove', role.name, requestId);
    writeSuccess(
      jsonMode,
      requestId,
      { name: role.name },
      role.builtin
        ? pick(`"${role.name}" ilk haline döndü.`, `"${role.name}" is back to its original text.`)
        : pick(`"${role.name}" silindi.`, `"${role.name}" was deleted.`),
    );
    return 0;
  }
  if (action !== 'add' && action !== 'edit') {
    throw new OrknexError('VALIDATION_ERROR', pick('Kullanım: ork roles [list|show|add|edit|remove]', 'Usage: ork roles [list|show|add|edit|remove]'));
  }
  const editing = action === 'edit' ? existing() : undefined;
  assertRoleWriter(action);
  const say = (line: string): void => {
    process.stdout.write(`${line}\n`);
  };
  const saved = await withPrompt(async (nextLine) => {
    let name = editing?.name;
    if (name === undefined) {
      let raw: string | null | undefined = nameArg;
      if (raw === undefined) {
        say(pick('Rolün adı ne olsun? (örnek: güvenlikçi)', 'What should the role be called? (example: security)'));
        raw = await nextLine();
      }
      if (raw === null || raw.trim().length === 0) {
        return null;
      }
      const normalized = normalizeRoleName(raw);
      if (normalized === null) {
        throw new OrknexError('VALIDATION_ERROR', pick('Rol adında yalnızca harf, rakam, boşluk, - ve _ olabilir (en çok 32).', 'A role name may only have letters, digits, spaces, - and _ (at most 32).'));
      }
      const taken = findRole(home, normalized, language);
      if (taken !== null) {
        throw new OrknexError('NAME_CONFLICT', pick(`"${taken.name}" rolü zaten var. Değiştirmek için: ork roles edit ${taken.name}`, `The role "${taken.name}" already exists. To change it: ork roles edit ${taken.name}`));
      }
      name = normalized;
    }
    if (editing !== undefined) {
      say(pick('Şu anki hali:', 'Current text:'));
      say(`\n${editing.instructions}\n`);
      say(pick('Yeni halini yaz. Bitirmek için boş satırda Enter. (Hiçbir şey yazmadan Enter: değişmez.)', 'Type the new text. Press Enter on an empty line to finish. (Enter right away: no change.)'));
    } else {
      say(pick(`"${name}" ne yapsın? Kendi cümlelerinle yaz: ne başarmalı, neden önemli, nelere dikkat etmeli, ne zaman bitmiş sayılır. Bitirmek için boş satırda Enter.`, `What should "${name}" do? Write it in your own words: the goal, why it matters, the limits, and when it counts as done. Press Enter on an empty line to finish.`));
    }
    const text = await readBlock(nextLine);
    if (text === null || text.trim().length === 0) {
      return null;
    }
    saveRole(home, name, text);
    return name;
  });
  if (saved === null) {
    writeSuccess(jsonMode, requestId, { saved: false }, pick('Hiçbir şey değişmedi.', 'Nothing was changed.'));
    return 0;
  }
  auditRole(action === 'add' ? 'role_add' : 'role_edit', saved, requestId);
  writeSuccess(
    jsonMode,
    requestId,
    { saved: true, name: saved },
    pick(`"${saved}" rolü kaydedildi. Kullanmak için: ork claude --role ${saved}`, `Role "${saved}" saved. To use it: ork claude --role ${saved}`),
  );
  return 0;
}

const TASK_STATUS_TEXT: Readonly<Record<TaskStatus, () => string>> = {
  waiting: () => pick('sırasını bekliyor', 'waiting'),
  ready: () => pick('hazır, gönderilemedi', 'ready, not sent yet'),
  sent: () => pick('gönderildi', 'sent'),
  done: () => pick('bitti', 'done'),
  cancelled: () => pick('iptal', 'cancelled'),
};

export function formatTaskHuman(task: TaskItem): string {
  const agent = task.agentName ?? task.agentId ?? '-';
  const lines = [stripTerminalControlsLine(`${task.id} · ${TASK_STATUS_TEXT[task.status]()} · ${agent} · ${task.title}`)];
  if (task.dependsOn.length > 0) {
    const deps = task.dependsOn.map((d) => `${d.id} (${TASK_STATUS_TEXT[d.status]()})`).join(', ');
    lines.push(`    ${pick('şunlardan sonra', 'after')}: ${deps}`);
  }
  if (task.blockedReason === 'cancelled_dependency') {
    lines.push(
      `    ${pick(
        'İptal edilen bir görevden sonra geliyor, kendiliğinden başlamaz. İstersen iptal et: ork task cancel ' + task.id,
        'It comes after a cancelled task and will not start by itself. To drop it: ork task cancel ' + task.id,
      )}`,
    );
  } else if (task.blockedReason === 'agent_not_active') {
    lines.push(
      `    ${pick(
        `${agent} kapalı. Geri getirince (ork resume ${agent}) bir sonraki görev komutunda gönderilir.`,
        `${agent} is not running. After you bring it back (ork resume ${agent}) the next task command sends it.`,
      )}`,
    );
  }
  return lines.join('\n');
}

function formatTaskDeliveries(deliveries: readonly TaskDelivery[]): string[] {
  return deliveries.map((d) => {
    const agent = d.agentName ?? '-';
    if (d.outcome === 'sent') {
      return pick(`${d.taskId} → ${agent} ajanına gönderildi.`, `${d.taskId} → sent to ${agent}.`);
    }
    if (d.reason === 'AGENT_NOT_WIRED') {
      return pick(
        `${d.taskId} hazır ama ${agent} henüz orknex mesajlarını alamıyor (bir kez çalıştır: gemini \`ork setup-agy\`, grok \`ork setup-grok\`); görev bekliyor.`,
        `${d.taskId} is ready but ${agent} cannot receive orknex messages yet (run once: gemini \`ork setup-agy\`, grok \`ork setup-grok\`); the task waits.`,
      );
    }
    return d.reason === 'AGENT_NOT_ACTIVE'
      ? pick(
          `${d.taskId} hazır ama ${agent} kapalı; görev kaybolmadı, ajan geri gelince gönderilir.`,
          `${d.taskId} is ready but ${agent} is not running; the task is kept and sent once the agent is back.`,
        )
      : pick(
          `${d.taskId} hazır ama ${agent} şu an alamıyor (${d.reason ?? '?'}); görev kaybolmadı, sonra tekrar denenir.`,
          `${d.taskId} is ready but ${agent} cannot take it now (${d.reason ?? '?'}); the task is kept and retried later.`,
        );
  });
}

/** Same guard as `resume`/`roles add`: only the human creates, finishes or cancels tasks. */
function assertTaskWriter(action: string): void {
  const command = `task ${action}`;
  assertOperatorShell(command);
  assertNotInsideOrknexTmux(command, loadConfig().tmuxSocket);
  withContext((ctx) => assertHumanTerminal(command, ctx.config.tmuxSocket, ctx, { requireTerminal: true }));
}

function readTaskBodyFile(file: string, maxBytes: number): string {
  let stat: fs.Stats;
  try {
    stat = fs.statSync(file);
  } catch {
    throw new OrknexError('VALIDATION_ERROR', pick(`Dosya okunamadı: ${file}`, `Cannot read file: ${file}`));
  }
  if (!stat.isFile()) {
    throw new OrknexError('VALIDATION_ERROR', pick(`Bu bir dosya değil: ${file}`, `Not a regular file: ${file}`));
  }
  if (stat.size > maxBytes) {
    throw new OrknexError('LIMIT_EXCEEDED', `Task body file exceeds maxMessageBytes (${maxBytes})`);
  }
  return fs.readFileSync(file, 'utf8');
}

/** `orknex note [list | add "<text>" | remove <id>]`, for the project of the current folder. */
function runNote(positionals: readonly string[], jsonMode: boolean, requestId: string): number {
  const [action = 'list', value] = positionals;
  const projectRoot = deriveProjectRoot(fs.realpathSync(process.cwd()));
  if (action === 'list') {
    rejectExtraPositionals(positionals, 1);
    const notes = withContext((ctx) => listNotes(ctx, projectRoot));
    const human =
      notes.length === 0
        ? pick('Bu projede not yok. Eklemek için: ork note add "<not>"', 'This project has no notes. To add one: ork note add "<note>"')
        : notes
            .map((n) => `${n.id} · ${n.byOperator ? pick('sen', 'you') : stripTerminalControlsLine(n.author)} · ${stripTerminalControlsLine(n.body)}`)
            .join('\n');
    writeSuccess(jsonMode, requestId, { projectRoot, notes }, human);
    return 0;
  }
  if ((action !== 'add' && action !== 'remove') || value === undefined) {
    throw new OrknexError(
      'VALIDATION_ERROR',
      pick('Kullanım: ork note [list | add "<not>" | remove <id>]', 'Usage: ork note [list | add "<note>" | remove <id>]'),
    );
  }
  rejectExtraPositionals(positionals, 2);
  // A note reaches every agent of the project as the operator's: same guard as `task add`.
  const command = `note ${action}`;
  assertOperatorShell(command);
  assertNotInsideOrknexTmux(command, loadConfig().tmuxSocket);
  withContext((ctx) => assertHumanTerminal(command, ctx.config.tmuxSocket, ctx, { requireTerminal: true }));
  if (action === 'remove') {
    withContext((ctx) => removeNote(ctx, OPERATOR_CALLER, value, requestId));
    writeSuccess(jsonMode, requestId, { removed: value }, pick('Not silindi.', 'Note deleted.'));
    return 0;
  }
  const result = withContext((ctx) => {
    const added = addNote(ctx, OPERATOR_CALLER, { body: value, projectRoot }, requestId);
    if (added.sentTo.length > 0) {
      reconcileAndWake(ctx, requestId);
    }
    return added;
  });
  writeSuccess(
    jsonMode,
    requestId,
    result,
    result.sentTo.length > 0
      ? pick(`Not kaydedildi ve şu ajanlara gönderildi: ${result.sentTo.join(', ')}`, `Note saved and sent to: ${result.sentTo.join(', ')}`)
      : pick('Not kaydedildi. Bu projede açılacak ajanlar alacak.', 'Note saved. Agents started in this project will get it.'),
  );
  return 0;
}

async function runTask(
  positionals: readonly string[],
  flags: Map<string, string | boolean>,
  jsonMode: boolean,
  requestId: string,
): Promise<number> {
  const [action = 'list'] = positionals;
  if (action === 'list') {
    rejectExtraPositionals(positionals, 1);
    // Read-only: allowed anywhere, never delivers or changes a task.
    const result = withContext((ctx) => listTasks(ctx));
    const human =
      result.tasks.length === 0
        ? pick('Görev yok. Eklemek için: ork task add "<başlık>" --to <ajan>', 'No tasks. To add one: ork task add "<title>" --to <agent>')
        : result.tasks.map(formatTaskHuman).join('\n');
    writeSuccess(jsonMode, requestId, result, human);
    return 0;
  }
  if (action === 'done' || action === 'cancel') {
    rejectExtraPositionals(positionals, 2);
    const id = requirePositional(positionals, 1, 'taskId');
    assertTaskWriter(action);
    if (action === 'done') {
      const result = withContext((ctx) => finishTask(ctx, OPERATOR_CALLER, id, requestId));
      const head = result.alreadyDone
        ? pick(`${result.task.id} zaten bitmiş.`, `${result.task.id} was already done.`)
        : pick(`${result.task.id} bitti.`, `${result.task.id} is done.`);
      writeSuccess(jsonMode, requestId, result, [head, ...formatTaskDeliveries(result.deliveries)].join('\n'));
      return 0;
    }
    const result = withContext((ctx) => cancelTask(ctx, OPERATOR_CALLER, id, requestId));
    const head = result.alreadyCancelled
      ? pick(`${result.task.id} zaten iptal.`, `${result.task.id} was already cancelled.`)
      : pick(`${result.task.id} iptal edildi.`, `${result.task.id} is cancelled.`);
    const blocked =
      result.blockedDependents.length > 0
        ? [
            pick(
              `Ona bağlı görevler bekliyor (kendiliğinden başlamaz): ${result.blockedDependents.join(', ')}`,
              `Tasks after it keep waiting (they will not start by themselves): ${result.blockedDependents.join(', ')}`,
            ),
          ]
        : [];
    writeSuccess(jsonMode, requestId, result, [head, ...blocked, ...formatTaskDeliveries(result.deliveries)].join('\n'));
    return 0;
  }
  if (action !== 'add') {
    throw new OrknexError(
      'VALIDATION_ERROR',
      pick('Kullanım: ork task [list | add "<başlık>" --to <ajan> | done <görev> | cancel <görev>]', 'Usage: ork task [list | add "<title>" --to <agent> | done <task> | cancel <task>]'),
    );
  }

  rejectExtraPositionals(positionals, 2);
  const to = requireStringFlag(flags, 'to');
  const bodyText = getStringFlag(flags, 'body');
  const bodyFile = getStringFlag(flags, 'body-file');
  if (bodyText !== undefined && bodyFile !== undefined) {
    throw new OrknexError('VALIDATION_ERROR', 'Use either --body or --body-file, not both');
  }
  const afterRaw = getStringFlag(flags, 'after');
  const after = afterRaw === undefined ? [] : afterRaw.split(',').map((s) => s.trim()).filter((s) => s.length > 0);
  assertTaskWriter('add');
  const maxBytes = withContext((ctx) => ctx.config.limits.maxMessageBytes);
  let body = bodyFile !== undefined ? readTaskBodyFile(bodyFile, maxBytes) : bodyText;
  let title = positionals[1];
  if (title === undefined) {
    if (jsonMode || process.stdin.isTTY !== true) {
      throw new OrknexError('VALIDATION_ERROR', 'Missing required argument <title>');
    }
    // The menu runs `task add --to <agent>` and the title (and an optional body) is asked here.
    const asked = await withPrompt(async (nextLine) => {
      process.stdout.write(`${pick('Görevin başlığı ne olsun? (tek satır)', 'What is the task title? (one line)')}\n`);
      const line = await nextLine();
      if (line === null || line.trim().length === 0) {
        return null;
      }
      process.stdout.write(
        `${pick('Ajan ne yapsın? Ayrıntıyı yaz; bitirmek için boş satırda Enter (gerekmiyorsa hemen Enter).', 'What should the agent do? Type the details; press Enter on an empty line to finish (or right away to skip).')}\n`,
      );
      const details = await readBlock(nextLine);
      return details === null ? null : { title: line, body: details };
    });
    if (asked === null) {
      writeSuccess(jsonMode, requestId, { added: false }, pick('Görev eklenmedi.', 'No task was added.'));
      return 0;
    }
    title = asked.title;
    body = body ?? asked.body;
  }
  const taskTitle = title;
  const taskBody = body;
  const result = withContext((ctx) =>
    addTask(ctx, OPERATOR_CALLER, { title: taskTitle, to, after, ...(taskBody !== undefined ? { body: taskBody } : {}) }, requestId),
  );
  const head =
    result.task.status === 'waiting'
      ? pick(
          `${result.task.id} eklendi; şunlar bitince ${result.task.agentName ?? to} ajanına gönderilecek: ${result.task.dependsOn.filter((d) => d.status !== 'done').map((d) => d.id).join(', ')}`,
          `${result.task.id} added; it goes to ${result.task.agentName ?? to} once these are done: ${result.task.dependsOn.filter((d) => d.status !== 'done').map((d) => d.id).join(', ')}`,
        )
      : pick(`${result.task.id} eklendi.`, `${result.task.id} added.`);
  writeSuccess(
    jsonMode,
    requestId,
    result,
    [head, ...formatTaskDeliveries(result.deliveries), pick(`Bitince: ork task done ${result.task.id}`, `When it is finished: ork task done ${result.task.id}`)].join('\n'),
  );
  return 0;
}

/** Reads a secret from the terminal without echoing it. */
function promptHidden(question: string): Promise<string> {
  const stdin = process.stdin;
  if (stdin.isTTY !== true) {
    return Promise.reject(
      new OrknexError('VALIDATION_ERROR', pick('Token yalnızca terminalden girilebilir.', 'The token can only be typed in a terminal.')),
    );
  }
  return new Promise((resolve, reject) => {
    let value = '';
    const finish = (): void => {
      stdin.off('data', onData);
      stdin.setRawMode(false);
      stdin.pause();
      process.stderr.write('\n');
    };
    const onData = (chunk: string): void => {
      for (const char of chunk) {
        if (char === '\r' || char === '\n') {
          finish();
          resolve(value.trim());
          return;
        }
        if (char === '\u0003' || char === '\u0004') {
          finish();
          reject(new OrknexError('VALIDATION_ERROR', pick('Kurulum iptal edildi.', 'Setup cancelled.')));
          return;
        }
        if (char === '\u007f' || char === '\b') {
          value = value.slice(0, -1);
        } else if (char >= ' ') {
          value += char;
        }
      }
    };
    stdin.setRawMode(true);
    process.stderr.write(question);
    stdin.setEncoding('utf8');
    stdin.on('data', onData);
    stdin.resume();
  });
}

function formatTelegramStatusHuman(res: TelegramStatus): string {
  if (!res.enabled) {
    return pick(
      'Telegram bildirimi KAPALI. Kurmak için: orknex telegram setup',
      'Telegram notifications are OFF. To set up: orknex telegram setup',
    );
  }
  const lines = [
    pick(
      'Telegram bildirimi AÇIK (sadece giden). Mesajlar "ork ui" açıkken gider.',
      'Telegram notifications are ON (outbound only). Messages are sent while "ork ui" is running.',
    ),
  ];
  if (!res.configured) {
    lines.push(
      pick(
        '  telegram.env okunamıyor: orknex telegram setup ile yeniden kur.',
        '  telegram.env cannot be read: set it up again with orknex telegram setup.',
      ),
    );
  }
  lines.push(`  ${pick('Bekleyen bildirim', 'Pending notifications')}: ${res.pending}`);
  if (res.lastError !== null) {
    lines.push(`  ${pick('Son hata', 'Last error')}: ${res.lastError}`);
  }
  return lines.join('\n');
}

async function runTelegram(
  action: string,
  chatIdFlag: string | undefined,
  jsonMode: boolean,
  requestId: string,
): Promise<number> {
  if (action !== 'setup' && action !== 'test' && action !== 'off' && action !== 'status') {
    throw new OrknexError(
      'VALIDATION_ERROR',
      pick('Kullanım: ork telegram setup|test|off|status', 'Usage: ork telegram setup|test|off|status'),
    );
  }
  if (chatIdFlag !== undefined) {
    if (action !== 'setup') {
      throw new OrknexError(
        'VALIDATION_ERROR',
        pick('--chat-id yalnızca "telegram setup" ile kullanılır', '--chat-id is only used with "telegram setup"'),
      );
    }
    assertTelegramChatId(chatIdFlag);
  }
  // Same guard as `mode`: an agent must never redirect or silence the operator's notifications.
  const command = `telegram ${action}`;
  assertOperatorShell(command);
  assertNotInsideOrknexTmux(command, loadConfig().tmuxSocket);
  withContext((ctx) => assertHumanTerminal(command, ctx.config.tmuxSocket, ctx, { requireTerminal: true }));

  if (action === 'status') {
    const status = withContext(telegramStatus);
    writeSuccess(jsonMode, requestId, status, formatTelegramStatusHuman(status));
    return 0;
  }
  if (action === 'off') {
    withContext((ctx) => disableTelegram(ctx, requestId));
    writeSuccess(
      jsonMode,
      requestId,
      { enabled: false },
      pick('Telegram bildirimi kapatıldı, token silindi.', 'Telegram notifications are off and the token was deleted.'),
    );
    return 0;
  }
  if (action === 'test') {
    const creds = withContext((ctx) => readTelegramCredentials(ctx.home));
    await sendTelegramText(httpsTelegramTransport, creds, telegramTestText());
    writeSuccess(jsonMode, requestId, { sent: true }, pick('Deneme mesajı gönderildi; telefonuna bak.', 'Test message sent; check your phone.'));
    return 0;
  }
  const token = await promptHidden(
    pick('BotFather\'ın verdiği token (ekranda görünmez), sonra Enter: ', 'The token from BotFather (it stays hidden), then Enter: '),
  );
  assertTelegramToken(token);
  let chatId = chatIdFlag;
  if (chatId === undefined) {
    const code = generatePairingCode();
    process.stderr.write(
      pick(
        `Telegram'da kendi botunu aç, Start'a bas ve şu kodu yaz: ${code}\n(2 dakika bekleniyor)\n`,
        `Open your bot in Telegram, press Start and send this code: ${code}\n(waiting 2 minutes)\n`,
      ),
    );
    chatId = await pairTelegramChat(httpsTelegramTransport, token, code);
  }
  await withContextAsync((ctx) => enableTelegram(ctx, httpsTelegramTransport, { token, chatId }, requestId));
  writeSuccess(
    jsonMode,
    requestId,
    { enabled: true },
    pick(
      'Telegram bildirimi açıldı; telefonuna deneme mesajı gitti. Bildirimler "ork ui" açıkken gider.',
      'Telegram notifications are on; a test message went to your phone. They are sent while "ork ui" is running.',
    ),
  );
  return 0;
}

/** True in the operator's own shell; agents' shells carry identity env or run inside orknex tmux. */
function isOperatorShell(tmuxSocket: string): boolean {
  try {
    assertOperatorShell('notify');
    assertNotInsideOrknexTmux('notify', tmuxSocket);
    return true;
  } catch {
    return false;
  }
}

/**
 * Best-effort, time-limited send of queued notifications after an operator command. Skipped for
 * anything an agent runs (including `evren-key`, which Codex calls) and without a human terminal.
 */
async function flushAfterCommand(command: string | undefined): Promise<void> {
  if (command === undefined || ['evren-key', 'telegram', 'init', 'ui', 'role-deliver', 'help', '--help', '-h'].includes(command)) {
    return;
  }
  try {
    await withContextAsync(async (ctx) => {
      if (ctx.config.notifications.telegram?.enabled !== true || !hasDueNotifications(ctx)) {
        return;
      }
      assertHumanTerminal('notify', ctx.config.tmuxSocket, ctx, { requireTerminal: true });
      if (isOperatorShell(ctx.config.tmuxSocket)) {
        await flushTelegramOutbox(ctx, httpsTelegramTransport);
      }
    });
  } catch {
    // Notifications never change a command's outcome.
  }
}

/**
 * The interactive menu (bare `ork`) opens only where the human types: a real terminal that is not
 * inside any agent session, the root orchestrator's included. Otherwise bare `ork` prints the help.
 * Its actions are separate CLI processes, so each command's own guard still applies.
 */
function menuCanOpen(): boolean {
  if (process.stdin.isTTY !== true || process.stdout.isTTY !== true) {
    return false;
  }
  try {
    assertOperatorShell('menu');
    // Before the first `ork <cli>` there is no config, and so no agent to be inside of.
    const configured = fs.existsSync(path.join(resolveOrknexHome(), 'config.json'));
    const socket = configured ? loadConfig().tmuxSocket : 'orknex';
    assertNotInsideOrknexTmux('menu', socket);
    if (configured) {
      withContext((ctx) => assertHumanTerminal('menu', socket, ctx, { requireTerminal: true, refuseRoot: true }));
    }
    return true;
  } catch {
    return false;
  }
}

function formatApprovalsHuman(pending: readonly PendingApproval[]): string {
  if (pending.length === 0) {
    return pick('Onay bekleyen ajan yok.', 'No agent is waiting for approval.');
  }
  return pending
    .map((p) => {
      const head = `■ ${p.name} (${p.cli}) ${pick('onay bekliyor', 'waiting for approval')}`;
      const tail =
        p.code !== null
          ? `${pick('Onayla', 'Approve')}:  orknex approve ${p.name} --code ${p.code}\n${pick('Reddet', 'Deny')}:  orknex approve ${p.name} --code ${p.code} --deny`
          : pick(
              `Bu soru buradan cevaplanamaz (${p.reason ?? 'bilinmiyor'}): orknex attach ${p.name}`,
              `This prompt cannot be answered from here (${p.reason ?? 'unknown'}): orknex attach ${p.name}`,
            );
      const advice = `  ${p.explanation.summary}\n  ${p.explanation.risk}`;
      return stripTerminalControls(`${head}\n${advice}\n${p.prompt.split('\n').map((l) => `  │ ${l}`).join('\n')}\n${tail}`);
    })
    .join('\n\n');
}

function withContext<T>(fn: (ctx: OrknexContext) => T): T {
  const ctx = createContext();
  try {
    return fn(ctx);
  } finally {
    ctx.close();
  }
}

async function withContextAsync<T>(fn: (ctx: OrknexContext) => Promise<T>): Promise<T> {
  const ctx = createContext();
  try {
    return await fn(ctx);
  } finally {
    ctx.close();
  }
}

const GO_CLI_ALIASES = new Set(['claude', 'codex', 'gemini', 'agy', 'grok', 'muse', 'evren']);

/**
 * `orknex evren-key`: the Codex provider `auth.command` of evren agents. Writes ONLY the Evren API key
 * to stdout (Codex uses it as the bearer token) so the key never sits in argv, env, rules or logs.
 * Refuses a terminal stdout so it cannot be echoed by accident; errors are one non-secret stderr line.
 * No audit entry and no logging: nothing here may ever record the key.
 */
/**
 * Inside an orknex pane only an `evren` agent may fetch the key: its Codex runs `orknex evren-key` as the
 * provider `auth.command` from that pane's process tree. Every other agent pane is refused (process ancestry).
 * Limit (documented): the evren agent's own shell commands share that tree and are not told apart.
 * Fail closed: no config means no way to know the pane layout, and a process with no orknex pane above it
 * counts as the operator only when it has a controlling terminal that is not an orknex pane's (a worker's
 * double-forked or setsid process has none).
 */
function evrenKeyPaneRefusal(): string | null {
  const home = resolveOrknexHome();
  if (!fs.existsSync(path.join(home, 'config.json'))) {
    return 'could not verify where it runs (no orknex config in ORKNEX_HOME)';
  }
  let session: string | undefined;
  try {
    const { sessionByPid, sessionByTty } = listOrknexPanes('evren-key', loadConfig(home).tmuxSocket);
    session = ancestorPaneSession(sessionByPid);
    if (session === undefined) {
      const tty = (runQuiet(psBinary(), ['-o', 'tty=', '-p', String(process.pid)]) ?? '').trim();
      if (tty.length === 0 || tty === '??' || tty === '?') {
        return 'could not verify that it runs in your own terminal or an evren agent session';
      }
      session = sessionByTty.get(tty.replace(/^\/dev\//, ''));
      if (session === undefined) {
        return null;
      }
    }
  } catch {
    return 'could not verify where it runs (orknex config or panes unreadable)';
  }
  let cli: string | undefined;
  try {
    cli = liveAgentCliForSession(home, session);
  } catch {
    cli = undefined;
  }
  return cli === 'evren' ? null : 'refusing to run inside an orknex agent session that is not an evren agent';
}

function runEvrenKey(extraArgs: readonly string[]): number {
  const fail = (message: string): number => {
    process.stderr.write(`orknex evren-key: ${message}\n`);
    return 1;
  };
  if (extraArgs.length > 0) {
    return fail('takes no arguments');
  }
  if (process.stdout.isTTY === true) {
    return fail('refusing to write the key to a terminal (it is read by Codex through a pipe)');
  }
  if (
    process.env.ORKNEX_AGENT_ID !== undefined ||
    process.env.ORKNEX_SESSION_TOKEN !== undefined ||
    process.env.ORKNEX_MCP_ENV_FILE !== undefined
  ) {
    return fail('refusing to run inside a shell that carries an orknex agent identity');
  }
  const paneRefusal = evrenKeyPaneRefusal();
  if (paneRefusal !== null) {
    return fail(paneRefusal);
  }
  let key: string;
  try {
    key = readEvrenApiKey();
  } catch (err) {
    return fail(err instanceof OrknexError ? err.message : 'could not read the Evren env file');
  }
  process.stdout.write(key);
  return 0;
}

function pickNextAutoAgentName(db: OrknexContext['db'], prefix = 'orkagent'): string {
  const rows = db
    .prepare("SELECT name FROM agents WHERE status NOT IN ('stopped', 'dead') AND name LIKE ?")
    .all(`${prefix}%`) as Array<{ name: string }>;
  const existing = new Set(rows.map((r) => r.name));
  let idx = 1;
  while (existing.has(`${prefix}${idx}`)) {
    idx += 1;
  }
  return `${prefix}${idx}`;
}

/**
 * A command started by the menu speaks the menu's language and keeps JSON log lines off the screen.
 * The variable is dropped at once so agents and tmux servers started from here never inherit it.
 * Otherwise the saved menu language applies (the locale's language when none was chosen: Turkish for tr*, else English).
 */
function applyHumanOutputSettings(quietStderr = false): void {
  const menuLanguage = process.env.ORKNEX_MENU_LANG;
  delete process.env.ORKNEX_MENU_LANG;
  if (quietStderr) {
    setStderrLogging(false);
  }
  if (menuLanguage === 'tr' || menuLanguage === 'en') {
    setStderrLogging(false);
    setUiLanguage(menuLanguage);
    return;
  }
  try {
    setUiLanguage(loadConfig().language ?? languageFromEnv(process.env));
  } catch {
    // No config yet (or an unreadable one, which the command itself reports).
  }
}

async function run(): Promise<number> {
  const rawArgs = process.argv.slice(2);
  const requestId = generateRequestId();
  let jsonMode = hasJsonFlag(rawArgs);
  const invokedAsOrk =
    path.basename(process.argv[1] ?? '').replace(/\.(?:js|ts|mjs|cjs)$/, '') === 'ork';
  const activeHelpText = (): string => (invokedAsOrk ? orkHelp() : orknexHelp());

  const firstArg = rawArgs[0];
  if (firstArg === 'evren-key') {
    return runEvrenKey(rawArgs.slice(1));
  }
  if (firstArg === '--version' || firstArg === '-v') {
    // dist/cli.js sits one level below the package root, next to package.json in the published package.
    const pkg: unknown = JSON.parse(
      fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'package.json'), 'utf8'),
    );
    const version = typeof pkg === 'object' && pkg !== null && 'version' in pkg ? String(pkg.version) : 'unknown';
    process.stdout.write(`${version}\n`);
    return 0;
  }
  // `ork` human output stays free of JSON log lines (the log file keeps every line); `orknex` and --json are unchanged.
  applyHumanOutputSettings(invokedAsOrk && !jsonMode);
  if (rawArgs.length === 0 && menuCanOpen()) {
    const { runMenu } = await import('./menu.js');
    return runMenu(fileURLToPath(import.meta.url));
  }
  if (
    rawArgs.length === 0 ||
    firstArg === '--help' ||
    firstArg === '-h' ||
    firstArg === 'help'
  ) {
    process.stdout.write(activeHelpText());
    return 0;
  }

  let command: string;
  let restArgs: string[];

  if (invokedAsOrk && firstArg !== undefined && GO_CLI_ALIASES.has(firstArg)) {
    command = 'go';
    restArgs = rawArgs;
  } else {
    if (firstArg === undefined || firstArg.startsWith('-')) {
      writeError(
        jsonMode,
        requestId,
        new OrknexError('VALIDATION_ERROR', `Expected a command before option: ${firstArg ?? ''}`),
      );
      return 1;
    }
    command = firstArg;
    restArgs = rawArgs.slice(1);
  }

  try {
    const { flags, positionals, pairs, lists } = parseCommandArgs(command, restArgs);
    jsonMode = getBooleanFlag(flags, 'json');
    if (getBooleanFlag(flags, 'help')) {
      process.stdout.write(commandHelpText(command, activeHelpText()));
      return 0;
    }

    switch (command) {
      case 'go': {
        assertNotWorkerShell('go');
        rejectExtraPositionals(positionals, 2);
        let rawCli = 'claude';
        let explicitName: string | undefined;

        if (positionals.length >= 1) {
          const candidateCli = positionals[0]!;
          if (!GO_CLI_ALIASES.has(candidateCli)) {
            throw new OrknexError(
              'VALIDATION_ERROR',
              `Unknown CLI "${candidateCli}". Usage: ork claude [name] | ork codex [name] | ork gemini [name] | ork grok [name] | ork muse [name] | ork evren [name] [--model <id>]`,
            );
          }
          rawCli = candidateCli;
          explicitName = positionals[1];
        }

        const cli = rawCli === 'agy' ? 'gemini' : rawCli;
        const targetDir = getStringFlag(flags, 'cwd') ?? process.cwd();
        const worktreeFlag = getBooleanFlag(flags, 'worktree') || getBooleanFlag(flags, 'wt');
        const worktreeBranch = getStringFlag(flags, 'worktree-branch');
        const worktreeValue = worktreeBranch ?? (worktreeFlag ? true : undefined);
        const noAttach = getBooleanFlag(flags, 'no-attach');
        const model = getStringFlag(flags, 'model');
        const role = getStringFlag(flags, 'role');

        const goResult = startForOperator(
          requestId,
          {
            targetDir,
            cli,
            ...(explicitName !== undefined ? { name: explicitName } : {}),
            ...(model !== undefined ? { model } : {}),
            ...(role !== undefined ? { role } : {}),
            ...(worktreeValue !== undefined ? { worktree: worktreeValue } : {}),
          },
          () => undefined,
        );

        if (jsonMode || noAttach) {
          writeSuccess(jsonMode, requestId, goResult.started, formatStartHuman(goResult.started));
          return 0;
        }
        return attachToStarted(goResult, requestId);
      }

      case 'issue': {
        return await runIssue(positionals, flags, jsonMode, requestId);
      }
      case 'init': {
        rejectExtraPositionals(positionals, 0);
        const targetCwd = getStringFlag(flags, 'cwd') ?? process.cwd();
        assertTmuxVersion(pick('tr', 'en') as TmuxHintLang);
        const home = resolveOrknexHome();
        const result = initOrknexHome(home, targetCwd);
        const db = openDatabase(result.home);
        try {
          writeAuditLog(db, {
            requestId,
            callerId: OPERATOR_CALLER.id,
            action: 'init',
            targetId: result.home,
            outcome: 'ok',
            meta: {
              created: result.created,
              cwd: targetCwd,
            },
          });
        } finally {
          db.close();
        }
        writeSuccess(
          jsonMode,
          requestId,
          result,
          `${pick(`Orknex klasörü hazır: ${result.home} (ayar dosyası: ${result.configPath}, ${result.created ? 'yeni oluşturuldu' : 'zaten vardı'})`, `Orknex home is ready: ${result.home} (config: ${result.configPath}, ${result.created ? 'newly created' : 'already existed'})`)}${onPath('tmux') ? '' : `\n${tmuxMissingMessage(pick('tr', 'en') as TmuxHintLang)}`}`,
        );
        return 0;
      }

      case 'start': {
        assertNotWorkerShell('start');
        rejectExtraPositionals(positionals, 0);
        const cwd = requireStringFlag(flags, 'cwd');
        const cli = getStringFlag(flags, 'cli');
        const name = getStringFlag(flags, 'name');
        const idempotencyKey = getStringFlag(flags, 'idempotency-key');
        const worktreeFlag = getBooleanFlag(flags, 'worktree');
        const worktreeBranch = getStringFlag(flags, 'worktree-branch');
        const model = getStringFlag(flags, 'model');
        const role = getStringFlag(flags, 'role');
        const worktreeValue = worktreeBranch ?? (worktreeFlag ? true : undefined);
        const readOnly = getBooleanFlag(flags, 'read-only');
        const webDomainsFlag = getStringFlag(flags, 'web-domains');
        const webDomains =
          webDomainsFlag !== undefined
            ? webDomainsFlag.split(',').map((d) => d.trim()).filter((d) => d.length > 0)
            : undefined;

        const result = withContext((ctx) => {
          const started = startAgent(
            ctx,
            OPERATOR_CALLER,
            {
              cwd,
              ...(role !== undefined ? { role } : {}),
              ...(cli !== undefined ? { cli } : {}),
              ...(name !== undefined ? { name } : {}),
              ...(idempotencyKey !== undefined ? { idempotencyKey } : {}),
              ...(model !== undefined ? { model } : {}),
              ...(worktreeValue !== undefined ? { worktree: worktreeValue } : {}),
              ...(readOnly ? { readOnly: true } : {}),
              ...(webDomains !== undefined ? { webDomains } : {}),
            },
            requestId,
          );
          if ((started.role !== undefined || started.notesMessageId !== undefined) && !started.deduplicated) {
            spawnRoleDelivery(fileURLToPath(import.meta.url), ctx.home, started.agentId, started.role === undefined ? started.notesMessageId : undefined);
          }
          return started;
        });
        writeSuccess(jsonMode, requestId, result, formatStartHuman(result));
        return 0;
      }

      case 'list': {
        rejectExtraPositionals(positionals, 0);
        const includeStopped =
          getBooleanFlag(flags, 'include-stopped') || getBooleanFlag(flags, 'all');
        const limit = parseOptionalIntFlag(flags, 'limit');
        const result = withContext((ctx) => {
          return listAgents(
            ctx,
            OPERATOR_CALLER,
            {
              includeStopped,
              ...(limit !== undefined ? { limit } : {}),
            },
            requestId,
            { skipReconcile: getBooleanFlag(flags, 'no-reconcile') },
          );
        });
        writeSuccess(jsonMode, requestId, result, formatListHuman(result));
        return 0;
      }

      case 'status': {
        rejectExtraPositionals(positionals, 0);
        const watch = getBooleanFlag(flags, 'watch');
        const includeStopped =
          getBooleanFlag(flags, 'include-stopped') || getBooleanFlag(flags, 'all');
        const intervalSec = parseOptionalIntFlag(flags, 'interval') ?? 2;
        if (intervalSec < 1 || intervalSec > 60) {
          throw new OrknexError('VALIDATION_ERROR', 'status --interval must be between 1 and 60');
        }

        const fetchStatus = (): ListAgentsResult =>
          withContext((ctx) => {
            // The operator's history clean-up, if one is set: at most once a day (no-op by default).
            maybePruneExpired(ctx.db, ctx.config, ctx.now(), generateRequestId());
            const listed = listAgents(
              ctx,
              OPERATOR_CALLER,
              { includeStopped, limit: 50 },
              generateRequestId(),
              { skipAudit: watch },
            );
            // Additive operator-side field; the agent-facing agent_list output is not touched.
            const stuck = countStuckMessagesByAgent(ctx);
            return { agents: listed.agents.map((a) => ({ ...a, stuckMessages: stuck.get(a.id) ?? 0 })) };
          });

        // Read after fetchStatus, which first notices the sessions that disappeared.
        const resumable = (): number => withContext(countResumableAgents);

        if (!watch) {
          const result = fetchStatus();
          writeSuccess(jsonMode, requestId, result, formatStatusHuman(result, resumable()));
          return 0;
        }

        const renderTick = (): void => {
          const result = fetchStatus();
          if (jsonMode) {
            writeSuccess(true, generateRequestId(), result, '');
            return;
          }
          if (process.stdout.isTTY) {
            process.stdout.write('\x1b[2J\x1b[H');
          }
          process.stdout.write(`${formatStatusHuman(result, resumable())}\n`);
        };

        renderTick();
        await new Promise<void>((resolve) => {
          let stopped = false;
          let timer: ReturnType<typeof setTimeout> | undefined;

          const shutdown = (): void => {
            if (stopped) {
              return;
            }
            stopped = true;
            if (timer !== undefined) {
              clearTimeout(timer);
            }
            process.off('SIGINT', shutdown);
            process.off('SIGTERM', shutdown);
            resolve();
          };

          const scheduleNext = (): void => {
            if (stopped) {
              return;
            }
            timer = setTimeout(() => {
              if (stopped) {
                return;
              }
              try {
                renderTick();
              } catch (err) {
                if (jsonMode) {
                  writeError(true, generateRequestId(), err);
                } else {
                  const msg = err instanceof Error ? err.message : String(err);
                  process.stderr.write(`[watch error] ${msg}\n`);
                }
              }
              scheduleNext();
            }, intervalSec * 1000);
          };

          process.on('SIGINT', shutdown);
          process.on('SIGTERM', shutdown);
          scheduleNext();
        });
        return 0;
      }

      case 'send': {
        assertNotWorkerShell('send');
        rejectExtraPositionals(positionals, 0);
        const to = requireStringFlag(flags, 'to');
        const body = requireStringFlag(flags, 'body');
        const idempotencyKey = requireStringFlag(flags, 'idempotency-key');
        const result = withContext((ctx) => {
          return sendMessage(ctx, OPERATOR_CALLER, { to, body, idempotencyKey }, requestId);
        });
        writeSuccess(jsonMode, requestId, result, formatSendHuman(result));
        return 0;
      }

      case 'inbox': {
        rejectExtraPositionals(positionals, 0);
        const asAgent = getStringFlag(flags, 'as');
        const limit = parseOptionalIntFlag(flags, 'limit');
        // The operator inbox (and any --as inbox) is the human's: never readable from a worker pane.
        withContext((ctx) =>
          assertHumanTerminal(asAgent !== undefined ? 'inbox --as' : 'inbox', ctx.config.tmuxSocket, ctx, {
            rootNeedsManualMode: asAgent !== undefined,
            requireTerminal: true,
          }),
        );
        const result = withContext((ctx) =>
          inboxRead(
            ctx,
            OPERATOR_CALLER,
            limit !== undefined ? { limit } : {},
            requestId,
            asAgent !== undefined ? { asAgent } : undefined,
          ),
        );
        const withDelivery = withContext((ctx) => annotateInboxDelivery(ctx, result));
        writeSuccess(jsonMode, requestId, withDelivery, formatInboxHuman(withDelivery));
        return 0;
      }

      case 'search': {
        if (positionals.length !== 1 || positionals[0] === undefined) {
          throw new OrknexError('VALIDATION_ERROR', 'search needs exactly one text argument (quote it if it has spaces)');
        }
        const term = positionals[0];
        const limit = parseOptionalIntFlag(flags, 'limit');
        // Message bodies belong to the operator: never searchable from a worker pane.
        withContext((ctx) =>
          assertHumanTerminal('search', ctx.config.tmuxSocket, ctx, { requireTerminal: true }),
        );
        const hits = withContext((ctx) => searchMessages(ctx.db, term, limit));
        writeSuccess(
          jsonMode,
          requestId,
          { hits },
          hits.length === 0
            ? pick('Eşleşen mesaj yok.', 'No matching messages.')
            : hits
                .map((h) => stripTerminalControlsLine(`- ${h.createdAt} · ${h.from} → ${h.to} · ${h.id}: ${h.snippet}`))
                .join('\n'),
        );
        return 0;
      }

      case 'review': {
        rejectExtraPositionals(positionals, 1);
        const agent = requirePositional(positionals, 0, 'id|name');
        const comments = (pairs.get('comment') ?? []).map(([ref, text]) => ({ ref, text }));
        const interactive = getBooleanFlag(flags, 'interactive');
        if (interactive && (comments.length > 0 || jsonMode)) {
          throw new OrknexError('VALIDATION_ERROR', '--interactive cannot be combined with --comment or --json');
        }
        // Code is shown and a message to an agent may be sent: operator shell and a real terminal in every
        // mode (the plain view shows another agent's worktree too), checked before the target is resolved.
        assertOperatorShell('review');
        assertNotInsideOrknexTmux('review', loadConfig().tmuxSocket);
        withContext((ctx) => assertHumanTerminal('review', ctx.config.tmuxSocket, ctx, { requireTerminal: true }));
        if (comments.length > 0) {
          const sent = await withContextAsync((ctx) => sendReviewFeedback(ctx, agent, comments, requestId));
          writeSuccess(
            jsonMode,
            requestId,
            sent,
            `${sent.comments} ${pick('yorum', 'comment(s)')} → ${sent.send.toName}. ${formatSendHuman(sent.send)}`,
          );
          return 0;
        }
        const view = await withContextAsync((ctx) => loadReviewView(ctx.db, ctx.config, agent));
        const shown = renderReviewGutter(view.files);
        const extra = [
          ...(view.untracked.length > 0
            ? [pick(`Yeni, henüz izlenmeyen dosyalar (yorum yazılamaz): ${view.untracked.join(', ')}`, `New untracked files (cannot be commented): ${view.untracked.join(', ')}`)]
            : []),
          ...(view.truncated ? [pick('Not: değişiklik çok büyük, sadece başı gösteriliyor.', 'Note: the change is large; only the first part is shown.')] : []),
        ];
        if (!interactive) {
          writeSuccess(jsonMode, requestId, view, [shown || pick('Değişiklik yok.', 'No changes.'), ...extra].join('\n'));
          return 0;
        }
        process.stdout.write(`${[shown || pick('Değişiklik yok.', 'No changes.'), ...extra].join('\n')}\n\n`);
        const picked = await withPrompt(async (nextLine) => {
          const items: Array<{ ref: string; text: string }> = [];
          for (;;) {
            process.stdout.write(pick('Hangi satıra? dosya:satır (silinen satır için dosya:-satır; boş bırakırsan biter): ', 'Which line? path:line (path:-line for a removed line; empty to finish): '));
            const ref = await nextLine();
            if (ref === null) {
              return null;
            }
            if (ref.trim().length === 0) {
              return items;
            }
            process.stdout.write(pick('Yorumun: ', 'Your comment: '));
            const text = await nextLine();
            if (text === null) {
              return null;
            }
            try {
              resolveComments(view.files, [{ ref: ref.trim(), text }]);
              items.push({ ref: ref.trim(), text });
            } catch (err) {
              process.stdout.write(`${err instanceof Error ? err.message : String(err)}\n`);
            }
          }
        });
        if (picked === null || picked.length === 0) {
          process.stdout.write(`${pick('Gönderilecek yorum yok, hiçbir şey gönderilmedi.', 'No comments; nothing was sent.')}\n`);
          return 0;
        }
        const yes = await withPrompt(async (nextLine) => {
          process.stdout.write(`${pick(`${picked.length} yorum ${agent} ajanına gönderilsin mi? (e/h): `, `Send ${picked.length} comment(s) to ${agent}? (y/n): `)}`);
          const answer = (await nextLine())?.trim().toLowerCase();
          return answer === 'e' || answer === 'evet' || answer === 'y' || answer === 'yes';
        });
        if (!yes) {
          process.stdout.write(`${pick('Vazgeçildi, hiçbir şey gönderilmedi.', 'Cancelled; nothing was sent.')}\n`);
          return 0;
        }
        const sent = await withContextAsync((ctx) => sendReviewFeedback(ctx, agent, picked, requestId, view));
        process.stdout.write(`${sent.comments} ${pick('yorum', 'comment(s)')} → ${sent.send.toName}. ${formatSendHuman(sent.send)}\n`);
        return 0;
      }

      case 'ack': {
        rejectExtraPositionals(positionals, 0);
        const messageId = requireStringFlag(flags, 'message-id');
        const asAgent = getStringFlag(flags, 'as');
        withContext((ctx) =>
          assertHumanTerminal(asAgent !== undefined ? 'ack --as' : 'ack', ctx.config.tmuxSocket, ctx, { requireTerminal: true }),
        );
        const result = withContext((ctx) =>
          inboxAck(
            ctx,
            OPERATOR_CALLER,
            { messageId },
            requestId,
            asAgent !== undefined ? { asAgent } : undefined,
          ),
        );
        writeSuccess(
          jsonMode,
          requestId,
          result,
          `Acked message ${result.messageId} (alreadyAcked=${result.alreadyAcked})`,
        );
        return 0;
      }

      case 'screen': {
        assertNotWorkerShell('screen');
        const agent = requirePositional(positionals, 0, 'id|name');
        rejectExtraPositionals(positionals, 1);
        const lines = parseOptionalIntFlag(flags, 'lines');
        const passive = getBooleanFlag(flags, 'passive');
        const result = withContext((ctx) => {
          if (passive) {
            // Inspection-only read (the panel's read-only path): no dead marking, status write or audit row.
            return readAgentScreenReadOnly(ctx, { agent, ...(lines !== undefined ? { lines } : {}) });
          }
          return readAgentScreen(
            ctx,
            OPERATOR_CALLER,
            {
              agent,
              ...(lines !== undefined ? { lines } : {}),
            },
            requestId,
          );
        });
        writeSuccess(jsonMode, requestId, result, formatScreenHuman(result));
        return 0;
      }

      case 'approvals': {
        rejectExtraPositionals(positionals, 0);
        const pending = withContext((ctx) => {
          // The 6-hex code is a checksum of the prompt view, not an authorization secret. The local panel
          // shows it, and the same view is derivable from agent_screen. The security boundary is
          // assertHumanTerminal on approve.
          assertHumanTerminal('approvals', ctx.config.tmuxSocket, ctx, { rootNeedsManualMode: false, requireTerminal: true });
          return listPendingApprovals(ctx);
        });
        writeSuccess(jsonMode, requestId, pending, formatApprovalsHuman(pending));
        return 0;
      }

      case 'approve': {
        const agent = requirePositional(positionals, 0, 'id|name');
        rejectExtraPositionals(positionals, 1);
        const code = getStringFlag(flags, 'code');
        if (code === undefined) {
          throw new OrknexError('VALIDATION_ERROR', 'approve needs --code <code> from `orknex approvals`');
        }
        const decision = getBooleanFlag(flags, 'deny') ? 'deny' : 'approve';
        const result: OperatorApproveResult = withContext((ctx) => {
          assertHumanTerminal('approve', ctx.config.tmuxSocket, ctx, { requireTerminal: true });
          return operatorAnswerPrompt(ctx, OPERATOR_CALLER, { agent, decision, code }, requestId);
        });
        const verb =
          result.decision === 'approve' ? pick('onaylandı', 'approved') : pick('reddedildi', 'rejected');
        writeSuccess(
          jsonMode,
          requestId,
          result,
          result.promptGone === null
            ? `${result.name}: ${pick('tuş gönderildi ama sonuç doğrulanamadı (ekran okunamadı); orknex approvals ile kontrol et', 'the key was sent but the result could not be checked (screen unreadable); check with orknex approvals')}`
            : `${result.name}: ${verb}${result.promptGone ? '' : pick(' (soru ekranda hâlâ görünüyor; orknex approvals ile kontrol et)', ' (the question is still on screen; check with orknex approvals)')}`,
        );
        return 0;
      }

      case 'stop': {
        const stopReason = getStringFlag(flags, 'reason');
        if (stopReason !== undefined && !/^[a-z_]{1,32}$/.test(stopReason)) {
          throw new OrknexError('VALIDATION_ERROR', '--reason must match [a-z_]{1,32}');
        }
        assertNotWorkerShell('stop', { viaProcessAncestry: stopReason === 'terminal_closed' });
        const stopAll = getBooleanFlag(flags, 'all');
        if (stopAll) {
          if (positionals.length > 0) {
            throw new OrknexError(
              'VALIDATION_ERROR',
              'Cannot combine --all with a specific agent id or name',
            );
          }
          const result = withContext((ctx) => {
            return stopAllAgents(ctx, OPERATOR_CALLER, requestId);
          });
          writeSuccess(jsonMode, requestId, result, formatStopAllHuman(result));
          return 0;
        }

        const agent = requirePositional(positionals, 0, 'id|name');
        rejectExtraPositionals(positionals, 1);
        const reason = getStringFlag(flags, 'reason');
        if (reason !== undefined && !/^[a-z_]{1,32}$/.test(reason)) {
          throw new OrknexError('VALIDATION_ERROR', '--reason must match [a-z_]{1,32}');
        }
        const result = withContext((ctx) => {
          return stopAgent(ctx, OPERATOR_CALLER, { agent, ...(reason ? { reason } : {}) }, requestId);
        });
        writeSuccess(jsonMode, requestId, result, formatStopHuman(result));
        return 0;
      }

      case 'reconcile': {
        assertNotWorkerShell('reconcile');
        rejectExtraPositionals(positionals, 0);
        const result = withContext((ctx) => {
          return reconcileAndWake(ctx, requestId);
        });
        writeSuccess(jsonMode, requestId, result, formatReconcileHuman(result));
        return 0;
      }

      case 'attach': {
        const idOrName = requirePositional(positionals, 0, 'id|name');
        rejectExtraPositionals(positionals, 1);
        // Attaching gives the caller the agent's keyboard, so it is the operator's own terminal only.
        // Same guard as `resume`, minus assertNotInsideOrknexTmux: the menu attaches through a child
        // process that may itself run in the operator's pane (then manual mode is required as for resume).
        assertOperatorShell('attach');
        const attachTarget = withContext((ctx) => {
          assertHumanTerminal('attach', ctx.config.tmuxSocket, ctx, { requireTerminal: true });
          const agent = resolveAgent(ctx.db, idOrName, false);
          if (!agent) {
            throw new OrknexError('AGENT_NOT_FOUND', `Agent not found: ${idOrName}`);
          }
          if (agent.status === 'stopped' || agent.status === 'dead') {
            throw new OrknexError('AGENT_NOT_ACTIVE', `Agent is not active: ${agent.name}`);
          }
          if (!ctx.tmux.hasSession(agent.tmux_session)) {
            markAgentDead(ctx, agent, requestId, ctx.now().toISOString());
            throw new OrknexError('AGENT_NOT_ACTIVE', `Agent session is dead: ${agent.name}`);
          }
          return {
            agentId: agent.id,
            tmuxSocket: ctx.config.tmuxSocket,
            tmuxSession: agent.tmux_session,
          };
        });
        // Agents that came back through `resume` or started with --no-attach have no hook yet.
        armStopOnTerminalClose(attachTarget.tmuxSocket, attachTarget.tmuxSession, attachTarget.agentId);
        let exitCode = 1;
        try {
          exitCode = new RealTmuxClient(attachTarget.tmuxSocket).attachSession(attachTarget.tmuxSession);
        } finally {
          reconcileAgentAfterAttach(attachTarget.agentId, requestId);
        }
        return exitCode;
      }

      case 'audit': {
        assertNotWorkerShell('audit');
        rejectExtraPositionals(positionals, 0);
        const limit = parseOptionalIntFlag(flags, 'limit');
        if (limit !== undefined && (limit < 1 || limit > 1000)) {
          throw new OrknexError('VALIDATION_ERROR', 'audit --limit must be between 1 and 1000');
        }
        const data = withContext((ctx) => {
          return { entries: listAuditLogs(ctx.db, limit) };
        });
        writeSuccess(jsonMode, requestId, data, formatAuditHuman(data.entries));
        return 0;
      }

      case 'setup-agy':
      case 'setup-grok': {
        rejectExtraPositionals(positionals, 0);
        assertNotWorkerShell(command);
        const isGrok = command === 'setup-grok';
        const auditAction = isGrok ? 'setup_grok' : 'setup_agy';
        const remove = getBooleanFlag(flags, 'remove');
        const result = withContext((ctx) => {
          try {
            const setupOpts = {
              binary: loadCliRule(isGrok ? 'grok' : 'gemini', ctx.home).binary,
              nodePath: ctx.nodePath,
              mcpEntry: ctx.mcpScriptPath,
              remove,
            };
            const res = isGrok ? setupGrokMcp(setupOpts) : setupAgyMcp(setupOpts);
            if (isGrok) {
              setGrokMcpRegistered(ctx.home, res.registered);
            } else {
              setAgyMcpRegistered(ctx.home, res.registered);
            }
            writeAuditLog(ctx.db, {
              requestId,
              callerId: OPERATOR_CALLER.id,
              action: auditAction,
              targetId: res.server,
              outcome: 'ok',
              meta: { action: res.action, registered: res.registered, ranArgs: res.ranArgs },
            });
            return res;
          } catch (err) {
            writeAuditLog(ctx.db, {
              requestId,
              callerId: OPERATOR_CALLER.id,
              action: auditAction,
              targetId: 'orknex',
              outcome: 'error',
              errorCode: err instanceof OrknexError ? err.code : 'INTERNAL_ERROR',
              meta: { remove },
            });
            throw err;
          }
        });
        writeSuccess(
          jsonMode,
          requestId,
          result,
          isGrok
            ? formatSetupGlobalMcpHuman(result, 'grok', 'grok')
            : formatSetupGlobalMcpHuman(result, 'agy', 'gemini'),
        );
        return 0;
      }

      case 'resume': {
        const all = getBooleanFlag(flags, 'all');
        rejectExtraPositionals(positionals, all ? 0 : 1);
        const target = all ? { all: true as const } : { agent: requirePositional(positionals, 0, 'id|name') };
        // Same guard as `mode`: an agent must never bring agents (and their permissions) back.
        assertOperatorShell('resume');
        assertNotInsideOrknexTmux('resume', loadConfig().tmuxSocket);
        withContext((ctx) => assertHumanTerminal('resume', ctx.config.tmuxSocket, ctx, { requireTerminal: true }));
        const result = withContext((ctx) => resumeAgents(ctx, OPERATOR_CALLER, target, requestId));
        writeSuccess(jsonMode, requestId, result, formatResumeHuman(result));
        return 0;
      }

      case 'worktrees': {
        rejectExtraPositionals(positionals, 1);
        const sub = positionals[0];
        const onlyPaths = lists.get('path');
        if (onlyPaths !== undefined && sub !== 'clean') {
          throw new OrknexError('VALIDATION_ERROR', pick('--path sadece "worktrees clean" ile kullanılır.', '--path only works with "worktrees clean".'));
        }
        if (sub === undefined) {
          // Read-only: fine anywhere, like `status`.
          const result = withContext((ctx) => listAgentWorktrees(ctx));
          writeSuccess(jsonMode, requestId, result, formatWorktreesHuman(result));
          return 0;
        }
        if (sub !== 'clean') {
          throw new OrknexError('VALIDATION_ERROR', pick('Kullanım: ork worktrees [clean [--path <yol> ...]]', 'Usage: ork worktrees [clean [--path <path> ...]]'));
        }
        // Same guard as `resume`: deleting folders and branches is the operator's call, never an agent's.
        assertOperatorShell('worktrees clean');
        assertNotInsideOrknexTmux('worktrees clean', loadConfig().tmuxSocket);
        withContext((ctx) => assertHumanTerminal('worktrees clean', ctx.config.tmuxSocket, ctx, { requireTerminal: true }));
        const result = withContext((ctx) =>
          cleanAgentWorktrees(ctx, OPERATOR_CALLER.id, requestId, onlyPaths !== undefined ? { onlyPaths } : {}),
        );
        writeSuccess(jsonMode, requestId, result, formatWorktreeCleanHuman(result));
        return 0;
      }

      case 'usage': {
        rejectExtraPositionals(positionals, 0);
        const now = new Date();
        const rows = withContext((ctx) => loadUsageRows(ctx.db, now));
        const report = await new UsageReader().read(rows, now);
        writeSuccess(jsonMode, requestId, report, formatUsageHuman(report));
        return 0;
      }

      case 'roles': {
        return await runRoles(positionals, jsonMode, requestId);
      }

      case 'task': {
        return await runTask(positionals, flags, jsonMode, requestId);
      }

      case 'note': {
        return runNote(positionals, jsonMode, requestId);
      }

      case 'role-deliver': {
        rejectExtraPositionals(positionals, 2);
        await deliverRole(requirePositional(positionals, 0, 'agentId'), positionals[1]);
        return 0;
      }

      case 'mode': {
        rejectExtraPositionals(positionals, 2);
        const [roleArg, modeArg] = positionals;
        if (roleArg === undefined) {
          const modes = withContext((ctx) => ctx.config.permissions.claudeMode ?? DEFAULT_CLAUDE_MODE);
          writeSuccess(jsonMode, requestId, modes, formatModeHuman(modes));
          return 0;
        }
        const role = MODE_ROLES.get(roleArg);
        const mode = modeArg === undefined ? undefined : MODE_VALUES.get(modeArg);
        if (role === undefined || mode === undefined) {
          throw new OrknexError(
            'VALIDATION_ERROR',
            pick(
              'Kullanım: ork mode <ana|yardimci> <sor|otomatik> (ana = senin açtığın ajan, yardımcı = bir ajanın açtığı; sor = her komutta sorar, otomatik = Claude Code otomatik modu)',
              'Usage: ork mode <root|child> <manual|auto> (root = started by you, child = started by an agent; manual = ask, auto = Claude Code auto mode)',
            ),
          );
        }
        // Same guard as the other operator-only settings: an agent must never loosen its own or a sibling's approvals.
        assertOperatorShell('mode');
        assertNotInsideOrknexTmux('mode', loadConfig().tmuxSocket);
        withContext((ctx) => assertHumanTerminal('mode', ctx.config.tmuxSocket, ctx, { requireTerminal: true }));
        const modes = withContext((ctx) => {
          const result = setClaudeMode(ctx.home, role, mode);
          writeAuditLog(ctx.db, {
            requestId,
            callerId: OPERATOR_CALLER.id,
            action: 'mode_change',
            targetId: role,
            outcome: 'ok',
            meta: { mode, previous: result.previous },
          });
          return result.modes;
        });
        writeSuccess(
          jsonMode,
          requestId,
          modes,
          `${formatModeHuman(modes)}\n${pick('Yeni açılan ajanlarda geçerli; açık olanlar değişmez.', 'Applies to agents started from now on; open ones do not change.')}`,
        );
        return 0;
      }

      case 'retention': {
        rejectExtraPositionals(positionals, 1);
        const [arg] = positionals;
        const describe = (days: number | null): string =>
          days === null
            ? pick('Geçmiş kayıtlar: hep saklanıyor (hiçbir şey silinmiyor).', 'History: kept forever (nothing is deleted).')
            : pick(
                `Geçmiş kayıtlar: ${days} günden eski olanlar siliniyor (okunmamış mesajlar hiç silinmez).`,
                `History: entries older than ${days} days are deleted (unread messages never are).`,
              );
        if (arg === undefined) {
          const days = withContext((ctx) => retentionDays(ctx.config));
          writeSuccess(jsonMode, requestId, { days }, describe(days));
          return 0;
        }
        const forever = ['hep', 'forever', 'off', 'kapat'].includes(arg.toLowerCase());
        const parsed = /^\d{1,4}$/.test(arg) ? Number(arg) : Number.NaN;
        if (!forever && !(parsed >= RETENTION_MIN_DAYS && parsed <= RETENTION_MAX_DAYS)) {
          throw new OrknexError(
            'VALIDATION_ERROR',
            pick(
              `Kullanım: ork retention <${RETENTION_MIN_DAYS}-${RETENTION_MAX_DAYS} gün> | hep`,
              `Usage: ork retention <${RETENTION_MIN_DAYS}-${RETENTION_MAX_DAYS} days> | forever`,
            ),
          );
        }
        const days = forever ? null : parsed;
        // Deleting history is the operator's call: an agent must not erase the record of what it did.
        assertOperatorShell('retention');
        assertNotInsideOrknexTmux('retention', loadConfig().tmuxSocket);
        withContext((ctx) => assertHumanTerminal('retention', ctx.config.tmuxSocket, ctx, { requireTerminal: true }));
        const result = withContext((ctx) => {
          setRetentionDays(ctx.home, days);
          writeAuditLog(ctx.db, {
            requestId,
            callerId: OPERATOR_CALLER.id,
            action: 'retention_change',
            outcome: 'ok',
            meta: { days },
          });
          const pruned = days === null ? null : pruneExpired(ctx.db, days, ctx.now());
          return { days, pruned };
        });
        const removed =
          result.pruned === null
            ? ''
            : `\n${pick(
                `Şimdi silinen: ${result.pruned.auditRows} işlem kaydı, ${result.pruned.messages + result.pruned.operatorMessages} okunmuş mesaj.`,
                `Deleted now: ${result.pruned.auditRows} action-log entries, ${result.pruned.messages + result.pruned.operatorMessages} read messages.`,
              )}`;
        writeSuccess(jsonMode, requestId, result, `${describe(days)}${removed}`);
        return 0;
      }

      case 'telegram': {
        // Not rejectExtraPositionals: it echoes the argument, which could be a pasted token.
        if (positionals.length > 1) {
          throw new OrknexError(
            'VALIDATION_ERROR',
            pick(
              'Kullanım: ork telegram setup|test|off|status (token argüman olarak verilmez)',
              'Usage: ork telegram setup|test|off|status (the token is never passed as an argument)',
            ),
          );
        }
        return await runTelegram(positionals[0] ?? 'status', getStringFlag(flags, 'chat-id'), jsonMode, requestId);
      }

      case 'ui': {
        assertNotWorkerShell('ui');
        rejectExtraPositionals(positionals, 0);
        const port = parseOptionalIntFlag(flags, 'port') ?? panelPort();
        if (port < 0 || port > 65535) {
          throw new OrknexError('VALIDATION_ERROR', pick('--port 0 ile 65535 arasında olmalı', '--port must be between 0 and 65535'));
        }
        const noOpen = getBooleanFlag(flags, 'no-open');
        const sends = isOperatorShell(loadConfig().tmuxSocket);
        // The log file keeps the panel_started line; the terminal shows only the human line below.
        setStderrLogging(false);
        let handle: Awaited<ReturnType<typeof startPanelServer>>;
        try {
          handle = await startPanelServer({ port, ...(sends ? { telegramTransport: httpsTelegramTransport } : {}) });
        } catch (err) {
          if ((err as NodeJS.ErrnoException).code !== 'EADDRINUSE') {
            throw err;
          }
          const pid = findPanelListenerPid(port);
          const how =
            pid === null
              ? pick('onu açtığın terminalde Ctrl+C\'ye bas', 'press Ctrl+C in the terminal that opened it')
              : pick(`terminalde: kill ${String(pid)}`, `in a terminal: kill ${String(pid)}`);
          throw new OrknexError(
            'VALIDATION_ERROR',
            pick(
              `Panel zaten açık: http://127.0.0.1:${String(port)}\nGiriş bağlantısı (gizli anahtar) yalnızca panel başlarken gösterilir, bu yüzden yeniden gösterilemez.\nYeni bağlantı için eski paneli kapat (${how}), sonra tekrar "ork ui" yaz.`,
              `The panel is already open: http://127.0.0.1:${String(port)}\nIts access link (a secret key) is shown only when the panel starts, so it cannot be shown again.\nFor a new link, close the old panel (${how}), then run "ork ui" again.`,
            ),
          );
        }
        // The menu reads this line through a pipe and then closes it; a closed pipe must never crash the panel.
        process.stdout.on('error', () => undefined);
        process.stdout.write(
          `${pick(
            `Orknex Stage: ${handle.accessUrl} (yalnızca izleme, sadece bu bilgisayardan açılır; kapatmak için Ctrl+C)`,
            `Orknex Stage: ${handle.accessUrl} (view-only, opens on this computer only; press Ctrl+C to stop)`,
          )}\n`,
        );
        if (!noOpen) {
          openUrlInBrowser(handle.accessUrl);
        }
        await new Promise<void>((resolve) => {
          const shutdown = (): void => {
            process.off('SIGINT', shutdown);
            process.off('SIGTERM', shutdown);
            resolve();
          };
          process.on('SIGINT', shutdown);
          process.on('SIGTERM', shutdown);
        });
        await handle.close();
        return 0;
      }

      default: {
        throw new OrknexError('VALIDATION_ERROR', `Unknown command: ${command}`);
      }
    }
  } catch (err) {
    writeError(jsonMode, requestId, err);
    return 1;
  }
}

function isDirectCliProcess(): boolean {
  const entry = process.argv[1];
  if (entry === undefined || entry.length === 0) {
    return false;
  }
  try {
    return fs.realpathSync(entry) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isDirectCliProcess()) {
  run()
    .then(async (code) => {
      process.exitCode = code;
      await flushAfterCommand(process.argv[2]);
    })
    .catch((err: unknown) => {
      writeError(hasJsonFlag(process.argv.slice(2)), generateRequestId(), err);
      process.exitCode = 1;
    });
}
