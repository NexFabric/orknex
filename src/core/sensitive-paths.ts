// Paths whose contents become commands, credentials or high-impact changes. The review diff hides their
// content from the web panel and from `orknex review` (src/core/diff.ts); nothing else depends on this list.

/** Directory (or any path) segments hidden from review, compared case-insensitively. */
export const SENSITIVE_PATH_SEGMENTS: readonly string[] = [
  '.git',
  '.ssh',
  '.aws',
  '.config',
  '.claude',
  '.orknex',
  '.gnupg',
  '.husky',
  '.vscode',
  // Other agent CLIs' and editors' project config (MCP servers, hooks = commands run at their next start),
  // dev containers and all of .github (workflows and composite actions run in CI).
  '.codex',
  '.gemini',
  '.grok',
  '.cursor',
  '.devcontainer',
  '.github',
  'node_modules',
  // High-impact areas stay with the human even though they are ordinary source folders.
  'migrations',
  'migration',
  'auth',
  'payment',
  'payments',
  'billing',
  'secrets',
];

/** Exact file names hidden from review, compared case-insensitively. */
export const SENSITIVE_PATH_FILES: readonly string[] = [
  '.npmrc',
  '.netrc',
  '.zshrc',
  '.zshenv',
  '.zprofile',
  '.zlogin',
  '.bashrc',
  '.bash_profile',
  '.bash_login',
  '.profile',
  '.mcp.json',
  'claude.md',
  'agents.md',
  'gemini.md',
  'authorized_keys',
  'known_hosts',
  'package.json',
  'package-lock.json',
  'yarn.lock',
  'pnpm-lock.yaml',
  'docker-compose.yml',
  'docker-compose.yaml',
  'compose.yml',
  'compose.yaml',
  // Files whose contents become commands (git filters/submodules, yarnPath, make targets, git hook managers).
  '.gitmodules',
  '.gitattributes',
  '.yarnrc.yml',
  'makefile',
  '.pre-commit-config.yaml',
  'lefthook.yml',
  '.lefthook.yml',
];

const DENIED_FILE_PATTERNS: readonly RegExp[] = [
  /^\.env/i,
  /\.pem$/i,
  /\.key$/i,
  /^id_(?:rsa|dsa|ecdsa|ed25519)/i,
  /^dockerfile/i,
  /\.sql$/i,
];

/**
 * Returns a reason code when a path (relative to the agent cwd, `/`-separated) is sensitive or malformed,
 * or null when it is an ordinary file. Pure.
 */
export function sensitivePathReason(relPath: string): string | null {
  const normalized = relPath.replace(/\\/g, '/').replace(/^\.\/+/, '');
  const segments = normalized.split('/').filter((s) => s.length > 0);
  const lower = segments.map((s) => s.toLowerCase());
  if (segments.length === 0 || lower.includes('..') || lower.includes('.')) {
    return 'path_invalid';
  }
  if (lower.some((s) => SENSITIVE_PATH_SEGMENTS.includes(s))) {
    return 'path_sensitive';
  }
  for (let i = 0; i + 1 < lower.length; i += 1) {
    if (lower[i] === '.github' && lower[i + 1] === 'workflows') {
      return 'path_sensitive';
    }
  }
  const base = lower[lower.length - 1] ?? '';
  if (SENSITIVE_PATH_FILES.includes(base) || DENIED_FILE_PATTERNS.some((re) => re.test(base))) {
    return 'path_sensitive';
  }
  return null;
}
