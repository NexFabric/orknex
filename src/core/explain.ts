/**
 * Plain-language explanation of a pending approval prompt, for a non-engineer. Local rules only.
 *
 * ADVICE ONLY: nothing here feeds the approval code, the answerable check or any key press, and the
 * raw prompt is always shown next to it.
 *
 * The screen is untrusted, so the rules are one-sided: "high" may be given on any suspicious text,
 * "low" only for one short read-only command inside a completely visible, exactly shaped Claude Bash
 * box. Everything else is "caution".
 */
import fs from 'node:fs';
import path from 'node:path';
import { getUiLanguage, pickIn } from './i18n.js';
import type { MenuLanguage } from './types.js';

/** Language of the explanation being built; set by explainApproval for the duration of one (synchronous) call. */
let explainLanguage: MenuLanguage | null = null;
function pick(tr: string, en: string): string {
  return pickIn(explainLanguage ?? getUiLanguage(), tr, en);
}

export type RiskLevel = 'low' | 'caution' | 'high';

export interface ApprovalExplanation {
  /** One sentence: what the agent wants to do. */
  summary: string;
  level: RiskLevel;
  /** "Risk: Yüksek (reason)", in the operator's language. */
  risk: string;
}

export interface ExplainInput {
  cli: string;
  /** The redacted prompt box, as `orknex approvals` prints it. */
  prompt: string;
  /** The agent's working directory (the "project"). */
  cwd: string;
  /** Language of the text; default is the process UI language. */
  language?: MenuLanguage;
}

const SNIPPET_MAX = 90;
const LOW_COMMAND_MAX = 160;

const BOX_RULE_RE = /^─{20,}$/;
const DASH_RULE_RE = /^╌{20,}$/;
const MENU_ROW_RE = /^\s*(?:[❯›>⟩]\s*)?1\.\s+\S/;
// A title may carry a right-aligned key hint or "· from the <name> agent".
const TITLE_TAIL = String.raw`(?:\s+·\s+from .*?)?(?:\s{3,}ctrl\+x .*)?$`;
const BASH_TITLE_RE = new RegExp(`^Bash command${TITLE_TAIL}`);
const FETCH_TITLE_RE = /^Fetch(?:\s|$)/;
const TOOL_TITLE_RE = new RegExp(`^Tool use${TITLE_TAIL}`);
const FILE_TITLE_RE = new RegExp(`^(Edit|Create|Overwrite) file${TITLE_TAIL}`);
const HIDDEN_PART_RE = /\d+ more lines?\b|\+\d+ lines?\b|ctrl\+o to expand/i;
// Invisible / reordering characters, and letters that look Latin but are not.
const INVISIBLE_RE = /[\p{Cf}\u0000-\u0008\u000b-\u001f\u007f-\u009f\u115f\u1160\u3164]/u;
const LOOKALIKE_RE = /[\p{Script=Cyrillic}\p{Script=Greek}]/u;

type Category =
  | 'hidden'
  | 'delete'
  | 'sudo'
  | 'pipeShell'
  | 'forcePush'
  | 'history'
  | 'database'
  | 'payment'
  | 'secrets'
  | 'deploy'
  | 'outside'
  | 'control';

