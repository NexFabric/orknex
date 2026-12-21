/** Pure logic of the interactive menu: texts, items, keys and drawing. No I/O (see menu.ts). */
import { stripTerminalControls, stripTerminalControlsLine } from './core/terminal-text.js';
import type { MenuLanguage } from './core/types.js';

const TR = {
  headerNone: 'Açık ajan yok.',
  headerOpen: '{open} ajan açık.',
  headerWaiting: '{open} ajan açık, {waiting} tanesi senden onay bekliyor.',
  hintLangFirst: '↑↓ · Enter: seç / select · Esc: çıkış / quit',
  hintLang: '↑↓ · Enter: seç / select · Esc: geri / back',
  hint: '↑↓ ile gez, Enter ile seç, ya da satır başındaki numaraya ya da harfe bas. Esc: geri',
  hintNoNumbers: '↑↓ ile gez, Enter ile seç. Bu ekranda numara tuşları kapalı (yanlışlıkla onaylamamak için). Esc: geri',
  telegramOffConfirm: 'Telegram kapatılsın mı? Kayıtlı anahtar silinir ve telefona bildirim gitmez.',
  telegramOffYes: 'Evet, kapat',
  newNoWorktree: 'Ayrı kopya için klasörde git deposu ve en az bir kayıt (commit) olmalı.',
  hintMain: '↑↓ ile gez, Enter ile seç, ya da satır başındaki numaraya ya da harfe bas. q: çıkış',
  pressKey: 'Menüye dönmek için Enter\'a bas.',
  back: 'Geri',
  quit: 'Çıkış',
  goodbye: 'Görüşürüz. Tekrar açmak için: ork',

  menuApprovals: 'Onaylar',
  menuApprovalsWaiting: 'Onay bekleyenlere bak ({waiting})',
  menuNew: 'Yeni ajan başlat',
  menuMore: 'Diğer: roller, görevler, notlar, yorum',
  moreTitle: 'Diğer\nRol: bir ajanın başlangıç talimatı. Görev: sırası gelince ajana gönderilen iş.\nProje notu: o klasördeki her ajanın göreceği bilgi.\nYorum: bir ajanın değişikliklerine satır satır yorum yazarsın (ajan açıkken görünür).',
  menuRoles: 'Rollerim',
  menuTasks: 'Görevler',
  menuNotes: 'Proje notları',
  menuUsage: 'Kullanım',
  menuConnect: 'Bir ajana bağlan',
  menuResume: 'Kapanan ajanları geri getir ({resumable})',
  menuWorktrees: 'Bitmiş kopyalara bak ve temizle ({worktrees})',
  menuPanel: 'Web panelini aç',
  menuReview: 'Değişikliklere yorum yaz',
  menuStop: 'Bir ajanı durdur',
  menuSettings: 'Ayarlar',
  menuHelp: 'Yardım',

  newTitle: 'Hangi yapay zekâ ile çalışmak istiyorsun?',
  newNone: 'Bu bilgisayarda yapay zekâ aracı bulunamadı (Claude, Codex, Gemini, Grok, Muse, Evren). En az birini kur ve giriş yap; ayrıntı: github.com/NexFabric/orknex (README-TR.md, "Hızlı başlangıç").',
  toolClaude: 'Claude (Anthropic)',
  toolCodex: 'Codex (OpenAI, ChatGPT)',
  toolGemini: 'Gemini (Google)',
  toolGrok: 'Grok (xAI)',
  toolMuse: 'Muse (Meta)',
  toolEvren: 'Evren (ücretsiz model servisi)',
  newConfirm: '{tool} şu klasörde çalışacak:',
  newConfirmNote: 'Başka klasör istiyorsan: çık, o klasöre geç ve tekrar "ork" yaz.',
  newStart: 'Başlat',
  newStartCopy: 'Ayrı kopyada başlat',
  newCopyNote: 'Ayrı kopya: ajan senin dosyalarına dokunmadan kendi kopyasında çalışır.\nDeğişikliklerine yorum yazabilirsin.',
  newAsOrchestrator: 'Seçtiğin yapay zekâ hemen ana ajan (orkestratör) olarak, bu klasörde ve ayrı kopya olmadan açılır; Claude\'u seçersen Opus modeliyle. Ekrandan çıkmak için Ctrl+b, sonra d.',
  newRoleTitle: 'Bu ajanın bir rolü olsun mu?',
  newRoleChosen: 'Rolü: {name}',
  newRoleUnavailable: 'Not: bu araca rol verilemiyor. Önce bir kez kurulum gerekir: gemini için "ork setup-agy", grok için "ork setup-grok".',
  roleNone: 'Rolsüz (sıradan ajan)',
  roleTester: 'Testçi: yapılanı dener, hataları bulur',
  roleReviewer: 'İnceleyici: sadece inceler, değiştirmez (yalnızca talimat, teknik kilit değil)',
  roleCoder: 'Kodlayıcı: istenen işi yazar ve dener',
  roleAdvisor: 'Danışman: planı eleştirir, kod yazmaz (yalnızca talimat, teknik kilit değil)',
  rolesTitle: 'Rol, ajanın işe başlarken aldığı talimattır.',
  rolesAdd: 'Yeni rol ekle',
  rolesRemove: 'Rol sil / ilk haline döndür',
  rolesRemoveTitle: 'Hangi rol silinsin?',
  rolesEdit: 'Değiştir',
  rolesDelete: 'Sil',
  rolesRestore: 'İlk haline döndür',
  rolesDeleteConfirm: '"{name}" rolü silinsin mi?',
  rolesRestoreConfirm: '"{name}" ilk haline dönsün mü? Yaptığın değişiklik silinir.',
  rolesReviewerNote: 'Not: "değiştirme" ya da "kod yazma" sadece bir talimat; ajanı teknik olarak kilitlemez.',
  rolesNeedsSetup: 'Önce bir ajan başlat; ondan sonra rol ekleyip değiştirebilirsin.',
  usageNeedsSetup: 'Henüz kullanım yok. Önce bir ajan başlat.',
  tasksTitle: 'Görevler: sırası gelen görev ajana gönderilir.',
  tasksNone: 'Henüz görev yok.',
  tasksMore: '  … ve {n} görev daha (hepsi için terminalde: ork task list)',
  tasksAdd: 'Görev ekle',
  tasksIssue: 'GitHub issue\'sunu bir ajana görev olarak ver',
  tasksDone: 'Bir görevi bitti işaretle',
  tasksAgentTitle: 'Görev hangi ajana gitsin?',
  tasksNoAgents: 'Görev vermek için önce bir ajan başlat.',
  tasksAfterTitle: 'Bu görev başka bir görev bitince mi gönderilsin?',
  tasksAfterNone: 'Hayır, hemen gönder',
  tasksAfterItem: 'Şu bitince: {task}',
  tasksDoneTitle: 'Hangi görev bitti? Ona bağlı görevler gönderilir.',
  taskWaiting: 'sırasını bekliyor',
  taskReady: 'hazır, henüz gönderilmedi',
  taskSent: 'gönderildi',
  taskDone: 'bitti',
  taskCancelled: 'iptal',
  taskBlockedCancelled: 'iptal edilen göreve bağlı olduğu için kendiliğinden başlamaz',
  taskAgentGone: 'ajan kapalı, geri gelince gönderilir',
  notesTitle: 'Proje notları: bu klasörde çalışan bütün ajanlar okur.',
  notesNone: 'Henüz not yok. Örnek: "Testler npm run gate ile çalışır."',
  notesAdd: 'Not ekle',
  notesRemove: 'Not sil',
  notesAsk: 'Notu yaz (boş bırak ya da Esc: geri):',
  notesRemoveTitle: 'Hangi not silinsin?',
  notesByYou: 'sen',
  notesNeedsSetup: 'Önce bir ajan başlat; ondan sonra not ekleyebilirsin.',
  yes: 'Evet',
  newBadFolder: 'Bu klasörde ajan başlatılamaz (ev klasörü ve sistem klasörleri korumalıdır):',
  newBadFolderNext: 'Terminalde proje klasörüne geç ve tekrar "ork" yaz.',
  issueAsk: 'GitHub issue numarası ya da adresi (boş bırak ya da Esc: geri):',
  issueNote: 'Issue bu klasörün GitHub deposundan okunur (sadece okunur, GitHub\'a bir şey yazılmaz):',
  issueCliTitle: 'Issue #{ref} için hangi yapay zekâ çalışsın?',

  leaveHint: 'Ajanı durdurmadan çıkmak için: Ctrl+b, sonra d',
  closeWarning: 'Dikkat: terminal penceresini kapatırsan ajan durur.',

  connectTitle: 'Hangi ajana bağlanmak istiyorsun?',
  connectGo: 'Bağlan',

  statusIdle: 'boşta',
  statusBusy: 'çalışıyor',
  statusWaiting: 'onay bekliyor',
  statusStarting: 'başlıyor',
  statusLimit: 'kotası doldu',

  approvalsNone: 'Onay bekleyen ajan yok.',
  approvalsTitle: '{name} senden onay istiyor ({index}/{total}):',
  approvalsApprove: 'Onayla',
  approvalsReject: 'Reddet',
  approvalsSkip: 'Şimdilik geç',
  approvalsElsewhere: 'Bu soru buradan cevaplanamıyor. Ajana bağlanıp cevaplaman gerekiyor.',
  approvalsConnect: 'Ajana bağlan ve orada cevapla',

  resumeTitle: 'Kapanan ajanlar: {names}.\nEski konuşmalarıyla geri getirilsin mi?',
  resumeGo: 'Evet, geri getir',

  worktreesTitle: 'Ayrı kopyada başlattığın, işi biten ajanların çalışma klasörleri. Bunlar silinebilir:',
  worktreesKept: '{kept} kopya kalacak: içinde kaydedilmemiş ya da henüz başka bir dala alınmamış iş var.',
  worktreesNone: 'Silinebilecek kopya yok. İçinde iş olan kopyalara dokunulmaz.',
  worktreesConfirm: 'Bunlar silinsin mi? Yalnızca işi tamamen kaydedilmiş kopyalar silinir; işi başka dala alınmış dal da silinir.',
  worktreesGo: 'Evet, sil',

  panelOpened: 'Web paneli tarayıcıda açıldı.',
  panelStarted: 'Panel arka planda çalışıyor; menüden çıksan da açık kalır.',
  panelHowStop: 'Kapatmak için: menüde "Web panelini aç", sonra "Paneli kapat".',
  panelElsewhere: 'Panel zaten açık ({url} adresinde).\nGiriş bağlantısı (gizli anahtar) yalnızca panel başlarken gösterilir, bu yüzden burada yeniden gösterilemez.\nYeni bağlantı için eski paneli kapat ({how}), sonra paneli buradan yeniden aç.',
  panelStopKill: 'terminalde: kill {pid}',
  panelStopCtrlC: 'onu açtığın terminalde Ctrl+C\'ye bas',
  panelFailed: 'Panel açılamadı ({port} numaralı port başka bir program tarafından kullanılıyor olabilir). Ayrıntı için terminalde "ork ui" yaz.',
  panelClose: 'Paneli kapat',
  panelClosed: 'Web paneli kapatıldı.',
  panelNeedsSetup: 'Önce bir ajan başlat; panel ondan sonra açılabilir.',

  reviewTitle: 'Hangi ajanın değişikliklerine yorum yazacaksın?',
  reviewNone: 'Kendi kopyasında çalışan açık ajan yok.\nYorum yazmak için "Yeni ajan başlat" → "Ayrı kopyada başlat" ile bir ajan aç.',
  stopTitle: 'Hangi ajanı durdurmak istiyorsun?',
  stopAll: 'Hepsini durdur',
  stopConfirm: '{name} durdurulsun mu? Yaptığı iş yarıda kalabilir.',
  stopConfirmAll: 'Açık ajanların HEPSİ durdurulsun mu? Yaptıkları iş yarıda kalabilir.',
  stopNo: 'Hayır, vazgeç',
  stopYes: 'Evet, durdur',

  settingsTitle: 'Ayarlar\nİlk iki satır yalnızca Claude içindir. Codex, Gemini, Grok ve diğerleri kendi kurallarıyla sorar;\nonlar sorarsa cevabı senden "Onaylar" ekranında bekler.',
  settingsNeedsSetup: 'Önce bir ajan başlat; ayarlar ondan sonra değiştirilebilir.',
  settingsRoot: 'Senin açtığın Claude ajanları: {value}',
  settingsChild: 'Ajanların açtığı Claude yardımcıları: {value}',
  settingsTelegram: 'Telefona bildirim (Telegram): {value}',
  settingsLanguage: 'Dil / Language: Türkçe',
  settingsRetention: 'Geçmiş kayıtlar: {value}',
  retentionForever: 'hep saklanıyor',
  retentionDaysValue: '{days} günden eskiler siliniyor',
  retentionTitle: 'Geçmiş kayıtlar ne kadar saklansın?',
  retentionNote: 'Silinecekler: ajanların işlem kaydı ve okunmuş mesajlar. Okunmamış mesajlar hiç silinmez.\nClaude, Codex ve Gemini konuşma geçmişlerin etkilenmez.',
  retentionChooseForever: 'Hep sakla (hiçbir şey silinmesin)',
  retentionChooseDays: '{days} günden eskileri sil',
  modeAsk: 'önce sana sorar',
  modeAuto: 'sormadan çalışır',
  modeTitle: 'Bu ajanlar bir iş yapmadan önce sana sorsun mu?',
  modeNote: 'Sormadan çalışan ajan, dosya yazmak ya da komut çalıştırmak için senden izin istemez.\nDeğişiklik yeni açılan ajanlarda geçerli olur.',
  modeChooseAsk: 'Evet, önce bana sorsun (daha güvenli)',
  modeChooseAuto: 'Hayır, sormadan çalışsın',
  on: 'açık',
  off: 'kapalı',
  telegramTitle: 'Telegram bildirimi',
  telegramSetup: 'Kur (adım adım sorar)',
  telegramTest: 'Deneme mesajı gönder',
  telegramOff: 'Kapat',
  telegramIntro: 'Ajan işini bitirince ya da senden onay isteyince telefonuna bildirim gelir.',
  telegramStep1: '1. Telegram\'da @BotFather\'ı aç, /newbot yaz ve bota bir ad ver.',
  telegramStep2: '2. BotFather sana uzun bir anahtar (token) verir; onu kopyala.',
  telegramStep3: '3. Aşağıda "Kur"u seç, anahtarı yapıştır (ekranda görünmez), Enter\'a bas.',
  telegramStep4: '4. Ekranda bir kod çıkar: botunu aç, Start\'a bas ve o kodu ona yaz.',
  telegramWhen: 'Bildirimler web paneli (ork ui) açıkken gönderilir.',

  helpTitle: 'Yardım',
  helpBody:
    'Orknex, yapay zekâ ajanlarını terminalde çalıştırır.\n' +
    '1. Terminalde proje klasörüne geç, "ork" yaz, "Yeni ajan başlat"ı seç.\n' +
    '2. Ajanla açılan ekranda konuş. Ajanı açık bırakıp menüye dönmek için Ctrl+b, sonra d.\n' +
    '   Pencereyi kapatırsan ajan durur; "Kapanan ajanları geri getir" ile geri açarsın.\n' +
    '3. Bir ajan izin isterse menünün en üstünde "Onay bekleyenlere bak" çıkar.\n' +
    '4. İşin bitince "Bir ajanı durdur".\n\n' +
    'Diğer menüsünde:\n' +
    '  Görevler: ajana iş verirsin.\n' +
    '  Proje notları: bütün ajanların bilmesi gerekeni yazarsın.\n' +
    '  Roller: ajanın nasıl çalışacağını belirlersin.\n' +
    '  Yorum: ajanın değişikliklerine satır satır yorum yazarsın.',
  helpCommands: 'Tüm komutları göster (ezberlemen gerekmez)',

  errorGeneric: 'İşlem yapılamadı:',
} as const;

