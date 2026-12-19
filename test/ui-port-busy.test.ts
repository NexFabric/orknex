import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { initOrknexHome } from '../src/core/config.js';

const CLI_PATH = path.join(path.resolve(import.meta.dirname, '..'), 'dist', 'cli.js');

describe('ork ui when the panel port is already taken', () => {
  it('says the panel is already open, gives the address and how to close it, and keeps the key secret', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'orknex-ui-busy-'));
    const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orknex-ui-busy-work-'));
    initOrknexHome(home, workDir);
    const blocker = http.createServer((_req, res) => res.end('x'));
    await new Promise<void>((resolve) => blocker.listen(0, '127.0.0.1', resolve));
    const port = (blocker.address() as AddressInfo).port;
    try {
      const res = await new Promise<{ status: number | null; out: string }>((resolve) => {
        const r = spawnSync(process.execPath, [CLI_PATH, 'ui', '--no-open', '--port', String(port)], {
          env: { ...process.env, ORKNEX_HOME: home, LC_ALL: 'en_US.UTF-8', LANG: 'en_US.UTF-8', LC_MESSAGES: 'en_US.UTF-8' },
          encoding: 'utf8',
          timeout: 15_000,
        });
        resolve({ status: r.status, out: `${r.stdout}${r.stderr}` });
      });
      expect(res.status).toBe(1);
      expect(res.out).toContain(`http://127.0.0.1:${String(port)}`);
      expect(res.out).toContain('already open');
      expect(res.out).toContain('Ctrl+C');
      expect(res.out).not.toContain('?k=');
    } finally {
      blocker.close();
      fs.rmSync(home, { recursive: true, force: true });
      fs.rmSync(workDir, { recursive: true, force: true });
    }
  });
});
