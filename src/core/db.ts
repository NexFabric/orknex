import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';

const MIGRATION_001_SQL = `
CREATE TABLE IF NOT EXISTS agents (
  id                TEXT PRIMARY KEY,
  name              TEXT NOT NULL,
  parent_id         TEXT REFERENCES agents(id),
  depth             INTEGER NOT NULL CHECK (depth >= 0),
  cli               TEXT NOT NULL,
  cwd               TEXT NOT NULL,
  tmux_session      TEXT NOT NULL UNIQUE,
  token_hash        TEXT NOT NULL,
  status            TEXT NOT NULL CHECK (
                      status IN ('starting', 'idle', 'busy', 'waiting_approval', 'stopped', 'dead')
                    ),
  idempotency_key   TEXT,
  mcp_config_path   TEXT,
  max_runtime_sec   INTEGER NOT NULL CHECK (max_runtime_sec > 0),
  last_state_at     TEXT NOT NULL,
  last_woken_at     TEXT,
  last_notified_at  TEXT,
  created_at        TEXT NOT NULL,
  stopped_at        TEXT
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_agents_active_name
  ON agents(name)
  WHERE status NOT IN ('stopped', 'dead');

CREATE UNIQUE INDEX IF NOT EXISTS idx_agents_active_idem
  ON agents(idempotency_key)
  WHERE idempotency_key IS NOT NULL AND status NOT IN ('stopped', 'dead');

CREATE INDEX IF NOT EXISTS idx_agents_parent
  ON agents(parent_id);

CREATE INDEX IF NOT EXISTS idx_agents_status
  ON agents(status);

CREATE TABLE IF NOT EXISTS messages (
  id                TEXT PRIMARY KEY,
  from_agent_id     TEXT REFERENCES agents(id),
  from_key          TEXT NOT NULL,
  from_label        TEXT NOT NULL,
  to_agent_id       TEXT NOT NULL REFERENCES agents(id),
  body              TEXT NOT NULL,
  redacted          INTEGER NOT NULL DEFAULT 0 CHECK (redacted IN (0, 1)),
  status            TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'acked')),
  idempotency_key   TEXT NOT NULL,
  wake_status       TEXT NOT NULL CHECK (
                      wake_status IN ('sent', 'deferred_busy', 'blocked_approval', 'target_dead', 'not_attempted')
                    ),
  created_at        TEXT NOT NULL,
  acked_at          TEXT
);

CREATE INDEX IF NOT EXISTS idx_messages_inbox
  ON messages(to_agent_id, status, created_at);

CREATE UNIQUE INDEX IF NOT EXISTS idx_messages_idem
  ON messages(from_key, to_agent_id, idempotency_key);

CREATE TABLE IF NOT EXISTS audit_log (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  timestamp         TEXT NOT NULL,
  request_id        TEXT NOT NULL,
  caller_id         TEXT NOT NULL,
  action            TEXT NOT NULL,
  target_id         TEXT,
  outcome           TEXT NOT NULL CHECK (outcome IN ('ok', 'denied', 'error')),
  error_code        TEXT,
  meta_json         TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_audit_ts
  ON audit_log(timestamp);
`;

