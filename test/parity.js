// Bun and Node play the same game: the runs of the determinism test, those that meet the rare events
// (test/lib/coverage.js) and the determinism runs with older rules, hashed (the snowman, the rest of the world,
// the map) by this runtime and by the other one, and replayed by the server's verify in each. Bun is JavaScriptCore; workerd, the deployed server, is V8 as
// Node: a run played on one must replay to its score on the other. On every PR; test/fuzz.js compares random
// runs, every night.
//   bun run test:parity
import { RULES } from '../game/src/sim/sim.js';
import { DETERMINISM_RUNS, COVERAGE_RUNS } from './lib/coverage.js';
import { RUNTIME, differences, play, playIn } from './lib/play.js';

const OLD_RULES = [40, 46, 49];
const specs = [
  ...DETERMINISM_RUNS,
  ...COVERAGE_RUNS,
  ...DETERMINISM_RUNS.map((s) => ({ ...s, shop: true, pause: true })),
  ...OLD_RULES.flatMap((rules) => DETERMINISM_RUNS.map((s) => ({ ...s, rules }))),
];

const other = RUNTIME === 'bun' ? 'node' : 'bun';
const theirs = playIn(other, specs); // (side by side with ours)
const want = play(specs);
const { version, runs } = await theirs;
const bad = await differences(specs, want, runs, async (list) => (await playIn(other, list)).runs);

want.forEach((r, i) => r.verify.ok || bad.push(`run ${i} ${JSON.stringify(specs[i])}: in ${RUNTIME} the server's replay gives ${JSON.stringify(r.verify)}`));

const ticks = want.reduce((a, r) => a + r.ticks, 0);
console.log(
  `${RUNTIME} ${process.versions[RUNTIME]} and ${other} ${version}: ${specs.length} runs, ${ticks} ticks, rules ${RULES} (and ${OLD_RULES.join(', ')})`,
);
for (const b of bad) console.log(`FAIL ${other} against ${RUNTIME}, ${b}`);
if (bad.length) process.exit(1);
console.log('ok: the same runs');
