import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  createContext,
  generateRequestId,
  initOrknexHome,
  searchMessages,
  startAgent,
  type CallerContext,
  type Notifier,
  type OrknexContext,
  type TmuxClient,
} from '../src/core/index.js';

const OPERATOR: CallerContext = { kind: 'operator', id: 'operator', label: 'operator', depth: -1 };
const noop: Notifier = { notify(): void {} };

class NoTmux implements TmuxClient {
  newSession(): void {}
  hasSession(): boolean {
    return true;
  }
  capturePane(): string {
    return '';
  }
  sendWakeNudge(): void {}
  sendApprovalChoice(): void {}
  killSession(): void {}
  attachSession(): number {
    return 0;
  }
}

describe('searchMessages', () => {
  let root: string;
  let ctx: OrknexContext;
  let agentId: string;

  const insert = (id: string, body: string, createdAt: string): void => {
    ctx.db
      .prepare(
        `INSERT INTO messages (id, from_agent_id, from_key, from_label, to_agent_id, body, idempotency_key, wake_status, created_at)
         VALUES (?, NULL, 'operator', 'operator', ?, ?, ?, 'not_attempted', ?)`,
      )
      .run(id, agentId, body, `k-${id}`, createdAt);
  };

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'orknex-search-'));
    const home = path.join(root, 'home');
    const work = path.join(root, 'work');
    fs.mkdirSync(work, { recursive: true });
    initOrknexHome(home, work);
    ctx = createContext({ home, tmux: new NoTmux(), notifier: noop });
    agentId = startAgent(ctx, OPERATOR, { cwd: work, name: 'w1' }, generateRequestId()).agentId;
  });

  afterEach(() => {
    ctx.close();
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('matches case-insensitively, newest first, and honours the limit', () => {
    insert('m1', 'Deploy the API', '2026-12-10T10:00:00.000Z');
    insert('m2', 'deploy docs', '2026-12-10T11:00:00.000Z');
    insert('m3', 'unrelated', '2026-12-10T12:00:00.000Z');
    expect(searchMessages(ctx.db, 'DEPLOY').map((h) => h.id)).toEqual(['m2', 'm1']);
    expect(searchMessages(ctx.db, 'deploy', 1).map((h) => h.id)).toEqual(['m2']);
    expect(searchMessages(ctx.db, 'deploy')[0]?.to).toBe('w1');
  });

  it('treats % and _ literally', () => {
    insert('m1', '100% done', '2026-12-10T10:00:00.000Z');
    insert('m2', 'plain text', '2026-12-10T11:00:00.000Z');
    expect(searchMessages(ctx.db, '%').map((h) => h.id)).toEqual(['m1']);
    expect(searchMessages(ctx.db, '_lain')).toEqual([]);
  });

  it('redacts secrets in the snippet and rejects an empty term', () => {
    insert('m1', 'use key sk-ant-secretvalue1234567890abcdef now', '2026-12-10T10:00:00.000Z');
    expect(searchMessages(ctx.db, 'use key')[0]?.snippet).not.toContain('secretvalue1234567890abcdef');
    expect(() => searchMessages(ctx.db, '   ')).toThrowError(/search term/);
  });
});
