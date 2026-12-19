import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// A suite run from inside a managed agent (grok/agy/muse panes carry these) would otherwise hand the
// agent's identity to every spawned CLI/MCP child: operator-only commands then refuse, MCP clients
// authenticate as that agent, and the logger writes into the real ~/.orknex.
for (const key of ['ORKNEX_SESSION_TOKEN', 'ORKNEX_AGENT_ID', 'ORKNEX_MCP_ENV_FILE', 'ORKNEX_HOME', 'EVREN_API_KEY']) {
  delete process.env[key];
}

// The JSONL logger resolves its file from ORKNEX_HOME. Tests pass `home` to createContext explicitly,
// so without this the logger fell back to the developer's real ~/.orknex/logs.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orknex-test-log-'));
process.env.ORKNEX_HOME = dir;
process.on('exit', () => {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {
    // best effort
  }
});

// Human text follows the locale when no language is saved. The suite asserts the Turkish texts, so it pins a
// Turkish locale for itself and every CLI it spawns (test/i18n-default.test.ts covers the locale logic).
delete process.env.LC_ALL;
delete process.env.LC_MESSAGES;
process.env.LANG = 'tr_TR.UTF-8';
