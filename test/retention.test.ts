import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { minimalPathWithTmux, useTestTmuxSocket } from './tmux-socket.js';
import {
  initOrknexHome,
  loadConfig,
  maybePruneExpired,
  openDatabase,
  OPERATOR_ONLY_BASH_DENY,
  OrknexConfigSchema,
  pruneExpired,
  setRetentionDays,
} from '../src/core/index.js';

const CLI_PATH = path.resolve('dist/cli.js');
const NOW = new Date('2026-12-16T12:00:00.000Z');
const daysAgo = (days: number): string => new Date(NOW.getTime() - days * 86_400_000).toISOString();

function seed(db: Database.Database): void {
  db.prepare(
    `INSERT INTO agents (id, name, cli, status, cwd, depth, created_at, last_state_at, token_hash, tmux_session, max_runtime_sec)
     VALUES ('agt_a', 'a', 'claude', 'stopped', '/tmp', 0, ?, ?, 'h', 'orknex-a', 3600)`,
  ).run(daysAgo(100), daysAgo(100));
  const audit = db.prepare(
    "INSERT INTO audit_log (timestamp, request_id, caller_id, action, outcome, meta_json) VALUES (?, 'r', 'operator', ?, 'ok', '{}')",
  );
  audit.run(daysAgo(60), 'agent_send');
  audit.run(daysAgo(60), 'runtime_exceeded_notified');
  audit.run(daysAgo(5), 'agent_send');
  const message = db.prepare(
    `INSERT INTO messages (id, from_key, from_label, to_agent_id, body, status, idempotency_key, wake_status, created_at, acked_at)
     VALUES (?, 'operator', 'operator', 'agt_a', 'b', ?, ?, 'sent', ?, ?)`,
  );
  message.run('m_old_acked', 'acked', 'k1', daysAgo(60), daysAgo(59));
  message.run('m_old_pending', 'pending', 'k2', daysAgo(60), null);
  message.run('m_new_acked', 'acked', 'k3', daysAgo(60), daysAgo(2));
  db.prepare(
    `INSERT INTO operator_messages (id, from_key, from_label, body, status, idempotency_key, created_at, acked_at)
     VALUES ('o_old', 'agt_a', 'a', 'b', 'acked', 'k4', ?, ?)`,
  ).run(daysAgo(40), daysAgo(40));
}

describe('history retention', () => {
  let tempRoot: string;
  let home: string;

  beforeEach(() => {
    tempRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'orknex-retention-')));
    home = path.join(tempRoot, 'home');
    initOrknexHome(home, tempRoot);
    useTestTmuxSocket(home, 'retention');
  });

  afterEach(() => {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  it('keeps everything by default: no setting, no deletion', () => {
    const db = openDatabase(home);
    try {
      seed(db);
      expect(loadConfig(home).retention).toBeUndefined();
      expect(maybePruneExpired(db, loadConfig(home), NOW, 'req_1')).toBeNull();
      expect((db.prepare('SELECT COUNT(*) AS n FROM audit_log').get() as { n: number }).n).toBe(3);
      expect((db.prepare('SELECT COUNT(*) AS n FROM messages').get() as { n: number }).n).toBe(3);
    } finally {
      db.close();
    }
  });

  it('deletes only old audit rows and old answered messages; unread and state rows stay', () => {
    const db = openDatabase(home);
    try {
      seed(db);
      const result = pruneExpired(db, 30, NOW);
      expect(result).toMatchObject({ auditRows: 1, messages: 1, operatorMessages: 1 });
      const ids = (db.prepare('SELECT id FROM messages ORDER BY id').all() as Array<{ id: string }>).map((r) => r.id);
      expect(ids).toEqual(['m_new_acked', 'm_old_pending']);
      const actions = (db.prepare('SELECT action FROM audit_log ORDER BY id').all() as Array<{ action: string }>).map((r) => r.action);
      expect(actions).toEqual(['runtime_exceeded_notified', 'agent_send']);
    } finally {
      db.close();
    }
  });

  it('runs automatically at most once a day once a retention is set', () => {
    setRetentionDays(home, 30);
    const db = openDatabase(home);
    try {
      seed(db);
      const config = loadConfig(home);
      expect(maybePruneExpired(db, config, new Date(), 'req_1')).not.toBeNull();
      expect(maybePruneExpired(db, config, new Date(), 'req_2')).toBeNull();
    } finally {
      db.close();
    }
  });

  it('stores a choice and returns to keep-forever', () => {
    setRetentionDays(home, 90);
    expect(loadConfig(home).retention).toEqual({ days: 90 });
    setRetentionDays(home, null);
    expect(loadConfig(home).retention).toBeUndefined();
  });

  it('accepts only 7 to 3650 days', () => {
    const base = loadConfig(home);
    for (const days of [7, 30, 3650]) {
      expect(OrknexConfigSchema.safeParse({ ...base, retention: { days } }).success).toBe(true);
    }
    for (const days of [0, 6, 3651, 1.5]) {
      expect(OrknexConfigSchema.safeParse({ ...base, retention: { days } }).success).toBe(false);
    }
    expect(() => pruneExpired(openDatabase(home), 3, NOW)).toThrow(RangeError);
  });

  it('is an operator-only command: agents are denied it and an agent shell is refused', () => {
    expect(OPERATOR_ONLY_BASH_DENY).toContain('Bash(orknex retention:*)');
    const run = (args: string[], extraEnv: Record<string, string> = {}) =>
      spawnSync(process.execPath, [CLI_PATH, 'retention', ...args], {
        env: { PATH: minimalPathWithTmux(), HOME: os.homedir(), ORKNEX_HOME: home, LANG: 'tr_TR.UTF-8', ...extraEnv },
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    expect(run([]).stdout).toContain('hep saklanıyor');
    expect(run(['30'], { ORKNEX_AGENT_ID: 'agt_x' }).status).toBe(1);
    expect(run(['3']).status).toBe(1);
    expect(loadConfig(home).retention).toBeUndefined();
  });
});
