// Determinism harness, the same module in Node and in the browsers (Playwright): a bot plays a seed, and the
// state of the run (x, y, life, score, as float64 bits) is hashed every `every` ticks. The map is hashed too
// (every chunk the run met, as JSON). Two engines that agree on every hash ran the same simulation.
import { Sim, generateChunk, DASH, JUMP, PAUSE, RULES } from '../../game/src/sim/sim.js';
import { newBot, botInput } from '../../game/src/sim/attract.js';
import { POCKETS, actBuy, actUse, itemByCode, itemPrice, purseOf, stockLeft } from '../../game/src/sim/items.js';

const buf = new DataView(new ArrayBuffer(8));

/** FNV-1a (32 bits) over the bytes of float64 values and strings. */
export class Hasher {
  h = 0x811c9dc5;
  byte(b) {
    this.h = Math.imul(this.h ^ b, 0x01000193);
  }
  num(x) {
    buf.setFloat64(0, x);
    for (let i = 0; i < 8; i++) this.byte(buf.getUint8(i));
  }
  str(s) {
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      this.byte(c & 255);
      this.byte(c >> 8);
    }
  }
  hex() {
    return (this.h >>> 0).toString(16).padStart(8, '0');
  }
}

/** JSON of a chunk without its functions and cycles (what the rules generated). */
function chunkJSON(c) {
  const seen = new WeakSet();
  return JSON.stringify(c, (k, v) => {
    if (typeof v === 'function') return undefined;
    if (v && typeof v === 'object') {
      if (seen.has(v)) return '[cycle]';
      seen.add(v);
    }
    return v;
  });
}

/** Chunks of the map hashed for each seed: 4 km (a chunk is 50 m), rocks from chunk 6. */
const MAP_CHUNKS = 80;

function stateHash(sim) {
  const h = new Hasher();
  const p = sim.p;
  (h.num(sim.tick), h.num(p.x), h.num(p.y), h.num(p.life), h.num(sim.score));
  return h.hex();
}

/** Any value: numbers, strings, booleans, arrays, Maps, Sets, plain objects (functions skipped, `depth` levels). */
function deep(h, v, depth = 6) {
  if (typeof v === 'number') return Number.isNaN(v) ? h.byte(10) : (h.byte(1), h.num(v)); // (NaN: its bits may differ)
  if (typeof v === 'string') return (h.byte(2), h.str(v), h.byte(0));
  if (typeof v === 'boolean') return h.byte(v ? 3 : 4);
  if (v == null || typeof v !== 'object') return h.byte(5);
  if (depth <= 0) return h.byte(6);
  if (v instanceof Map) {
    h.byte(7);
    h.num(v.size);
    for (const [k, e] of v) (deep(h, k, depth - 1), deep(h, e, depth - 1));
    return;
  }
  if (v instanceof Set) {
    h.byte(11);
    h.num(v.size);
    for (const e of v) deep(h, e, depth - 1);
    return;
  }
  if (Array.isArray(v) || ArrayBuffer.isView(v)) {
    h.byte(8);
    h.num(v.length);
    for (const e of v) deep(h, e, depth - 1);
    return;
  }
  h.byte(9);
  for (const k of Object.keys(v)) {
    if (typeof v[k] === 'function') continue;
    h.str(k);
    deep(h, v[k], depth - 1);
  }
}

/**
 * The rest of the world, as a separate hash (`hashes` stays what old-rules.json recorded): the snowman's
 * every field, his stats, the dogs, the bears, the bales and giant snowballs he pushed, the cars, the shots
 * of every active chunk, what he took, broke, wrecked or shook, the shops he bought from.
 */
export function worldHash(sim) {
  const h = new Hasher();
  h.num(sim.tick);
  for (const v of [
    sim.p,
    sim.stats,
    sim.lastCause,
    sim.dogs,
    sim.bears,
    sim.bales,
    sim.pushBalls,
    sim.cars,
    sim.own,
    [...sim.active.keys()],
    [...sim.active.values()].map((cw) => cw.balls),
    sim.taken,
    sim.broken,
    sim.wrecked,
    sim.shaken,
    sim.piles,
    sim.waves,
    sim.summits,
    sim.gates,
    sim.sleds,
    sim.loose,
    sim.packed.size,
    sim.snowMark,
    sim.nextId,
    sim.bought,
    sim.spent,
    sim.wrecks,
    sim.derails,
    sim.trainWrecks,
  ])
    deep(h, v);
  return h.hex();
}