/** Order matters: the first match names the sentence. */
const DANGER: ReadonlyArray<readonly [Category, RegExp]> = [
  ['sudo', /\b(sudo|doas)\b|(^|[;&|]\s*)su\s/i],
  ['pipeShell', /\|\s*(\S*\/)?((ba|z|da|k|fi)?sh|python[0-9.]*|node|perl|ruby)\b/i],
  // Something downloaded and, in the same command, something that runs code (eval, source, bash file).
  ['pipeShell', /^(?=[\s\S]*\b(curl|wget)\b)[\s\S]*?(\b(eval|source|(ba|z|da)?sh|python[0-9.]*|node|perl|ruby)(\s|$)|<\()/i],
  [
    'delete',
    /\b(rm|rmdir|unlink|shred|srm|rimraf|rmtree|mkfs|truncate|trash|dropdb|wipefs)\b|\s-delete\b|\bgit\s+(\S+\s+)*?(clean|rm)\b|\b(fs\.rm|os\.remove|unlinkSync|rmSync)|\bdd\s+[a-z]+=|\b(docker|podman)\s+(\S+\s+)*?(rm|rmi|prune)\b|\b(kubectl|gh|gcloud|aws|az)\s+(\S+\s+)*?delete\b|\bdestroy\b|\bpurge\b|\b(rclone|gsutil|s3cmd)\b|\bmv\s[^;&|]{0,200}\s\/dev\/null\b/i,
  ],
  // Bounded repeats: a screen full of "git git git" must not stall the panel.
  ['forcePush', /\bpush\b[^;&|]{0,200}?(\s--force\S*|\s-[a-z]*f[a-z]*\b|\s\+\S|\s--mirror\b|\s--delete\b|\s:\S)/i],
  [
    'history',
    /\bgit\b[^;&|]{0,200}?\s(reset\b|rebase\b|restore\b|filter-branch|filter-repo|update-ref|checkout\s+(?!-b\s)|switch\s[^;&|]{0,100}?(-f\b|--force|--discard-changes|-C\b)|commit\s[^;&|]{0,100}?--amend|stash\s+(drop|clear|pop)|branch\s[^;&|]{0,100}?-D|tag\s[^;&|]{0,100}?(-d\b|--delete)|worktree\s+remove|reflog\s+(expire|delete))/i,
  ],
  [
    'database',
    /\bdrop\s+(table|database|schema|column|index|view)\b|\bdelete\s+from\b|\btruncate\s+table\b|\balter\s+table\b|migrat(e|ion)|\bdb[:\s]+(push|reset|drop|seed)\b|\bflush(all|db)?\b|\bdb:(wipe|setup|schema|fixtures)|drop(database|collection)|deleteMany|\b(psql|mysql|mongo|mongosh|redis-cli|sqlite3|alembic|prisma|drizzle-kit|knex|sequelize|pg_restore)\b/i,
  ],
  ['payment', /stripe|paypal|iyzico|braintree|payment|billing|\brefund|\bcharges?\b|\bcheckout\.session/i],
  [
    'secrets',
    /\.env\b|\benv\.(local|prod)|id_(rsa|dsa|ecdsa|ed25519)|\.ssh\b|\.aws\b|\.gnupg\b|\.netrc\b|\.npmrc\b|\.pem\b|\.key\b|\.p12\b|credential|secret|passw(or)?d|api[_-]?key|private[_-]?key|\btokens?\b|keychain|\bsecurity\s+(find|dump|export)|\bprintenv\b|(^|[;&|]\s*)env\s*($|[;&|>])|\[REDACTED/i,
  ],
  [
    'deploy',
    /deploy|publish|\brelease\b|\bpush\b|\bupload\b|\b(twine|kubectl|terraform|helm|vercel|netlify|flyctl|wrangler|gcloud|aws|az|ssh|scp|sftp|rsync|ansible)\b|\bgh\s+(pr\s+merge|release|workflow\s+run|repo)\b/i,
  ],
  ['control', /\b(kill|pkill|killall|shutdown|reboot|launchctl|systemctl|crontab|chown|diskutil|defaults\s+write)\b|\bchmod\s+(-\S*R|[0-7]*777)/i],
];

function words(category: Category): { summary: string; reason: string } {
  switch (category) {
    case 'hidden':
      return {
        summary: pick('İçinde gizli ya da yanıltıcı karakter olan bir şey çalıştırmak istiyor', 'Wants to run something with hidden or look-alike characters'),
        reason: pick('ekranda gördüğün, çalışacak olanla aynı olmayabilir', 'what you see may not be what runs'),
      };
    case 'delete':
      return {
        summary: pick('Bir şeyi silmek istiyor', 'Wants to delete something'),
        reason: pick('silinen şey geri gelmeyebilir', 'deleted things may not come back'),
      };
    case 'sudo':
      return {
        summary: pick('Yönetici yetkisiyle komut çalıştırmak istiyor', 'Wants to run a command as administrator'),
        reason: pick('bilgisayarın her yerini değiştirebilir', 'it can change anything on this computer'),
      };
    case 'pipeShell':
      return {
        summary: pick('Bir metni doğrudan program olarak çalıştırmak istiyor', 'Wants to run text straight away as a program'),
        reason: pick('ne çalışacağı önceden görülemiyor (internetten gelmiş olabilir)', 'you cannot see beforehand what will run (it may come from the internet)'),
      };
    case 'forcePush':
      return {
        summary: pick('Uzaktaki kodun üzerine zorla yazmak istiyor', 'Wants to force-overwrite the remote code'),
        reason: pick('başkalarının işi kaybolabilir', "other people's work can be lost"),
      };
    case 'history':
      return {
        summary: pick('Git geçmişini yeniden yazmak ya da kaydedilmemiş değişiklikleri atmak istiyor', 'Wants to rewrite git history or discard changes'),
        reason: pick('yapılan iş kaybolabilir', 'work can be lost'),
      };
    case 'database':
      return {
        summary: pick('Veritabanında işlem yapmak istiyor', 'Wants to work on the database'),
        reason: pick('veriler değişebilir ya da silinebilir', 'data can be changed or deleted'),
      };
    case 'payment':
      return {
        summary: pick('Ödemeyle ilgili bir işlem yapmak istiyor', 'Wants to do something related to payments'),
        reason: pick('parayla ilgili', 'money is involved'),
      };
    case 'secrets':
      return {
        summary: pick('Şifre ya da gizli anahtarlarla ilgili bir şeye dokunmak istiyor', 'Wants to touch passwords or secret keys'),
        reason: pick('gizli bilgiler okunabilir, değişebilir ya da dışarı çıkabilir', 'secrets can be read, changed or leaked'),
      };
    case 'deploy':
      return {
        summary: pick('Bir şeyi yayına almak ya da başka bir sunucuya göndermek istiyor', 'Wants to publish something or send it to a server'),
        reason: pick('bu bilgisayarın dışını etkiler', 'it affects things outside this computer'),
      };
    case 'outside':
      return {
        summary: pick('Proje klasörünün dışında bir şeyi değiştirmek istiyor', 'Wants to change something outside the project folder'),
        reason: pick('projenin dışındaki dosyalara dokunuyor', 'it touches files outside the project'),
      };
    case 'control':
      return {
        summary: pick('Bilgisayarın ayarlarını ya da çalışan programları değiştirmek istiyor', 'Wants to change system settings or running programs'),
        reason: pick('yalnızca bu projeyle sınırlı kalmayabilir', 'it may affect more than this project'),
      };
  }
}

const LEVEL_NAME: Record<RiskLevel, () => string> = {
  low: () => pick('Düşük', 'Low'),
  caution: () => pick('Dikkat', 'Caution'),
  high: () => pick('Yüksek', 'High'),
};

const unrecognised = (): string => pick('bunu tanıyamadım, aşağıdaki metni oku', 'I could not recognise this, read the text below');
const notAllVisible = (): string => pick('tamamı ekranda görünmüyor, ajana bağlanıp hepsini oku', 'not all of it is on screen, attach and read it all');

/** The agent's text on one line, without anything that could reorder or restyle the operator's terminal. */
function snippet(value: string): string {
  const clean = value
    .replace(new RegExp(INVISIBLE_RE.source, 'gu'), '')
    .replace(/\s+/g, ' ')
    .trim();
  return clean.length > SNIPPET_MAX ? `${clean.slice(0, SNIPPET_MAX)}…` : clean;
}

function result(level: RiskLevel, summary: string, reason: string, detail = ''): ApprovalExplanation {
  const shown = snippet(detail);
  return {
    summary: shown.length > 0 ? `${summary}: ${shown}` : summary,
    level,
    risk: `Risk: ${LEVEL_NAME[level]()} (${reason})`,
  };
}

const danger = (category: Category, detail = ''): ApprovalExplanation => {
  const w = words(category);
  return result('high', w.summary, w.reason, detail);
};

/**
 * Dangerous category of some screen text, or null. Wrapped lines and quoting tricks (`r''m`, `r\m`,
 * full-width letters) are undone first; every variant is checked, so this can only over-report.
 */
function scan(lines: readonly string[]): Category | null {
  const raw = lines.join('\n');
  if (INVISIBLE_RE.test(raw.replace(/\n/g, ' ').replace(/\t/g, ' ')) || LOOKALIKE_RE.test(raw)) {
    return 'hidden';
  }
  const folded = lines.map((l) => l.normalize('NFKC'));
  const variants = [folded.join(' ; '), folded.join(' '), folded.join('')].flatMap((v) => [v, v.replace(/["'\\]/g, '')]);
  for (const [category, re] of DANGER) {
    if (variants.some((v) => re.test(v))) {
      return category;
    }
  }
  return null;
}

/** True when `target` (as written on screen) is not inside the project, following symlinks. */
function isOutside(cwd: string, target: string): boolean {
  if (target.startsWith('~') || target.startsWith('$')) {
    return true;
  }
  /** Null for a link that leads nowhere yet: writing to it would create a file wherever it points. */
  const real = (p: string): string | null => {
    let current = p;
    const rest: string[] = [];
    for (;;) {
      try {
        return path.join(fs.realpathSync(current), ...rest);
      } catch {
        try {
          if (fs.lstatSync(current).isSymbolicLink()) {
            return null;
          }
        } catch {
          // Does not exist: judge its parent.
        }
        const parent = path.dirname(current);
        if (parent === current) {
          return p;
        }
        rest.unshift(path.basename(current));
        current = parent;
      }
    }
  };
  const base = real(cwd);
  const full = real(path.resolve(cwd, target));
  if (base === null || full === null) {
    return true;
  }
  const rel = path.relative(base, full);
  return rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel);
}

const WRITES_RE =
  /(^|[\s;&|(])(cp|mv|tee|touch|mkdir|ln|install|chmod|dd|tar|unzip|curl|wget|sed\s+-\S*i\S*|git\s+(clone|init|config|-C)|python[0-9.]*|node|perl|ruby|npm|pnpm|yarn|pip[0-9]*)(?=\s|$)/;
const GLOBAL_WRITE_RE = /\b(npm|pnpm|yarn|git\s+config)\b[^;&|]{0,200}?\s(-g|--global|--system|global)(\s|$)/;

function writesOutside(command: string, cwd: string): boolean {
  const unquoted = command.replace(/["']/g, '');
  if (GLOBAL_WRITE_RE.test(unquoted)) {
    return true;
  }
  const redirects = [...unquoted.matchAll(/>{1,2}\|?\s*([^\s;&|<>()]+)/g)].map((m) => m[1] ?? '');
  if (redirects.some((t) => t !== '/dev/null' && isOutside(cwd, t))) {
    return true;
  }
  if (!WRITES_RE.test(unquoted) && redirects.length === 0) {
    return false;
  }
  return unquoted
    .split(/[\s;&|()<>=,]+/)
    .map((t) => t.replace(/^-[A-Za-z](?=[/~$])/, ''))
    .filter((t) => /^(\/|~|\$[A-Za-z{])|(^|\/)\.\.(\/|$)/.test(t))
    .some((t) => t !== '/dev/null' && isOutside(cwd, t));
}

/** Only ordinary source and text files: keys and settings come under too many names to list. */
const PLAIN_FILE_RE = /(^|\/)(README|LICENSE|CHANGELOG|Makefile)$|\.(md|txt|log|ts|tsx|js|jsx|mjs|cjs|py|go|rs|rb|java|kt|swift|c|h|cpp|css|scss|html)$/i;

/** A path that may be listed without a second look: relative, visible, inside the project. */
function plainPath(cwd: string, arg: string): boolean {
  const rel = arg.replace(/^(\.\/)+/, '').replace(/\/+$/, '');
  if (rel === '' || rel === '.') {
    return true;
  }
  if (!/^[A-Za-z0-9_@+,.\/-]+$/.test(rel) || rel.startsWith('/') || rel.startsWith('-')) {
    return false;
  }
  if (rel.split('/').some((segment) => segment.startsWith('.'))) {
    return false;
  }
  if (isOutside(cwd, rel)) {
    return false;
  }
  try {
    // A harmless looking name may be a link to a hidden file.
    const real = path.relative(fs.realpathSync(cwd), fs.realpathSync(path.resolve(cwd, rel)));
    return !real.split(path.sep).some((segment) => segment.startsWith('.')) && scan([real]) === null;
  } catch {
    return false; // not there (yet): it could be anything by the time the command runs
  }
}

/** A file whose CONTENT may be read: also an ordinary source or text file, under its real name too. */
function plainFile(cwd: string, arg: string): boolean {
  if (!plainPath(cwd, arg)) {
    return false;
  }
  try {
    return PLAIN_FILE_RE.test(arg) && PLAIN_FILE_RE.test(fs.realpathSync(path.resolve(cwd, arg)));
  } catch {
    return false;
  }
}

/**
 * The short read-only allowlist. Returns the sentence for a command that only looks at things, or
 * null. No shell syntax at all: no pipes, lists, redirects, substitutions, globs, comments or escapes.
 */
function readOnlySentence(command: string, cwd: string): string | null {
  if (command.length > LOW_COMMAND_MAX || !/^[A-Za-z0-9 _@+,.\/:"'-]+$/.test(command)) {
    return null;
  }
  const [name, ...args] = command.trim().split(/ +/);
  const flags = args.filter((a) => a.startsWith('-'));
  const rest = args.filter((a) => !a.startsWith('-'));
  const flagsMatch = (re: RegExp): boolean => flags.every((f) => re.test(f));
  const allPlain = (list: readonly string[]): boolean => list.every((a) => plainPath(cwd, a));
  // `head -n 20 file`: the number is the flag's value, not a file.
  const readable = (list: readonly string[]): boolean => list.length > 0 && list.every((a) => plainFile(cwd, a));
  const reading = pick('Dosya içeriğine bakmak istiyor', 'Wants to look inside a file');
  switch (name) {
    case 'pwd':
      return args.length === 0 ? pick('Hangi klasörde olduğuna bakmak istiyor', 'Wants to see which folder it is in') : null;
    case 'ls':
      return flagsMatch(/^-[1AFGadhlrSt]+$/) && allPlain(rest)
        ? pick('Klasördeki dosyaları listelemek istiyor', 'Wants to list files in a folder')
        : null;
    case 'cat':
      return flagsMatch(/^-n$/) && readable(rest) ? reading : null;
    case 'head':
    case 'tail':
      return flagsMatch(/^-(n|c)?\d*$/) && readable(rest.filter((a) => !/^\d+$/.test(a))) ? reading : null;
    case 'wc':
      return flagsMatch(/^-[clmw]+$/) && readable(rest) ? reading : null;
    case 'grep': {
      // First operand is the pattern; no -r (it would also read hidden files).
      const [pattern = '', ...files] = rest;
      // A quoted word starting with "-" is an option to grep, not a pattern.
      return /^(["']?)[A-Za-z0-9_@.,:/][A-Za-z0-9_@+,.:/-]*\1$/.test(pattern) && flagsMatch(/^-[EFchilnovwx]+$/) && readable(files)
        ? pick('Dosyalarda bir kelime aramak istiyor', 'Wants to search files for a word')
        : null;
    }
    // No git: the repository's own settings can make `git status` or `git diff` run any program.
    default:
      return null;
  }
}

function explainCommand(lines: readonly string[], cwd: string, mayBeLow: boolean): ApprovalExplanation {
  const command = lines.join(' ');
  const category = scan(lines) ?? (writesOutside(command, cwd) ? 'outside' : null);
  if (category !== null) {
    // In a long chain, name the step that raised the alarm, not whatever comes first.
    const step = command.split(/\s*(?:&&|\|\||;)\s*/).find((part) => scan([part]) === category);
    return danger(category, step ?? command);
  }
  const only = lines.length === 1 ? (lines[0] ?? '') : '';
  const sentence = mayBeLow && only !== '' ? readOnlySentence(only, cwd) : null;
  if (sentence !== null) {
    return result('low', sentence, pick('yalnızca okuyor, bir şey değiştirmiyor', 'it only reads, changes nothing'), only);
  }
  return result('caution', pick('Bir komut çalıştırmak istiyor', 'Wants to run a command'), unrecognised(), command);
}

const SENSITIVE_PATH_RE =
  /(^|\/)(\.env[^/]*|\.ssh|\.aws|\.gnupg|\.netrc|\.npmrc|authorized_keys|id_(rsa|dsa|ecdsa|ed25519)[^/]*)(\/|$)|\.(pem|key|p12)$|secret|credential|passw(or)?d/i;
const RUNS_LATER_RE = /(^|\/)(\.git|\.husky|\.claude|\.codex|\.gemini)(\/|$)|(^|\/)\.(mcp\.json|zshrc|zshenv|zprofile|bashrc|bash_profile|profile)$/i;
const DEPLOY_PATH_RE = /(^|\/)\.github\/workflows\/|(^|\/)(dockerfile[^/]*|(docker-)?compose\.ya?ml|cloudbuild\.ya?ml)$|deploy/i;

function explainFile(verb: string, file: string, cwd: string): ApprovalExplanation {
  const summary =
    verb === 'Create'
      ? pick('Yeni bir dosya oluşturmak istiyor', 'Wants to create a new file')
      : pick('Bir dosyayı değiştirmek istiyor', 'Wants to change a file');
  const high = (reason: string): ApprovalExplanation => result('high', summary, reason, file);
  if (INVISIBLE_RE.test(file) || LOOKALIKE_RE.test(file)) {
    return high(words('hidden').reason);
  }
  if (isOutside(cwd, file)) {
    return high(words('outside').reason);
  }
  // Also judge where the name really leads (a link inside the project).
  let real = file;
  try {
    real = path.relative(fs.realpathSync(cwd), fs.realpathSync(path.resolve(cwd, file)));
  } catch {
    // A new file.
  }
  for (const name of [file, real]) {
    if (SENSITIVE_PATH_RE.test(name)) {
      return high(words('secrets').reason);
    }
    if (RUNS_LATER_RE.test(name)) {
      return high(pick('bu dosya sonradan kendiliğinden komut çalıştırabilir ya da izinleri değiştirir', 'this file can run commands later or change permissions'));
    }
    if (/migrat|\.sql$/i.test(name)) {
      return high(words('database').reason);
    }
    if (/payment|billing|checkout|stripe|iyzico/i.test(name)) {
      return high(words('payment').reason);
    }
    if (DEPLOY_PATH_RE.test(name)) {
      return high(pick('yayına alma ayarlarını değiştiriyor', 'it changes how things are published'));
    }
  }
  return result('caution', summary, pick('projedeki bir dosya değişecek, aşağıdaki değişikliği oku', 'a project file will change, read the change below'), file);
}

function explainTool(tool: string, body: readonly string[]): ApprovalExplanation {
  const summary = pick('Bir eklenti aracını kullanmak istiyor', 'Wants to use a plug-in tool');
  const spaced = tool.replace(/[_\-—]+/g, ' ');
  const category =
    scan(body) ??
    (/\b(delete|remove|drop|destroy|purge|trash|wipe|stop|kill)/i.test(spaced) ? 'delete' : null) ??
    (/\b(deploy|publish|release|push|merge|send|post|share)/i.test(spaced) ? 'deploy' : null) ??
    (/\b(pay|charge|refund|transfer|purchase|order)/i.test(spaced) ? 'payment' : null);
  if (category !== null) {
    return result('high', summary, words(category).reason, tool);
  }
  return result('caution', summary, pick('bu aracın ne yaptığını aşağıdan oku', 'read below what this tool does'), tool);
}

/** The last column-0 rule, which opens the prompt box. Box content is always indented, so it cannot fake one. */
function boxTop(lines: readonly string[]): number {
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    if (BOX_RULE_RE.test(lines[i] ?? '')) {
      return i;
    }
  }
  return -1;
}

/** The Claude Code permission box at the bottom of the prompt, or null when the shape is not exactly known. */
function explainClaudeBox(lines: readonly string[], cwd: string): ApprovalExplanation | null {
  // Only the LAST rule counts: an older box higher up never speaks for the one being asked now.
  const top = boxTop(lines);
  if (top < 0) {
    return null;
  }
  const box = lines.slice(top + 1);
  const title = (box[0] ?? '').trim();
  let question = -1;
  for (let i = box.length - 1; i > 0; i -= 1) {
    if (/^\s*Do you want to .*\?$/.test(box[i] ?? '') && MENU_ROW_RE.test(box[i + 1] ?? '')) {
      question = i;
      break;
    }
  }
  if (question < 0) {
    return null;
  }
  const asked = (box[question] ?? '').trim();
  const inside = box.slice(1, question);
  const dashes = inside.flatMap((l, i) => (DASH_RULE_RE.test(l) ? [i] : []));
  const content = (l: string): string => l.trim().replace(/^│\s?/, '');

  if (BASH_TITLE_RE.test(title)) {
    const [open, close] = dashes;
    if (dashes.length === 2 && open !== undefined && close !== undefined) {
      const command = inside.slice(open + 1, close).map(content).filter((l) => l !== '');
      if (command.length === 0) {
        return null;
      }
      // Anything between the command and the question (a warning from the CLI) rules out "low".
      return explainCommand(command, cwd, close === inside.length - 1);
    }
    // Older layout: command and description are mixed, so never "low".
    const mixed = inside.map(content).filter((l) => l !== '');
    return mixed.length > 0 ? explainCommand(mixed, cwd, false) : null;
  }

  const file = FILE_TITLE_RE.exec(title);
  if (file) {
    const shown = (inside[0] ?? '').trim();
    const named = /^Do you want to (?:make this edit to|create|overwrite) (.+)\?$/.exec(asked)?.[1];
    // The path line and the question must agree, otherwise the path is cut off or something else.
    if (shown === '' || named === undefined || dashes[0] !== 1 || path.basename(shown) !== path.basename(named)) {
      return null;
    }
    return explainFile(file[1] ?? 'Edit', shown, cwd);
  }

  if (FETCH_TITLE_RE.test(title)) {
    const url = inside.map(content).find((l) => l.startsWith('url:'))?.slice(4).trim();
    if (url === undefined || url === '') {
      return null;
    }
    const summary = pick('İnternetten bir sayfa okumak istiyor', 'Wants to read a web page');
    const suspicious = INVISIBLE_RE.test(url) || LOOKALIKE_RE.test(url) ? 'hidden' : /\[REDACTED|secret|passw|token=|key=/i.test(url) ? 'secrets' : null;
    return suspicious !== null
      ? result('high', summary, words(suspicious).reason, url)
      : result('caution', summary, pick('internete bağlanacak, adresi tanıyıp tanımadığına bak', 'it connects to the internet, check you know the address'), url);
  }

  if (TOOL_TITLE_RE.test(title)) {
    const body = inside.map(content).filter((l) => l !== '' && !DASH_RULE_RE.test(l));
    const tool = body.find((l) => l.includes('(MCP)'));
    if (tool === undefined) {
      return null;
    }
    // The tool's own "About" text is documentation, not what it is about to do.
    const about = body.findIndex((l) => l.startsWith('About '));
    return explainTool(tool.replace(/\(MCP\).*$/, '').replace(/[:\s]+$/, ''), about < 0 ? body : body.slice(0, about));
  }
  return null;
}

/**
 * Codex-style prompts (codex, evren, muse). They have no box edge that screen content could not fake,
 * and these CLIs only ask when a command wants more than their sandbox allows: never "low".
 */
function explainCodex(lines: readonly string[], cwd: string): ApprovalExplanation | null {
  const mcp = /Allow the (.+?) MCP server to run tool "([^"]+)"\?/.exec(lines.join('\n'));
  if (mcp) {
    const found = scan(lines.filter((l) => !MENU_ROW_RE.test(l)));
    const explained = explainTool(`${mcp[1] ?? ''}: ${mcp[2] ?? ''}`, []);
    return found === null ? explained : result('high', explained.summary, words(found).reason);
  }
  let asked = -1;
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    if (/Would you like to run the following command\?/.test(lines[i] ?? '')) {
      asked = i;
      break;
    }
  }
  if (asked < 0) {
    return null;
  }
  const after = lines.slice(asked + 1);
  const start = after.findIndex((l) => l.trim().startsWith('$ '));
  const end = after.findIndex((l) => MENU_ROW_RE.test(l));
  if (start < 0 || end <= start) {
    return null;
  }
  const command = after
    .slice(start, end)
    .map((l) => l.trim().replace(/^\$ /, ''))
    .filter((l) => l !== 'Do you want to proceed?');
  const explained = explainCommand(command, cwd, false);
  // The command may itself print a fake prompt line, so everything above the options is checked too.
  const above = explained.level === 'high' ? null : scan(lines.filter((l) => !MENU_ROW_RE.test(l) && !/^\s*\d\.\s/.test(l)));
  return above === null ? explained : danger(above, command.join(' '));
}

export function explainApproval(input: ExplainInput): ApprovalExplanation {
  const previous = explainLanguage;
  explainLanguage = input.language ?? null;
  try {
    return explainApprovalIn(input);
  } finally {
    explainLanguage = previous;
  }
}

function explainApprovalIn(input: ExplainInput): ApprovalExplanation {
  const lines = input.prompt.split('\n').map((l) => l.trimEnd());
  // Another CLI's screen could print something that looks like a Claude box: those rules are Claude's only.
  const claude = input.cli === 'claude' ? explainClaudeBox(lines, input.cwd) : null;
  const known = claude ?? explainCodex(lines, input.cwd);
  // In a recognised Claude box, older conversation above it ("ctrl+o to expand") is not part of the question.
  const asked = claude === null ? lines : lines.slice(boxTop(lines));
  const cut = asked.some((l) => HIDDEN_PART_RE.test(l));
  if (known !== null && (!cut || known.level === 'high')) {
    return known;
  }
  // Unknown or partly hidden: whatever IS visible may still be alarming.
  const found = scan(asked.filter((l) => !/^\s*(?:[❯›>⟩]\s*)?\d\.\s/.test(l) && !BOX_RULE_RE.test(l) && !DASH_RULE_RE.test(l)));
  if (found !== null) {
    return danger(found);
  }
  return result(
    'caution',
    known?.summary ?? pick('Senden bir onay istiyor', 'Is asking for your approval'),
    cut ? notAllVisible() : unrecognised(),
  );
}
