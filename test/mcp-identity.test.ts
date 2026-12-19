import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { OrknexError } from '../src/core/errors.js';
import {
  applyMcpIdentityFromArgs,
  loadMcpIdentityFile,
  resolveMcpEnvFileArg,
} from '../src/core/mcp-identity.js';

const AGENT_ID = 'ag_identitytest1';
const SESSION_TOKEN = 'ork_identitytesttoken000000';

function runFileBody(home: string, agentId = AGENT_ID): unknown {
  return {
    mcpServers: {
      orknex: {
        env: {
          ORKNEX_HOME: home,
          ORKNEX_AGENT_ID: agentId,
          ORKNEX_SESSION_TOKEN: SESSION_TOKEN,
        },
      },
    },
  };
}

function expectAuthInvalid(fn: () => unknown, messagePart: string): void {
  try {
    fn();
    expect.unreachable('expected the identity loader to refuse the file');
  } catch (err) {
    expect(err).toBeInstanceOf(OrknexError);
    const orknexErr = err as OrknexError;
    expect(orknexErr.code).toBe('AUTH_INVALID');
    expect(orknexErr.message).toContain(messagePart);
  }
}

describe('mcp identity file', () => {
  let home: string;
  let runDir: string;
  let originalHome: string | undefined;
  let originalEnvFile: string | undefined;

  beforeEach(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'orknex-mcp-identity-'));
    runDir = path.join(home, 'run');
    fs.mkdirSync(runDir, { mode: 0o700 });
    originalHome = process.env.ORKNEX_HOME;
    originalEnvFile = process.env.ORKNEX_MCP_ENV_FILE;
    process.env.ORKNEX_HOME = home;
    delete process.env.ORKNEX_MCP_ENV_FILE;
  });

  afterEach(() => {
    if (originalHome === undefined) {
      delete process.env.ORKNEX_HOME;
    } else {
      process.env.ORKNEX_HOME = originalHome;
    }
    if (originalEnvFile === undefined) {
      delete process.env.ORKNEX_MCP_ENV_FILE;
    } else {
      process.env.ORKNEX_MCP_ENV_FILE = originalEnvFile;
    }
    fs.rmSync(home, { recursive: true, force: true });
  });

  function writeRunFile(fileName = `${AGENT_ID}.mcp.json`): string {
    const file = path.join(runDir, fileName);
    fs.writeFileSync(file, JSON.stringify(runFileBody(home)), { mode: 0o600 });
    fs.chmodSync(file, 0o600);
    return file;
  }

  it('loads a valid 0600 run file from the run directory', () => {
    const file = writeRunFile();
    const identity = loadMcpIdentityFile(file);
    expect(identity.agentId).toBe(AGENT_ID);
    expect(identity.sessionToken).toBe(SESSION_TOKEN);
    expect(identity.home).toBe(home);
  });

  it('refuses a run file that is readable by group or others', () => {
    const file = writeRunFile();
    fs.chmodSync(file, 0o640);
    expectAuthInvalid(() => loadMcpIdentityFile(file), 'group or others');
    fs.chmodSync(file, 0o604);
    expectAuthInvalid(() => loadMcpIdentityFile(file), 'group or others');
  });

  it('refuses a run file outside the run directory', () => {
    const outside = path.join(home, `${AGENT_ID}.mcp.json`);
    fs.writeFileSync(outside, JSON.stringify(runFileBody(home)), { mode: 0o600 });
    fs.chmodSync(outside, 0o600);
    expectAuthInvalid(() => loadMcpIdentityFile(outside), 'run directory');
  });

  it('refuses a missing run file', () => {
    expectAuthInvalid(
      () => loadMcpIdentityFile(path.join(runDir, 'ag_missingfile1.mcp.json')),
      'not readable',
    );
  });

  it('prefers --identity-file over ORKNEX_MCP_ENV_FILE', () => {
    const env = { ORKNEX_MCP_ENV_FILE: '/from/env/ag_aaaa.mcp.json' } as NodeJS.ProcessEnv;
    expect(resolveMcpEnvFileArg(['--identity-file', '/from/flag/x'], env)).toBe('/from/flag/x');
    expect(resolveMcpEnvFileArg(['--identity-file=/from/equals/x'], env)).toBe('/from/equals/x');
    expect(resolveMcpEnvFileArg([], env)).toBe('/from/env/ag_aaaa.mcp.json');
    expect(resolveMcpEnvFileArg([], {} as NodeJS.ProcessEnv)).toBeUndefined();
    expectAuthInvalid(() => resolveMcpEnvFileArg(['--identity-file'], {} as NodeJS.ProcessEnv), 'requires a path');
  });

  it('applies the identity-file identity to env and returns false without a request', () => {
    const file = writeRunFile();
    const env = { ORKNEX_MCP_ENV_FILE: file } as NodeJS.ProcessEnv;
    expect(applyMcpIdentityFromArgs([], env)).toBe(true);
    expect(env.ORKNEX_HOME).toBe(home);
    expect(env.ORKNEX_AGENT_ID).toBe(AGENT_ID);
    expect(env.ORKNEX_SESSION_TOKEN).toBe(SESSION_TOKEN);

    const untouched = {} as NodeJS.ProcessEnv;
    expect(applyMcpIdentityFromArgs([], untouched)).toBe(false);
    expect(untouched.ORKNEX_AGENT_ID).toBeUndefined();
  });
});
