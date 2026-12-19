# Orknex

**Just orchestration. No office politics.**

One-page overview: https://nexfabric.github.io/orknex/

Orknex is a local-first multi-agent orchestrator: it runs coding agents (Claude Code, Codex, Gemini `agy`,
Grok, Muse and Evren) in isolated `tmux` sessions, lets them message each other through a SQLite inbox and MCP, and
keeps every CLI's own approvals ON. You watch and steer everything from one terminal and a read-only local panel.

- Runs each agent in its own isolated `tmux` session on a dedicated socket, so your own tmux sessions are untouched.
- Lets agents send messages to each other through a SQLite inbox and MCP tools.
- Keeps each CLI's approval prompts on; you answer them yourself with `ork approvals`.
- Shows every agent live in a local web panel bound to `127.0.0.1`, and can move pending work to another CLI when a quota runs out ([details](#usage-limits)).

> Orknex is an independent project. It is not affiliated with, endorsed by or sponsored by Anthropic, OpenAI,
> Google, xAI, Meta or any other vendor of the agent tools it can start; all product names belong to their owners.

## Quick start

**Requirements:** macOS or Linux (on Windows use WSL), Node.js `>= 20.15.0`, `tmux` **3.3 or newer**
(`brew install tmux` / `sudo apt install tmux`; `npm` does not install it for you), git, and at least one agent CLI you
are signed in to.

**Install:** `npm i -g orknex` works only after the first release (not published yet). Until then, install from a
checkout of this repository:

```bash
npm ci && npm run build
npm link        # puts `orknex`, `ork` and `orknex-mcp` on your PATH
```

Then, in a project folder:

```bash
ork --version                   # prints the installed version
ork                             # opens the menu (language, start an agent, approvals, web panel)
ork claude w1                   # starts a Claude Code agent named w1 and attaches to it
ork status                      # lists running agents
ork ui                          # starts the web panel and prints its one-time access link
ork approvals                   # shows pending approval prompts and their codes
ork approve w1 --code <code>    # answers one from your own terminal (add --deny to reject)
```

Detach from an agent with `Ctrl+b` then `d`; closing the terminal window stops the agent.

The web panel opens only through the one-time access link (`http://127.0.0.1:4321/?k=<token>`) that `ork ui` prints and
opens; the menu opens it for you. The token is new at every start, and plain `http://127.0.0.1:4321` shows a 401 page.
The panel speaks Turkish or English per browser: the TR | EN switch in its header (kept only in a browser cookie), else the browser's language, else the interface language (saved menu language, else the system locale).

More: [Quick Start (`ork` Shortcut)](#quick-start-ork-shortcut), [CLI Command Reference](#cli-command-reference),
[Safety Guarantees](#safety-guarantees), [Prerequisites](#prerequisites).

**Türkçe kullanıcılar:** [Türkçe bölüm](#kurulum-adım-adım) (kurulum, ilk 10 dakika ve Türkçe kullanım rehberi).

---

A small, safe multi-agent orchestrator built over `tmux`, SQLite (WAL), and MCP
so coding agents (Claude Code, Codex CLI, Gemini `agy`, xAI Grok Build `grok` and
Meta Muse Code `muse`, plus the optional `evren` provider: the Codex harness on an OpenAI-compatible gateway) can run in isolated
tmux sessions, exchange messages, and be monitored live while keeping each CLI's
**approvals ON** (for Claude you choose per role with `ork mode`: by default the agents
you start ask, the agents they start run in `auto`).

> Read [ARCHITECTURE.md](./ARCHITECTURE.md) for the internal design,
> or [SPEC-phase1.md](./SPEC-phase1.md) for the technical spec.

---

## Kurulum (adım adım)

**Sadece orkestrasyon. Ofis politikası yok.**

Görevi terminalden ver, ekibini Orknex Stage üzerinden izle.

1. **Gerekenler:** macOS ya da Linux (Windows'ta WSL içinde), Node.js 20.15 veya üstü, `tmux` 3.3 veya üstü ve kullanacağın en az bir ajan programı (Claude Code, Codex, Gemini `agy`, Grok ya da Muse; kendi hesabınla girişli olmalı).
2. **tmux'u kur.** `npm` bunu senin yerine yapmaz.
   - Mac: `brew install tmux` (Homebrew yoksa önce https://brew.sh)
   - Ubuntu / Debian: `sudo apt install tmux` · Fedora: `sudo dnf install tmux` · Arch: `sudo pacman -S tmux`
3. **Orknex'i kur:** `npm i -g orknex` yalnızca ilk sürüm çıktıktan sonra çalışır (henüz yayımlanmadı). Şimdilik kaynaktan kur, bu bugün çalışır: `npm ci && npm run build`, sonra `npm link`.
4. **Kontrol et:** `ork --version` bir sürüm numarası yazmalı. Sonra `ork init` çalıştır; tmux eksikse sana kurulum komutunu söyler.
5. **Başla:** bir proje klasörüne geç ve `ork` yaz. Menü açılır.

Takılırsan:
- `ork: command not found` → terminali kapatıp aç; yine olmazsa `$(npm prefix -g)/bin` klasörü PATH'te değildir.
- Menünün en üstünde "tmux kurulu değil…" yazıyor → yazdığı komutu çalıştır, sonra `ork`'u yeniden aç.
- Bir ajan açılmıyor → ajan programının (ör. `claude`) terminalde tek başına çalıştığından ve girişli olduğundan emin ol.
- Grok için bir kez `ork setup-grok`, Gemini için bir kez `ork setup-agy` gerekir.

---

## En kolay yol: menü (`ork`)

Komut ezberlemene gerek yok. Terminalde proje klasörüne geç ve sadece `ork` yaz.

- İlk açılışta dili sorar (Türkçe / English); sonra **Ayarlar**'dan değiştirebilirsin.
- Ok tuşları + Enter ile seçersin (ya da numarasına basarsın). `Esc` ya da `q`: bir adım geri, ana ekranda çıkış.
- Menüden: yeni ajan başlatma (rol seçerek), ajana bağlanma, onay verme / reddetme, kapananları geri getirme,
  **Diğer** (altında **Rollerim**, **Görevler** (GitHub hazırsa "GitHub issue'sunu bir ajana görev olarak ver" de burada) ve **Proje notları**),
  **Kullanım**, web panelini açıp kapatma (menü panelin tek seferlik bağlantısını senin için açar), ajan durdurma, ayarlar (Telegram kurulumu adım adım yazılıdır; geçmiş kayıtların ne kadar saklanacağı da burada) ve yardım.
- Onay bekleyen varsa en üstte çıkar. Sorunun sade açıklaması ve risk seviyesi düğmelerin hemen üstünde yazar.
  Hazır seçili olan **Geri**'dir; yanlışlıkla onaylamazsın. Bu ekranda numara tuşları da kapalı.
- Ajanın ekranındayken menüye dönmek için `Ctrl+b`, sonra `d`. Pencereyi kapatmak ajanı durdurur.

## The easy way: the menu (`ork`)

You do not need to remember any command. Go to your project folder in a terminal and type just `ork`.

- The first run asks for a language (Türkçe / English); change it later under **Settings**.
- Pick with the arrow keys and Enter (or press the number). `Esc` or `q`: one step back, and quit on the main screen.
- From the menu: start an agent (with or without a role), connect to one, approve or reject, bring back closed
  agents, **Usage**, open or close the web panel (the menu opens its one-time access link for you), stop an agent, clean up finished copies (worktrees), **More** (roles, tasks, project notes, comments on changes), settings (including how long history is kept) and help.
- Pending approvals appear at the top. A plain-language explanation and risk level sit right above the buttons,
  and **Back** is preselected. Number shortcuts are off on that screen, so a repeated key never approves.
- To return from an agent to the menu press `Ctrl+b`, then `d`. Closing the window stops the agent.

The menu opens only in your own terminal; in scripts, pipes and agent shells bare `ork` prints the help as
before. Every action runs the normal CLI command, with the same safety checks.

---

## İlk 10 dakika (Türkçe)

Hedef: bir ana ajan işleri yürütür, sen onayları tek yerden verirsin.

1. **Proje klasörüne geç ve `ork` yaz.** İlk açılışta dili seç.
2. **Yeni ajan başlat** → **Claude** (ya da istediğin yapay zekâ). Orkestratör yoksa seçtiğin hemen
   orkestratör (senin ana ajanın) olarak açılır. O açıkken aynı seçenek rol de sorup normal ajan başlatır.
   - "Bu klasöre güveniyor musun" sorusu çıkarsa **Enter'a basma** (varsayılan seçenek çıkıştır):
     önce aşağı ok, sonra Enter.
   - Alt satırda `manual mode on` yazar. Öyle kalsın; shift+tab'a basma.
   - Varsayılan: **senin açtığın** Claude ajanı sorar, **ajanın açtığı** Claude yardımcıları sormadan çalışır.
     Hepsi sorsun istersen menüde **Ayarlar**'dan değiştir ([`ork mode`](#claude-onay-modu-ork-mode)).
3. **Ne istediğini ajana yaz.** Yardımcı gerekiyorsa söylemen yeter: "bana bir testçi ajan aç"
   (bunun için senden izin ister).
4. **Menüye dön:** `Ctrl+b`, sonra `d`. Ajan çalışmaya devam eder. Terminal penceresini kapatırsan durur.
5. **Onay:** bir ajan izin beklerse menünün en üstünde **Onay bekleyenlere bak** çıkar. Açıklamayı oku, **Onayla** ya da **Reddet**. Menüden cevaplanamayan soruda ajana bağlanırsın.
6. **İzle:** **Web panelini aç** → **Görevler**: kim kime hangi işi verdi, durumu ve gelen cevap.
   `TAHMİNİ` yazıyorsa işçi cevabı göreve bağlamamıştır; senin bir şey yapman gerekmez.
   **Değişiklikler** sekmesi, seçili ajanın dosyaları nasıl değiştirdiğini gösterir. Gizli ve hassas dosyaların
   (`.env`, anahtarlar, `package.json`, `auth/` gibi) ve git'e eklenmemiş yeni dosyaların içeriği gösterilmez.
   Panel yalnızca gösterir. Her açılışta yeni, tek seferlik bir erişim bağlantısı (`http://127.0.0.1:4321/?k=…`) üretilir; menü bunu senin için açar, `ork ui` yazdırır. Düz `http://127.0.0.1:4321` adresi 401 sayfası gösterir; bağlantıyı kimseyle paylaşma.
7. **Bitince:** **Bir ajanı durdur** (birden fazla ajan açıksa **Hepsini durdur** da vardır).

Sonra bakılacaklar: **Kullanım** (kim ne kadar harcadı), **Diğer → Rollerim**, **Ayarlar** (Claude onay modu, Telegram bildirimi, dil, **Geçmiş kayıtlar**: varsayılan hep saklanır, istersen eski kayıtlar silinir). Bilgisayar yeniden başlarsa menüde **Kapanan ajanları geri getir** çıkar
(claude, codex, gemini ve grok).

**Komutla yapmak istersen** (menü model ve ad sormaz):

```bash
ork claude orchestrator --model opus     # ana ajan, adı ve modeliyle
ork codex w1 --no-attach                 # pencere kaplamayan işçi (başka terminalden)
ork claude w2 --wt --no-attach           # aynı klasörde ikinci düzenleyici ajan
ork send --to orchestrator --body "…" --idempotency-key gorev-1
ork approvals                            # soru ve kod; sonra: ork approve <ad> --code <kod>  (--deny: reddet)
ork stop --all
```

grok için bir kez `orknex setup-grok`, gemini için bir kez `orknex setup-agy` gerekir. Orkestratörün ekranından
onaylamak için gösterdiği `! orknex approve <ad> --code <kod>` satırını yaz (yalnızca `manual mode on` iken çalışır).
Onayı **sadece sen** verirsin. Ajan ekranında fare tekerleği kaydırır; metin seçmek için **Option** basılı sürükle.

Kurulumdan sonra `ork --version` çalışmıyorsa terminali kapatıp aç; yine çalışmıyorsa `npm`'in global klasörü PATH'te değildir (üstteki **Kurulum** bölümüne bak).

---

## Quick Start (`ork` Shortcut)

Instead of running `init` + `start` + `attach` manually in every project folder, use `ork`:

```bash
# Terminal 1 (inside project A) -> auto-allows folder, names orkagent1, connects directly
ork claude

# Terminal 2 (inside project B) -> auto-allows folder, names orkagent2, connects directly
ork codex

# Terminal 3 (optional Gemini/agy, or custom name / isolated git worktree)
ork gemini
ork grok          # xAI Grok Build (run `orknex setup-grok` once for messaging)
ork muse          # Meta Muse Code
ork gemini g --model gemini-4-hydrogen-high   # agy with a chosen model (ids: `agy models`, gemini-* only)
ork evren         # Codex harness + Evren LLM Gateway model (default deepseek-v4.1-flash)
ork evren rev --model glm-5.3
ork claude backend --wt

# Watch all running agents in your browser (prints and opens a one-time link to 127.0.0.1:4321)
ork ui
```

Give the orchestrator its own terminal window and keep it open. On Claude's first-run folder-trust prompt
the default choice exits — pick **"Yes, I trust"** with the arrow key, then Enter. To free the terminal
without stopping the agent, detach with `Ctrl+b` then `d` (closing the window stops it).

### Agent lifetime: terminal window vs. detach

| What you do | What happens to the agent |
| --- | --- |
| Close the terminal window/tab where you ran `ork <cli>` | **The agent is stopped** and its name (`orkagent<N>`) is freed for the next launch. |
| `Ctrl+b` then `d` (on a Mac: hold `control`, press `b`, release both, press `d`) | **The agent keeps running** in the background (visible in `ork ui` / `ork status`). Re-attach with `ork attach <name>`. |
| The same agent is open in two terminals and you close one | The agent keeps running; it stops only when the last terminal closes (unless detached with `Ctrl+b d`); this holds for `ork attach <name>` terminals too. |
| Any other detach (`Ctrl+b :` then `detach`, `Ctrl+b D`, `tmux detach-client`, a dropped SSH connection) | Counts as a window close: the last client leaving **stops the agent**. Only the rebound `Ctrl+b d` keeps it. |
| Detach from one agent while others are running, also when you launched from inside your own tmux | Only that terminal's agent is affected; detaching never stops another agent. |
| `ork <cli> --no-attach` / `ork start` | No terminal is tied to it; it runs until `ork stop <name>` or `ork stop --all`. |
| `ork stop <name>` / `ork stop --all` | Stops one agent (and its descendants) or every active agent. |

The mouse wheel scrolls the conversation inside an agent's terminal (tmux mouse mode); hold **Option** while
dragging to select text. A plain drag copies the selection and shows "✓ Copied" on the bottom line. This applies to agents started after the update.

Only agents launched after this behavior shipped carry the close-terminal hook; agents that were already running keep the old behavior until restarted. The same holds for every launch-time setting (e.g. the `--disallowedTools` deny of the approve command and the hard-coded Claude/Gemini launch guards) and for each agent's own MCP server: after an update restart `ork ui` and the agents. Limit detection and task cancellation run in `ork ui` / the CLI.

---

## Ajan rolleri (`ork roles`)

Rol, bir ajanın işe başlarken aldığı hazır talimattır. Her seferinde aynı şeyi yazmazsın.

- **Hazır roller:** testçi (dener, hata bulur), inceleyici (sadece inceler), kodlayıcı (yazar ve dener), danışman (planı eleştirir, kod yazmaz).
  İnceleyicinin "hiçbir şeyi değiştirme" kuralı bir talimattır, kilit değildir; gerçek kilit için `--read-only` kullan.
- **Menüden:** `ork` yaz. "Yeni ajan başlat" sana rol sorar (Enter: rolsüz). "Diğer → Rollerim" ile rol ekler, okur,
  değiştirir, silersin. Eklerken adını yazar, ne yapacağını kendi cümlelerinle anlatır, boş satırda Enter'a basarsın.
- **Komutla:** `ork claude --role testci` · `ork roles` · `ork roles add` · `ork roles show <rol>` ·
  `ork roles edit <rol>` · `ork roles remove <rol>` (hazır rolde: ilk haline döndürür).
- **Ajandan isteyerek:** çalışan ajanına "bana bir testçi ajan aç" de.

Ajanlar rolleri yalnızca seçebilir; ekleyemez, değiştiremez, silemez. Rol, yeni ajana ilk mesajı olarak gider;
`ork resume` rolü korur. Gemini ve Grok'ta önce bir kez `ork setup-agy` / `ork setup-grok` gerekir.
Dosyalar `~/.orknex/roles/` içindedir (düz metin, en çok 4 KB).

## Claude onay modu (`ork mode`)

```bash
ork mode                      # mevcut ayarı göster
ork mode yardimci sor         # ajanların açtığı yardımcılar her şeyi sorsun
ork mode yardimci otomatik    # (varsayılan) yardımcılar sormadan çalışsın
ork mode ana otomatik         # senin açtığın ajan da otomatik çalışsın
```

Varsayılan: senin açtığın (ana) ajan sorar, yardımcılar otomatiktir. Ayar kalıcıdır, yeni açılan ajanlarda
geçerlidir ve yalnızca kendi terminalinden değiştirilebilir. Ana ajan otomatik moddaysa onun ekranındaki
`! orknex approve` çalışmaz.

---

## Proje notları (`ork note`)

Bir ajanın öğrendiğini diğerleri de bilsin: not, o projede açık olan ajanlara hemen, yeni açılanlara
başlarken gider. Menüde **Diğer → Proje notları**.

```bash
ork note                                  # bu klasörün notları
ork note add "Testler npm run gate ile çalışır"
ork note remove <id>
```

- Ajanlar da `note_add` aracıyla not yazabilir; kaydedilmeden önce sana sorulur. Onay sormadan çalışan
  ajanlar (otomatik moddaki Claude, grok, muse, salt okunur) not yazamaz. Silmek yalnızca sende.
- Not en fazla 500 karakter, proje başına 20 not; ajanlara talimat değil bilgi olarak verilir.

## Yeniden başlatmadan sonra devam (`ork resume`)

Bilgisayar ya da tmux kapanıp açıldığında ajanlar kendiliğinden geri gelmez; `ork status` kaç tanesinin
geri getirilebileceğini söyler.

```bash
ork resume w1       # tek ajanı eski konuşmasıyla geri getir
ork resume --all    # yeniden başlatmada ya da pencere kapanınca duranların hepsi
```

- **claude**, **codex**, **gemini** ve **grok** (grok ile devam etme henüz canlıda denenmedi). evren ve muse
  henüz desteklenmiyor.
- codex konuşma numarasını Orknex'e ilk araç çağrısında bildirir: Orknex'ten hiç mesaj okumamış ya da
  göndermemiş bir codex ajanı geri getirilemez. gemini ajanında numara, o ajana ait agy günlüğünden okunur.
- Aynı ad, aynı klasör (`--wt` ajanında aynı dal), aynı model ve salt okunur ayarı; Claude onay modu o anki
  `ork mode` ayarından gelir. Yarım kalan görevlerin özeti ajanın gelen kutusuna yazılır.
- Açılan ekranda ayarlanandan daha gevşek bir mod görülürse ajan durdurulur. Ekranda bir soru varsa mod
  doğrulanamaz: bağlanıp (`ork attach`) kontrol et.
- `--all`, `ork stop` ile senin durdurduklarını ve 7 günden eskileri almaz. Ekip yukarıdan aşağı açılır;
  bir yardımcı, üst ajanı geri gelmeden açılmaz, üst ajan hiç kapanmadıysa da açılmaz.
- Bu özellikten önce açılmış ajanlar geri getirilemez. Komut yalnızca kendi terminalinden çalışır.

---

## Kota dolunca otomatik aktarım

**Sürekli takip için `ork ui` açık kalsın.** Claude, Codex, Gemini (`agy`), Grok, Muse ve Evren
aynı aktarım kuralını kullanır. Orknex terminaldeki kota uyarısını izler. Hesabında ne kadar
kota kaldığını önceden ölçmez. `ork usage` ile gördüğün tüketim istatistikleri ayrı bir özelliktir.

Örneğin aynı orkestratörün işçileri olan agy, Claude ve Codex aynı projede çalışıyor olsun.
agy'nin kota uyarısı çalışmadığı sırada en az 5 saniye görünürse Orknex bekleyen, yanıtsız işi
uygun olan Claude'a aktarabilir. Claude da kotaya takılırsa iş Codex'e geçebilir. Orknex
aktarım için onay istemez. Hedef ajanın kendi araç onayları geçerliliğini korur.

| Durum | Orknex ne yapar? |
|---|---|
| Uygun işçi var | Aynı projede, aynı üst ajana bağlı, farklı bir CLI kullanan boşta bir işçi seçer. Aynı çalışma klasörünü tercih eder. İşçinin mesaj kutusu bağlı ve boş olmalı, erişim profili uyumlu olmalı. |
| Aktarım oldu | Eski teslimatı iptal eder, görev mesajını yeni ajanın kutusuna koyar. Gönderen ve görev bağımlılıkları korunur. Sohbet geçmişi, yerel dosyalar ve kaydedilmemiş değişiklikler taşınmaz. |
| Uygun işçi yok | Yeni ajan açmaz. `ork task` görevini yeniden gönderilmek üzere `ready` durumuna alır. Kota uyarısı kalkınca tekrar göndermeyi dener. Sıradan mesajın teslimatını iptal eder ve gönderene bildirir. |
| Ajan mesajı onaylamış veya açıkça yanıtlamış | İşi ikinci kez göndermez. Ajanın kendi içinde başlattığı alt görevler ayrıca taşınmaz. |

**İşi kim aldı?** Panelde `KOTA DOLDU` ve eski teslimatta `İPTAL · KOTA DOLDU` görebilirsin.
Aynı işi yeniden göndermeden önce kendi terminalinde `ork inbox` ile aktarım bildirimindeki
ajan adlarını ve iş sayılarını kontrol et. `ork task list` ile kayıtlı görevlerin güncel
sahibini gör. Kota uyarısı kalkıncaya kadar ilk ajana yeni görev gönderemezsin.

## Telegram bildirimi (`ork telegram`)

Bir ajan onay beklediğinde, kotası dolduğunda ya da açıldığında, sana mesaj yazdığında veya koptuğunda
telefonuna kısa bir Telegram mesajı gelir (ör. `Orknex: w2 (codex) 40 sn'dir onay bekliyor.`).

Kurulum:

1. Telegram'da **@BotFather**'ı aç ve `/newbot` yaz.
2. Bota bir ad, sonra `bot` ile biten bir kullanıcı adı ver. Bu botu yalnızca orknex için kullan.
3. BotFather'ın verdiği token'ı kopyala.
4. Kendi terminalinde `ork telegram setup` çalıştır ve token'ı yapıştır (ekranda görünmez).
5. Ekranda çıkan 6 haneli kodu Telegram'da kendi botuna yaz. Telefonuna deneme mesajı gelir.

Diğer komutlar: `ork telegram status`, `ork telegram test`, `ork telegram off` (token'ı siler).
Sohbet kimliğini biliyorsan kod adımını `ork telegram setup --chat-id <id>` ile atlayabilirsin.

- Mesajlar `ork ui` açıkken ve bilgisayar uyanıkken gider; panel kapalıysa bir sonraki `ork` komutunun
  sonunda gönderilir. Bir saatten eski bildirim gönderilmez.
- Mesajda yalnızca ajan adı, CLI, olay türü ve süre, kota sıfırlanma saati veya kalan süre vardır. Ekran metni,
  mesaj içeriği, onay kodu, bağlantı veya komut gönderilmez.
- Yalnızca giden: Telegram'dan hiçbir şey onaylanamaz. Onay için bilgisayara dön.
- Son deneme de başarısızsa bildirim kapatılır (tekrar denenmez); çökmeden kalan tükenmiş kayıtlar sessiz gönderimde kapatılır ve `status` bunları bekleyen saymaz.
- Token `~/.orknex/telegram.env` dosyasında (`0600`) durur; bu komutlar ajan oturumlarından çalışmaz.

## Geçmiş kayıtlar ne kadar saklansın (`ork retention`)

Orknex, ajanların ne yaptığının kaydını ve okunmuş mesajları kendi veritabanında tutar. **Varsayılan: hep saklanır, hiçbir şey silinmez.**
İstersen menüde **Ayarlar → Geçmiş kayıtlar** satırından ya da komutla bir süre seç; o süreden eskiler günde en fazla bir kez silinir:

- `ork retention` — şu anki ayar · `ork retention 90` — 90 günden eskileri sil (7–3650) · `ork retention hep` — hep sakla
- Okunmamış mesajlar hiç silinmez. Claude, Codex, Gemini konuşma geçmişlerine dokunulmaz.

History retention (`ork retention <days>|forever`, or Settings → History in the menu): by default everything is kept forever;
with a number of days set, audit rows and read (acknowledged) messages older than that are deleted at most once a day. Unread messages
and the agent CLIs' own conversation histories are never touched.

## Kullanım: hangi ajan ne kadar harcadı (`ork usage`)

`ork usage` yaz, ya da menüde **Kullanım**'ı seç. Bugün ve son 7 gün için her ajanın kullandığı token
miktarını ("1,2 milyon") ve en çok kimin kullandığını gösteren çubuğu görürsün. Web panelinde her ajan
kartında aynı bilginin kısa hali ve üstte toplam yazar (yarım dakikada bir yenilenir).

```text
Bugün: toplam 1,1 milyon
  orkestrator  ████████████████████  900 bin
  testci       ████░░░░░░░░░░░░░░░░  200 bin
```

- Bunlar **para değil**, yalnızca miktar.
- **Claude**, **Codex** ve **Grok** ajanları ölçülür. **Gemini** ölçülemez (araç yerelde sayı tutmuyor); **Muse** ve **Evren** ölçülmüyor. Bunlar listede açıkça böyle yazar.
- Sayıya dahil olmayanlar: eski konuşmanın tekrar okunması (ayrıca tek satırda yazılır), Claude'un kendi
  içinde açtığı alt yardımcılar ve `/clear` sonrası başlayan yeni konuşma. Gerçek kullanım daha yüksek olabilir.
- Her şey bilgisayarındaki ajan kayıtlarından okunur: internete bir şey gitmez, konuşma metni gösterilmez
  ve saklanmaz.

## Safety Guarantees

- **Approvals ON by default:** Launches `claude` with explicit
  `--permission-mode manual` or `auto` as chosen with `ork mode` (rejecting
  `--dangerously-skip-permissions`, `bypassPermissions`, `dontAsk`, `acceptEdits`), launches `codex` with
  `-a on-request -s workspace-write` (rejecting bypass/never/full-access flags),
  blocks auto/yolo flags on `gemini`/`agy`, launches `grok` with
  `--permission-mode default` (overriding a global `always-approve` in
  `~/.grok/config.toml`; rejecting `--always-approve`, `--yolo` and every other
  mode) and `muse` with `--approval-mode untrusted` (rejecting `--yolo`,
  `--disable-approval`, `--disable-sandbox`, `--trust-workspace`, `never`).
  `evren` runs the same `codex` binary under the same codex guard plus a
  provider pin (see "Evren agents" below).
  See "Safety model per CLI" below: grok and muse do not ask before every
  action the way claude's manual mode does.
- **Zero raw terminal injection:** Message bodies are stored in SQLite, never
  typed into a terminal. Only the manager sends a fixed static wake nudge, and
  only when the target is verified `idle`.
- **Approval & runtime protection:** When an agent is paused on a prompt
  (`waiting_approval`), Orknex never touches its terminal and notifies you via
  macOS notification so you can inspect and approve manually. Runtime-exceeded
  alerts fire **at most once per agent** (default `maxRuntimeSec`: `28800` / 8h).
- **Tmux isolation:** All agents run on a dedicated tmux socket (`tmux -L orknex`),
  leaving your personal tmux sessions completely untouched.
- **Least-privilege identity:** Each agent gets an ephemeral
  `ork_` token injected only into its MCP server config
  (`~/.orknex/run/<id>.mcp.json`, `0600`), verified via SHA-256 +
  `timingSafeEqual`. Agents can only read/ack their own inbox and stop their own
  strict descendants.
- **Allowlist & redaction:** Working directories are `realpath`-checked against
  `allowedDirs` (and `ork` / `go` refuses sensitive dirs like `/`, `$HOME`,
  `~/.ssh`, `~/.gnupg`, `~/.aws`, `~/.config`, `~/.orknex`). Secrets (`ork_`,
  `sk-ant-`, `sk-`, `gh*_`, `AKIA`, `AIza`, JWT, Bearer/Basic headers, env
  secrets, PEM private keys) are redacted in messages, screen captures, audit
  logs, and JSONL logs.

---

## Prerequisites

- **Node.js** `>= 20.15.0`
- **npm**
- **tmux** `>= 3.3` (the minimum; verified on `3.3a`, `3.4` and `3.7b`). Older versions are not supported.
- **Claude Code CLI** (`claude`, verified on `v2.1.331`)
- **Codex CLI** (`codex`, optional)
- **Gemini / Antigravity CLI** (`agy`, optional)
- **xAI Grok Build** (`grok`, optional, verified on `1.0.92`)
- **Meta Muse Code** (`muse`, optional, verified on `1.4.25`; it auto-updates)
- **Optional OpenAI-compatible gateway (`evren` provider)**: credentials in `~/.config/evren/env`; the provider is off unless that file exists (only for `evren` agents; uses the `codex` binary, verified on `0.172`)
- macOS or Linux (macOS desktop notifications use `osascript`). `tmux` 3.3 or newer. The test suite and the gate are verified on Linux (Debian, Node 20, tmux); a run with real agent CLIs on a Linux machine is still pending. On Linux, `ork`/`go` also refuse to auto-allow system trees such as `/root`, `/var`, `/boot`, `/lib`, `/opt`, `/proc`, `/sys`, `/dev`, `/run` and `/srv`.

---

## Installation

```bash
cd /path/to/orknex
npm install
npm run build

# Link the CLI, short `ork` alias, and MCP server onto PATH
mkdir -p ~/.local/bin
ln -sf "$(pwd)/dist/cli.js" ~/.local/bin/orknex
ln -sf "$(pwd)/dist/cli.js" ~/.local/bin/ork
ln -sf "$(pwd)/dist/mcp.js" ~/.local/bin/orknex-mcp

# Verify
which orknex ork orknex-mcp
orknex --help
```

If `orknex --help` says "command not found", close and reopen the terminal; if it still fails, `~/.local/bin`
is not on your `PATH` (add `export PATH="$HOME/.local/bin:$PATH"` to your shell profile).

---

## Quickstart

1. **Initialize `~/.orknex` and allowlist your project folder:**
   ```bash
   orknex init --cwd /path/to/your/project --json
   ```

2. **Start a root agent (`main`):**
   ```bash
   orknex start --cwd /path/to/your/project --name main --json
   ```

3. **Attach to the agent (first time in a folder, accept Claude's trust prompt):**
   ```bash
   orknex attach main
   ```
   On Claude's folder-trust prompt the default choice exits — pick **"Yes, I trust"** with the arrow key,
   then press Enter. Do not close that window: it would stop the agent. Detach with `Ctrl+b` then `d`.

4. **Check status of all running agents:**
   ```bash
   orknex list --json
   ```

5. **Send a message from the operator CLI:**
   ```bash
   orknex send --to main --body "Call inbox_read and summarize the repo." --idempotency-key task-1 --json
   ```

6. **Inspect an agent's redacted screen:**
   ```bash
   orknex screen main --lines 30 --json
   ```

7. **View the append-only audit log:**
   ```bash
   orknex audit --limit 20 --json
   ```

8. **Open the Orknex Stage dashboard (`127.0.0.1`, read-only):**
   ```bash
   orknex ui
   # Opens http://127.0.0.1:4321 in your browser (Ctrl+C to stop)
   # Tabs `Görevler` (who gave which task to whom, its state and the reply),
   # `Değişiklikler` (the selected agent's code changes, read-only) and `Mesajlar`;
   # `Çalışmalar` and `Denetim kaydı` under "Diğer". Approval strip on top,
   # keyboard shortcuts (`1`–`6`, `C`)
   ```

9. **Stop an agent (cascade-stops any active child/grandchild agents):**
   ```bash
   orknex stop main --json
   ```

---

## CLI Command Reference

Every command except `attach` and `ui` supports `--json` for structured machine output:
- Success: `{ "ok": true, "requestId": "req_...", "data": { ... } }`
- Error (exits `1`): `{ "ok": false, "requestId": "req_...", "error": { "code": "...", "message": "..." } }`

Plain-text (non-`--json`) output is Turkish by default (e.g. `Çalışıyor` instead of `meşgul`); `status`, `list`
and `--help` follow the language chosen in the menu; `--json` keys and values stay unchanged.

| Command | Arguments & Flags | Purpose |
| --- | --- | --- |
| `ork <cli>` / `orknex go` | `<claude\|codex\|gemini\|grok\|muse\|evren> [name] [--model <id>] [--cwd <dir>] [--wt\|--worktree] [--worktree-branch <branch>] [--role <role>] [--no-attach] [--json]` | Quick launcher: auto-inits `~/.orknex`, auto-prunes dead tmux sessions, safely auto-allows safe project folders, auto-names (`orkagent<N>`, reusing stopped/dead names), starts, and attaches. **Closing the terminal window stops the agent** (`Ctrl+b d` keeps it running in the background); Closing the LAST terminal attached to the agent stops it however it was attached (`orknex attach` included); only `Ctrl+b d` keeps it. `--no-attach` never ties a terminal. |
| `orknex init` | `[--cwd <dir>] [--json]` | Create `~/.orknex/` (`0700`), `config.json` (`0600`), and SQLite DB. Defaults `--cwd` to current directory. |
| `orknex start` | `--cwd <dir> [--cli claude\|gemini\|codex\|grok\|muse\|evren] [--model <id>] [--name <name>] [--role <role>] [--worktree] [--worktree-branch <branch>] [--read-only [--web-domains <a,b>]] [--idempotency-key <key>] [--json]` | Validate allowlist/limits and start an agent (optionally in an isolated git worktree). |
| `orknex list` | `[--include-stopped\|--all] [--limit <n>] [--no-reconcile] [--json]` | Reconcile live tmux states, trigger deferred wakes, and list agents with `unreadCount`, grouped under their project (the main repo of a worktree agent; `--json` adds `project` and `projectRoot`). `--no-reconcile` is a read-only listing (no reconcile, wake or stop). |
| `orknex status` | `[--watch] [--interval <sec>] [--include-stopped\|--all] [--json]` | Show live status view (with `--watch` auto-refresh and `waiting_approval` highlight; an approval row points to `ork approvals`). |
| `orknex roles` | `[add\|show <role>\|edit <role>\|remove <role>] [--json]` | List and manage agent roles; start with one via `--role <role>` on `ork <cli>`. See [Ajan rolleri](#ajan-rolleri-ork-roles). |
| `orknex usage` | `[--json]` | Tokens per agent today and in the last 7 days, from local Claude, Codex and Grok records (Gemini: not measurable; Muse, Evren: not measured). See [Kullanım](#kullanım-hangi-ajan-ne-kadar-harcadı-ork-usage). |
| `orknex issue` | `<number\|url> [--cli <cli>] [--name <n>] [--role <r>] [--model <id>] [--wt\|--worktree] [--cwd <dir>] [--no-attach] [--json]` | Start an agent from a GitHub issue: reads it read-only with `gh issue view --json` (a URL must be exactly `https://github.com/<owner>/<repo>/issues/<n>`), starts the agent (name `issue-<n>`, branch `issue-<n>` with `--wt`) and delivers the issue through the inbox wrapped as `<untrusted-github-issue-<random hex>>` data (a fresh tag per message, so the issue text cannot fake its end). A CLI not wired to the inbox (gemini before `orknex setup-agy`, grok before `orknex setup-grok`) is refused before `gh` runs. Nothing is written to GitHub. Operator terminal only; audited as `issue_start` (never the body). Menu: Tasks → "GitHub issue'sunu bir ajana görev olarak ver" (shown only when `gh auth status` succeeds). |
| `orknex review` | `<id\|name> [--comment <path>:<line> "<text>" ...] [--interactive] [--json]` | Show the agent's worktree diff with a line-number gutter (`12` new side, `-7` removed line) and send line comments as ONE inbox message (never typed into the pane). Every reference is checked against the current diff first; one bad reference sends nothing. A hunk whose lines do not match its `@@` counts (a masked multi-line secret, a cut patch) is marked in the gutter and cannot be commented on. Operator terminal only; audited as `review_feedback` (count only). Menu: Diğer → "Değişikliklere yorum yaz" (shown while an agent is open). The web panel stays read-only. |
| `orknex task` | `add "<title>" --to <agent> [--after <id,...>] [--body <text>\|--body-file <path>] \| list \| done <id> \| cancel <id> [--json]` | Task dependencies: a task waits until every task it depends on is done, then its text goes to its agent through the inbox. A cancelled dependency blocks its dependents; a task for a stopped agent (or one not wired to the inbox, `AGENT_NOT_WIRED`) stays ready and is listed, and a verified `orknex resume` sends it to the resumed agent. A [quota handoff](#usage-limits) keeps a transferred task sent under its new owner. If no eligible worker takes it, or its agent stops or dies, a cancelled pending delivery returns the task to ready. Cancelling a sent task withdraws its unread message and always sends the agent a short "cancelled" note (it may already have read it). `list` works anywhere; the rest is operator terminal only, audited (`task_add`, `task_done`, `task_cancel`, `task_sent`). Menu: "Görevler". |
| `orknex worktrees` | `[clean] [--json]` | List agent worktrees (state, branch, clean/dirty, commits found on no other branch). `clean` removes only worktrees of stopped/dead agents (no live agent working inside them) that are clean, hold no git-ignored files other than `node_modules` and unchanged `worktreeSetup.copy` files, and whose commits (HEAD reflog included) exist on another local branch; the checks run again right before removal; everything else is kept with its reason. Never `--force`; a branch is deleted only with `git branch -d`. `clean` is operator terminal only, audited as `worktree_cleanup`. Menu: "Bitmiş kopyaları temizle". |
| `orknex send` | `--to <id\|name\|operator> --body <text> --idempotency-key <key> [--json]` | Redact and store message in target's SQLite inbox (or `operator_messages` when `--to operator`); wake agent targets if `idle`. |
| `orknex inbox` | `[--as <id\|name>] [--limit <n>] [--json]` | Read pending messages for the **operator inbox** (omit `--as`) or inspect a specific agent's inbox (`--as <id\|name>`). Needs your own terminal: refused in agent panes and in processes without a terminal (the panel's `Mesajlar` tab needs no command). Each message shows its delivery state (`cancelled` (withdrawn, never read), `read`, `delivered`, `waiting_busy`, `held_approval`, `target_gone`, `stuck` after `limits.stuckMessageSec`); `--json` adds `delivery`. |
| `agent_send` / `orknex send` result | `wakeError` (optional) | A message is stored even when its wake fails: the result carries the message id, `wakeStatus` `deferred_busy`/`target_dead` and `wakeError`; the failure is audited as `agent_wake`. Other new audit actions: `resume_verified` (a resumed agent's mode was confirmed; until then it is not woken and its tasks wait as `RESUME_UNVERIFIED`). A config change while another command is saving waits up to 5 s for `config.json.lock`, then fails with "being changed by another command". |
| `orknex search` | `<text> [--limit <n>] [--json]` | Find past messages whose body contains the text (case-insensitive, literal, newest first, secrets redacted). Operator only: needs your own terminal, like `inbox`. |
| `orknex ack` | `--message-id <id> [--as <id\|name>] [--json]` | Mark a pending message as `acked` in the **operator inbox** (omit `--as`) or a specific agent's inbox (`--as <id\|name>`). |
| `orknex screen` | `<id\|name> [--lines <n>] [--passive] [--json]` | Capture tail lines of an active agent's tmux pane, redacted for secrets. `--passive` reads without status writes or dead marking. |
| `orknex stop` | `<id\|name> [--reason <reason>] \| --all [--json]` | Stop an agent (and cascade-stop active descendants bottom-up) or `--all` active agents, cleaning clean git worktrees. |
| `orknex resume` | `<id\|name> \| --all [--json]` | Reopen ended `claude`/`codex`/`gemini`/`grok` agents with their old conversation as new agents. Operator terminal only; see [Yeniden başlatmadan sonra devam](#yeniden-başlatmadan-sonra-devam-ork-resume). |
| `orknex mode` | `[<ana\|yardimci> <sor\|otomatik>] [--json]` | Show or set the Claude permission mode for operator-started (`ana`) / agent-started (`yardimci`) agents. Default `ana sor`, `yardimci otomatik`; applies to agents started afterwards. Changing it needs your own terminal. See [Claude onay modu](#claude-onay-modu-ork-mode). |
| `orknex telegram` | `setup [--chat-id <id>] \| test \| off \| status [--json]` | Outbound-only phone notifications. Operator terminal only. See [Telegram bildirimi](#telegram-bildirimi-ork-telegram). |
| `orknex retention` | `[<days 7-3650>\|hep\|forever] [--json]` | Show or set how long history is kept (audit rows and read messages). Default: forever. A number deletes older rows, automatically at most once a day (from the `orknex ui` tracker and `status`); unread messages are never deleted. Config key `retention.days`; menu: Settings → History (Geçmiş kayıtlar). Operator terminal only. See [Geçmiş kayıtlar](#geçmiş-kayıtlar-ne-kadar-saklansın-ork-retention). |
| `orknex reconcile` | `[--json]` | Reconcile live tmux states, flush `deferred_busy` wakes, clean dead configs. |
| `orknex attach` | `<id\|name>` | Attach interactively to the agent's tmux session (`Ctrl+b` then `d` detaches). Operator only: needs your own terminal, refused inside agent panes. |
| `orknex approvals` | `[--json]` | List agents waiting for an approval: the redacted prompt box and a 6-character code. |
| `orknex approve` | `<id\|name> --code <code> [--deny] [--json]` | Answer that prompt without attaching (`1` / `Escape`), only if it is still exactly what you read. Operator only; see below. |
| `orknex audit` | `[--limit <n>] [--json]` | Print recent entries from `audit_log` (`1..1000`, default `50`). |
| `orknex setup-agy` | `[--remove] [--json]` | One-time, operator-only: register (add-or-update) the static `orknex` MCP server in agy's global list (`agy mcp add orknex -- <node> <dist/mcp.js>`), verify it with `agy mcp list`, and set `integrations.agyMcpRegistered`. `--remove` runs `agy mcp remove orknex` and clears the flag. Other agy servers are never touched; refused inside a managed agent shell. |
| `orknex setup-grok` | `[--remove] [--json]` | Same for grok: `grok mcp add orknex --scope user --transport stdio -e 'ORKNEX_MCP_ENV_FILE=${ORKNEX_MCP_ENV_FILE}' -e 'ORKNEX_HOME=${ORKNEX_HOME}' -- <node> <dist/mcp.js>` (user scope `~/.grok/config.toml`, never `--scope project`), verified with `grok mcp list`, sets `integrations.grokMcpRegistered`. `--remove` runs `grok mcp remove orknex --scope user`. Other grok servers are never touched; refused inside a managed agent shell. |
| `orknex ui` | `[--port <n>] [--no-open]` | Start the read-only `127.0.0.1` Orknex Stage dashboard (default port `4321`). It prints and opens a one-time access link `http://127.0.0.1:<port>/?k=<token>` (a new token at every start, kept only in memory); the link sets a `SameSite=Strict` cookie, and without it the page answers 401 and `/api/*` is refused. The header "Menü" has a button that copies `orknex stop --all` (also: show stopped agents, pause animation). The orchestrator occupies the central station, with up to six agents around it. Additional agents appear in the team list. Desk nameplates show the desk number and the full name (cut with `…` only when it does not fit); only occupied desks appear. CLI colors and accessories stay fixed. Project, role, branch and run times are under Details. The right column shows one plain line about the selected agent, collapsed task rows (open tasks first, then the 5 newest answered ones under `Cevaplananlar`, older ones behind `eskileri göster`; unmasked tasks show a short heading, with the full instruction inside), tabs `Görevler` / `Değişiklikler` / `Mesajlar` (`Çalışmalar` and `Denetim kaydı` under "Diğer"), and the live terminal and technical details closed until opened; the approval strip shows the selected waiting agent’s question (otherwise the oldest pending one) and its main copy button gives `orknex approve <name> --code <code>` (or `orknex approvals` when there is no code), with attach as a second button (the panel itself never acts: it stays read-only). Shows `(N) Onay bekliyor` in the tab title while agents wait for approval, a "Veri eski" / "Bağlantı kesildi" state instead of a false "Canlı" when data stops, and refuses cross-site requests to `/api/*` (opening the page from a link is allowed). |

**Operator-only commands.** These refuse to run inside an agent pane or with an agent identity in the environment, and
every Claude agent's Bash tool is denied them at launch: `send`, `start`, `go` (and bare `ork <cli> <name>`), `screen`,
`stop`, `reconcile`, `audit`, `setup-agy`, `setup-grok`, `retention`, plus `mode`, `telegram`, `resume`, `attach`, `issue`,
`review`, `worktrees clean`, `note add|remove`, `task add|done|cancel` and `approve`. Agents use the MCP tools below
instead. An unknown command prints one short line with a "did you mean" hint instead of the full help. `init` and agent
start refuse a `tmux` older than 3.3, and a missing agent CLI is reported (`<cli> was not found…`) instead of a window
that closes at once.

---

## MCP Tools Reference (for Managed Agents)

Orknex wires `orknex-mcp` into spawned **`claude`** agents via `--mcp-config` and
into **`codex`** agents via session-scoped `-c mcp_servers.orknex.*` overrides
(nothing is written to `~/.codex/config.toml`). Both receive the wake nudge and
can call `inbox_read` / `inbox_ack` / `agent_send` / `agent_list` /
`agent_screen`. **`gemini`** (`agy`) agents are wired the same way after the
one-time `orknex setup-agy` (see below); until then `agent_send` to them stores
the message with `wakeStatus: "not_attempted"` plus a `note` that says to run
`orknex setup-agy`, and never nudges them. **`grok`** agents work like agy:
messages are only stored (note: run `orknex setup-grok`) until the one-time
`orknex setup-grok`. **`muse`** agents get the server per run through one
session-only `-c mcpServers.orknex={...}` override (nothing is written to
disk), so no setup is needed — but Muse loads `-c` MCP servers only in a
workspace you already trust in Muse (`~/.config/muse/trust.json`); Orknex never
passes `--trust-workspace`, so in an untrusted folder Muse shows its own trust
flow (the agent waits for you) and the orknex tools are missing until trusted.
**`evren`** agents are codex agents (same binary, same `-c mcp_servers.orknex.*`
wiring), so they are woken right away with no setup.

Known and harmless: an `evren` codex pane shows `⚠ 2 warnings`. Codex cannot read the
gateway's model list ("failed to refresh available models") and does not know the model
("Unknown model … fallback model metadata"); it then runs on fallback metadata with the
context window orknex passes. They are not silenced on purpose: that would need a codex
`model_catalog_json` whose schema is tied to the codex version.

### Evren agents (optional: Codex harness on an OpenAI-compatible gateway)

This provider is optional and off unless its env file exists (see Credentials). No account or key is built in;
the default model list is in `src/core/evren.ts`. Evren is an OpenAI-compatible gateway; any such provider works
the same way.

`ork evren [name] [--model <id>]` (or `orknex start --cli evren --model <id>`,
MCP `agent_start` with `cli: "evren", model`) launches the `codex` TUI with its
normal approvals and sandbox (`-a on-request -s workspace-write`), but the model
is served by the **Evren LLM Gateway** (OpenAI-compatible, Responses API)
instead of OpenAI. Everything is passed as session-only `-c` overrides; nothing
is written to `~/.codex`.

- **Credentials:** `~/.config/evren/env` (or `ORKNEX_EVREN_ENV_FILE`) with
  `EVREN_BASE_URL=https://...` and `EVREN_API_KEY=...` (`export` and quotes are
  fine; the file is parsed, never sourced). It must be a regular file owned by
  you, readable by owner only (`chmod 600`). The base URL must be
  `https://` with a plain host (no credentials, query or fragment).
- **Secret model:** the key is never in argv, the tmux/agent environment, rules,
  `audit_log`, logs or screens. The provider override is
  `auth={command="<node>",args=["<dist/cli.js>","evren-key"]}`: Codex runs the
  internal `orknex evren-key` command and uses its stdout as the bearer token.
  `evren-key` prints only the key, refuses a terminal stdout, refuses inside a
  shell carrying an orknex agent identity, and writes errors as one non-secret
  line to stderr (exit 1). It writes no audit entry.
- **Models** (tool-capable on Evren): `deepseek-v4.1-flash` (**default**), `glm-5.3`,
  `qwen3.8-flash-next`, `gemma-4-31b`, `qwen3-vl-30b`. Codex has no metadata
  for these ids, so Orknex also passes `model_context_window` and
  `model_auto_compact_token_limit` (80% of the window) from a static table;
  another well-formed id (`^[a-z0-9][a-z0-9._-]{0,39}$`) is accepted with a
  131072-token window.
- **Default model:** set `"integrations": { "evrenModel": "glm-5.3" }` in
  `~/.orknex/config.json` (absent = `deepseek-v4.1-flash`); `--model` overrides
  it per launch. `--model` is rejected for every other CLI.
- **Data leaves the machine:** Evren is a third-party gateway (evren-llmapi).
  Prompts, file contents and tool output the agent
  reads are sent to it. Never use `evren` agents on secrets, credentials or
  customer data.
- If the env file, base URL or key is missing, `agent_start` fails with a
  `VALIDATION_ERROR` before anything is launched.

### One-time setup for agy

agy cannot take an MCP server per launch (`--settings` rejects `mcpServers`), so
the operator registers ONE static server once:

```bash
orknex setup-agy          # agy mcp add orknex -- <node> <repo>/dist/mcp.js
orknex setup-agy --remove # undo (agy mcp remove orknex)
```

The global entry holds no identity. Each managed agy agent is launched with
`ORKNEX_HOME` and `ORKNEX_MCP_ENV_FILE=<home>/run/<agentId>.mcp.json` in its
environment; agy passes its environment to the MCP server, which loads the
identity from that `0600` file. Any agy session that Orknex did not start runs
the server without identity, and every tool call returns `AUTH_REQUIRED`.
Re-run `orknex setup-agy` after moving the repo or changing Node (it updates
the entry). Agents started before the setup need a restart.

### One-time setup for grok

grok has no per-session MCP flag either, so the same design applies:

```bash
orknex setup-grok          # grok mcp add orknex --scope user ... -- <node> <repo>/dist/mcp.js
orknex setup-grok --remove # undo (grok mcp remove orknex --scope user)
```

The entry's env values are literal `${ORKNEX_MCP_ENV_FILE}` / `${ORKNEX_HOME}`
references that grok expands at launch from its own environment (grok also
passes its environment to the MCP child); each managed grok agent is launched
with both variables set by the rule `env`. Other grok sessions get
`AUTH_REQUIRED`. Each `permissions.autoAllowMcpTools` entry becomes
`--allow MCPTool(orknex__<tool>)` on the launch; nothing else is allowed.

### Safety model per CLI

| CLI | Launch | What still asks you |
| --- | --- | --- |
| `claude` | `--permission-mode manual` or `auto` (`ork mode`) | `manual`: every tool call outside `autoAllowMcpTools`. `auto`: only what Claude Code's own safety check stops. |
| `codex` | `-a on-request -s workspace-write` | Commands outside the workspace sandbox / network, MCP tools outside the allowlist. |
| `gemini` (`agy`) | `--settings {toolPermission:"strict",agentMode:"",allowNonWorkspaceAccess:false}` | Tool calls per agy's strict mode. |
| `grok` | `--permission-mode default` | grok's **auto-review**: safe actions (workspace edits, `curl`) run without a prompt; destructive or risky ones (e.g. `rm README.md`) stop on an approval screen. Approvals are not "every action". |
| `evren` | Same as `codex` (`-a on-request -s workspace-write`) + pinned Evren provider/model | Same as `codex`. |
| `muse` | `--approval-mode untrusted` (sandbox ON) | **Sandbox-bounded autonomy**: workspace writes and sandboxed shell commands run without a prompt; anything escaping the sandbox (e.g. writing to `$HOME`) stops on "Would you like to run the following command?". |

Orknex never answers any of these prompts (it sends no keystrokes while an
agent is `waiting_approval`), including grok's "Do you trust the contents of
this directory?" screen.

Further launch limits: `codex` and `evren` accept only `-c` overrides on a fixed allowlist, and `--add-dir`, `-p` and
`--profile` are refused outside the read-only profile. Claude launches with `--setting-sources user`, so a repository's own
Claude settings are ignored unless you set `claude.settingSources`. Agents do not inherit secret-looking environment
variables (see `agentEnv.passthrough` under Configuration). Redaction also covers cut-off private keys and short passwords.

**Parent alert for a stuck approval.** When a child agent stays in `waiting_approval` for 20 seconds
(`limits.approvalAlertSec`, default 20), its parent *agent* gets ONE system message from `orknex` (agent name,
cli, how long, the first prompt line from the redacted screen, labelled untrusted); the normal wake mechanism wakes
the parent when it is idle. It is sent again only after the child left `waiting_approval` and re-entered it. An
operator parent keeps today's behaviour (panel + notification). The alert never answers the prompt.

**Read-only analysis profile (operator decision, 2026-11-26).** `orknex start --read-only [--web-domains a.com,b.com]`
(MCP `agent_start` `readOnly` / `webDomains`), `claude`, `gemini` and `codex` only (`grok` is refused, see below).
The approval mode stays (`manual` / `request-review`); Orknex only pre-allows a generated, validated list:

| CLI | Runs without a prompt | Denied |
|---|---|---|
| `claude` | `Read(//<cwd>/**)` (also Grep/Glob), `Read`/`Edit(//<outDir>/**)`, `WebSearch`, `WebFetch(domain:<d>)` | `Bash`, `NotebookEdit`, `Edit(//<cwd>/**)` (covers Write) |
| `gemini` | `read(<cwd>)`, `read(<outDir>)`, `write_file(<outDir>)`, `read_url(<d>)` (agy matches a directory only in this bare form) | `command(*)`, `write_file(<cwd>)`, `mcp(<server>/*)` for every other agy MCP server (agy deny beats allow) |

| `codex` | Launches `-a never -s workspace-write -C <outDir>` with `sandbox_workspace_write.{network_access=false, writable_roots=[], exclude_slash_tmp=true, exclude_tmpdir_env_var=true}`: nothing prompts, escalations fail inside the sandbox, only `outDir` is writable, no network (`webDomains` refused); the repo stays readable, name its path in the task | repo writes, network, anything outside the sandbox |

`outDir` is `~/.orknex/out/<agentId>` (outside the repo, `0700`, returned by `start`); domains are plain hostnames
(max 10, no wildcards). Anything else (reads outside the cwd, other domains) still prompts the human.

**Why no read-only profile for `grok`** (checked live on the installed grok, 2026-11-26): `--permission-mode dontAsk`
refuses shell commands instead of prompting, but grok's file-edit tool still writes anywhere (outside the cwd and
outside an `Edit(...)` allow rule), and its `--sandbox` profiles cannot name a custom report directory without a global
`sandbox.toml`. There is no safe way to limit writes without prompts, and the bypass flags stay forbidden, so
`agent_start readOnly` is refused for grok. Grok reviewers can stall on approval prompts: give them read/grep-only
tasks (the parent alert above tells the orchestrator when one is stuck), or use claude/codex/gemini for read-only reviews.

Identity: Claude passes `ORKNEX_AGENT_ID` / `ORKNEX_SESSION_TOKEN` to the MCP
process from the `0600` run file. Codex only gets the run file's path
(`dist/mcp.js --identity-file <home>/run/<agentId>.mcp.json`, or
`ORKNEX_MCP_ENV_FILE`), so the token is never in an argv or a process
environment listing; the server accepts the file only if it is a regular file
(no symlink) owned by the current user, mode `0600`, named `ag_<id>.mcp.json`
and located directly in `<ORKNEX_HOME>/run/`. agy gets the same path through
`ORKNEX_MCP_ENV_FILE` (rule `env`). grok gets it through `ORKNEX_MCP_ENV_FILE` too; muse through
`--identity-file` inside its `-c` override (muse does not pass its own
environment to MCP children, so only `ORKNEX_HOME` is forwarded, as a
`${ORKNEX_HOME}` reference). For codex, each entry in
`permissions.autoAllowMcpTools` becomes
`-c mcp_servers.orknex.tools.<tool>.approval_mode="approve"`; every other tool
still asks the operator.

| Tool | Inputs | Behavior |
| --- | --- | --- |
| `agent_start` | `{ cwd, cli?, name?, idempotencyKey?, worktree?, model?, role?, readOnly?, webDomains? }` | Spawn a child agent (`depth = caller.depth + 1`, `cli`: `claude\|gemini\|codex\|grok\|muse\|evren`; `model` only for `evren`) inside `allowedDirs` and, for an agent caller, inside its own project (`OUTSIDE_PROJECT` otherwise, also when a planted `.git` gitdir file would resolve the child to another project; read-only-profile agents are refused). `webDomains` is operator-only (an agent passing it gets `POLICY_DENIED`). |
| `agent_list` | `{ includeStopped?, limit? }` | Reconcile live states and list managed agents + unread counts. An agent sees only itself, its parent, its descendants and agents of its own project (other projects' agents are not listed). |
| `agent_send` | `{ to, body, idempotencyKey, replyTo? }` | Send a redacted message to an active agent inbox (safe-waking if `idle`) or to `to: "operator"` (`operator_messages`). Reaches only the operator, itself, its parent, its descendants and agents of its own project; any other target answers `AGENT_NOT_FOUND`, the same as an unknown name. Reusing an `idempotencyKey` with a different body is refused (`VALIDATION_ERROR`). `replyTo` = the `messageId` you are answering (must be a message that recipient sent you); it links the answer to its task in the panel's `Görevler` tab. Reusing an `idempotencyKey` with a different `replyTo` is refused. |
| `inbox_read` | `{ limit? }` | Read pending messages addressed to **this agent only** (`untrusted: true`). |
| `inbox_ack` | `{ messageId }` | Acknowledge a message belonging to **this agent only**. |
| `note_add` | `{ body }` | Add a project note that every later agent of the project sees (untrusted data). Claude agents launched in `manual` mode only; never auto-allowed. |
| `agent_screen` | `{ agent, lines? }` | Read redacted terminal tail lines and classified status of an active agent: the caller itself, its parent or a descendant (`POLICY_DENIED` otherwise). |
| `agent_stop` | `{ agent }` | Bottom-up cascade-stop a **strict descendant** of this agent (`POLICY_DENIED` otherwise). |

---

## Configuration (`~/.orknex/config.json`)

Set `ORKNEX_HOME` to override `~/.orknex`.

```json
{
  "version": 1,
  "tmuxSocket": "orknex",
  "allowedDirs": [
    "/path/to/your/project"
  ],
  "limits": {
    "maxAgents": 4,
    "maxDepth": 2,
    "maxRuntimeSec": 28800,
    "onRuntimeExceeded": "notify",
    "maxMessageBytes": 16384,
    "maxScreenLines": 200,
    "wakeDebounceSec": 2,
    "approvalAlertSec": 20,
    "stuckMessageSec": 600,
    "maxMessagesPerMinute": 30
  },
  "permissions": {
    "autoAllowMcpTools": [
      "mcp__orknex__inbox_read",
      "mcp__orknex__inbox_ack",
      "mcp__orknex__agent_list",
      "mcp__orknex__agent_screen",
      "mcp__orknex__agent_send"
    ]
  },
  "notifications": {
    "macos": true,
    "debounceSec": 60,
    "onDone": true,
    "doneMinBusySec": 60
  },
  "worktreeSetup": {
    "/path/to/your/project": {
      "copy": [".env.local"],
      "run": [["npm", "ci"]],
      "port": true
    }
  },
  "worktreeSetupPortRange": [41000, 41999],
  "worktreeSetupTimeoutSec": 600,
  "defaultCli": "claude",
  "language": "tr",
  "claude": { "settingSources": "user" },
  "agentEnv": { "passthrough": [] },
  "retention": { "days": 90 },
  "integrations": {
    "agyMcpRegistered": false,
    "grokMcpRegistered": false
  }
}
```

Notes:
- **`allowedDirs`:** Add every project directory agents are permitted to run in.
  Symlinks escaping these directories and `..` traversals are rejected.
- **`permissions.autoAllowMcpTools`:** An allowlist. Only the exact names
  `mcp__orknex__inbox_read`, `inbox_ack`, `agent_list`, `agent_screen`,
  and `agent_send` are accepted; anything else (wildcards,
  `Bash(...)`, `Edit`, `Write`, the bare `mcp__orknex`, `agent_start`,
  `agent_stop`) is rejected and always stays under manual approval. Set to `[]`
  to require approval for every MCP call.
- **`limits.onRuntimeExceeded`:** `'notify'` alerts the operator **at most once
  per agent** after `maxRuntimeSec` (default `28800`s / 8h); `'stop'`
  automatically cascade-stops expired agents on reconcile.
- **`integrations.agyMcpRegistered`:** Set only by `orknex setup-agy`
  (default `false`; older config files without it keep working). While false,
  gemini agents are never nudged.
- **`integrations.grokMcpRegistered`:** Set only by `orknex setup-grok`
  (default `false`). While false, grok agents are never nudged.
- **`notifications.onDone` / `doneMinBusySec`:** "İş bitti" notification (macOS and Telegram) when an agent
  goes straight from busy to idle after at least `doneMinBusySec` (default 60). Not after an approval prompt, a
  usage-limit stop, or for stopped/dead agents. It never uses up the approval alert's debounce slot. The body
  holds only name, CLI, event and duration.
- **`notifications.macos`:** desktop alerts through `osascript`; the default is `true` only on macOS (`false` on Linux).
- **`language`:** `"tr"` or `"en"`, set by the menu. When none is saved, the UI follows the locale (`LC_ALL`, `LC_MESSAGES`,
  `LANG`): `tr*` gives Turkish, anything else English.
- **`claude.settingSources`:** which Claude Code settings files a Claude agent reads: `"user"` (default: a repository's own
  `.claude/settings*.json` is ignored), `"user,project"` or `"user,project,local"`. Applies to agents started afterwards.
- **`agentEnv.passthrough`:** exact environment variable names an agent may inherit. Secret-looking variables (names with
  `TOKEN`, `SECRET`, `PASSWORD`, `API_KEY`, `AUTH`, `COOKIE` and similar, or starting with `AWS_`, `GH_`, `GITHUB_`,
  `GITLAB_`) are stripped before the orknex tmux server starts; the CLI sign-in
  variables (`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY`, `XAI_API_KEY` and the like) and `SSH_AUTH_SOCK` are
  kept, and those sign-in keys are therefore visible to every agent. Worktree setup `run` steps get none of the sign-in
  keys. The tmux server reads the environment once: stop all agents so it restarts for a change to apply.
- **`retention.days`:** absent = history is kept forever (default); `7`–`3650` deletes audit rows and read messages
  older than that, at most once a day. Set it with `ork retention` or the menu (Settings → History), not by hand.
- **`limits.stuckMessageSec`:** a message still unread after this many seconds (default 600) is shown as
  stuck in `inbox`, `status` and the panel.
- **`worktreeSetup`:** setup of a fresh `--worktree`, keyed by the repo root. It lives **only in this operator
  config** and is never read from the repository, so a cloned repo cannot run commands on your machine. Keys must
  be inside `allowedDirs`. `copy`: relative regular files from the main checkout (no `..`, `.git` or symlinks on
  either side; contents never logged). `run`: argv arrays, no shell, one time budget
  (`worktreeSetupTimeoutSec`), agent tokens and every `ORKNEX_*` variable removed from the environment, output
  written to private temp files (a process a step leaves running in the background does not hold the start) and
  redacted into the log; on timeout the step's whole process group is killed (a descendant that starts its own
  session survives). `port`: a free port from `worktreeSetupPortRange` (free on 127.0.0.1, ::1 and both wildcard
  addresses, and not held by a live agent), given to the agent and the run steps as `ORKNEX_PORT`; a resumed agent
  gets the same port back. A failure stops the start and **keeps** the worktree for inspection; audited as
  `worktree_setup` with the worktree path and branch. Setup runs synchronously, so a long step also holds the
  command (or MCP call) that started the agent.

---

## Usage limits

Keep `orknex ui` running for continuous monitoring. The tracker and normal reconcile calls
confirm a recognized CLI quota banner after 5 seconds outside busy mode. This includes agy's
individual quota warning above its error ID and running subagents. The operator inbox and macOS
notification report the limit and any automatic transfers. Telegram, when enabled, receives
the agent name, CLI, fixed event and optional validated reset time or countdown.

Orknex moves unanswered pending requests to idle workers with a different CLI, the same project
and parent, compatible read-only access, a wired inbox and no visible quota or approval prompt.
The same working directory is preferred. Both workers can also be roots. A target must have no live children or pending messages. No new process is started. The original sender, task
dependencies and delivery key are preserved, so a second limit can move the job onward without
cycling back. Only inbox work moves, not conversation history or local files. Acknowledged
messages, replies and internal notifications are never forwarded. With no eligible target,
the original cancellation rules apply. Tracked tasks return to ready for delivery on recovery,
and senders are told about undelivered requests. New messages to a limited agent are refused
until its banner disappears.

Stopping an agent (or its session dying) also cancels the tasks it never finished: senders are told, you get a
note for the tasks you gave it, and the panel shows `İPTAL · AJAN KAPANDI`.

## Handling Approval Prompts (`waiting_approval`)

When an agent hits a permission or workspace trust prompt:
1. `orknex list --json` shows `"status": "waiting_approval"`.
2. Any `agent_send` targeting that agent stores the message safely in SQLite
   with `"wakeStatus": "blocked_approval"`, sends **zero keystrokes** to tmux,
   and triggers a macOS notification.
3. Either answer it without attaching:
   ```bash
   orknex approvals                         # shows the prompt box and a code
   orknex approve <name> --code <code>     # or add --deny
   ```
   The key (`1` / `Escape`) is pressed only if the prompt is still byte-identical
   (code bound to the agent, full digest re-checked) and ends in one numbered menu
   whose row 1 is a one-time `Yes` (exactly `Yes`, `Yes, proceed`, `Yes, allow once`, `Yes, allow access`, `Yes, allow tool call` or `Yes, just this once`; a first row granting a standing permission, such as don't ask again / always / switch to / auto mode / session-wide, is refused) with a `No` row; anything else stays for `attach`. Session-wide, "trust this folder" and "remember" answers must be given in the agent's own window (`ork attach <name>`). The
   command is refused inside worker sessions (process ancestry, then the
   terminal; fail-closed), every Claude agent's Bash tool is denied it at launch,
   and from the root orchestrator's own Claude Code (`! …`) it works only while
   that session is in **manual mode**. Audited as `operator_approve`.
   In `ork ui` the approval strip shows the selected waiting agent’s question (otherwise the oldest pending one); its main copy
   button gives the `orknex approve <name> --code <code>` line (or `orknex approvals`
   when there is no code) — paste it into a separate terminal. Attach is a second
   button; attaching and answering by hand is the manual fallback:
   ```bash
   orknex attach <name>
   ```
   The menu (right above its buttons), `ork approvals` and the panel show a plain sentence and a risk
   level (Düşük / Dikkat / Yüksek) with the prompt. **Türkçe:** bu yalnızca bir tavsiye; hiçbir şeyi onaylamaz,
   asıl soru hep altında durur. Emin olunamayan her şey "Dikkat" olur. It is computed by local
   rules (`src/core/explain.ts`, no model, no network), never changes what can be approved, and
   says "low" only for one short read-only command in a fully visible Claude Bash prompt.
4. Detach with `Ctrl+b` then `d`. Next time `orknex list` or `orknex reconcile`
   runs (once the agent returns to `idle`), pending messages with
   `wake_status` `deferred_busy` **or** `blocked_approval` are re-delivered with
   one wake nudge. A message whose nudge was skipped by `wakeDebounceSec` also
   stays `deferred_busy` until a later reconcile nudges it.

---

## Customizing CLI Rules

Default rules live in [rules/claude.json](./rules/claude.json),
[rules/gemini.json](./rules/gemini.json),
[rules/codex.json](./rules/codex.json), [rules/grok.json](./rules/grok.json),
[rules/muse.json](./rules/muse.json) and [rules/evren.json](./rules/evren.json). To customize patterns or prompts
without modifying the repo, copy them to `~/.orknex/rules/<cli>.json`.

Orknex enforces programmatic launch guardrails even with custom overrides:
- Any argument matching `forbiddenArgs` is rejected with `POLICY_DENIED`.
- For `claude`, `--permission-mode` must be `manual` or `auto`.
- For `codex`, `-a on-request -s workspace-write` is mandatory (rejecting bypass/never/full-access flags); the only exception is the read-only profile, where Orknex itself builds `-a never` + `-C <outDir>` + the generated `sandbox_workspace_write.*` overrides and the guard requires exactly that set and refuses `--add-dir`.
- For `gemini` (`agy`), `--dangerously-skip-permissions`, `--mode=auto`, `--mode=accept-edits`, `--yolo`, and `-y` are rejected.
- For `grok`, `--permission-mode default` is mandatory; `--always-approve`, `--yolo`, any other `--permission-mode`, `--system-prompt-override`/`--system-prompt-file`, `--agent`/`--agents`, and any `--allow`/`--allowedTools` rule that is not a generated `MCPTool(orknex__<tool>)` are rejected. `{{mcpAllowRuleArgs}}` expands to those `--allow` pairs and must be a whole argument.
- For `evren`, everything the `codex` guard enforces applies, and the rule must contain exactly one `-m <model>` and each generated provider override (`model_provider="evren"`, `model_providers.evren={...auth={command=...}}`, `model_context_window`, `model_auto_compact_token_limit`) exactly once; any other `-c` touching the provider, `base_url`, `env_key`, bearer tokens, `http_headers`, `auth`, `profile`, `oss`, `model`, context limits or `openai`/`chatgpt` endpoints, plus `--oss`, `--local-provider`, `-p`/`--profile`, `OPENAI_*`/`CODEX_*`/`EVREN_*`/`*API_KEY*`/`*TOKEN*` env keys and a foreign `ORKNEX_EVREN_ENV_FILE` are rejected. New placeholders: `{{evrenModel}}`, `{{evrenBaseUrl}}`, `{{evrenContextWindow}}`, `{{evrenCompactLimit}}`, `{{orknexCli}}`, `{{evrenEnvFile}}` (all validated before substitution).
- For `muse`, `--approval-mode untrusted` (or `on-request`) is mandatory; `--yolo`, `--disable-approval`, `--disable-sandbox`, `--trust-workspace`, `--contributor-mode`, `--base-url`, `--permission-profile`, `--agents`, `--sandbox-network enabled`, `--provider` other than `meta`, and every `-c` other than the exact generated `mcpServers.orknex={...}` override are rejected.
- A rule may set an `env` map for the agent process (template values like
  `{{mcpConfigPath}}`, `{{orknexHome}}`). Keys must match `^[A-Z_][A-Z0-9_]*$`;
  `TERM` and keys starting with `ORKNEX_SESSION_TOKEN` / `ORKNEX_AGENT_ID` are
  rejected, values with newlines/NUL or auto-approval modes (`yolo`, ...) are
  rejected with `POLICY_DENIED`.

---

## Development, Testing & Troubleshooting

```bash
# Typecheck (strict mode, no `any`)
npm run typecheck

# Build dist/cli.js and dist/mcp.js
npm run build

# Run full test suite (builds first, then runs all Vitest suites including isolated tmux E2E)
npm test
```

Troubleshooting tips:
- **See what every agent did:** `orknex audit --limit 50 --json`
- **Inspect runtime/MCP stderr logs:** `tail -n 50 ~/.orknex/logs/orknex.jsonl`
- **Agent exited unexpectedly:** run `orknex reconcile --json` to mark dead
  sessions and clean up ephemeral `~/.orknex/run/*.mcp.json` files.
- **Inspect isolated tmux directly:** `tmux -L orknex ls` (completely separate
  from `tmux ls`).
- **Can't type in an agent's terminal:** the pane is probably in tmux view-mode
  (`[0/0]` in the corner). Press `q`, or run
  `tmux -L orknex send-keys -t =<session>: -X cancel`. The close-terminal hook
  discards its output so this should no longer happen.
- **An agent got the wrong number (`orkagent3` instead of `orkagent1`):** an older
  agent is still running. List with `ork status` and free names with `ork stop <name>`
  or `ork stop --all`.

### Releases and versions

Orknex follows [Semantic Versioning](https://semver.org/); `ork --version` prints the installed version and
[CHANGELOG.md](./CHANGELOG.md) says what changed in each one.

1. While working, add each user-visible change under `## [Unreleased]` in `CHANGELOG.md`.
2. To release, rename that section to `## [x.y.z] - YYYY-MM-DD`, add a fresh empty `## [Unreleased]` above it,
   then run `npm version x.y.z` (or `patch` / `minor`): it updates `package.json` and `package-lock.json`, commits,
   and creates the `vx.y.z` tag. `npm run gate` refuses a version with no changelog heading.
3. Push the commit and the tag (`git push --follow-tags`), then publish a GitHub release for the tag. The publish
   workflow refuses a release whose tag does not match `package.json`.

---

## Documentation Index

- [CHANGELOG.md](./CHANGELOG.md) — what changed in each version.
- [RULES.md](./RULES.md) — one-page rules guide: roles, per-CLI safety, who may call which tool (+ Turkish operator cheat sheet).
- [ARCHITECTURE.md](./ARCHITECTURE.md) — system diagrams, state machine, safe-wake flow, security model, and SQLite concurrency.
- [SPEC-phase1.md](./SPEC-phase1.md) — Phase 1 technical specification, Zod schemas, SQLite DDL, and verification checklist.
- [CONTRIBUTING.md](./CONTRIBUTING.md) — setup, the merge gate, and the rules for code changes.
- [SECURITY.md](./SECURITY.md) — supported versions, private vulnerability reporting, and known limits.
- [CODE_OF_CONDUCT.md](./CODE_OF_CONDUCT.md) — community standards (Contributor Covenant 2.1).