/** Linear congruential stream, its own (not the sim's) for the bot's mischief. */
const lcg = (s) => () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296;

/** A shopper (rules ≥ ITEM_RULES): buys what his purse affords at a merchant, uses his pockets now and then. */
function shopAct(sim, r) {
  const p = sim.p;
  if (!sim.shops || !p.pockets) return 0;
  const shop = sim.shops.at(p.x, p.y);
  if (shop && r() < 0.1) {
    const purse = purseOf(sim);
    const ok = shop.offer.map((c, j) => j).filter((j) => stockLeft(sim, shop, j) > 0 && itemPrice(itemByCode(shop.offer[j]), sim.rules) <= purse);
    if (ok.length && p.pockets.some((c, s) => !c && !p.using[s])) return actBuy(ok[(r() * ok.length) | 0]);
  } else if (r() < 0.0005) return actBuy((r() * 3) | 0); // anywhere (at a merchant too), anything: mostly a no
  const s = (r() * POCKETS) | 0;
  if (p.pockets[s] && !p.using[s] && r() < 0.01) return actUse(s);
  return 0;
}

/**
 * The attract bot plus random rolls, jumps and detours, so that the run meets rocks, rolls and jumps.
 * - `shop`: he also buys and uses items (other inputs: not the runs old-rules.json recorded).
 * - `pause`: now and then the pause menu (PAUSE: he is frozen, the world goes on) for 1 to 20 s.
 * - `observe(sim)`: called after every step (sim.events holds what happened in it).
 * - `world`: one worldHash per hash of `hashes` (the same ticks).
 * @returns {{ seed, hashes: string[], world: string[] | null, map: string, score: number, ticks: number, dead: boolean, inputs: number[] }}
 */
export function botRun(
  seed,
  {
    ticks = 3600,
    every = 600,
    rules = RULES,
    startTick = 4_752_000,
    botSeed = 7,
    record = false,
    shop = false,
    pause = false,
    observe = null,
    world = false,
  } = {},
) {
  const sim = new Sim(seed, { startTick, rules });
  const bot = newBot(botSeed);
  const r = lcg(botSeed * 2654435761);
  const rs = shop ? lcg(botSeed * 40503 + 1) : null;
  const rp = pause ? lcg(botSeed * 69069 + 3) : null;
  let paused = 0;
  const hashes = [];
  const worlds = world ? [] : null;
  const inputs = record ? [] : null;
  let detour = 0;
  let detourDir = 0;
  while (sim.tick < ticks && !sim.p.dead) {
    let d = botInput(sim, bot);
    if (detour > 0) (detour--, (d = detourDir));
    else if (r() < 0.0015) ((detour = 20 + ((r() * 40) | 0)), (detourDir = 1 + ((r() * 32) | 0)));
    if (r() < 0.003) d |= DASH;
    if (r() < 0.005) d |= JUMP;
    if (rs) d |= shopAct(sim, rs);
    if (rp && !paused && rp() < 0.0005) paused = 60 + ((rp() * 1140) | 0);
    if (paused > 0) (paused--, (d = PAUSE));
    inputs?.push(d);
    sim.step(d);
    observe?.(sim);
    if (sim.tick % every === 0 || sim.p.dead) (hashes.push(stateHash(sim)), worlds?.push(worldHash(sim)));
  }
  const m = new Hasher();
  for (let i = 0; i <= MAP_CHUNKS; i++) m.str(chunkJSON(generateChunk(seed, i, rules)));
  return { seed, hashes, world: worlds, map: m.hex(), score: sim.score, ticks: sim.tick, dead: !!sim.p.dead, inputs };
}

/** The 20 seeds of the determinism test: the villages of Dec 13 2026, 00:00 to 19:00 UTC. */
export const SEEDS = Array.from({ length: 20 }, (_, i) => `jour:20261213${String(i).padStart(2, '0')}`);

/** Every seed, as the determinism test runs them (one result per seed). */
export const allRuns = (opt = {}) => SEEDS.map((s, i) => botRun(s, { botSeed: i + 1, startTick: 4_752_000 + i * 12_345, ...opt }));
