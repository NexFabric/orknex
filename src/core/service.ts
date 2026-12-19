import path from 'node:path';
import type Database from 'better-sqlite3';
import { resolveDefaultMcpScriptPath } from './auth.js';
import { loadConfig, resolveOrknexHome } from './config.js';
import { openDatabase } from './db.js';
import { createLogger, type Logger } from './logger.js';
import { MacOsNotifier, type Notifier } from './notify.js';
import { RealTmuxClient, type TmuxClient } from './tmux.js';
import type { OrknexConfig } from './types.js';
import { RealWorktreeManager, type WorktreeManager } from './worktree.js';

export interface OrknexContext {
  home: string;
  config: OrknexConfig;
  db: Database.Database;
  tmux: TmuxClient;
  notifier: Notifier;
  worktree: WorktreeManager;
  logger: Logger;
  nodePath: string;
  mcpScriptPath: string;
  now: () => Date;
  close(): void;
}

export interface CreateContextOptions {
  home?: string;
  tmux?: TmuxClient;
  notifier?: Notifier;
  worktree?: WorktreeManager;
  nodePath?: string;
  mcpScriptPath?: string;
  now?: () => Date;
}

export function createContext(opts?: CreateContextOptions): OrknexContext {
  const home = resolveOrknexHome(opts?.home);
  const config = loadConfig(home);
  const db = openDatabase(home);

  try {
    const tmux = opts?.tmux ?? new RealTmuxClient(config.tmuxSocket);
    const notifier = opts?.notifier ?? new MacOsNotifier();
    const worktree = opts?.worktree ?? new RealWorktreeManager();
    const logger = createLogger('orknex', path.join(home, 'logs', 'orknex.jsonl'));
    const nodePath = opts?.nodePath ?? process.execPath;
    const mcpScriptPath = opts?.mcpScriptPath ?? resolveDefaultMcpScriptPath();
    const now = opts?.now ?? (() => new Date());

    return {
      home,
      config,
      db,
      tmux,
      notifier,
      worktree,
      logger,
      nodePath,
      mcpScriptPath,
      now,
      close(): void {
        db.close();
      },
    };
  } catch (err) {
    db.close();
    throw err;
  }
}
