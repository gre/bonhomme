// Finds runs for COVERAGE_RUNS (test/lib/coverage.js): plays N villages of the hour with the shopper bot,
// then picks, greedily, a few runs that together meet every event met. To run again when the rules change
// and test/coverage.test.js no longer finds an event:
//   node test/coverage-search.js [N = 1500] [ticks = 7200]   (about 70 ms a run)
import { botRun } from './lib/determinism.js';
import { eventKey } from './lib/coverage.js';

const n = +process.argv[2] || 1500;
const ticks = +process.argv[3] || 7200;
const hourKey = (h) => new Date(Date.UTC(2026, 11, 1) + h * 3600e3).toISOString().slice(0, 13).replace(/[-T]/g, '');

const cands = [];
const runs = new Map();
for (let i = 0; i < n; i++) {
  const spec = { seed: `jour:${hourKey(i)}`, botSeed: i + 1, startTick: 4_752_000 + i * 12_345, ticks, shop: true };
  const met = new Set();
  const r = botRun(spec.seed, { ...spec, observe: (sim) => sim.events.forEach((e) => met.add(eventKey(e))) });
  for (const k of met) runs.set(k, (runs.get(k) || 0) + 1);
  cands.push({ spec, met, ticks: r.ticks });
}
console.log(`runs (of ${n}) that met each event:`);
for (const [k, v] of [...runs].sort((a, b) => a[1] - b[1] || (a[0] < b[0] ? -1 : 1))) console.log(`  ${k.padEnd(22)} ${v}`);

const left = new Set(runs.keys());
console.log('\nCOVERAGE_RUNS:');
while (left.size) {
  let best = null;
  let gain = 0;
  for (const c of cands) {
    let g = 0;
    for (const k of c.met) if (left.has(k)) g++;
    if (g > gain || (g && g === gain && c.ticks < best.ticks)) ((best = c), (gain = g));
  }
  for (const k of best.met) left.delete(k);
  console.log(`  ${JSON.stringify(best.spec)}, // ${best.ticks} ticks`);
}
console.log(`\nEXPECTED: ${JSON.stringify([...runs.keys()].sort())}`);
