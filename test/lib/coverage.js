// What the determinism runs meet: every event the sim pushes in sim.events (read after each step, the sim
// untouched), keyed by kind and, for some, what it was (rollSmash:house, pick:gold, die:car, buy:seau…).
// The 20 runs of the determinism test meet the common ones; COVERAGE_RUNS (a shopper bot, other villages)
// were searched for the rare ones (node test/coverage-search.js). test/coverage.test.js fails if an event of
// EXPECTED is met by none of them; the e2e determinism test plays COVERAGE_RUNS in every engine too.
import { botRun, SEEDS } from './determinism.js';

/** One key per event: its kind, plus what / which for the kinds that have several. */
export function eventKey(e) {
  switch (e.k) {
    case 'rollSmash':
    case 'collapse':
      return `${e.k}:${e.what}`;
    case 'pick':
    case 'zone':
      return `${e.k}:${e.kind}`;
    case 'die':
      return `die:${e.cause}`;
    case 'buy':
    case 'use':
      return `${e.k}:${e.id}`;
    case 'buyNo':
      return `buyNo:${e.why}`;
    case 'jump':
      return e.spring ? 'jump:spring' : 'jump';
    default:
      return e.k;
  }
}

/** The runs of the determinism test (allRuns), as specs. */
export const DETERMINISM_RUNS = SEEDS.map((seed, i) => ({ seed, botSeed: i + 1, startTick: 4_752_000 + i * 12_345 }));

/** Runs that meet the rare events (node test/coverage-search.js 2500, rules 52), played by the shopper bot. */
export const COVERAGE_RUNS = [
  { seed: 'jour:2026121215', botSeed: 280, startTick: 8196255, ticks: 7200, shop: true }, // 5738 ticks
  { seed: 'jour:2027020106', botSeed: 1495, startTick: 23195430, ticks: 7200, shop: true }, // 4641 ticks
  { seed: 'jour:2027011517', botSeed: 1098, startTick: 18294465, ticks: 7200, shop: true }, // 5610 ticks
  { seed: 'jour:2027030420', botSeed: 2253, startTick: 32552940, ticks: 7200, shop: true }, // 3174 ticks
  { seed: 'jour:2027010110', botSeed: 755, startTick: 14060130, ticks: 7200, shop: true }, // 3183 ticks
  { seed: 'jour:2027012711', botSeed: 1380, startTick: 21775755, ticks: 7200, shop: true }, // 3489 ticks
  { seed: 'jour:2027031305', botSeed: 2454, startTick: 35034285, ticks: 7200, shop: true }, // 1003 ticks
  { seed: 'jour:2027011219', botSeed: 1028, startTick: 17430315, ticks: 7200, shop: true }, // 5219 ticks
  { seed: 'jour:2026122014', botSeed: 471, startTick: 10554150, ticks: 7200, shop: true }, // 6823 ticks
  { seed: 'jour:2027010517', botSeed: 858, startTick: 15331665, ticks: 7200, shop: true }, // 1212 ticks
  { seed: 'jour:2026120905', botSeed: 198, startTick: 7183965, ticks: 7200, shop: true }, // 2041 ticks
  { seed: 'jour:2027011014', botSeed: 975, startTick: 16776030, ticks: 7200, shop: true }, // 2187 ticks
  { seed: 'jour:2027012100', botSeed: 1225, startTick: 19862280, ticks: 7200, shop: true }, // 3455 ticks
  { seed: 'jour:2027020909', botSeed: 1690, startTick: 25602705, ticks: 7200, shop: true }, // 3729 ticks
  { seed: 'jour:2027031203', botSeed: 2428, startTick: 34713315, ticks: 7200, shop: true }, // 3906 ticks
];

/** Events some run must meet (current rules). */
export const EXPECTED = [
  'bale',
  'baleFlat',
  'baleHit',
  'belt',
  'break',
  'bump',
  'buy:aimant',
  'buy:ressort',
  'buy:roulade',
  'buy:seau',
  'buyNo:far',
  'buyNo:purse',
  'car',
  'collapse:chalet',
  'collapse:house',
  'collapse:statue',
  'dash',
  'deflect',
  'derail',
  'die:car',
  'die:fire',
  'die:melt',
  'die:plow',
  'die:train',
  'dog',
  'fire',
  'gate',
  'itemEnd',
  'jump',
  'jump:spring',
  'land',
  'lava',
  'maul',
  'pick:cocoa',
  'pick:flake',
  'pick:gold',
  'pick:magnet',
  'pick:mound',
  'pick:scarf',
  'pile',
  'plow',
  'pop',
  'road',
  'roar',
  'rollSmash:arm',
  'rollSmash:board',
  'rollSmash:chalet',
  'rollSmash:column',
  'rollSmash:dog',
  'rollSmash:elf',
  'rollSmash:fire',
  'rollSmash:house',
  'rollSmash:plow',
  'rollSmash:post',
  'rollSmash:rock',
  'rollSmash:salt',
  'rollSmash:statue',
  'rollSmash:tree',
  'salt',
  'sledOff',
  'sledOn',
  'snow',
  'splash',
  'summit',
  'tiny',
  'train',
  'treeSnow',
  'truck',
  'ufoFire',
  'ufoGround',
  'use:aimant',
  'use:ressort',
  'use:roulade',
  'use:seau',
  'wave',
  'woof',
  'wreck',
  'zone:carrefour',
  'zone:forest',
  'zone:lake',
  'zone:lava',
  'zone:river',
  'zone:sled',
  'zone:train',
  'zone:village',
  'zone:workshop',
];

/** Events the sim can push that no run is asked to meet, and why. */
export const LEFT_OUT = {
  sun: 'no sun patches since rules 20',
  'buy:fusee': 'no rocket in the shops since rules 41',
  'use:fusee': 'no rocket in the shops since rules 41',
  'rollSmash:car': 'rules ≥ 33: a roll wrecks the car instead (wreck)',
  'rollSmash:train': 'rules ≥ 33: a roll derails the train instead (derail)',
  'buy:pierre': 'the stone (28 flakes, not at the first merchant): never afforded in 2500 runs of the shopper',
  'use:pierre': 'the stone: never bought',
  'rollSmash:grizzly': 'a roll into a charging grizzly: never in 2500 runs',
  'buyNo:stock': 'the shopper only buys what is in stock: never in 2500 runs',
  'buyNo:full': 'the shopper only buys with a free pocket: never in 2500 runs',
};

/**
 * Plays the runs (a spec: { seed, botSeed, startTick, ticks?, shop? }), counting the events:
 * { counts: Map(key → n), runs: Map(key → runs that met it), first: Map(key → 'seed@tick') }.
 */
export function cover(specs) {
  const counts = new Map();
  const runs = new Map();
  const first = new Map();
  for (const s of specs) {
    const met = new Set();
    botRun(s.seed, {
      ...s,
      observe: (sim) => {
        for (const e of sim.events) {
          const k = eventKey(e);
          counts.set(k, (counts.get(k) || 0) + 1);
          if (!first.has(k)) first.set(k, `${s.seed}@${sim.tick}`);
          met.add(k);
        }
      },
    });
    for (const k of met) runs.set(k, (runs.get(k) || 0) + 1);
  }
  return { counts, runs, first };
}
