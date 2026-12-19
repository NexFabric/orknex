import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { redactObject, redactSecrets } from './redact.js';
import { stripTerminalControls } from './terminal-text.js';

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export type LogMeta = Record<string, unknown> & {
  requestId?: string | null;
};

export interface Logger {
  debug(event: string, meta?: LogMeta): void;
  info(event: string, meta?: LogMeta): void;
  warn(event: string, meta?: LogMeta): void;
  error(event: string, meta?: LogMeta): void;
  log(level: LogLevel, event: string, meta?: LogMeta): void;
}

function resolveLogFilePath(explicitPath?: string): string | null {
  if (explicitPath && explicitPath.trim().length > 0) {
    return path.resolve(explicitPath);
  }

  const envHome = process.env.ORKNEX_HOME?.trim();
  if (envHome && envHome.length > 0) {
    return path.join(path.resolve(envHome), 'logs', 'orknex.jsonl');
  }

  const defaultHome = path.join(os.homedir(), '.orknex');
  if (fs.existsSync(defaultHome)) {
    return path.join(defaultHome, 'logs', 'orknex.jsonl');
  }

  return null;
}

function appendLogLine(filePath: string, line: string): void {
  try {
    const dir = path.dirname(filePath);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    fs.chmodSync(dir, 0o700);
    fs.appendFileSync(filePath, `${line}\n`, { encoding: 'utf8', mode: 0o600 });
  } catch {
    // Logging must never crash CLI or MCP server operations.
  }
}

let stderrEnabled = true;

/** The interactive menu turns the stderr copy off for the person at the screen; the log file keeps every line. */
export function setStderrLogging(enabled: boolean): void {
  stderrEnabled = enabled;
}

export function createLogger(tag: string, logFilePath?: string): Logger {
  const write = (level: LogLevel, event: string, meta?: LogMeta): void => {
    const { requestId, ...restMeta } = meta ?? {};
    const sanitizedMeta = redactObject(restMeta) as Record<string, unknown>;
    const sanitizedRequestId =
      typeof requestId === 'string' ? redactSecrets(requestId).text : requestId ?? null;

    const record: Record<string, unknown> = {
      ...sanitizedMeta,
      ts: new Date().toISOString(),
      level,
      tag: redactSecrets(tag).text,
      event: redactSecrets(event).text,
      requestId: sanitizedRequestId,
    };

    // Strip terminal controls first, then redact (same order as audit.ts), for both stderr and the JSONL file.
    const { text: safeLine } = redactSecrets(stripTerminalControls(JSON.stringify(record)));
    if (stderrEnabled) {
      process.stderr.write(`${safeLine}\n`);
    }

    const targetPath = resolveLogFilePath(logFilePath);
    if (targetPath !== null) {
      appendLogLine(targetPath, safeLine);
    }
  };

  return {
    debug: (event, meta) => write('debug', event, meta),
    info: (event, meta) => write('info', event, meta),
    warn: (event, meta) => write('warn', event, meta),
    error: (event, meta) => write('error', event, meta),
    log: write,
  };
}
