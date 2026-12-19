import { execFile, execFileSync } from 'node:child_process';
import process from 'node:process';

/**
 * Git runs inside folders that agents can write to, so a repository's own config must never be able to
 * start a program in the orknex process. These flags go before every git command orknex runs.
 * `--no-optional-locks` also keeps read commands from rewriting the index.
 */
export const GIT_HARDENING_ARGS: readonly string[] = [
  '--no-optional-locks',
  '-c',
  'core.fsmonitor=false',
  '-c',
  'core.hooksPath=/dev/null',
  '-c',
  'core.pager=cat',
];

const FILTER_LIST_ARGS: readonly string[] = ['config', '--list', '--show-scope', '--name-only', '-z'];

/**
 * Content filters (`filter.<name>.clean|smudge|process`) are commands too, and no flag turns them off.
 * Every filter the repository itself defines is blanked through GIT_CONFIG_* (which also copes with any
 * subsection name). Filters from the operator's global/system config (e.g. git-lfs) are left alone.
 */
function envWithoutRepoFilters(configList: string): NodeJS.ProcessEnv {
  const fields = configList.split('\0');
  const names = new Set<string>();
  for (let i = 0; i + 1 < fields.length; i += 2) {
    const scope = fields[i];
    const key = fields[i + 1] ?? '';
    if ((scope === 'local' || scope === 'worktree') && key.startsWith('filter.')) {
      const end = key.lastIndexOf('.');
      if (end > 'filter.'.length) {
        names.add(key.slice('filter.'.length, end));
      }
    }
  }

  const env: NodeJS.ProcessEnv = {
    ...process.env,
    // A partial clone could otherwise fetch (and so run ssh or a remote helper) to show a diff.
    GIT_NO_LAZY_FETCH: '1',
    GIT_ALLOW_PROTOCOL: 'none',
  };
  let count = Number(env['GIT_CONFIG_COUNT'] ?? 0) || 0;
  for (const name of names) {
    for (const [variable, value] of [
      ['clean', ''],
      ['smudge', ''],
      ['process', ''],
      ['required', 'false'],
    ] as const) {
      env[`GIT_CONFIG_KEY_${count}`] = `filter.${name}.${variable}`;
      env[`GIT_CONFIG_VALUE_${count}`] = value;
      count += 1;
    }
  }
  if (count > 0) {
    env['GIT_CONFIG_COUNT'] = String(count);
  }
  return env;
}

/** `location` is how the command finds its repository: `['-C', dir]` or `['--git-dir', dir]`. */
export function safeGitEnv(location: readonly string[]): NodeJS.ProcessEnv {
  const list = execFileSync('git', [...GIT_HARDENING_ARGS, ...location, ...FILTER_LIST_ARGS], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return envWithoutRepoFilters(list);
}

export function safeGitEnvAsync(location: readonly string[], timeoutMs: number): Promise<NodeJS.ProcessEnv> {
  return new Promise((resolve, reject) => {
    execFile(
      'git',
      [...GIT_HARDENING_ARGS, ...location, ...FILTER_LIST_ARGS],
      { encoding: 'utf8', timeout: timeoutMs },
      (err, stdout) => {
        if (err) {
          reject(err);
          return;
        }
        resolve(envWithoutRepoFilters(stdout));
      },
    );
  });
}
