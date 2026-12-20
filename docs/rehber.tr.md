# Orknex — Türkçe rehber

**Sadece orkestrasyon. Ofis politikası yok.**

Görevi terminalden verin, ekibinizi Orknex Stage üzerinden izleyin.

Bu sayfa Türkçe ayrıntılı rehberdir: kurulum, ilk 10 dakika ve günlük kullanım. Kısa Türkçe ön sayfa için [README-TR.md](../README-TR.md), ayrıntılı başvuru (komutlar, güvenlik, ayarlar) için İngilizce [README](../README.md) ve [docs klasörü](./) dosyalarına bakın.

## Kurulum (adım adım)

1. **Gerekenler:** macOS ya da Linux (Windows'ta WSL içinde), Node.js 20.15 veya üstü, `tmux` 3.3 veya üstü, `git` ve kullanacağınız en az bir ajan aracı (Claude Code, Codex, Gemini `agy`, Grok, Muse ya da Evren; kendi hesabınızla giriş yapmış olmalısınız).
2. **tmux'u kurun.** `npm` bunu sizin yerinize yapmaz.
   - Mac: `brew install tmux` (Homebrew yoksa önce https://brew.sh)
   - Ubuntu / Debian: `sudo apt install tmux` · Fedora: `sudo dnf install tmux` · Arch: `sudo pacman -S tmux`
3. **Orknex'i kurun:** `npm i -g @nexfabric/orknex`. Kodu geliştirmek isterseniz depoyu indirip kaynaktan kurun: `npm ci && npm run build`, sonra `npm link`.
4. **Kontrol edin:** `ork --version` bir sürüm numarası yazmalı. Sonra `ork init` çalıştırın; tmux eksikse size kurulum komutunu söyler.
5. **Başlayın:** bir proje klasörüne geçin ve `ork` yazın. Menü açılır.

Takılırsanız:
- `ork: command not found` → terminali kapatıp açın; yine olmazsa `$(npm prefix -g)/bin` klasörü PATH'te değildir.
- Menünün en üstünde "tmux kurulu değil…" yazıyor → yazdığı komutu çalıştırın, sonra `ork`'u yeniden açın.
- Bir ajan açılmıyor → ajan aracının (ör. `claude`) terminalde tek başına çalıştığından ve giriş yapmış olduğunuzdan emin olun.
- Grok için bir kez `ork setup-grok`, Gemini için bir kez `ork setup-agy` çalıştırmanız gerekir.

---

## En kolay yol: menü (`ork`)

Komut ezberlemeniz gerekmez. Terminalde proje klasörünüze geçin ve sadece `ork` yazın.

- İlk açılışta dili sorar (Türkçe / English); sonra **Ayarlar**'dan değiştirebilirsiniz.
- Ok tuşları + Enter ile seçersiniz (ya da satır başındaki numaraya ya da harfe basarsınız). `Esc` ya da `q`: bir adım geri, ana ekranda çıkış.
- Menüden: yeni ajan başlatma (rol seçerek), ajana bağlanma (**Bir ajana bağlan**), onay verme / reddetme, kapananları geri getirme (**Kapanan ajanları geri getir**),
  **Bitmiş kopyalara bak ve temizle** (yalnızca silinebilecek kopya varsa görünür),
  **Diğer** (altında **Rollerim**, **Görevler** (GitHub hazırsa "GitHub issue'sunu bir ajana görev olarak ver" de burada), **Proje notları** ve **Değişikliklere yorum yaz** (yalnızca açık ajan varsa görünür)),
  **Kullanım**, web panelini açıp kapatma (menü panelin tek seferlik bağlantısını sizin için açar), ajan durdurma, ayarlar (Telegram kurulumu adım adım yazılıdır; geçmiş kayıtların ne kadar saklanacağı da burada) ve yardım.
- Onay bekleyen varsa en üstte çıkar. Sorunun sade açıklaması ve risk seviyesi düğmelerin hemen üstünde yazar.
  Hazır seçili olan **Geri**'dir; yanlışlıkla onaylamazsınız. Bu ekranda numara tuşları da kapalı.
- Ajanın ekranındayken menüye dönmek için `Ctrl+b`, sonra `d`. Pencereyi kapatmak ajanı durdurur; yalnızca `Ctrl+b`, sonra `d` ajanı açık tutar.
- Açık bir ajana geri dönmek için menüde **Bir ajana bağlan** seçeneğini kullanın ya da `ork attach <ad>` yazın.

## İlk 10 dakika (Türkçe)

Hedef: bir ana ajan işleri yürütür, siz onayları tek yerden verirsiniz.

1. **Proje klasörünüze geçin ve `ork` yazın.** İlk açılışta dili seçin.
2. **Yeni ajan başlat** → **Claude** (ya da istediğiniz yapay zekâ). Orkestratör yoksa seçtiğiniz hemen
   orkestratör (sizin ana ajanınız) olarak açılır; Claude'u seçerseniz Opus modeliyle. O açıkken aynı seçenek rol de sorup normal ajan başlatır.
   - Claude'un "Do you trust this folder?" gibi İngilizce bir güven sorusu ("Yes, I trust…") çıkarsa **Enter'a basmayın** (varsayılan seçenek çıkıştır):
     önce aşağı ok, sonra Enter.
   - Alt satırda `manual mode on` yazar. Öyle kalsın; shift+tab'a basmayın.
   - Varsayılan: **sizin açtığınız** Claude ajanı sorar, **ajanın açtığı** Claude yardımcıları sormadan çalışır.
     Hepsi sorsun isterseniz menüde **Ayarlar**'dan değiştirin ([`ork mode`](#claude-onay-modu-ork-mode)).
3. **Ne istediğinizi ajana yazın.** Yardımcı gerekiyorsa söylemeniz yeter: "bana bir testçi ajan aç"
   (bunun için sizden izin ister).
4. **Menüye dönün:** `Ctrl+b`, sonra `d`. Ajan çalışmaya devam eder. Terminal penceresini kapatırsanız durur.
5. **Onay:** bir ajan izin beklerse menünün en üstünde **Onay bekleyenlere bak** çıkar. Açıklamayı okuyun, **Onayla** ya da **Reddet**'i seçin. Menüden yanıtlanamayan soruda ajana bağlanırsınız.
6. **İzleyin:** **Web panelini aç** → **Görevler**: kim kime hangi işi verdi, durumu ve gelen yanıt.
   `TAHMİNİ` yazıyorsa yardımcı ajan yanıtı göreve bağlamamıştır; sizin bir şey yapmanız gerekmez.
   **Değişiklikler** sekmesi, seçili ajanın dosyaları nasıl değiştirdiğini gösterir. Gizli ve hassas dosyaların
   (`.env`, anahtarlar, `package.json`, `auth/` gibi) ve git'e eklenmemiş yeni dosyaların içeriği gösterilmez.
   Panel yalnızca gösterir. Her açılışta yeni, tek seferlik bir erişim bağlantısı (`http://127.0.0.1:4321/?k=…`) üretilir; menü bunu sizin için açar, `ork ui` yazdırır. Düz `http://127.0.0.1:4321` adresi 401 sayfası gösterir; bağlantıyı kimseyle paylaşmayın.
7. **İşiniz bitince:** **Bir ajanı durdur** (birden fazla ajan açıksa **Hepsini durdur** da vardır).

Sonra bakabilecekleriniz: **Kullanım** (kim ne kadar harcadı), **Diğer → Rollerim**, **Ayarlar** (Claude onay modu, Telegram bildirimi, dil, **Geçmiş kayıtlar**: varsayılan hep saklanır, isterseniz eski kayıtlar silinir). Bilgisayar yeniden başlarsa menüde **Kapanan ajanları geri getir** çıkar
(Claude, Codex, Gemini ve Grok).

**Komutla yapmak isterseniz** (menü model ve ad sormaz):

```bash
ork claude orchestrator --model opus     # ana ajan, adı ve modeliyle
ork codex w1 --no-attach                 # pencere kaplamayan yardımcı ajan (başka terminalden)
ork claude w2 --wt --no-attach           # aynı klasörde ikinci düzenleyici ajan
ork send --to orchestrator --body "…" --idempotency-key gorev-1   # gorev-1: bu mesaja verdiğiniz benzersiz ad; aynı adla tekrar göndermek mesajı çoğaltmaz
ork approvals                            # soru ve kod; sonra: ork approve <ad> --code <kod>  (--deny: reddet)
ork stop --all
```

Kısayollar: `ork claude`, `ork codex`, `ork gemini`, `ork grok`, `ork muse`, `ork evren`. Ad vermezseniz ajan `orkagent<N>` adını alır (`orkagent1`, `orkagent2`, …).

Grok için bir kez `ork setup-grok`, Gemini için bir kez `ork setup-agy` gerekir. Orkestratörün ekranından
onaylamak için gösterdiği `! ork approve <ad> --code <kod>` satırını yazın (yalnızca `manual mode on` iken çalışır).
Onayı **yalnızca siz** verirsiniz. Ajan ekranında fare tekerleği kaydırır; metin seçmek için **Option** tuşuna basılı tutarak sürükleyin. Metin kopyalanınca alt satırda "✓ Kopyalandı" yazar.

Kurulumdan sonra `ork --version` çalışmıyorsa terminali kapatıp açın; yine çalışmıyorsa `npm`'in global klasörü PATH'te değildir (üstteki **Kurulum** bölümüne bakın).

---

## Ajan rolleri (`ork roles`)

Rol, bir ajanın işe başlarken aldığı hazır talimattır. Her seferinde aynı şeyi yazmanız gerekmez.

- **Hazır roller:** testçi (dener, hata bulur), inceleyici (sadece inceler), kodlayıcı (yazar ve dener), danışman (planı eleştirir, kod yazmaz).
  İnceleyicinin "hiçbir şeyi değiştirme" kuralı bir talimattır, kilit değildir; gerçek kilit için `--read-only` kullanın.
- **Adlar:** `ork roles` hazır rolleri İngilizce adlarıyla listeler (tester, reviewer, coder, advisor). Türkçe adlar da çalışır: `--role testci` (= tester), `inceleyici` (= reviewer), `kodlayici` (= coder), `danisman` (= advisor).
- **Menüden:** `ork` yazın. "Yeni ajan başlat" size rol sorar (Enter: rolsüz). "Diğer → Rollerim" ile rol ekler, okur,
  değiştirir, silersiniz. Eklerken adını yazar, ne yapacağını kendi cümlelerinizle anlatır, boş satırda Enter'a basarsınız.
- **Komutla:** `ork claude --role testci` · `ork roles` · `ork roles add` · `ork roles show <rol>` ·
  `ork roles edit <rol>` · `ork roles remove <rol>` (hazır rolde: ilk haline döndürür).
- **Ajandan isteyerek:** çalışan ajanınıza "bana bir testçi ajan aç" deyin.

Ajanlar rolleri yalnızca seçebilir; ekleyemez, değiştiremez, silemez. Rol, yeni ajana ilk mesajı olarak gider;
`ork resume` rolü korur. Gemini ve Grok'ta önce bir kez `ork setup-agy` / `ork setup-grok` çalıştırmanız gerekir.
Dosyalar `~/.orknex/roles/` içindedir (düz metin, en çok 4 KB).

## Claude onay modu (`ork mode`)

```bash
ork mode                      # mevcut ayarı gösterir
ork mode yardimci sor         # ajanların açtığı yardımcılar her şeyi sorsun
ork mode yardimci otomatik    # (varsayılan) yardımcılar sormadan çalışsın
ork mode ana otomatik         # sizin açtığınız ajan da otomatik çalışsın
```

`manual` (sor) her araç çağrısını size sorar; `auto` Claude Code'un kendi otomatik modudur (yalnızca kendi güvenlik kontrolünün durdurduğu şeyleri sorar). Bu ayar yalnızca Claude ajanları içindir; diğer araçlar kendi onay sistemiyle çalışır. `ana` = sizin açtığınız ajan, `yardimci` = bir ajanın açtığı ajan, `sor` = `manual`, `otomatik` = `auto`.

Varsayılan: sizin açtığınız (ana) ajan sorar, yardımcılar otomatiktir. Ayar kalıcıdır, yeni açılan ajanlarda
geçerlidir ve yalnızca kendi terminalinizden değiştirilebilir. Ana ajan otomatik moddaysa onun ekranındaki
`! ork approve` çalışmaz.

---

## Proje notları (`ork note`)

Bir ajanın öğrendiğini diğerleri de bilsin: not, o projede açık olan ajanlara hemen, yeni açılanlara
başlarken gider. Menüde **Diğer → Proje notları**.

```bash
ork note                                  # bu klasörün notları
ork note add "Testler npm run gate ile çalışır"
ork note remove <id>
```

- Ajanlar da `note_add` aracıyla not yazabilir; kaydedilmeden önce size sorulur. Onay sormadan çalışan
  ajanlar (otomatik moddaki Claude, Grok, Muse, salt okunur) not yazamaz. Silmek yalnızca sizde.
- Not en fazla 500 karakter, proje başına 20 not; ajanlara talimat değil bilgi olarak verilir.

## Yeniden başlatmadan sonra devam (`ork resume`)

Bilgisayar ya da tmux kapanıp açıldığında ajanlar kendiliğinden geri gelmez; `ork status` kaç tanesinin
geri getirilebileceğini söyler.

```bash
ork resume w1       # tek ajanı eski konuşmasıyla geri getirir
ork resume --all    # yeniden başlatmada ya da pencere kapanınca duranların hepsini getirir
```

- **Claude**, **Codex**, **Gemini** ve **Grok** (Grok ile devam etme gerçek kullanımda henüz denenmedi). Evren ve Muse
  henüz desteklenmiyor.
- Codex, konuşma numarasını Orknex'e ilk kez bir Orknex aracını (mesaj okuma ya da gönderme) kullandığında bildirir. Bunu hiç yapmamış bir Codex ajanı geri getirilemez. Gemini ajanında numara, o ajana ait agy günlüğünden okunur.
- Aynı ad, aynı klasör (`--wt` ajanında aynı dal), aynı model ve salt okunur ayarı; Claude onay modu o anki
  `ork mode` ayarından gelir. Yarım kalan görevlerin özeti ajanın gelen kutusuna yazılır.
- Açılan ekranda ayarlanandan daha gevşek bir mod görülürse ajan durdurulur. Ekranda bir soru varsa mod
  doğrulanamaz: bağlanıp (`ork attach`) kontrol edin.
- `--all`, `ork stop` ile sizin durdurduklarınızı ve 7 günden eskileri almaz. Ekip yukarıdan aşağı açılır;
  bir yardımcı, üst ajanı geri gelmeden açılmaz, üst ajan hiç kapanmadıysa da açılmaz.
- Bu özellikten önce açılmış ajanlar geri getirilemez. Komut yalnızca kendi terminalinizden çalışır.

---

## Kota dolunca otomatik aktarım

**Sürekli takip için `ork ui` açık kalsın.** Claude, Codex, Gemini (`agy`), Grok, Muse ve Evren
aynı aktarım kuralını kullanır. Orknex terminaldeki kota uyarısını izler. Hesabınızda ne kadar
kota kaldığını önceden ölçmez. `ork usage` ile gördüğünüz tüketim istatistikleri ayrı bir özelliktir.

Örneğin aynı orkestratörün yardımcı ajanları olan agy, Claude ve Codex aynı projede çalışıyor olsun.
agy'nin kota uyarısı çalışmadığı sırada en az 5 saniye görünürse Orknex bekleyen, yanıtsız işi
uygun olan Claude'a aktarabilir. Claude da kotaya takılırsa iş Codex'e geçebilir. Orknex
aktarım için onay istemez. Hedef ajanın kendi araç onayları geçerliliğini korur.

| Durum | Orknex ne yapar? |
|---|---|
| Uygun yardımcı ajan var | Aynı projede, aynı üst ajana bağlı, farklı bir ajan aracı kullanan boşta bir ajan seçer; iki ajan da ana ajan (kök) olabilir. Aynı çalışma klasörünü tercih eder. Hedefin gelen kutusu hazır olmalı, bekleyen mesajı ve açık yardımcı ajanı bulunmamalı, kotası ya da onay sorusu görünmemeli, salt okunur ayarı da uyumlu olmalı. |
| Aktarım oldu | Eski teslimatı iptal eder, görev mesajını yeni ajanın gelen kutusuna koyar. Gönderen ve görev bağımlılıkları korunur. Sohbet geçmişi, yerel dosyalar ve kaydedilmemiş değişiklikler taşınmaz. |
| Uygun yardımcı ajan yok | Yeni ajan açmaz. `ork task` görevini yeniden gönderilmeye hazır duruma (`ready`) alır. Kota uyarısı kalkınca tekrar göndermeyi dener. Sıradan mesajın teslimatını iptal eder ve gönderene bildirir. |
| Ajan mesajı onaylamış veya açıkça yanıtlamış | İşi ikinci kez göndermez. Ajanın kendi içinde başlattığı alt görevler ayrıca taşınmaz. |

**İşi kim aldı?** Panelde `KOTA DOLDU` ve eski teslimatta `İPTAL · KOTA DOLDU` görebilirsiniz.
Aynı işi yeniden göndermeden önce kendi terminalinizde `ork inbox` ile aktarım bildirimindeki
ajan adlarını ve iş sayılarını kontrol edin. `ork task list` ile kayıtlı görevlerin güncel
sahibini görün. Kota uyarısı kalkıncaya kadar ilk ajana yeni mesaj ya da görev gönderemezsiniz.

Bir ajanı durdurduğunuzda (ya da oturumu koptuğunda) bitirmediği görevler iptal edilir; gönderenlere haber verilir, panelde `İPTAL · AJAN KAPANDI` yazar.

## Telegram bildirimi (`ork telegram`)

Bir ajan onay beklediğinde, kotası dolduğunda ya da kota yeniden açıldığında, size mesaj yazdığında, bağlantısı koptuğunda veya işini bitirdiğinde (en az 1 dakika çalıştıktan sonra)
telefonunuza kısa bir Telegram mesajı gelir (ör. `Orknex: w2 (codex) 40 sn'dir onay bekliyor.`).

Kurulum:

1. Telegram'da **@BotFather**'ı açın ve `/newbot` yazın.
2. Bota bir ad, sonra `bot` ile biten bir kullanıcı adı verin. Bu botu yalnızca Orknex için kullanın.
3. BotFather'ın verdiği token'ı kopyalayın.
4. Kendi terminalinizde `ork telegram setup` çalıştırın ve token'ı yapıştırın (ekranda görünmez).
5. Telegram'da kendi botunuzu açıp **Start**'a basın, sonra ekranda çıkan 6 haneli kodu botunuza yazın (2 dakika beklenir). Telefonunuza deneme mesajı gelir.

Diğer komutlar: `ork telegram status`, `ork telegram test`, `ork telegram off` (token'ı siler).
Sohbet kimliğinizi biliyorsanız kod adımını `ork telegram setup --chat-id <id>` ile atlayabilirsiniz.

- Mesajlar `ork ui` açıkken ve bilgisayar uyanıkken gider; panel kapalıysa bir sonraki `ork` komutunun
  sonunda gönderilir. Bir saatten eski bildirim gönderilmez.
- Mesajda yalnızca ajan adı, ajan aracı, olay türü ve süre, kota sıfırlanma saati veya kalan süre vardır. Ekran metni,
  mesaj içeriği, onay kodu, bağlantı veya komut gönderilmez.
- Yalnızca giden: Telegram'dan hiçbir şey onaylanamaz. Onay için bilgisayarınıza dönün.
- Bir bildirim son denemede de gönderilemezse bırakılır, tekrar denenmez ve `ork status` onu bekleyen saymaz.
- Token `~/.orknex/telegram.env` dosyasında (`0600`) durur; bu komutlar ajan oturumlarından çalışmaz.

## Geçmiş kayıtlar ne kadar saklansın (`ork retention`)

Orknex, ajanların ne yaptığının kaydını ve okunmuş mesajları kendi veritabanında tutar. **Varsayılan: hep saklanır, hiçbir şey silinmez.**
İsterseniz menüde **Ayarlar → Geçmiş kayıtlar** satırından ya da komutla bir süre seçin; o süreden eskiler günde en fazla bir kez silinir:

- `ork retention` — şu anki ayar · `ork retention 90` — 90 günden eskileri sil (7–3650) · `ork retention forever` — hep sakla (`hep` de kabul edilir)
- Okunmamış mesajlar hiç silinmez. Claude, Codex, Gemini konuşma geçmişlerine dokunulmaz.

## Kullanım: hangi ajan ne kadar harcadı (`ork usage`)

`ork usage` yazın ya da menüde **Kullanım**'ı seçin. Bugün ve son 7 gün için her ajanın kullandığı token
miktarını ("1,2 milyon") ve en çok kimin kullandığını gösteren çubuğu görürsünüz. Web panelinde her ajan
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
- Her şey bilgisayarınızdaki ajan kayıtlarından okunur: internete bir şey gitmez, konuşma metni gösterilmez
  ve saklanmaz.

## Diğer komutlar (kısaca)

Ayrıntılı başlatma seçeneği listesi için [docs/commands.md](commands.md) (İngilizce).

- **Salt okunur inceleme:** `ork start --cwd <klasör> --read-only [--web-domains a.com,b.com]` — ajan dosyaları okur, siteleri okur, kod değiştiremez; raporunu kendi çıktı klasörüne yazar (Claude, Gemini, Codex).
- **GitHub sorunundan ajan:** `ork issue <numara|bağlantı>` — sorunu salt okunur okur, ajanı onunla başlatır.
- **Kod incelemesi:** `ork review <ajan>` — ajanın değişikliklerini satır numaralarıyla gösterir; `--comment dosya:satır "yorum"` ile satır yorumları tek mesaj olarak ajana gider, `--interactive` ile yorumları terminalde tek tek yazarsınız (yalnızca operatör; menüde **Diğer → Değişikliklere yorum yaz**). Ajan `--wt` ile kendi kopyasında açılmış olmalıdır.
- **Bağımlı görevler:** `ork task add "<başlık>" --to <ajan> [--after <görev>]`, `ork task list`, `ork task done <id>`, `ork task cancel <id>` — görev, bağlı olduğu görevler bitince ajana gelen kutusundan iletilir.
- **Çalışma kopyaları:** `ork worktrees` listeler, `ork worktrees clean` yalnızca durmuş ajanların temiz kopyalarını siler (kaydedilmemiş iş korunur).
- **Evren sağlayıcısı (isteğe bağlı):** `ork start --cli evren --model <model>`; kurulum ve anahtar için [docs/configuration.md](configuration.md#evren-agents-optional-codex-harness-on-an-openai-compatible-gateway) (İngilizce). Evren yalnızca `~/.config/evren/env` dosyası varsa kullanılabilir. **Uyarı:** Evren üçüncü taraf bir servistir; ajanın istemleri, okuduğu dosya içerikleri ve araç çıktıları o servise gönderilir. Evren ajanlarını gizli bilgiler, anahtarlar ya da müşteri verisi üzerinde kullanmayın.

## Hangi araç neyi sorar?

Orknex hiçbir aracı onay sistemini atlayacak şekilde başlatmaz, ama her araç "ne zaman sorulur" kuralını kendi belirler:

| Araç | Ne zaman sorar |
|---|---|
| Claude | `manual`: dışarıdan izin verilenler dışındaki her araç çağrısını sorar. `auto`: yalnızca Claude Code'un kendi güvenlik kontrolünün durdurduğunu sorar ([`ork mode`](#claude-onay-modu-ork-mode)). |
| Codex, Evren | Çalışma alanı kum havuzunun (sandbox) dışına çıkan komutları ve ağı, izin listesi dışındaki MCP araçlarını sorar. |
| Gemini (`agy`) | agy'nin sıkı (strict) moduna göre sorar. |
| Grok | Her eylemi sormaz: güvenli eylemler (dosya düzenleme, `curl`) sorusuz çalışır; yıkıcı ya da riskli olanlar onay ekranında durur. |
| Muse | Her eylemi sormaz: çalışma alanına yazma ve kum havuzundaki komutlar sorusuz çalışır; kum havuzunun dışına çıkan her şey sorulur. |

Ayrıntılar için [docs/security.md](security.md) (İngilizce).
