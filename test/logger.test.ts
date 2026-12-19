import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createLogger, setStderrLogging } from '../src/core/logger.js';

describe('createLogger write path', () => {
  let dir: string;
  let stderrSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orknex-logger-test-'));
    stderrSpy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    setStderrLogging(true);
  });

  afterEach(() => {
    stderrSpy.mockRestore();
    setStderrLogging(true);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('strips C1 controls and format characters before redaction for stderr and the log file', () => {
    const logFile = path.join(dir, 'orknex.jsonl');
    const logger = createLogger('test', logFile);
    logger.info('event\u009b31mred​', { detail: 'a\u0085b‮c password=hunter22' });

    const stderrOut = stderrSpy.mock.calls.map((call) => String(call[0])).join('');
    const fileOut = fs.readFileSync(logFile, 'utf8');
    for (const out of [stderrOut, fileOut]) {
      expect(out).not.toMatch(/[\u0080-\u009f​‮]/u);
      expect(out).toContain('event31mred');
      expect(out).not.toContain('hunter22');
      expect(out).toContain('[REDACTED:secret_assignment]');
    }
  });

  it('still writes JSON lines that parse after stripping', () => {
    const logFile = path.join(dir, 'orknex.jsonl');
    createLogger('test', logFile).warn('ok', { note: 'plain text' });
    const parsed = JSON.parse(fs.readFileSync(logFile, 'utf8').trim()) as Record<string, unknown>;
    expect(parsed.event).toBe('ok');
    expect(parsed.note).toBe('plain text');
  });
});