export type TextKey = keyof typeof TR;

const EN: Readonly<Record<TextKey, string>> = {
  headerNone: 'No agents are open.',
  headerOpen: 'Agents open: {open}.',
  headerWaiting: 'Agents open: {open}. Waiting for your approval: {waiting}.',
  hintLangFirst: '↑↓ · Enter: seç / select · Esc: çıkış / quit',
  hintLang: '↑↓ · Enter: seç / select · Esc: geri / back',
  hint: 'Move with ↑↓ and press Enter, or press the number or letter at the start of the row. Esc: back',
  hintNoNumbers: 'Move with ↑↓ and press Enter. Number keys are off on this screen (so nothing is approved by accident). Esc: back',
  telegramOffConfirm: 'Turn Telegram off? The saved token is deleted and no phone notifications are sent.',
  telegramOffYes: 'Yes, turn off',
  newNoWorktree: 'A separate copy needs a git repository with at least one commit.',
  hintMain: 'Move with ↑↓ and press Enter, or press the number or letter at the start of the row. q: quit',
  pressKey: 'Press Enter to go back to the menu.',
  back: 'Back',
  quit: 'Quit',
  goodbye: 'Bye. To open this again type: ork',

  menuApprovals: 'Approvals',
  menuApprovalsWaiting: 'See what is waiting for approval ({waiting})',
  menuNew: 'Start a new agent',
  menuMore: 'More: roles, tasks, notes, comments',
  moreTitle: 'More\nRole: an agent\'s starting instruction. Task: work sent to an agent when its turn comes.\nProject note: information every agent in that folder sees.\nComments: write line comments on an agent\'s changes (shown while an agent is open).',
  menuRoles: 'My roles',
  menuTasks: 'Tasks',
  menuNotes: 'Project notes',
  menuUsage: 'Usage',
  menuConnect: 'Connect to an agent',
  menuResume: 'Bring back closed agents ({resumable})',
  menuWorktrees: 'Look at and clean up finished copies ({worktrees})',
  menuPanel: 'Open the web panel',
  menuReview: 'Comment on changes',
  menuStop: 'Stop an agent',
  menuSettings: 'Settings',
  menuHelp: 'Help',

  newTitle: 'Which AI do you want to work with?',
  newNone: 'No AI tool was found on this computer (Claude, Codex, Gemini, Grok, Muse, Evren). Install at least one and sign in; see "Quick start" at github.com/NexFabric/orknex.',
  toolClaude: 'Claude (Anthropic)',
  toolCodex: 'Codex (OpenAI, ChatGPT)',
  toolGemini: 'Gemini (Google)',
  toolGrok: 'Grok (xAI)',
  toolMuse: 'Muse (Meta)',
  toolEvren: 'Evren (free model service)',
  newConfirm: '{tool} will work in this folder:',
  newConfirmNote: 'For another folder: quit, go to that folder and type "ork" again.',
  newStart: 'Start',
  newStartCopy: 'Start in a separate copy',
  newCopyNote: 'Separate copy: the agent works on its own copy, not on your files.\nYou can comment on its changes.',
  newAsOrchestrator: 'Your choice starts at once as the main agent (the orchestrator), in this folder and without a separate copy; with Claude it uses the Opus model. To leave the screen press Ctrl+b, then d.',
  newRoleTitle: 'Should this agent have a role?',
  newRoleChosen: 'Role: {name}',
  newRoleUnavailable: 'Note: this tool cannot be given a role yet. It needs a one-time setup first: "ork setup-agy" for gemini, "ork setup-grok" for grok.',
  roleNone: 'No role (a normal agent)',
  roleTester: 'Tester: tries the work out and finds bugs',
  roleReviewer: 'Reviewer: only reviews, changes nothing (instruction only, not a technical lock)',
  roleCoder: 'Coder: writes what you ask for and tries it',
  roleAdvisor: 'Advisor: critiques the plan, writes no code (instruction only, not a technical lock)',
  rolesTitle: 'A role is the instructions an agent starts with.',
  rolesAdd: 'Add a new role',
  rolesRemove: 'Delete a role / restore its original',
  rolesRemoveTitle: 'Which role should be removed?',
  rolesEdit: 'Change',
  rolesDelete: 'Delete',
  rolesRestore: 'Restore the original',
  rolesDeleteConfirm: 'Delete the role "{name}"?',
  rolesRestoreConfirm: 'Restore "{name}"? Your change will be deleted.',
  rolesReviewerNote: 'Note: "changes nothing" or "writes no code" is only an instruction; it does not technically lock the agent.',
  rolesNeedsSetup: 'Start an agent first; then you can add and change roles.',
  usageNeedsSetup: 'Nothing used yet. Start an agent first.',
  tasksTitle: 'Tasks: when its turn comes, a task is sent to its agent.',
  tasksNone: 'No tasks yet.',
  tasksMore: '  … and {n} more tasks (all of them: ork task list in the terminal)',
  tasksAdd: 'Add a task',
  tasksIssue: 'Give a GitHub issue to an agent as a task',
  tasksDone: 'Mark a task done',
  tasksAgentTitle: 'Which agent gets the task?',
  tasksNoAgents: 'Start an agent first to give it a task.',
  tasksAfterTitle: 'Should this task be sent only after another task is done?',
  tasksAfterNone: 'No, send it now',
  tasksAfterItem: 'After: {task}',
  tasksDoneTitle: 'Which task is done? The tasks after it are sent.',
  taskWaiting: 'waiting',
  taskReady: 'ready, not sent yet',
  taskSent: 'sent',
  taskDone: 'done',
  taskCancelled: 'cancelled',
  taskBlockedCancelled: 'after a cancelled task, will not start by itself',
  taskAgentGone: 'agent not running, sent once it is back',
  notesTitle: 'Project notes: every agent working in this folder reads them.',
  notesNone: 'No notes yet. For example: "Tests run with npm run gate."',
  notesAdd: 'Add a note',
  notesRemove: 'Delete a note',
  notesAsk: 'Write the note (leave empty or press Esc: back):',
  notesRemoveTitle: 'Which note should be deleted?',
  notesByYou: 'you',
  notesNeedsSetup: 'Start an agent first; then you can add notes.',
  yes: 'Yes',
  newBadFolder: 'An agent cannot be started here (your home folder and system folders are protected):',
  newBadFolderNext: 'In the terminal, go to your project folder and type "ork" again.',
  issueAsk: 'GitHub issue number or URL (leave empty or press Esc: back):',
  issueNote: 'The issue is read from this folder\'s GitHub repository (read-only, nothing is written to GitHub):',
  issueCliTitle: 'Which AI should work on issue #{ref}?',

  leaveHint: 'To leave without stopping the agent: Ctrl+b, then d',
  closeWarning: 'Careful: closing the terminal window stops the agent.',

  connectTitle: 'Which agent do you want to connect to?',
  connectGo: 'Connect',

  statusIdle: 'idle',
  statusBusy: 'working',
  statusWaiting: 'waiting for approval',
  statusStarting: 'starting',
  statusLimit: 'usage limit reached',

  approvalsNone: 'Nothing is waiting for approval.',
  approvalsTitle: '{name} is asking for your approval ({index}/{total}):',
  approvalsApprove: 'Approve',
  approvalsReject: 'Reject',
  approvalsSkip: 'Skip for now',
  approvalsElsewhere: 'This question cannot be answered here. You need to connect to the agent.',
  approvalsConnect: 'Connect to the agent and answer there',

  resumeTitle: 'Closed agents: {names}.\nBring them back with their old conversations?',
  resumeGo: 'Yes, bring them back',

  worktreesTitle: 'Working folders of finished agents you started in a separate copy. These can be removed:',
  worktreesKept: '{kept} copies stay: they hold unsaved work or work that is not on another branch yet.',
  worktreesNone: 'Nothing to remove. Copies that hold work are never touched.',
  worktreesConfirm: 'Remove them? Only copies whose work is fully saved are removed; a branch whose work is on another branch is deleted too.',
  worktreesGo: 'Yes, remove',

  panelOpened: 'The web panel opened in your browser.',
  panelStarted: 'The panel runs in the background and stays open after you quit this menu.',
  panelHowStop: 'To close it: choose "Open the web panel" in this menu, then "Close the panel".',
  panelElsewhere: 'The panel is already open (at {url}).\nIts access link (a secret key) is shown only when the panel starts, so it cannot be shown again here.\nFor a new link, close the old panel ({how}), then open the panel again from here.',
  panelStopKill: 'in a terminal: kill {pid}',
  panelStopCtrlC: 'press Ctrl+C in the terminal that opened it',
  panelFailed: 'The panel could not be opened (port {port} may be in use by another program). Type "ork ui" in the terminal to see why.',
  panelClose: 'Close the panel',
  panelClosed: 'The web panel is closed.',
  panelNeedsSetup: 'Start an agent first; then the panel can be opened.',

  reviewTitle: 'Whose changes do you want to comment on?',
  reviewNone: 'No open agent works in its own copy.\nTo comment, choose "Start a new agent" → "Start in a separate copy".',
  stopTitle: 'Which agent do you want to stop?',
  stopAll: 'Stop all of them',
  stopConfirm: 'Stop {name}? Its work may be left unfinished.',
  stopConfirmAll: 'Stop ALL open agents? Their work may be left unfinished.',
  stopNo: 'No, cancel',
  stopYes: 'Yes, stop',

  settingsTitle: 'Settings\nThe first two rows apply to Claude only. Codex, Gemini, Grok and the others ask by their own rules;\nwhen they ask, the answer waits for you in "Approvals".',
  settingsNeedsSetup: 'Start an agent first; then settings can be changed.',
  settingsRoot: 'Claude agents you start: {value}',
  settingsChild: 'Claude helpers started by agents: {value}',
  settingsTelegram: 'Phone notifications (Telegram): {value}',
  settingsLanguage: 'Language / Dil: English',
  settingsRetention: 'History: {value}',
  retentionForever: 'kept forever',
  retentionDaysValue: 'older than {days} days is deleted',
  retentionTitle: 'How long should the history be kept?',
  retentionNote: 'What is deleted: the record of what agents did, and messages that were read. Unread messages are never deleted.\nYour Claude, Codex and Gemini conversation histories are not affected.',
  retentionChooseForever: 'Keep forever (delete nothing)',
  retentionChooseDays: 'Delete what is older than {days} days',
  modeAsk: 'ask you first',
  modeAuto: 'work without asking',
  modeTitle: 'Should these agents ask you before they do something?',
  modeNote: 'An agent that works without asking does not ask before writing files or running commands.\nThe change applies to agents started from now on.',
  modeChooseAsk: 'Yes, ask me first (safer)',
  modeChooseAuto: 'No, work without asking',
  on: 'on',
  off: 'off',
  telegramTitle: 'Telegram notifications',
  telegramSetup: 'Set up (asks step by step)',
  telegramTest: 'Send a test message',
  telegramOff: 'Turn off',
  telegramIntro: 'You get a notification on your phone when an agent finishes or asks you for approval.',
  telegramStep1: '1. Open @BotFather in Telegram, type /newbot and give your bot a name.',
  telegramStep2: '2. BotFather gives you a long key (token); copy it.',
  telegramStep3: '3. Choose "Set up" below, paste the key (it stays hidden), press Enter.',
  telegramStep4: '4. A code appears: open your bot, press Start and send it that code.',
  telegramWhen: 'Notifications are sent while the web panel (ork ui) is running.',

  helpTitle: 'Help',
  helpBody:
    'Orknex runs AI agents in your terminal.\n' +
    '1. Go to your project folder in the terminal, type "ork", choose "Start a new agent".\n' +
    '2. Talk to the agent on the screen that opens.\n' +
    '   To leave it running and return to the menu: Ctrl+b, then d.\n' +
    '   Closing the window stops the agent; "Bring back closed agents" reopens it.\n' +
    '3. When an agent needs permission, "See what is waiting for approval" appears at the top.\n' +
    '4. When you are done, choose "Stop an agent".\n\n' +
    'Under "More":\n' +
    '  Tasks: give an agent work.\n' +
    '  Project notes: write what every agent should know.\n' +
    '  Roles: decide how an agent works.\n' +
    '  Comments: write line comments on an agent\'s changes.',
  helpCommands: 'Show all commands (you do not need to remember them)',

  errorGeneric: 'That did not work:',
};

