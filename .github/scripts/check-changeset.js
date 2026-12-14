// A PR's changeset (docs/RELEASING.md): a PR that changes the game or the server says what kind of release it
// is (`pnpm changeset`), and a new RULES number (or new recorded rules) is a major one.
//   node .github/scripts/check-changeset.js [<from> <to>]
// CI: HEAD^1 HEAD (the PR merged into its base). Locally, without arguments: this branch since it left
// origin/master, uncommitted files included (a changeset just added).
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const range = process.argv.slice(2);
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' });
const lines = (s) => s.split('\n').filter(Boolean);
const diffArgs = range.length ? range : [git('merge-base', 'origin/master', 'HEAD').trim()];
const untracked = range.length ? [] : lines(git('ls-files', '--others', '--exclude-standard'));

const files = [...lines(git('diff', '--name-only', ...diffArgs)), ...untracked];
// the PR's own changesets: added by it (editing another PR's pending changeset does not count)
const isChangeset = (f) => /^\.changeset\/[^/]+\.md$/.test(f) && f !== '.changeset/README.md';
const changesets = [...lines(git('diff', '--name-only', '--diff-filter=A', ...diffArgs)), ...untracked].filter(isChangeset);

/** The bump each changeset asks for the game (« bonhomme »), from its front matter; null: an empty changeset. */
const bumps = changesets.map((f) => {
  const front = readFileSync(f, 'utf8')
    .replace(/\r\n/g, '\n')
    .match(/^---\n([\s\S]*?)\n?---/);
  if (!front) throw new Error(`${f}: no front matter`);
  const body = front[1].trim();
  const m = body.match(/^["']?bonhomme["']?\s*:\s*(major|minor|patch)$/);
  if (!m && body !== '' && body !== '{}') throw new Error(`${f}: only « bonhomme: major|minor|patch » (or nothing, --empty) is released, not:\n${body}`);
  return m ? m[1] : null;
});

// what ships: the game (but its version and changelog, written by the release) and the Worker (its code, config
// and dependencies)
const ships = files.filter(
  (f) =>
    (f.startsWith('game/') && f !== 'game/package.json' && f !== 'game/CHANGELOG.md') ||
    f.startsWith('server/src/') ||
    f === 'server/wrangler.jsonc' ||
    f === 'server/package.json',
);
const rulesLine = /^[-+]export const RULES = /m;
const newRules = rulesLine.test(git('diff', ...diffArgs, '--', 'game/src/sim/sim.js')) || files.includes('test/fixtures/old-rules.json');

const errors = [];
if (ships.length && !changesets.length)
  errors.push(
    `This PR changes what ships (${ships.slice(0, 3).join(', ')}${ships.length > 3 ? '…' : ''}) and has no changeset.\n` +
      `  Add one: pnpm changeset --patch bonhomme -m "…" (or --minor, --major; --empty if it changes nothing for players).`,
  );
if (newRules && !bumps.includes('major'))
  errors.push('This PR changes the rules (RULES in game/src/sim/sim.js, or test/fixtures/old-rules.json): its changeset must be major.');

console.log(`changesets: ${changesets.length ? changesets.map((f, i) => `${f} (${bumps[i] || 'empty'})`).join(', ') : 'none'}`);
console.log(`ships: ${ships.length} file(s); new rules: ${newRules ? 'yes' : 'no'}`);
if (errors.length) {
  for (const e of errors) console.error(`\n${e}`);
  process.exit(1);
}
