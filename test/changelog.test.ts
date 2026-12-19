import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// Versioning guard: every version that package.json claims must be documented, so a release can always be
// traced back to what changed in it.
describe('CHANGELOG.md', () => {
  const changelog = fs.readFileSync(path.join(root, 'CHANGELOG.md'), 'utf8');
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')) as { version: string };

  it('keeps an Unreleased section for changes not yet released', () => {
    expect(changelog).toMatch(/^## \[Unreleased\]$/m);
  });

  it('has a dated heading for the current package.json version', () => {
    const escaped = pkg.version.replace(/[.+]/g, '\\$&');
    expect(changelog).toMatch(new RegExp(`^## \\[${escaped}\\] - \\d{4}-\\d{2}-\\d{2}$`, 'm'));
  });

  it('lists released versions newest first, each once', () => {
    const versions = [...changelog.matchAll(/^## \[(\d+)\.(\d+)\.(\d+)\]/gm)].map((m) => [
      Number(m[1]),
      Number(m[2]),
      Number(m[3]),
    ]);
    expect(versions.length).toBeGreaterThan(0);
    for (let i = 1; i < versions.length; i += 1) {
      const prev = versions[i - 1] ?? [];
      const cur = versions[i] ?? [];
      const cmp = (prev[0] ?? 0) - (cur[0] ?? 0) || (prev[1] ?? 0) - (cur[1] ?? 0) || (prev[2] ?? 0) - (cur[2] ?? 0);
      expect(cmp).toBeGreaterThan(0);
    }
  });
});
