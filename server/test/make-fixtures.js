// Recorded runs for the replay tests and the replay benchmark (server/test/fixtures/*.json):
//   node server/test/make-fixtures.js
// The attract bot (sim/attract.js) plays; for the 20 minute run it never lives that long, so this script
// backtracks: when he melts, his inputs are cut a few seconds earlier and another bot (another seed) takes
// over from there. The sim being deterministic, the inputs kept always replay to the same run.
// Each fixture: { name, seed, startTick, rules, ticks, score, dead, rle }.
import { writeFileSync, mkdirSync } from 'node:fs';
import { Sim, MAX_TICKS, RULES, DASH, JUMP, encodeRle } from '../../game/src/sim/sim.js';
import { newBot, botInput } from '../../game/src/sim/attract.js';

const DIR = new URL('./fixtures/', import.meta.url);
mkdirSync(DIR, { recursive: true });
/** The world tick of 05:00 UTC, Dec 13 2026, 4 min in (the village of the spec's measure: epoch = hour − 22 h). */
const START = 22 * 216_000 + 4 * 3600;

/** Ticks without a new best distance that count as stuck (the long run must keep going up). */
const STALL = 1200;

/** Its own random stream (the test bot's choices). */
const lcg = (x) => () => (x = (Math.imul(x, 1664525) + 1013904223) >>> 0) / 4294967296;

function play(seed, startTick, inputs, until, botSeed, stall = Infinity, explore = 0) {
  const sim = new Sim(seed, { startTick });
  let best = 0;
  let bestAt = 0;
  for (const d of inputs) {
    sim.step(d);
    if (sim.score > best) best = sim.score;
  }
  bestAt = sim.tick; // the stall is counted from where this attempt starts
  const bot = newBot(botSeed);
  const r = lcg(botSeed * 2654435761);
  const exploreUntil = sim.tick + explore;
  while (sim.tick < until && !sim.p.dead) {
    // the test bot, after a failure: the attract bot's way, with a jump or a roll now and then (most deaths
    // are fireballs and cars, which a jump or a roll at the right time avoids)
    let d = botInput(sim, bot);
    if (sim.tick < exploreUntil) d |= (r() < 0.04 ? JUMP : 0) | (r() < 0.012 ? DASH : 0);
    inputs.push(d);
    sim.step(d);
    if (sim.score > best) ((best = sim.score), (bestAt = sim.tick));
    if (sim.tick - bestAt > stall) return Object.assign(sim, { stuck: true });
  }
  return sim;
}

/** The inputs of a run alive at `ticks`, the bot rewound at each death. */
function survive(seed, startTick, ticks, budget = 1500) {
  const inputs = [];
  let botSeed = 1;
  let back = 120;
  let wall = 0;
  let tries = 0;
  for (;;) {
    // after a failure, a stretch of random exploration first (longer as the failures pile up at one place)
    const explore = tries ? 300 + ((botSeed * 97) % 600) : 0;
    const sim = play(seed, startTick, inputs, ticks, botSeed++, STALL, explore);
    if (!sim.p.dead && !sim.stuck) return inputs;
    if (sim.tick > (survive.best?.length || 0)) survive.best = inputs.slice(0, sim.tick); // the furthest one
    // stuck at the same place: rewind further
    const same = sim.tick < wall + 600;
    tries = same ? tries + 1 : 1;
    back = same ? Math.min(back * 2, 1800) : 120;
    wall = Math.max(wall, sim.tick);
    // not far behind the furthest point reached, further as the failures pile up there
    inputs.length = Math.max(0, wall - 2400 * (1 + Math.floor(tries / 12)), sim.tick - back);
    if (botSeed > budget) return null;
    if (botSeed % 50 === 0)
      process.stdout.write(
        `  ${seed} #${botSeed}: ${sim.stuck ? 'stuck' : 'melted'} at ${sim.tick} (${sim.score} m), back to ${inputs.length}, furthest ${wall}\n`,
      );
  }
}

function save(name, seed, startTick, inputs) {
  const sim = new Sim(seed, { startTick });
  for (const d of inputs) sim.step(d);
  const f = { name, seed, startTick, rules: RULES, ticks: sim.tick, score: sim.score, dead: !!sim.p.dead, rle: encodeRle(inputs) };
  writeFileSync(new URL(`${name}.json`, DIR), JSON.stringify(f) + '\n');
  console.log(`${name}: ${f.ticks} ticks, ${f.score} m, ${f.dead ? 'melted' : 'alive'}, rle ${JSON.stringify(f.rle).length} B`);
}

const [mode, hourArg, budgetArg] = process.argv.slice(2);
if (mode === 'long') {
  // one village, a big budget (several in parallel: one process each)
  const seed = `jour:20261213${hourArg}`;
  const inputs = survive(seed, START, MAX_TICKS, +budgetArg || 1500);
  if (inputs) save('long', seed, START, inputs);
  else if (survive.best) save(`long-partial-${hourArg}`, seed, START, survive.best);
  process.exit(0);
}

// short runs, melted: the bot as it plays
for (const [k, b] of [
  ['00', 1],
  ['10', 2],
  ['15', 3],
]) {
  const seed = `jour:20261213${k}`;
  const inputs = [];
  play(seed, START, inputs, MAX_TICKS, b);
  save(`melt-${k}`, seed, START, inputs);
}
// a run left halfway (back to the menu): alive, neither melted nor at 20 minutes
{
  const seed = 'jour:2026121320';
  // the first bot still alive after 15 s
  for (let b = 1; ; b++) {
    const inputs = [];
    if (play(seed, START, inputs, 900, b).p.dead) continue;
    save('quit-20', seed, START, inputs);
    break;
  }
}
// 20 minutes, alive and moving all along: the replay benchmark
{
  for (const k of ['05', '06', '07', '08', '09', '11', '12']) {
    const seed = `jour:20261213${k}`;
    const inputs = survive(seed, START, MAX_TICKS);
    if (inputs) {
      save('long', seed, START, inputs);
      break;
    }
  }
}
