// Determinism harness, the same module in Node and in the browsers (Playwright): a bot plays a seed, and the
// state of the run (x, y, life, score, as float64 bits) is hashed every `every` ticks. The map is hashed too
// (every chunk the run met, as JSON). Two engines that agree on every hash ran the same simulation.
import { Sim, generateChunk, DASH, JUMP, RULES } from '../../game/src/sim/sim.js';
import { newBot, botInput } from '../../game/src/sim/attract.js';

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

/** Linear congruential stream, its own (not the sim's) for the bot's mischief. */
const lcg = (s) => () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296;

/**
 * The attract bot plus random rolls, jumps and detours, so that the run meets rocks, rolls and jumps.
 * @returns {{ seed, hashes: string[], map: string, score: number, ticks: number, dead: boolean, inputs: number[] }}
 */
export function botRun(seed, { ticks = 3600, every = 600, rules = RULES, startTick = 4_752_000, botSeed = 7, record = false } = {}) {
  const sim = new Sim(seed, { startTick, rules });
  const bot = newBot(botSeed);
  const r = lcg(botSeed * 2654435761);
  const hashes = [];
  const inputs = record ? [] : null;
  let detour = 0;
  let detourDir = 0;
  while (sim.tick < ticks && !sim.p.dead) {
    let d = botInput(sim, bot);
    if (detour > 0) (detour--, (d = detourDir));
    else if (r() < 0.0015) ((detour = 20 + ((r() * 40) | 0)), (detourDir = 1 + ((r() * 32) | 0)));
    if (r() < 0.003) d |= DASH;
    if (r() < 0.005) d |= JUMP;
    inputs?.push(d);
    sim.step(d);
    if (sim.tick % every === 0 || sim.p.dead) hashes.push(stateHash(sim));
  }
  const m = new Hasher();
  for (let i = 0; i <= MAP_CHUNKS; i++) m.str(chunkJSON(generateChunk(seed, i, rules)));
  return { seed, hashes, map: m.hex(), score: sim.score, ticks: sim.tick, dead: !!sim.p.dead, inputs };
}

/** The 20 seeds of the determinism test: the villages of Dec 13 2026, 00:00 to 19:00 UTC. */
export const SEEDS = Array.from({ length: 20 }, (_, i) => `jour:20261213${String(i).padStart(2, '0')}`);

/** Every seed, as the determinism test runs them (one result per seed). */
export const allRuns = (opt = {}) => SEEDS.map((s, i) => botRun(s, { botSeed: i + 1, startTick: 4_752_000 + i * 12_345, ...opt }));
