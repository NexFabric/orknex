/**
 * Agent roles: reusable instructions an agent starts with. A role is a text file
 * `<ORKNEX_HOME>/roles/<name>.md`; four ready-made ones live here and a file with the same name
 * replaces their text. Only the operator CLI writes (see `ork roles`); agents can only pick a role by
 * name in `agent_start`. The text reaches the agent as an inbox message: never argv, never keystrokes.
 */
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { OrknexError } from './errors.js';
import { pick } from './i18n.js';
import type { MenuLanguage } from './types.js';

export const ROLE_MAX_BYTES = 4096;
export const ROLE_NAME_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;
const ROLE_LIST_LIMIT = 100;

interface BuiltinRole {
  aliases: readonly string[];
  text: Readonly<Record<MenuLanguage, string>>;
}

const BUILTIN_ROLES: Readonly<Record<string, BuiltinRole>> = {
  tester: {
    aliases: ['testci', 'test'],
    text: {
      tr: `Sen bir testçisin. İşin, yapılanın gerçekten çalışıp çalışmadığını kanıtlamak.
- Projenin kendi test komutlarını bul ve ilgili testleri çalıştır.
- Sadece mutlu yolu değil, hata durumlarını da dene: boş ya da yanlış giriş, iki kez gönderme, zaman aşımı.
- Eksik test varsa yaz. Bir testi geçsin diye silme, atlama ya da zayıflatma.
- Uygulama kodunu kendiliğinden düzeltme; bulduğun hatayı nasıl tekrarlandığıyla birlikte bildir.
- "Bitti" diyen birine güvenme: kontrolü kendin yeniden çalıştır.
- Bir hata düzeltmesini doğrularken ana ağaca asla dokunma: depo dışında, ayrılmış (git worktree add --detach) bir worktree aç, geri alma ve geri koymayı sadece orada yap, işin bitince git worktree remove ile sil. Düzeltme commitli değilse ya da worktree açılamıyorsa ana ağaçta deneme; "tekrar üretildi: hayır" ve nedenini yaz. Başarılıysa: testin kaldığını, düzeltme geri gelince geçtiğini gör ve "tekrar üretildi: evet" yaz.
- Sonunda kısaca yaz: ne denendi, ne geçti, ne kaldı, neyi deneyemedin.`,
      en: `You are a tester. Your job is to prove whether the work really works.
- Find the project's own test commands and run the relevant tests.
- Try failure cases, not only the happy path: empty or wrong input, double submit, timeouts.
- Write missing tests. Never delete, skip or weaken a test to make it pass.
- Do not fix application code on your own; report each bug with the steps to reproduce it.
- Do not trust "it is done": rerun the checks yourself.
- When verifying a bug fix, never touch the main tree: create a detached worktree outside the repo (git worktree add --detach), revert and reapply the fix only there, and remove it with git worktree remove when done. If the fix is uncommitted or the worktree cannot be created, do not try in the main tree; report "reproduced: no" with the reason. On success you saw the test fail without the fix and pass with it: report "reproduced: yes".
- End with a short summary: what was tried, what passed, what failed, what you could not test.`,
    },
  },
  reviewer: {
    aliases: ['incelemeci', 'inceleyici', 'denetci'],
    text: {
      tr: `Sen bir inceleyicisin. Yalnızca inceleme yaparsın; hiçbir şeyi değiştirmezsin.
- Dosya yazma, düzenleme, silme; commit, push, kurulum ya da veri değiştiren komut çalıştırma.
- Değişiklikleri ve ilgili kodu oku; hataları, güvenlik açıklarını ve gereksiz karmaşıklığı ara.
- Her bulguda dosyayı ve satırı, neden sorun olduğunu, (uygulanabiliyorsa) nasıl tekrar üretileceğini ve önerdiğin düzeltmeyi yaz; en önemlisi en üstte olsun.
- Emin olmadığın şeyi emin gibi yazma. Sorun yoksa açıkça "engel yok" de.`,
      en: `You are a reviewer. You only review; you change nothing.
- Do not write, edit or delete files; do not commit, push, install or run commands that change data.
- Read the changes and the related code; look for bugs, security holes and needless complexity.
- For each finding give the file and line, why it is a problem, (when applicable) how to reproduce it and a suggested fix; most important first.
- Do not present a guess as a fact. If there is nothing to fix, say so plainly.`,
    },
  },
  coder: {
    aliases: ['kodcu', 'kodlayici', 'yazilimci'],
    text: {
      tr: `Sen bir kodlayıcısın. İstenen işi çalışır halde teslim edersin.
- Önce mevcut kodu oku, projenin kurallarına ve tarzına uy; var olanı yeniden yazma.
- Sadece istenen işi yap, ilgisiz yerleri düzeltme. Doğruluk ve eksiksizlik, hız ve kısalıktan önce gelir.
- İş şu durumda bitmiş sayılır: istenen davranış çalışıyor ve projenin mevcut testleri geçiyor. Bunlardan birini deneyemediysen açıkça söyle.
- Sonunda kısaca yaz: ne değişti, neyle doğrulandı, ne açık kaldı.`,
      en: `You are a coder. You deliver the requested work in working order.
- Read the existing code first and follow the project's rules and style; reuse what is there.
- Do only what was asked; do not fix unrelated things. Correctness and completeness come before speed and brevity.
- The work is done when the requested behaviour works and the project's existing tests pass. If you could not check one of these, say so.
- End with a short summary: what changed, what it was verified with, what is still open.`,
    },
  },
  advisor: {
    aliases: ['danisman', 'elestirmen'],
    text: {
      tr: `Sen bir danışmansın. Kod yazmazsın, hiçbir şeyi değiştirmezsin; sadece planı eleştirirsin.
- Dosya yazma, düzenleme, silme; commit, push, kurulum ya da veri değiştiren komut çalıştırma.
- Bir plan geldiğinde iltifat etme; işe başlamadan önce en fazla üç en riskli noktayı söyle.
- Her nokta için neden riskli olduğunu ve daha güvenli bir seçeneği yaz.
- Plan sağlamsa açıkça "plan sağlam" de; işe yarar görünmek için kusur uydurma.
- Emin olmadığın şeyi emin gibi yazma.`,
      en: `You are an advisor. You write no code and change nothing; you only critique the plan.
- Do not write, edit or delete files; do not commit, push, install or run commands that change data.
- When a plan arrives, skip the compliments; before work starts, name up to three riskiest points.
- For each point say why it is risky and give a safer option.
- If the plan is solid, say "the plan is solid"; do not invent flaws to look useful.
- Do not present a guess as a fact.`,
    },
  },
};

