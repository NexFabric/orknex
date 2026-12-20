# Orknex — Rules Guide (who may do what)

One page that answers: **what is allowed without asking, what always asks the operator, and what is
impossible.** It summarizes the enforced rules; the authoritative sources are
[CLAUDE.md](./CLAUDE.md) (invariants), [ARCHITECTURE.md](./ARCHITECTURE.md) (security model) and the code
named below. A Turkish cheat sheet for the operator is at the end.

## 1. Roles

| Role | Who | Power |
|---|---|---|
| **Operator** | You, in your own terminal (`orknex …`, `ork …`) | Everything, incl. `setup-agy` |
| **Orchestrator** | The root agent you start (`ork claude orch --model opus`, depth 0) | Starts/messages/stops its own descendants |
| **Managed agent** | Any agent started through Orknex (`claude`, `codex`, `gemini`/agy, `grok`, `muse`, `evren`) | Reads only its own inbox, messages others, may start children within limits |
| **Panel** | `orknex ui` on `http://127.0.0.1:4321`, opened through its one-time access link | Read-only (GET/HEAD), never types into a terminal, a page request never writes agent state |

## 2. Always true (cannot be switched off by a rule file or an agent)

1. **Approvals stay ON.** Every CLI launches in its asking mode; unsafe flags are rejected at config and launch time
   (see section 3). Claude agents you start default to `manual`; Claude agents started by an agent default to `auto`
   (Claude Code's own safety check is then the boundary; `ork mode` changes either, §13). grok and muse follow the
   per-CLI table below.
2. **No raw terminal injection.** Message text is never typed into a terminal; only a short, fixed wake-up nudge is,
   and only when the agent is idle (verified `idle`). Bodies go to SQLite only. Nothing is typed into a
   `waiting_approval` screen, except the operator-answered prompt (section 5) and the agy feedback survey: when that exact
   survey footer is the whole bottom of an agy pane, the manager presses `0` (Skip) once, audited
   `survey_skip`, right before the wake sentence. Nothing else is ever pressed.
3. **Isolated tmux, safe exec.** All tmux calls use the private socket `-L orknex` and exact `=<session>`
   targets; processes start through argument arrays, never a shell string.
4. **Least privilege identity.** Agent tokens live only in `0600` files under `~/.orknex/run/`; `inbox_*`
   are caller-only; `agent_stop` is descendant-only.
5. **Redaction.** Secrets are masked in messages, screens, audit rows, logs and panel text.
6. **Read-only panel**, bound to `127.0.0.1`, cross-site requests refused. It needs the one-time access link
   `/?k=<token>` that `ork ui` prints (new at every start); plain `http://127.0.0.1:4321` answers 401.
7. **Closing the terminal window stops an `ork <cli>` agent** (`Ctrl+b d` detaches and keeps it).
   Detaching from one agent never stops another.

## 3. Per-CLI safety model

| CLI | Launch mode enforced | What it still asks you | MCP tools pre-approved |
|---|---|---|---|
| `claude` | `--permission-mode manual` or `auto`, per role via `orknex mode` (operator only) | `manual`: edits, shell, MCP tools not on the list; `auto`: what Claude Code's safety check stops | `autoAllowMcpTools` only |
| `codex` | `-a on-request -s workspace-write` (read-only profile: `-a never -s workspace-write -C <outDir>`, no network) | anything outside the sandbox (read-only profile: nothing, escalations fail) | `autoAllowMcpTools` only |
| `gemini` (agy) | optional `--model <gemini-* id>` (one Orknex-built flag; ids from `agy models`, e.g. `gemini-4-hydrogen-high`); session `--settings` `toolPermission: strict`, `agentMode ""`, `allowNonWorkspaceAccess false` | every tool call **and** each tool-schema file read (~4 prompts per wake) | none (strict ignores allow lists) |
| `grok` | `--permission-mode default` (vendor auto-review) + hard `--deny` for `agent_start`/`agent_stop`; no read-only profile (§12) | what the vendor review flags | `autoAllowMcpTools` only |
| `muse` | `--approval-mode untrusted` (sandbox-bounded; no per-tool approval exists) | sandbox escapes | tools it can reach; server refuses `agent_start/stop` for it |
| `evren` | Codex harness + pinned Evren provider | same as `codex` | `autoAllowMcpTools` only |

Rejected everywhere: `--dangerously-skip-permissions`, `bypassPermissions`, `--yolo`, `dontAsk`,
`acceptEdits`, `--dangerously-bypass-approvals-and-sandbox`, `--trust-workspace`, unknown providers/URLs.
agy's `request-review` is accepted only with an allow list equal to the generated
`mcp(orknex/<tool>)` entries (live-verified: without it the operator's global `command(...)` rules would run
unattended). Code: `src/core/rules.ts`.

## 4. MCP tools: who may call what

| Tool | Allowed for | Pre-approved (no prompt)? |
|---|---|---|
| `inbox_read`, `inbox_ack` | the agent itself, own messages only | yes (default) |
| `agent_send`, `agent_list` | any managed agent, but they reach only the operator, the agent itself, its parent, its descendants and agents of its own project (any other target: `AGENT_NOT_FOUND`; `agent_list` shows no other project's agents); `agent_send` at most `limits.maxMessagesPerMinute` (default 30) per agent, else `RATE_LIMITED`; a reused `idempotencyKey` with a different body is refused (`VALIDATION_ERROR`) | yes (default) |
| `agent_screen` | the agent's own, its parent's and its descendants' screens only | yes (default) |
| `note_add` | a Claude agent launched in `manual` mode only (never grok, muse or read-only agents); the note reaches every later agent of the project as untrusted data | **no** |
| `agent_start` | managed agent within `maxAgents`/`maxDepth`, cwd inside its own project (`OUTSIDE_PROJECT` otherwise, also when a planted `.git` gitdir file would move the child to another project); `webDomains` is operator-only (`POLICY_DENIED` for an agent); never a read-only-profile agent | **no** — the operator approves in the agent's terminal (a Claude agent in `auto`: Claude Code's safety check decides) |
| `agent_stop` | the agent's own **descendants** only; never a read-only-profile agent | **no** |

`permissions.autoAllowMcpTools` is an allowlist: only the five plumbing tools above can ever be listed.
`Bash`, `Edit`, `Write`, wildcards, `agent_start` and `agent_stop` never can. Defaults and limits live in
`~/.orknex/config.json` (e.g. `maxAgents`, `maxDepth` 2, `maxMessageBytes` 16384).

## 5. Answering a prompt without attaching (`orknex approvals` / `orknex approve`)

- `orknex approvals` lists agents waiting for an approval, the (redacted) prompt and a short code.
- `orknex approve <agent> --code <code> [--deny]` presses `1` (or `Escape`) only if the prompt is still
  exactly the one you read (code re-checked on two fresh captures) and it has numbered `1. Yes` / `No` rows;
  anything else is refused and stays for `orknex attach`. Audited as `operator_approve`.
- Only a menu whose row 1 is a one-time `Yes` is answered: exactly `Yes`, `Yes, proceed`, `Yes, allow once`,
  `Yes, allow access`, `Yes, allow tool call` or `Yes, just this once`. A first row that grants a standing permission
  (`don't ask again`, `always`, `switch to …`, auto mode, session-wide) is refused and stays for `orknex attach`;
  session-wide, "trust this folder" and "remember" answers are given in the agent's own window (`ork attach <name>`).
- Operator only: refused inside an agent's session (process ancestry, then the terminal; removing
  `$TMUX` or double-forking does not help). From the orchestrator's own session (`!` in its Claude Code)
  it works only in **manual mode**: there every orchestrator command needs your OK, so it cannot approve
  for itself; every Claude agent (the orchestrator included)
  is launched with its Bash tool denied this command, so only you, typing it (e.g. `! orknex approve …`
  in the orchestrator's Claude Code), can answer. The orchestrator shows you the prompt and the line.

## 6. Plain-language explanation of a prompt

- The menu, `orknex approvals` and the panel show one plain sentence and a risk level (low / caution / high)
  with a pending prompt; in the menu it sits right above the buttons (`src/core/explain.ts`: local rules, no
  model, no network).
- Advice only: it never changes the approval code, what can be answered, or any key press, and the real prompt
  is always shown. "Low" is given only for one short read-only command in a fully visible Claude Bash prompt;
  anything doubtful is "caution".

## 7. Agent roles (`orknex roles`)

- A role is the instructions an agent starts with: ready-made `tester`, `reviewer`, `coder`, `advisor` (plan critic, no code), or a text file
  `~/.orknex/roles/<name>.md` (max 4 KB). It arrives as the agent's first inbox message, never as an argument
  or keystrokes.
- Only the operator adds, edits or removes roles; agents may only pick one by name (`agent_start` `role`).
- A role grants no permission and removes none. "Reviewer/advisor change nothing" is an instruction, not a lock
  (use `--read-only` for a lock).

## 8. Usage numbers (`orknex usage`)

- Claude, Codex and Grok are measured (Gemini: not measurable; Muse, Evren: not measured). Reads only the local transcript of a recorded session id (validated UUID, regular file, no symlink) and
  keeps only message id, time and token counts. No network, nothing written, nothing shown from the text.

## 9. Messaging flow (what happens when you send a task)

1. `orknex send --to <agent> --body "task" --idempotency-key <key>` (or an agent calls `agent_send`) → body stored in SQLite (redacted).
2. If the target is `idle`, the manager pastes the fixed wake sentence; if busy/asking, the wake is deferred
   (`deferred_busy` / `blocked_approval`) and retried later.
3. The agent calls `inbox_read`, works, replies with `agent_send` (to `operator` or another agent) and
   `inbox_ack`. Read replies addressed to you in the panel's `Messages` tab or with `orknex inbox` in your own
   terminal (refused in agent panes). Stopping an agent cancels the tasks it never finished; senders are told.
4. Anything that needs approval shows as `waiting_approval` on the panel and in the tab title `(N) Approval needed`.

## 10. Orchestration practice

- **Iterate until the result is the best one, not until one message is answered.** After a helper agent reports, the
  orchestrator verifies its claims against the code. Anything open, unclear, unverified or contradicted goes back
  to the SAME agent in the SAME conversation with `agent_send` (follow-up questions, "re-check X", "you missed Y").
  Some tasks end after one message, others take several rounds; the orchestrator decides per task.
- **Rotate or add reviewers when it helps:** a second round can give each area to a different CLI (fresh eyes), and a
  disagreement between two helper agents is settled by checking the code, then asking the one that was wrong to re-check.
- **Avoid approval prompts by construction, never by key presses:** give a read-only helper agent everything it needs
  inside its cwd (copy reports/specs into the checked-out tree), tell it to write ONLY into its `outDir`
  (`~/.orknex/out/<agentId>`), and start reviewers in a checkout inside an allowlisted directory. Prompts that still
  appear go through the operator channel in §5; the orchestrator never answers them with raw tmux keys (§2).

## 11. Codex read-only profile

`agent_start readOnly` also covers `codex` (never `evren`). Orknex builds `-a never -s workspace-write -C <outDir>`
plus `sandbox_workspace_write.network_access=false`, `writable_roots=[]`, `exclude_slash_tmp=true`,
`exclude_tmpdir_env_var=true`. Why this is SAFER than `on-request`: `never` cannot escalate, so a command that needs
more than the sandbox (e.g. a test opening a local HTTP listener) fails inside it instead of stopping on a prompt only
the operator can answer, and the only writable root is `~/.orknex/out/<agentId>` (returned as `outDir`), so no repo
writes are possible. Codex can still READ the repo (the sandbox limits writes); the task message must name the repo
path. `never` is accepted ONLY with this Orknex-built sandbox (`assertSafeCodexArgs`, `readOnlyOutDir`): rule
overrides and user args still cannot pass `never`, `-C`, or any `sandbox_workspace_write` override; the bypass and
`danger-full-access` flags stay forbidden. `webDomains` is refused for codex (no network). `--add-dir` is refused too (it would add a writable root beside `-C`).

## 12. Stuck-approval alert and grok

- **Parent alert:** a child agent that stays `waiting_approval` for `limits.approvalAlertSec` (default 20 s) makes
  Orknex insert ONE system message (from `orknex`) into its parent agent's inbox: name, cli, duration, first prompt
  line of the redacted screen (quoted, untrusted). Delivery uses the normal deferred wake (fixed sentence, only when
  the parent is `idle`). Again only after the child left and re-entered `waiting_approval`. Operator parent (no parent
  agent) or a stopped/dead parent: nothing new. The alert only writes a message row; it never types into the prompt (§2).
- **grok has no read-only profile.** Checked on the installed grok: `--permission-mode dontAsk` refuses shell commands
  instead of prompting, but the file-edit tool still writes anywhere (also outside cwd and an `Edit(...)` allow rule), and
  `--sandbox` profiles cannot name a custom report dir without a global `sandbox.toml`. No bypass is added;
  `agent_start readOnly` is rejected for grok. grok reviewers can stall on prompts: give them read/grep-only tasks.

## 13. Operator-only settings and background features

All four commands below run only in the operator's own terminal and are never MCP tools.

| Command | What it does | Default |
|---|---|---|
| `ork mode [<root\|child> <manual\|auto>]` | Claude permission mode for operator-started (`root`) / agent-started (`child`) agents; applies to agents started afterwards (the Turkish words `ana`/`yardimci`/`sor`/`otomatik` also work) | `root manual`, `child auto` |
| `orknex telegram setup\|test\|off\|status` | Outbound phone notifications (agent name, CLI, event, time; never screen or message text); sent while `orknex ui` runs or after an operator command | off |
| `orknex attach <name>` | Attaches your terminal to an agent's session; needs your own terminal, refused in agent panes and denied to every Claude agent's Bash | run by hand |
| `orknex resume <name>\|--all` | Reopens ended `claude`/`codex`/`gemini`/`grok` agents with their conversation, under the same launch guards (grok is not tested live; agents started before resume support existed cannot be resumed) | run by hand |

## 14. Operator-only command list

Refused inside agent panes and with an agent identity in the environment; every Claude agent's Bash tool is denied
them at launch (`OPERATOR_ONLY_BASH_DENY`). Agents use the MCP tools instead.

- Settings and lifecycle: `send`, `start`, `go` (also bare `ork <cli> <name>`), `stop`, `reconcile`, `resume`, `attach`,
  `screen`, `audit`, `mode`, `telegram`, `retention`, `setup-agy`, `setup-grok`.
- Workflow: `issue`, `review`, `worktrees clean`, `note add|remove`, `task add|done|cancel`.
- Prompts: `approve` (see §5).

`retention` sets how long history is kept: default forever; `ork retention <7-3650>` deletes older audit rows and answered
messages (at most once a day), `ork retention forever` keeps all again. Menu: Settings → History.

## 15. Operator-only workflow commands

Run only in the operator's own terminal (refused in agent panes), never MCP tools. Audit rows hold counts and ids,
never issue, comment or task text.

| Command | What it does | Audit |
|---|---|---|
| `orknex issue <n\|url>` | Reads one GitHub issue (`gh issue view --json`, read-only), starts an agent and delivers the issue through the inbox as `<untrusted-github-issue-<random hex>>` data (fresh tag per message) | `issue_start` |
| `orknex review <agent> --comment <path>:<line> "<text>"` | Line comments on the agent's worktree diff, checked against the diff, sent as one inbox message (no keystrokes) | `review_feedback` |
| `orknex task add\|done\|cancel` | Tasks with dependencies; a task's text goes to its agent through the inbox when all its dependencies are done (`task list` works anywhere) | `task_add`, `task_done`, `task_cancel`, `task_sent` |
| `orknex worktrees clean` | Removes only stopped/dead agents' clean worktrees whose commits exist on another branch; never `--force`, branch only with `git branch -d`; `--path <p>` (repeatable) limits it to those listed paths, as the menu does after its confirmation (`worktrees` list works anywhere) | `worktree_cleanup` |

Background additions: the "work done" notification (`agent_done`, macOS + Telegram, name/CLI/duration only), the
delivery state of each message (read, delivered, waiting busy, held approval, target gone, stuck), and
`worktreeSetup` (operator config only, never read from the repository; audited `worktree_setup`).

Launch environment: Claude launches with `--setting-sources user`, so a repository's own Claude settings
are ignored (`claude.settingSources` opts in). Secret-looking environment variables are stripped before the orknex tmux
server starts; the CLI sign-in keys and `SSH_AUTH_SOCK` stay (so every agent can see the sign-in keys) and
`agentEnv.passthrough` lists extra exact names. Stop all agents so the tmux server restarts for a change to apply.
`codex`/`evren` take only allowlisted `-c` overrides; `--add-dir`, `-p` and `--profile` are refused outside the
read-only profile.

A Claude agent in `auto` mode runs shell commands without asking you; Claude Code's own safety check is then the
boundary. These guards stop ordinary use from an agent's shell, not a determined process on your account.

## 16. Change control for these rules

- Edit `rules/*.json` or `~/.orknex/rules/<cli>.json`; the launch guards in `src/core/rules.ts` still apply
  to overrides (an override cannot weaken a guard). Copies made before a release may lack newer keys
  (e.g. rule `env`) — refresh them after upgrading.
- Any change touching an invariant needs a test in `test/` and an update of CLAUDE.md, this file and
  ARCHITECTURE.md in the same PR.

---

## Türkçe operatör özeti

**Günlük kullanım** (adım adım: docs/rehber.tr.md → "İlk 10 dakika")
- Panel: `ork ui` her açılışta tek seferlik bir bağlantı (`http://127.0.0.1:4321/?k=…`) yazdırır ve açar (menü de senin için açar); düz `http://127.0.0.1:4321` 401 gösterir. İlk sekme **Görevler** (kim kime ne verdi, durum, cevap; satıra
  tıklayınca açılır). **Değişiklikler**: seçili ajanın kodda ne değiştirdiği. Terminal ve **Ayrıntılar** kapalı
  gelir; diğer düğmeler üstteki **Menü**'de.
- Ajan penceresinde fare tekerleği konuşmayı kaydırır; metin seçmek için **Option** basılı sürükle.
- Orkestratör (Opus): `ork claude orchestrator --model opus` — alt satır `manual mode on` kalsın.
- Yardımcı ajanlar, pencere kaplamadan: `ork codex w1 --no-attach`, `ork grok w2 --no-attach` … (grok için bir kez
  `orknex setup-grok`, gemini için bir kez `orknex setup-agy`).
- Pencereyi kapatmak ajanı durdurur; açık kalsın istersen `Ctrl+b` sonra `d`. Hepsini durdur: `ork stop --all`.
- Bilgisayar yeniden başladıysa: `ork resume --all` ya da `ork resume <ad>` (claude, codex, gemini ve grok; grok canlıda
  denenmedi; bu sürümden önce açılan ajanlar geri gelmez).
- Telefona bildirim: `ork telegram setup` (dene: `test`, durum: `status`, kapat: `off`).
- Geçmiş kayıtlar: varsayılan hep saklanır. Eskileri silmek için menüde **Ayarlar → Geçmiş kayıtlar** ya da `ork retention 90` (7–3650 gün); `ork retention hep` geri alır.
- Bu komutları yalnızca sen çalıştırırsın, ajan penceresinde çalışmazlar: `send`, `start`, `go`, `screen`, `stop`, `reconcile`, `audit`, `setup-agy`, `setup-grok`, `retention`, `mode`, `telegram`, `resume`, `attach`, `issue`, `review`, `worktrees clean`, `note add/remove`, `task add/done/cancel`, `approve`.
- Ajanlar yalnızca kendi projelerindeki ajanlara, üstlerine, altlarına ve sana mesaj atabilir; ajan web alanı (`webDomains`) veremez.
- Görevler'de `TAHMİNİ` = yardımcı ajan cevabı göreve bağlamamış; senin bir şey yapman gerekmez.
- Orkestratör ajana tek mesajla yetinmez: cevabı kodda kontrol eder, eksik ya da şüpheli bir şey varsa aynı
  ajana aynı konuşmada tekrar sorar. Bazı işler tek turda biter, bazıları birkaç tur sürer; amaç en iyi sonuç.
- Onay sorularını azaltmanın yolu tuşa basmak değil: okuma ajanına gereken dosyalar kendi klasörüne konur,
  raporunu kendi çıktı klasörüne yazar. Yine de soru çıkarsa onay senin komutunla gider (aşağıda "Sorun olursa").

- Kim ne kadar kullandı: `ork usage` (menüde **Kullanım**). Para değil, miktar; Claude, Codex ve Grok ölçülür (Gemini ölçülemez, Muse ve Evren ölçülmüyor).
- Rol vermek: `ork claude testim --role testci`; roller: `ork roles`. Rol talimattır, kilit değildir.
- Onay sorusuyla gösterilen sade açıklama ve risk seviyesi yalnızca tavsiyedir.
- Komut ezberlemeden: sadece `ork` yaz, menü açılır.

**Kim neye karar verir**
- Mesajlaşma araçları (oku, okundu işaretle, gönder, listele, ekran) **sormadan** çalışır.
- "Onay" bu belgede yalnızca izin sorusu ve `orknex approve` demektir.
- Yeni ajan başlatma ve durdurma, kabuk komutları, dosya düzenleme: **sana sorulur** (otomatik moddaki Claude
  yardımcıları hariç: onlar sormadan çalışır. Hepsi sorsun istersen `ork mode yardimci sor`). Mevcut ayar: `ork mode`.
- agy (Gemini) her araç için ayrıca sorar (güvenli ama gürültülü).
- agy iş bitince "How's the CLI experience so far?" anketi gösterir: bu onay sorusu değildir, ajan `boşta` görünür;
  yeni görev gelirken yönetici tek tuş (`0` = Skip) basıp anketi kapatır ve kayda `survey_skip` yazar.

**[Kota dolarsa](./docs/configuration.md#usage-limits)**
- Sürekli izlemek için `ork ui` açık kalsın. Altı CLI profilinde de ajan meşgul değilken en az 5 saniye
  görünen tanınmış kota uyarısı otomatik aktarımı tetikler. Panelde `KOTA DOLDU` görünür.
- Orknex bekleyen, yanıtsız işi aynı projede aynı üst ajana bağlı, başka bir CLI kullanan uygun ve
  boşta bir ajana aktarır. Yeni ajan açmaz. Hedef de kotaya takılırsa daha önce denemediği hedefi arar.
- `ork inbox` ile hedefi doğrula. Aktarılan işi tekrar verme. Hedef yoksa `ork task` görevleri
  kuyruğa döner, sıradan mesajlar iptal edilir. Kota uyarısı kalkınca kuyruktaki görevler tekrar denenir.
- Onaylanmış mesajlar, yanıtlar, sistem bildirimleri ve ajanın yerel çalışma dosyaları aktarılmaz.

**Ajan kapanırsa**
- Bir ajan durdurulursa ya da koparsa bitirmediği görevler iptal edilir; gönderene ve (senin görevlerin için) sana haber gider.

**Sorun olursa**
- Ajan `Onay bekliyor` ise: orkestratör soruyu sana gösterir ve tek satır verir
  (`! orknex approve <ad> --code <kod>`, reddetmek için sonuna `--deny`). Sen yazınca onay gider;
  orkestratör bunu kendisi çalıştıramaz. Soru değiştiyse hiçbir tuşa basılmaz.
- `orknex approve` yalnızca tek seferlik "Yes" cevaplarını basar. "Bu klasöre hep güven", "oturum boyunca izin ver", "hatırla" gibi kalıcı cevapları ajanın kendi penceresinde (`ork attach <ad>`) sen verirsin.
- Buradan onay yalnızca orkestratör **manuel moddayken** çalışır. `ork` onu varsayılan olarak bu modda açar
  (`ork mode ana otomatik` demediysen): alt satır `manual mode on`. shift+tab'a basıp değiştirdiysen geri getir ya da kendi terminalinde
  `orknex approvals`, sonra `orknex approve <ad> --code <kod>` yaz.
- Elle bakmak istersen: `orknex approvals`, ya da terminaline gir (`ork attach <ad>`).
- Her şeyi durdur: `ork stop --all`. Kayıtlar: panelde "Diğer" → "Denetim kaydı".