export const TEXTS: Readonly<Record<MenuLanguage, Readonly<Record<TextKey, string>>>> = { tr: TR, en: EN };

export const DEFAULT_PANEL_PORT = 4321;

/**
 * The `worktrees clean` call for exactly the worktrees the operator confirmed. One `--path` per item, so a
 * worktree that became removable while the dialog was open is never removed with them.
 */
export function worktreeCleanArgs(confirmed: ReadonlyArray<{ path: string }>): string[] {
  return ['worktrees', 'clean', ...confirmed.flatMap((w) => ['--path', w.path])];
}

/** The web panel's port: `ORKNEX_UI_PORT` when it is a valid port, else the default. */
export function panelPort(env: NodeJS.ProcessEnv = process.env): number {
  const port = Number(env.ORKNEX_UI_PORT);
  return Number.isInteger(port) && port > 0 && port < 65536 ? port : DEFAULT_PANEL_PORT;
}

export function text(lang: MenuLanguage, key: TextKey, vars: Record<string, string | number> = {}): string {
  return TEXTS[lang][key].replace(/\{(\w+)\}/g, (whole, name: string) => String(vars[name] ?? whole));
}

/** The language highlighted on first run, from the usual locale variables. */
export function detectLanguage(env: NodeJS.ProcessEnv): MenuLanguage {
  const locale = env.LC_ALL || env.LC_MESSAGES || env.LANG || '';
  return /^tr(?:[_.-]|$)/i.test(locale) ? 'tr' : 'en';
}