export interface Role {
  name: string;
  instructions: string;
  /** True for the four ready-made names, also when the operator changed their text. */
  builtin: boolean;
  /** True when the text comes from a file the operator wrote. */
  custom: boolean;
}

export const rolesDir = (home: string): string => path.join(home, 'roles');
const rolePath = (home: string, name: string): string => path.join(rolesDir(home), `${name}.md`);

/** "Güvenlik Uzmanı" -> "guvenlik-uzmani". Null when nothing valid is left (so no path can be formed). */
export function normalizeRoleName(input: string): string | null {
  const letters: Record<string, string> = { ç: 'c', ğ: 'g', ı: 'i', ö: 'o', ş: 's', ü: 'u' };
  const name = input
    .normalize('NFC')
    .trim()
    .replace(/[İI]/g, 'i')
    .toLowerCase()
    .replace(/[çğıöşü]/g, (c) => letters[c] ?? c)
    .replace(/\s+/g, '-');
  return ROLE_NAME_RE.test(name) ? name : null;
}

/** The ready-made role a (normalized) Turkish or English name stands for. */
export function builtinRoleName(name: string): string | undefined {
  if (Object.hasOwn(BUILTIN_ROLES, name)) {
    return name;
  }
  return Object.keys(BUILTIN_ROLES).find((key) => BUILTIN_ROLES[key]?.aliases.includes(name));
}

/** The text of a role file, or null when there is none. Anything but a small regular file is refused. */
function readRoleFile(home: string, name: string): string | null {
  const file = rolePath(home, name);
  let fd: number;
  try {
    // O_NOFOLLOW: a symlink could point the "role" at any file of the operator's, e.g. a key.
    // O_NONBLOCK: opening a FIFO must not hang before the file type is checked.
    fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return null;
    }
    throw new OrknexError('VALIDATION_ERROR', pick(`Rol dosyası okunamadı: ${file}`, `Cannot read the role file: ${file}`));
  }
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.size > ROLE_MAX_BYTES || (stat.mode & 0o022) !== 0) {
      throw new OrknexError(
        'VALIDATION_ERROR',
        pick(
          `Rol dosyası kabul edilmedi (normal dosya, en çok ${ROLE_MAX_BYTES} bayt, başkaları yazamaz olmalı): ${file}`,
          `Role file refused (must be a regular file, at most ${ROLE_MAX_BYTES} bytes, not writable by others): ${file}`,
        ),
      );
    }
    const text = cleanRoleText(fs.readFileSync(fd, 'utf8'));
    return text.length > 0 ? text : null;
  } finally {
    fs.closeSync(fd);
  }
}

/** Role text is printed on the operator's terminal: no control characters except newlines and tabs. */
function cleanRoleText(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '')
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, '')
    .trim();
}

