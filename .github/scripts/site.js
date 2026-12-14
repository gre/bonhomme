// The site as deployed (docs/RELEASING.md): game/ copied into <out>/game/, with the build stamped in the page
// (sent to the server, for its logs) and, for staging, the staging Worker as the online host.
//   node .github/scripts/site.js <out> --build <id> [--host <host>]
import { cpSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';

const { positionals, values } = parseArgs({ allowPositionals: true, options: { build: { type: 'string' }, host: { type: 'string' } } });
const [out] = positionals;
if (!out || !/^[\w.+-]+$/.test(values.build || '')) throw new Error('usage: site.js <out> --build <id> [--host <host>]');

/** Replaces the one line `re` matches in `file`, or fails: the deploy never ships an unstamped page. */
function stamp(file, re, line) {
  const s = readFileSync(file, 'utf8');
  if ((s.match(new RegExp(re.source, 'gm')) || []).length !== 1) throw new Error(`${file}: expected one line matching ${re}`);
  writeFileSync(file, s.replace(new RegExp(re.source, 'm'), line));
}

rmSync(out, { recursive: true, force: true });
cpSync('game', join(out, 'game'), { recursive: true });
writeFileSync(join(out, '.nojekyll'), '');
stamp(join(out, 'game/src/backend/online.js'), /^const BUILD = '[^']*';$/, `const BUILD = '${values.build}';`);
if (values.host) {
  if (!/^[a-z0-9.-]+$/.test(values.host)) throw new Error(`bad host ${values.host}`);
  stamp(join(out, 'game/src/backend/index.js'), /^export const ONLINE_HOST = '[^']*';$/, `export const ONLINE_HOST = '${values.host}';`);
}
console.log(`${out}: build ${values.build}, online host ${values.host || '(as in the source)'}`);
