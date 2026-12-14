// The repository stands alone: every import of the game and of the server resolves to a file of this
// repository (or to a package). A site that hosts the game brings its own code around it (README, "Hosting
// the game"): nothing here reaches out to it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SKIP = new Set(['node_modules', 'vendor', '.wrangler', 'dist']);

function* sources(dir) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (SKIP.has(e.name)) continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) yield* sources(p);
    else if (/\.m?js$/.test(e.name)) yield p;
  }
}

test('imports stay inside the repository', () => {
  const bad = [];
  let seen = 0;
  for (const dir of ['game/src', 'server/src', 'server/node'])
    for (const file of sources(join(root, dir))) {
      const text = readFileSync(file, 'utf8');
      for (const m of text.matchAll(
        /(?:^|[\s;])(?:import|export)\s[^'"`;]*?from\s*['"]([^'"]+)['"]|(?:^|[\s;])import\s*['"]([^'"]+)['"]|\bimport\(\s*['"]([^'"]+)['"]\s*\)/gm,
      )) {
        const spec = m[1] || m[2] || m[3];
        if (!/^[./]/.test(spec)) continue; // a package, node:…
        seen++;
        const target = spec.startsWith('/') ? null : resolve(dirname(file), spec);
        if (!target || relative(root, target).startsWith('..') || !existsSync(target)) bad.push(`${relative(root, file)}: ${spec}`);
      }
    }
  assert.ok(seen > 100, `imports found: ${seen}`);
  assert.deepEqual(bad, []);
});