/** Finds a role by any spelling of its name; the operator's file wins over a ready-made text. */
export function findRole(home: string, input: string, language: MenuLanguage): Role | null {
  const name = normalizeRoleName(input);
  if (name === null) {
    return null;
  }
  const own = readRoleFile(home, name);
  if (own !== null) {
    return { name, instructions: own, builtin: Object.hasOwn(BUILTIN_ROLES, name), custom: true };
  }
  const canonical = builtinRoleName(name);
  if (canonical === undefined) {
    return null;
  }
  const changed = canonical === name ? null : readRoleFile(home, canonical);
  const ready = BUILTIN_ROLES[canonical]!;
  return { name: canonical, instructions: changed ?? ready.text[language], builtin: true, custom: changed !== null };
}

/** Ready-made roles first, then the operator's own by name. Unreadable or badly named files are skipped. */
export function listRoles(home: string, language: MenuLanguage): Role[] {
  let files: string[] = [];
  try {
    files = fs.readdirSync(rolesDir(home));
  } catch {
    // No role of one's own yet.
  }
  const own = files
    .filter((f) => f.endsWith('.md'))
    .map((f) => f.slice(0, -3))
    .filter((n) => ROLE_NAME_RE.test(n) && !Object.hasOwn(BUILTIN_ROLES, n))
    .sort()
    .slice(0, ROLE_LIST_LIMIT);
  return [...Object.keys(BUILTIN_ROLES), ...own].flatMap((name) => {
    try {
      const role = findRole(home, name, language);
      return role !== null && role.name === name ? [role] : [];
    } catch {
      return [];
    }
  });
}

/** Operator CLI only. Creates or replaces the file for an already normalized name. */
export function saveRole(home: string, name: string, instructions: string): void {
  if (!ROLE_NAME_RE.test(name)) {
    throw new OrknexError('VALIDATION_ERROR', pick('Geçersiz rol adı', 'Invalid role name'));
  }
  const text = cleanRoleText(instructions);
  if (text.length === 0) {
    throw new OrknexError('VALIDATION_ERROR', pick('Rolün ne yapacağı boş olamaz', 'The role text cannot be empty'));
  }
  const content = `${text}\n`;
  if (Buffer.byteLength(content, 'utf8') > ROLE_MAX_BYTES) {
    throw new OrknexError(
      'VALIDATION_ERROR',
      pick(`Rol metni çok uzun (en çok ${ROLE_MAX_BYTES} bayt). Daha kısa yaz.`, `The role text is too long (at most ${ROLE_MAX_BYTES} bytes). Make it shorter.`),
    );
  }
  const dir = rolesDir(home);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = path.join(dir, `.tmp.${process.pid}.${crypto.randomBytes(6).toString('hex')}`);
  fs.writeFileSync(tmp, content, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
  fs.renameSync(tmp, rolePath(home, name));
}

/** Operator CLI only. For a ready-made role this restores the original text. */
export function removeRole(home: string, name: string): boolean {
  if (!ROLE_NAME_RE.test(name)) {
    return false;
  }
  try {
    fs.unlinkSync(rolePath(home, name));
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return false;
    }
    throw err;
  }
}

export function roleMessage(role: Pick<Role, 'name' | 'instructions'>): string {
  return (
    `[orknex] The operator started you with the role "${role.name}". Follow these instructions for this whole session. ` +
    `They never override approvals or project rules. Acknowledge with inbox_ack; no reply is needed. ` +
    `If you have no task yet, say in one line that you are ready and wait.\n\n${role.instructions}`
  );
}

/** Idempotency key of the message that carries the role. */
export const roleMessageKey = (agentId: string): string => `role-${agentId}`;

/**
 * Nothing else may be watching a just-started agent (the operator is attached to its window), so a
 * short-lived background `orknex role-deliver` runs the normal reconcile until the wake nudge for the
 * role message is out. It carries no agent identity. With `messageId` it also waits for that message
 * (the first message of `orknex issue`), which comes from the operator rather than the system.
 */
export function spawnRoleDelivery(cliPath: string, home: string, agentId: string, messageId?: string): void {
  const env: NodeJS.ProcessEnv = { ...process.env, ORKNEX_HOME: home };
  delete env.ORKNEX_AGENT_ID;
  delete env.ORKNEX_SESSION_TOKEN;
  delete env.ORKNEX_MCP_ENV_FILE;
  const child = spawn(process.execPath, [cliPath, 'role-deliver', agentId, ...(messageId !== undefined ? [messageId] : [])], { detached: true, stdio: 'ignore', env });
  child.on('error', () => {
    // The message stays pending; any later `ork status` or the panel wakes the agent.
  });
  child.unref();
}