export interface MenuItem<T extends string = string> {
  id: T;
  label: string;
}

export interface MenuState {
  open: number;
  waiting: number;
  resumable: number;
  /** Names of the closed agents, for the bring-back screen (optional). */
  resumableNames?: string;
  /** Finished agents' worktrees still on disk (optional: older callers leave it out). */
  worktrees?: number;
}

export type MainAction =
  | 'approvals'
  | 'new'
  | 'more'
  | 'usage'
  | 'connect'
  | 'resume'
  | 'worktrees'
  | 'panel'
  | 'stop'
  | 'settings'
  | 'help'
  | 'quit';

/** The main menu for the current state. The first item is the preselected one. */
export function mainItems(state: MenuState, lang: MenuLanguage): MenuItem<MainAction>[] {
  const item = (id: MainAction, key: TextKey): MenuItem<MainAction> => ({
    id,
    label: text(lang, key, { ...state }),
  });
  return [
    ...(state.waiting > 0 ? [item('approvals', 'menuApprovalsWaiting')] : []),
    item('new', 'menuNew'),
    ...(state.open > 0 ? [item('connect', 'menuConnect')] : []),
    ...(state.waiting > 0 ? [] : [item('approvals', 'menuApprovals')]),
    ...(state.resumable > 0 ? [item('resume', 'menuResume')] : []),
    ...((state.worktrees ?? 0) > 0 ? [item('worktrees', 'menuWorktrees')] : []),
    item('usage', 'menuUsage'),
    item('panel', 'menuPanel'),
    item('more', 'menuMore'),
    ...(state.open > 0 ? [item('stop', 'menuStop')] : []),
    item('settings', 'menuSettings'),
    item('help', 'menuHelp'),
    item('quit', 'quit'),
  ];
}