function runMigrations(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version     INTEGER PRIMARY KEY,
      applied_at  TEXT NOT NULL
    );
  `);

  const applyV1 = db.transaction(() => {
    const applied = db
      .prepare('SELECT version FROM schema_migrations WHERE version = ?')
      .get(1) as { version: number } | undefined;
    if (!applied) {
      db.exec(MIGRATION_001_SQL);
      db.prepare('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)').run(
        1,
        new Date().toISOString(),
      );
    }
  });
  applyV1.immediate();

  const applyV2 = db.transaction(() => {
    const appliedV2 = db
      .prepare('SELECT version FROM schema_migrations WHERE version = ?')
      .get(2) as { version: number } | undefined;
    if (!appliedV2) {
      const cols = db.prepare('PRAGMA table_info(agents)').all() as Array<{ name: string }>;
      const colNames = new Set(cols.map((c) => c.name));
      if (!colNames.has('worktree_path')) {
        db.exec('ALTER TABLE agents ADD COLUMN worktree_path TEXT;');
      }
      if (!colNames.has('worktree_branch')) {
        db.exec('ALTER TABLE agents ADD COLUMN worktree_branch TEXT;');
      }
      db.prepare('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)').run(
        2,
        new Date().toISOString(),
      );
    }
  });
  applyV2.immediate();

  const applyV3 = db.transaction(() => {
    const appliedV3 = db
      .prepare('SELECT version FROM schema_migrations WHERE version = ?')
      .get(3) as { version: number } | undefined;
    if (!appliedV3) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS operator_messages (
          id              TEXT PRIMARY KEY,
          from_agent_id   TEXT REFERENCES agents(id),
          from_key        TEXT NOT NULL,
          from_label      TEXT NOT NULL,
          body            TEXT NOT NULL,
          redacted        INTEGER NOT NULL DEFAULT 0 CHECK (redacted IN (0, 1)),
          status          TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'acked')),
          idempotency_key TEXT NOT NULL,
          created_at      TEXT NOT NULL,
          acked_at        TEXT
        );

        CREATE INDEX IF NOT EXISTS idx_operator_messages_status
          ON operator_messages(status, created_at);

        CREATE UNIQUE INDEX IF NOT EXISTS idx_operator_messages_idem
          ON operator_messages(from_key, idempotency_key);
      `);
      db.prepare('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)').run(
        3,
        new Date().toISOString(),
      );
    }
  });
  applyV3.immediate();

  const applyV4 = db.transaction(() => {
    const appliedV4 = db
      .prepare('SELECT version FROM schema_migrations WHERE version = ?')
      .get(4) as { version: number } | undefined;
    if (!appliedV4) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS agent_runs (
          id              TEXT PRIMARY KEY,
          agent_id        TEXT NOT NULL REFERENCES agents(id),
          agent_name      TEXT NOT NULL,
          cli             TEXT NOT NULL,
          status          TEXT NOT NULL CHECK (
                            status IN ('running', 'waiting_approval', 'completed', 'stopped', 'dead')
                          ),
          prompt_preview  TEXT,
          started_at      TEXT NOT NULL,
          ended_at        TEXT,
          duration_sec    INTEGER
        );

        CREATE INDEX IF NOT EXISTS idx_agent_runs_started
          ON agent_runs(started_at DESC);

        CREATE INDEX IF NOT EXISTS idx_agent_runs_agent
          ON agent_runs(agent_id, started_at DESC);
      `);
      db.prepare('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)').run(
        4,
        new Date().toISOString(),
      );
    }
  });
  applyV4.immediate();

  // v5: agent_start idempotency keys are scoped per caller (parent_id; NULL = operator), like
  // messages.from_key. Swapping the index only relaxes uniqueness, so it cannot fail on existing rows.
  const applyV5 = db.transaction(() => {
    const appliedV5 = db
      .prepare('SELECT version FROM schema_migrations WHERE version = ?')
      .get(5) as { version: number } | undefined;
    if (!appliedV5) {
      db.exec(`
        DROP INDEX IF EXISTS idx_agents_active_idem;

        CREATE UNIQUE INDEX IF NOT EXISTS idx_agents_active_idem_scoped
          ON agents(COALESCE(parent_id, ''), idempotency_key)
          WHERE idempotency_key IS NOT NULL AND status NOT IN ('stopped', 'dead');
      `);
      db.prepare('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)').run(
        5,
        new Date().toISOString(),
      );
    }
  });
  applyV5.immediate();

  const applyV6 = db.transaction(() => {
    const appliedV6 = db
      .prepare('SELECT version FROM schema_migrations WHERE version = ?')
      .get(6) as { version: number } | undefined;
    if (!appliedV6) {
      // Optional link from an answer to the task message it answers (panel task flow). Nullable
      // ADD COLUMN only, and only where the table exists and lacks it (partial/old databases).
      for (const table of ['messages', 'operator_messages'] as const) {
        const exists = db
          .prepare("SELECT 1 AS one FROM sqlite_master WHERE type = 'table' AND name = ?")
          .get(table) as { one: number } | undefined;
        if (!exists) {
          continue;
        }
        const cols = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
        if (!cols.some((c) => c.name === 'reply_to')) {
          db.exec(`ALTER TABLE ${table} ADD COLUMN reply_to TEXT`);
        }
        db.exec(
          `CREATE INDEX IF NOT EXISTS idx_${table}_reply_to ON ${table}(reply_to) WHERE reply_to IS NOT NULL`,
        );
      }
      db.prepare('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)').run(
        6,
        new Date().toISOString(),
      );
    }
  });
  applyV6.immediate();

  const applyV7 = db.transaction(() => {
    const appliedV7 = db
      .prepare('SELECT version FROM schema_migrations WHERE version = ?')
      .get(7) as { version: number } | undefined;
    if (!appliedV7) {
      // Usage-limit notices on agents and cancelled tasks (nullable ADD COLUMN only, guarded).
      const addColumn = (table: string, column: string): void => {
        const exists = db
          .prepare("SELECT 1 AS one FROM sqlite_master WHERE type = 'table' AND name = ?")
          .get(table) as { one: number } | undefined;
        if (!exists) {
          return;
        }
        const cols = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
        if (!cols.some((c) => c.name === column)) {
          db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} TEXT`);
        }
      };
      addColumn('agents', 'limit_notice');
      addColumn('agents', 'limit_seen_at');
      addColumn('messages', 'cancelled_at');
      addColumn('messages', 'cancel_reason');
      db.prepare('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)').run(
        7,
        new Date().toISOString(),
      );
    }
  });
  applyV7.immediate();

  const applyV8 = db.transaction(() => {
    const appliedV8 = db
      .prepare('SELECT version FROM schema_migrations WHERE version = ?')
      .get(8) as { version: number } | undefined;
    if (!appliedV8) {
      // Panel read paths (task flow paging, feeds, operator-inbox answers) without full scans.
      const tableExists = (table: string): boolean =>
        db.prepare("SELECT 1 AS one FROM sqlite_master WHERE type = 'table' AND name = ?").get(table) !== undefined;
      if (tableExists('messages')) {
        db.exec('CREATE INDEX IF NOT EXISTS idx_messages_created ON messages(created_at, id)');
      }
      if (tableExists('operator_messages')) {
        db.exec('CREATE INDEX IF NOT EXISTS idx_operator_messages_created ON operator_messages(created_at)');
        db.exec(
          'CREATE INDEX IF NOT EXISTS idx_operator_messages_from ON operator_messages(from_agent_id, created_at)',
        );
      }
      db.prepare('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)').run(
        8,
        new Date().toISOString(),
      );
    }
  });
  applyV8.immediate();

  const applyV9 = db.transaction(() => {
    const applied = db.prepare('SELECT 1 FROM schema_migrations WHERE version = ?').get(9);
    if (!applied) {
      db.exec('ALTER TABLE agents ADD COLUMN stop_retry_reason TEXT');
      db.prepare('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)').run(
        9,
        new Date().toISOString(),
      );
    }
  });
  applyV9.immediate();

  const applyV10 = db.transaction(() => {
    const applied = db.prepare('SELECT 1 FROM schema_migrations WHERE version = ?').get(10);
    if (!applied) {
      // Which waiting_approval episode (its last_state_at) already alerted the parent agent.
      db.exec('ALTER TABLE agents ADD COLUMN approval_alerted_for TEXT');
      db.prepare('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)').run(
        10,
        new Date().toISOString(),
      );
    }
  });
  applyV10.immediate();

  const applyV11 = db.transaction(() => {
    const applied = db.prepare('SELECT 1 FROM schema_migrations WHERE version = ?').get(11);
    if (!applied) {
      db.exec(`CREATE TABLE notification_outbox (
        id              INTEGER PRIMARY KEY AUTOINCREMENT,
        kind            TEXT NOT NULL,
        agent_id        TEXT NOT NULL,
        dedupe_key      TEXT NOT NULL UNIQUE,
        body            TEXT NOT NULL,
        created_at      TEXT NOT NULL,
        sent_at         TEXT,
        attempts        INTEGER NOT NULL DEFAULT 0,
        next_attempt_at TEXT,
        last_error      TEXT
      )`);
      db.prepare('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)').run(
        11,
        new Date().toISOString(),
      );
    }
  });
  applyV11.immediate();

  const applyV12 = db.transaction(() => {
    const applied = db.prepare('SELECT 1 FROM schema_migrations WHERE version = ?').get(12);
    if (!applied) {
      // `orknex resume`: the CLI's own session id, how the agent was launched, why it ended, and
      // which ended row a resumed agent continues.
      db.exec('ALTER TABLE agents ADD COLUMN cli_session_id TEXT');
      db.exec('ALTER TABLE agents ADD COLUMN launch_profile TEXT');
      db.exec('ALTER TABLE agents ADD COLUMN end_reason TEXT');
      db.exec('ALTER TABLE agents ADD COLUMN resumed_from TEXT');
      db.exec('CREATE INDEX idx_agents_resumed_from ON agents(resumed_from)');
      db.prepare('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)').run(
        12,
        new Date().toISOString(),
      );
    }
  });
  applyV12.immediate();

  const applyV13 = db.transaction(() => {
    const applied = db.prepare('SELECT 1 FROM schema_migrations WHERE version = ?').get(13);
    if (!applied) {
      // Former usage-limit hold bookkeeping; unused since the hold feature was removed (columns stay).
      db.exec('ALTER TABLE agents ADD COLUMN limit_resets_at TEXT');
      db.exec('ALTER TABLE agents ADD COLUMN limit_hold_attempts INTEGER');
      db.exec('ALTER TABLE agents ADD COLUMN limit_next_try_at TEXT');
      db.exec('ALTER TABLE agents ADD COLUMN limit_gone_at TEXT');
      db.prepare('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)').run(
        13,
        new Date().toISOString(),
      );
    }
  });
  applyV13.immediate();

  const applyV14 = db.transaction(() => {
    const applied = db.prepare('SELECT 1 FROM schema_migrations WHERE version = ?').get(14);
    if (!applied) {
      // The commit an agent's own worktree started from, so the panel can show everything it changed.
      db.exec('ALTER TABLE agents ADD COLUMN worktree_base_sha TEXT');
      db.prepare('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)').run(
        14,
        new Date().toISOString(),
      );
    }
  });
  applyV14.immediate();

  const applyV15 = db.transaction(() => {
    const applied = db.prepare('SELECT 1 FROM schema_migrations WHERE version = ?').get(15);
    if (!applied) {
      // The project (main repository root) an agent belongs to, computed once at start; old rows stay NULL
      // and fall back to their cwd at display time.
      db.exec('ALTER TABLE agents ADD COLUMN project_root TEXT');
      db.prepare('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)').run(
        15,
        new Date().toISOString(),
      );
    }
  });
  applyV15.immediate();

  const applyV16 = db.transaction(() => {
    const applied = db.prepare('SELECT 1 FROM schema_migrations WHERE version = ?').get(16);
    if (!applied) {
      // `orknex task`: operator tasks for agents, sent through the inbox once every dependency is done.
      db.exec(`CREATE TABLE tasks (
        id          TEXT PRIMARY KEY,
        title       TEXT NOT NULL,
        body        TEXT NOT NULL,
        agent_id    TEXT REFERENCES agents(id),
        status      TEXT NOT NULL CHECK (status IN ('waiting', 'ready', 'sent', 'done', 'cancelled')),
        created_by  TEXT NOT NULL,
        created_at  TEXT NOT NULL,
        sent_at     TEXT,
        done_at     TEXT,
        message_id  TEXT
      )`);
      db.exec('CREATE INDEX idx_tasks_status ON tasks(status, created_at)');
      db.exec(`CREATE TABLE task_deps (
        task_id     TEXT NOT NULL REFERENCES tasks(id),
        depends_on  TEXT NOT NULL REFERENCES tasks(id),
        PRIMARY KEY (task_id, depends_on),
        CHECK (task_id <> depends_on)
      )`);
      db.exec('CREATE INDEX idx_task_deps_depends_on ON task_deps(depends_on)');
      db.prepare('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)').run(
        16,
        new Date().toISOString(),
      );
    }
  });
  applyV16.immediate();

  const applyV17 = db.transaction(() => {
    const applied = db.prepare('SELECT 1 FROM schema_migrations WHERE version = ?').get(17);
    if (!applied) {
      // The ORKNEX_PORT a worktree setup handed to the agent: live rows keep it reserved across
      // processes, and a resume gives it back to the agent that continues in the same worktree.
      db.exec('ALTER TABLE agents ADD COLUMN worktree_port INTEGER');
      db.prepare('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)').run(
        17,
        new Date().toISOString(),
      );
    }
  });
  applyV17.immediate();

  const applyV18 = db.transaction(() => {
    const applied = db.prepare('SELECT 1 FROM schema_migrations WHERE version = ?').get(18);
    if (!applied) {
      // One key press per approval prompt across processes (operator approve).
      db.exec(`CREATE TABLE approval_claims (
        agent_id      TEXT NOT NULL,
        prompt_digest TEXT NOT NULL,
        request_id    TEXT NOT NULL,
        claimed_at    TEXT NOT NULL,
        released_at   TEXT,
        PRIMARY KEY (agent_id, prompt_digest)
      )`);
      db.exec('CREATE INDEX idx_approval_claims_claimed ON approval_claims(claimed_at)');
      db.prepare('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)').run(
        18,
        new Date().toISOString(),
      );
    }
  });
  applyV18.immediate();

  const applyV19 = db.transaction(() => {
    const applied = db.prepare('SELECT 1 FROM schema_migrations WHERE version = ?').get(19);
    if (!applied) {
      // In-flight agent starts: slot, name and idempotency key are reserved before tmux is spawned.
      db.exec(`CREATE TABLE agent_start_reservations (
        agent_id        TEXT PRIMARY KEY,
        parent_key      TEXT NOT NULL,
        idempotency_key TEXT,
        name            TEXT,
        pid             INTEGER NOT NULL,
        created_at      TEXT NOT NULL
      )`);
      db.prepare('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)').run(
        19,
        new Date().toISOString(),
      );
    }
  });
  applyV19.immediate();

  const applyV20 = db.transaction(() => {
    const applied = db.prepare('SELECT 1 FROM schema_migrations WHERE version = ?').get(20);
    if (!applied) {
      // A start's cwd (resume included), and worktrees being removed right now: a removal and a start
      // into the same tree are serialized through these two tables.
      db.exec('ALTER TABLE agent_start_reservations ADD COLUMN cwd TEXT');
      db.exec(`CREATE TABLE worktree_removals (
        path       TEXT PRIMARY KEY,
        pid        INTEGER NOT NULL,
        created_at TEXT NOT NULL
      )`);
      db.prepare('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)').run(
        20,
        new Date().toISOString(),
      );
    }
  });
  applyV20.immediate();

  const applyV21 = db.transaction(() => {
    const applied = db.prepare('SELECT 1 FROM schema_migrations WHERE version = ?').get(21);
    if (!applied) {
      // A resumed agent whose permission mode could not be verified yet: the mode it must show. Nothing
      // wakes it or hands it a task until reconcile sees that mode (then the column is cleared).
      db.exec('ALTER TABLE agents ADD COLUMN resume_pending_mode TEXT');
      db.prepare('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)').run(
        21,
        new Date().toISOString(),
      );
    }
  });
  applyV21.immediate();

  const applyV22 = db.transaction(() => {
    const applied = db.prepare('SELECT 1 FROM schema_migrations WHERE version = ?').get(22);
    if (!applied) {
      db.exec(`
        CREATE TABLE project_notes (
          id TEXT PRIMARY KEY,
          project_root TEXT NOT NULL,
          author_agent_id TEXT,
          author_label TEXT NOT NULL,
          body TEXT NOT NULL,
          created_at TEXT NOT NULL
        );
        CREATE INDEX idx_project_notes_root ON project_notes (project_root, created_at);
      `);
      db.prepare('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)').run(
        22,
        new Date().toISOString(),
      );
    }
  });
  applyV22.immediate();
}

