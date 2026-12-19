#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';

function parseArgs(argv) {
  let stateFile = '';
  let inputLog = '';

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--state-file' && i + 1 < argv.length) {
      stateFile = argv[i + 1] ?? '';
      i += 1;
    } else if (arg === '--input-log' && i + 1 < argv.length) {
      inputLog = argv[i + 1] ?? '';
      i += 1;
    }
  }

  return { stateFile, inputLog };
}

const { stateFile, inputLog } = parseArgs(process.argv.slice(2));

if (!stateFile || !inputLog) {
  process.stderr.write('Usage: mock-cli.mjs --state-file <path> --input-log <path>\n');
  process.exit(1);
}

fs.mkdirSync(path.dirname(inputLog), { recursive: true });
fs.appendFileSync(inputLog, '');

const SCREENS = {
  idle: [
    '──────────────────────────────────────────────────',
    '❯ Try "fix lint errors"',
    '──────────────────────────────────────────────────',
    '  ⏸ manual mode on · ? for shortcuts',
  ].join('\n'),
  busy: [
    'Working...',
    '──────────────────────────────────────────────────',
    '  esc to interrupt',
  ].join('\n'),
  waiting_approval: [
    ' Do you want to proceed?',
    ' ❯ 1. Yes',
    '   2. No',
    ' Enter to confirm · Esc to cancel',
  ].join('\n'),
  idle_with_secret_scrollback: [
    'sk-ant-secret1234567890abcdef1234567890',
    'Quick safety check: Is this a project you created or one you trust?',
    '──────────────────────────────────────────────────',
    '❯ Try "fix lint errors"',
    '──────────────────────────────────────────────────',
    '  ⏸ manual mode on · ? for shortcuts',
  ].join('\n'),
};

function readDesiredMode(fallback) {
  try {
    const raw = fs.readFileSync(stateFile, 'utf8').trim();
    if (raw.length > 0 && Object.prototype.hasOwnProperty.call(SCREENS, raw)) {
      return raw;
    }
  } catch {
    // Ignore transient read errors while state file is being updated.
  }
  return fallback;
}

let currentMode = null;

function render(mode) {
  const screen = SCREENS[mode] ?? SCREENS.idle;
  process.stdout.write(`\x1b[2J\x1b[H${screen}\n`);
  currentMode = mode;
}

process.stdout.write('\x1b[?2004h');
render(readDesiredMode('idle'));

if (process.stdin.isTTY) {
  process.stdin.setRawMode(true);
}
process.stdin.resume();
process.stdin.on('data', (chunk) => {
  fs.appendFileSync(inputLog, chunk);
});

const timer = setInterval(() => {
  const nextMode = readDesiredMode(currentMode ?? 'idle');
  if (nextMode !== currentMode) {
    render(nextMode);
  }
}, 150);

function shutdown() {
  clearInterval(timer);
  process.stdout.write('\x1b[?2004l');
  process.exit(0);
}

process.stdin.on('end', shutdown);
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
