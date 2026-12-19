# Orknex — Türkçe rehber

Bu sayfa Türkçe ayrıntılı rehberdir: kurulum, ilk 10 dakika ve günlük kullanım. Kısa Türkçe ön sayfa için [README-TR.md](../README-TR.md), ayrıntılı başvuru (komutlar, güvenlik, ayarlar) için İngilizce [README](../README.md) ve [docs/](usage.md) dosyalarına bakın.

## Kurulum (adım adım)

**Sadece orkestrasyon. Ofis politikası yok.**

Görevi terminalden ver, ekibini Orknex Stage üzerinden izle.

1. **Gerekenler:** macOS ya da Linux (Windows'ta WSL içinde), Node.js 20.15 veya üstü, `tmux` 3.3 veya üstü ve kullanacağın en az bir ajan programı (Claude Code, Codex, Gemini `agy`, Grok ya da Muse; kendi hesabınla girişli olmalı).
2. **tmux'u kur.** `npm` bunu senin yerine yapmaz.
   - Mac: `brew install tmux` (Homebrew yoksa önce https://brew.sh)
   - Ubuntu / Debian: `sudo apt install tmux` · Fedora: `sudo dnf install tmux` · Arch: `sudo pacman -S tmux`
3. **Orknex'i kur:** `npm i -g @nexfabric/orknex`. Kodu geliştirmek istersen depoyu indirip kaynaktan kur: `npm ci && npm run build`, sonra `npm link`.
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

## Diğer komutlar (kısaca)

Ayrıntılı bayrak listesi için [docs/commands.md](commands.md) (İngilizce).

- **Salt okunur inceleme:** `ork start --cwd <klasör> --read-only [--web-domains a.com,b.com]` — ajan dosyaları okur, siteleri okur, kod değiştiremez; raporunu kendi çıktı klasörüne yazar (Claude, Gemini, Codex).
- **GitHub sorunundan ajan:** `ork issue <numara|bağlantı>` — sorunu salt okunur okur, ajanı onunla başlatır.
- **Kod incelemesi:** `ork review <ajan>` — ajanın değişikliklerini gösterir; `--comment dosya:satır "yorum"` ile satır yorumları tek mesaj olarak ajana gider.
- **Bağımlı görevler:** `ork task add "<başlık>" --to <ajan> [--after <görev>]`, `ork task list`, `ork task done <id>`, `ork task cancel <id>` — görev, bağlı olduğu görevler bitince ajana gelen kutusundan iletilir.
- **Çalışma kopyaları:** `ork worktrees` listeler, `ork worktrees clean` yalnızca durmuş ajanların temiz kopyalarını siler (kaydedilmemiş iş korunur).
- **Evren sağlayıcısı (isteğe bağlı):** `ork start --cli evren --model <model>`; kurulum ve anahtar için [docs/configuration.md](configuration.md#evren-agents-optional-codex-harness-on-an-openai-compatible-gateway).