export function openDatabase(home: string): Database.Database {
  const resolvedHome = path.resolve(home);
  fs.mkdirSync(resolvedHome, { recursive: true, mode: 0o700 });
  fs.chmodSync(resolvedHome, 0o700);

  const dbPath = path.join(resolvedHome, 'orknex.db');
  const db = new Database(dbPath);
  try {
    fs.chmodSync(dbPath, 0o600);

    // busy_timeout first: switching to WAL needs a write lock that a concurrent CLI/MCP/panel may hold.
    db.pragma('busy_timeout = 5000');
    db.pragma('journal_mode = WAL');
    db.pragma('foreign_keys = ON');

    runMigrations(db);
    return db;
  } catch (err) {
    db.close();
    throw err;
  }
}

/**
 * CLI of the live agent that owns a tmux session, read WITHOUT creating or migrating anything (readonly,
 * the database must already exist). Used by `orknex evren-key`, which must not touch ORKNEX_HOME.
 */
export function liveAgentCliForSession(home: string, session: string): string | undefined {
  const db = new Database(path.join(path.resolve(home), 'orknex.db'), { readonly: true, fileMustExist: true });
  try {
    db.pragma('busy_timeout = 5000');
    const row = db
      .prepare("SELECT cli FROM agents WHERE tmux_session = ? AND status NOT IN ('stopped', 'dead') LIMIT 1")
      .get(session) as { cli: string } | undefined;
    return row?.cli;
  } finally {
    db.close();
  }
}
