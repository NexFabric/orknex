# Orknex

**Sadece orkestrasyon. Ofis politikası yok.**

[![npm](https://img.shields.io/npm/v/@nexfabric/orknex)](https://www.npmjs.com/package/@nexfabric/orknex) [![license: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

> **Erken sürüm (0.x).** Komutlar ve ayarlar küçük sürümler arasında değişebilir; bkz. [değişiklik günlüğü](CHANGELOG.md).

**🇬🇧 English version: [README.md](README.md)** · Web sitesi: [nexfabric.github.io/orknex](https://nexfabric.github.io/orknex/)

Birden fazla yapay zekâ kodlama ajanını (Claude Code, Codex, Gemini, Grok, Muse, Evren) tek bir terminalden yan yana çalıştırın. Her ajan kendi `tmux` oturumunda çalışır, birbirlerine mesaj gönderebilir ve kontrol sizde kalır: ajanların ne zaman izin isteyeceğini seçebilirsiniz.

<p align="center"><img src="https://raw.githubusercontent.com/NexFabric/orknex/main/docs/images/panel-stage.png" width="620" alt="Orknex Stage, yerel web paneli: ortadaki orkestratör ajan dört ajana (Gemini, Grok, Claude Sonnet, Claude Haiku) görev dağıtıyor"></p>

## Neden Orknex

- **Tüm ajanlar tek yerde.** Hepsini tek bir menüden başlatın, izleyin ve durdurun: `ork` yazın.
- **Onaylarınız açık kalır.** Orknex, bir ajan aracının kendi onay sorularını atlayan başlatma seçeneklerini reddeder. Bir ajan size soru sorduğunda Orknex sizin yerinize yanıtlamaz. Claude ajanları için modu siz seçersiniz: `manual` modda izin gereken işlemlerde size sorulur; `auto` modda Claude Code güvenli bulduğu işlemleri kendisi onaylar ve sormadan yapar. Varsayılan olarak sizin başlattığınız ajanlar `manual`, ajanların başlattığı yardımcılar `auto` modundadır (**Ayarlar** menüsünden ya da `ork mode` ile değiştirilir). Diğer araçlar kendi kurallarıyla sorar; Grok ve Muse her işlemden önce sormaz.
- **Önce yerel.** Orknex'in kendisi yalnızca sizin makinenizde çalışır (`tmux`, SQLite, MCP). Web paneli `127.0.0.1` üzerinde dinler ve salt okunurdur.
- **Ajanlar birbirleriyle konuşabilir.** Mesajlar yerel bir gelen kutusundan geçer. Mesaj metni hiçbir zaman bir terminale yazılmaz; yalnızca ajan boştayken kısa ve sabit bir uyandırma notu yazılır.
- **Kota mı doldu?** Bekleyen iş başka bir ajan aracına aktarılabilir.

## Kurulum

```bash
npm i -g @nexfabric/orknex     # `orknex`, `ork` ve `orknex-mcp` komutlarını PATH'e ekler
```

macOS veya Linux (Windows'ta WSL), Node.js `>= 20.15.0`, `tmux` **3.3 veya üstü**
(`brew install tmux` / `sudo apt install tmux`; `npm` bunu sizin yerinize kurmaz), git ve giriş yapmış olduğunuz en az bir ajan aracı (Claude Code, Codex vb.) gerekir. Ayrıntılar: [docs/usage.md](docs/usage.md). Kod üzerinde çalışmak isterseniz [docs/development.md](docs/development.md) dosyasına bakın.

## Hızlı başlangıç

Terminalde proje klasörünüze gidin ve şunu yazın:

```bash
ork
```

İlk seferde hangi dili istediğinizi sorar (Türkçe ya da İngilizce). Sonra bir menü açar, yani hiçbir komutu ezberlemeniz gerekmez:

```text
Açık ajan yok.

> 1. Yeni ajan başlat
  2. Onaylar
  3. Kullanım
  4. Web panelini aç
  5. Diğer: roller, görevler, notlar, yorum
  6. Ayarlar
  7. Yardım
  8. Çıkış

↑↓ ile gez, Enter ile seç, ya da satır başındaki numaraya ya da harfe bas. q: çıkış
```

1. **Yeni ajan başlat**'ı seçin, kullandığınız yapay zekâyı seçip onaylayın. Ajan bu klasörde açılır.
2. Bir ajan izin istediğinde, sade bir dille açıklamasıyla birlikte **Onaylar** altında görünür. Kararı siz verirsiniz. (`auto` modundaki Claude ajanları çoğu işlemi sormadan yapar.)
3. Tüm ajanları tarayıcınızda canlı izlemek için **Web panelini aç**'ı seçin.

Gösterecek bir şey olunca menüye yeni satırlar eklenir (örneğin ajanlar açıkken **Bir ajana bağlan** ve **Bir ajanı durdur**).

Bir ajandan ayrılıp menüye dönmek için `Ctrl+b`, sonra `d` tuşlarına basın. Terminal penceresini kapatmak ajanı durdurur.

Komutla çalışmayı mı tercih edersiniz? Menü de aynı komutları çalıştırır:

```bash
ork claude w1                   # w1 adında bir Claude Code ajanı başlatır ve ona bağlanır
ork status                      # çalışan ajanları listeler
ork ui                          # web panelini başlatır ve özel erişim bağlantısını gösterir
ork approvals                   # bekleyen onay sorularını ve kodlarını gösterir
ork approve w1 --code <kod>     # bir onay sorusunu kendi terminalinizden yanıtlar (reddetmek için --deny ekleyin)
ork --version                   # kurulu sürümü yazdırır
```

Bu belgelerde *operatör* sizsiniz: terminalin başındaki, ajanları başlatan ve onay sorularını yanıtlayan kişi. *Orknex Stage* yerel web paneli (`ork ui`) demektir.

## Belgeler

| Dosya | İçinde ne var |
| --- | --- |
| [docs/usage.md](docs/usage.md) | Menü, `ork` kısayolu, ajan ömrü, önkoşullar, adım adım ilk çalıştırma (İngilizce) |
| [docs/commands.md](docs/commands.md) | CLI komutları ve MCP araçları başvurusu (İngilizce) |
| [docs/configuration.md](docs/configuration.md) | Ayar dosyası, ajan başına kurulum, kullanım sınırları, özel ajan aracı kuralları (İngilizce) |
| [docs/security.md](docs/security.md) | Güvenlik garantileri, ajan aracı başına güvenlik modeli, onay soruları (İngilizce) |
| [docs/development.md](docs/development.md) | Derleme, testler, sorun giderme, sürümler (İngilizce) |
| [README.md](README.md) | Bu sayfanın İngilizcesi |
| [docs/rehber.tr.md](docs/rehber.tr.md) | Ayrıntılı Türkçe rehber: adım adım kurulum, ilk 10 dakika, roller, onay modu, Telegram, geçmiş kayıtlar |
| [CHANGELOG.md](CHANGELOG.md) | Her sürümde neyin değiştiği |
| [RULES.md](RULES.md) | Tek sayfalık kurallar kılavuzu: roller, ajan aracı başına güvenlik, araç izinleri (İngilizce, sonunda Türkçe özet) |
| [ARCHITECTURE.md](ARCHITECTURE.md) | Sistem diyagramları, durum makinesi, güvenlik modeli (İngilizce) |
| [SPEC-phase1.md](SPEC-phase1.md) | İlk aşama tasarımı (İngilizce, tarihsel; güncel kurallar RULES.md ve ARCHITECTURE.md dosyalarında) |

## Güvenlik

Orknex, hiçbir ajan aracını kendi onay sistemini atlayan bir seçenekle başlatmaz. Sizin başlattığınız Claude ajanları izin gereken işlemlerde size sorar; bir ajanın başlattığı Claude ajanları, `ork mode` ile değiştirmezseniz Claude Code'un `auto` modunda çalışır ve güvenli bulunan işlemleri sormadan yapar. Orknex mesaj metnini asla bir terminale yazmaz, her ajana en az yetkiyi verir ve günlüklerdeki ve ekran çıktılarındaki gizli bilgileri maskeler. Web paneli salt okunurdur ve yalnızca özel yerel bir bağlantıyla açılır. Ayrıntılar: [docs/security.md](docs/security.md). Bir güvenlik açığı bildirmek için [SECURITY.md](SECURITY.md) dosyasına bakın.

## Katkı

Depoyu fork'layın ve bir pull request açın; bkz. [CONTRIBUTING.md](CONTRIBUTING.md).

## Lisans

[MIT](LICENSE)

---

Orknex bağımsız bir projedir. Başlatabildiği ajan araçlarının üreticileri olan Anthropic, OpenAI, Google, xAI, Meta ya da başka bir şirketle bağlantılı değildir, onlar tarafından onaylanmamıştır veya desteklenmemiştir; tüm ürün adları sahiplerine aittir.