export function headerLine(state: MenuState, lang: MenuLanguage): string {
  const key: TextKey = state.open === 0 ? 'headerNone' : state.waiting > 0 ? 'headerWaiting' : 'headerOpen';
  return text(lang, key, { ...state });
}

export type Key = 'up' | 'down' | 'enter' | 'back' | 'interrupt' | { digit: number };

/** Shortcut of each row, in order. Stops before `j`, which moves the selection. */
const SHORTCUTS = '123456789abcdefghi';

/** One raw-mode input chunk to keys. A lone Esc (or `q`) is "back"; unknown input is ignored. */
export function parseKeys(chunk: string): Key[] {
  const keys: Key[] = [];
  const re = /\x1b(?:\[|O)([0-9;]*)([A-Za-z~])|[\s\S]/g;
  for (let match = re.exec(chunk); match !== null; match = re.exec(chunk)) {
    const [whole, , final] = match;
    if (final !== undefined) {
      if (final === 'A') keys.push('up');
      if (final === 'B') keys.push('down');
    } else if (whole === '\x03' || whole === '\x04') {
      keys.push('interrupt');
    } else if (whole === '\r' || whole === '\n') {
      keys.push('enter');
    } else if (whole === '\x1b' || whole === 'q' || whole === 'Q') {
      keys.push('back');
    } else if (whole === 'k') {
      keys.push('up');
    } else if (whole === 'j') {
      keys.push('down');
    } else if (SHORTCUTS.includes(whole)) {
      keys.push({ digit: SHORTCUTS.indexOf(whole) + 1 });
    }
  }
  return keys;
}

export type Step = { index: number; done?: 'choose' | 'back' | 'interrupt' };

export function step(index: number, count: number, key: Key): Step {
  if (key === 'up') return { index: (index - 1 + count) % count };
  if (key === 'down') return { index: (index + 1) % count };
  if (key === 'enter') return { index, done: 'choose' };
  if (key === 'back') return { index, done: 'back' };
  if (key === 'interrupt') return { index, done: 'interrupt' };
  return key.digit <= count ? { index: key.digit - 1, done: 'choose' } : { index };
}

/** Screen text comes from agents: drop control characters so it cannot drive the terminal. */
export function printable(value: string): string {
  return value.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '').replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/g, ' ');
}

/** Visible length of a string: colour codes take no room. */
const visibleLength = (value: string): number => value.replace(/\x1b\[[0-9;]*m/g, '').length;

/**
 * Word-wraps text to `width` columns at spaces, line by line. A line keeps its leading indent on the
 * continuation lines; a word longer than the width stays whole. Colour codes do not count as width.
 */
export function wrapText(value: string, width: number): string {
  const max = Math.max(20, Math.floor(width));
  return value
    .split('\n')
    .map((line) => {
      if (visibleLength(line) <= max) return line;
      const indent = /^ */.exec(line)?.[0] ?? '';
      const words = line.slice(indent.length).split(' ');
      const out: string[] = [];
      let current = indent;
      let hasWord = false;
      for (const word of words) {
        if (hasWord && visibleLength(current) + 1 + visibleLength(word) > max) {
          out.push(current);
          current = indent + word;
        } else {
          current += hasWord ? ` ${word}` : word;
        }
        hasWord = true;
      }
      out.push(current);
      return out.join('\n');
    })
    .join('\n');
}

export interface Screen {
  lines: readonly string[];
  items: readonly MenuItem[];
  index: number;
  hint: string;
  /** false hides the number shortcuts (the caller also ignores digit keys). */
  numbers?: boolean;
  /** Terminal width; long lines are word-wrapped to it. Omitted: no wrapping. */
  width?: number;
}

export function renderScreen(screen: Screen, color: boolean): string {
  const paint = (code: string, value: string): string => (color ? `\x1b[${code}m${value}\x1b[0m` : value);
  const rows = screen.items.map((item, i) => {
    const number = screen.numbers !== false && i < SHORTCUTS.length ? `${SHORTCUTS[i]}.` : '  ';
    // Labels carry folder names; a name must not reach the terminal as a control sequence.
    const label = stripTerminalControlsLine(item.label);
    return i === screen.index ? paint('7;1', `> ${number} ${label} `) : `  ${number} ${label}`;
  });
  const wrap = (value: string): string => (screen.width === undefined ? value : wrapText(value, screen.width));
  return [
    paint('1;36', 'Orknex'),
    '',
    ...screen.lines.map((line) => wrap(stripTerminalControls(line))),
    '',
    ...rows.map(wrap),
    '',
    ...wrap(screen.hint).split('\n').map((l) => paint('2', l)),
    '',
  ].join('\n');
}

/** Same rule as the web panel's operator desk: a live root agent named like one, or with helpers. */
export function hasOrchestrator(
  agents: ReadonlyArray<{ id: string; name: string; parentId: string | null; status: string }>,
): boolean {
  return agents.some(
    (a) =>
      !a.parentId &&
      ['idle', 'busy', 'waiting_approval', 'starting'].includes(a.status) &&
      (/orchestr/i.test(a.name) || agents.some((c) => c.parentId === a.id)),
  );
}
