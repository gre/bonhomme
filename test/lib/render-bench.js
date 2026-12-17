// The real renderer (game/src/render3d/renderer.js) run in Node on a fake WebGL 2 context, deterministic
// (seeded Math.random, fake clocks, a scripted run), with the profiler's categories (profiler.js, as in
// ?profil=1) on every draw call. Counts only, never times: the same code gives the same numbers on any
// machine. Used by test/render-budget.test.js (docs/PERF.md « Budget »).
import { pathToFileURL } from 'node:url';
import { installFakeDom } from './fake-dom.js';
import { glStats } from './fake-webgl.js';

// ── deterministic page: fake clocks, seeded randomness (before the game's modules load) ──
installFakeDom({ width: 600, height: 900 });
let clock = 0; // performance.now(): moves on at each call (so that time budgets end), and to each frame's start
performance.now = () => (clock += 0.05);
const DATE0 = Date.UTC(2026, 11, 16, 17, 0, 0);
Date.now = () => DATE0 + Math.floor(clock);
let seed = 1;
Math.random = () => {
  // mulberry32
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
globalThis.requestIdleCallback = undefined; // the build jobs run within the frames only (jobs.js)

const { Renderer3D } = await import('../../game/src/render3d/renderer.js');
const { attachProfiler } = await import('../../game/src/render3d/profiler.js');
const { Sim, PAUSE } = await import('../../game/src/sim/sim.js');
const { botRun } = await import('./determinism.js');
// the recorded runs (village, forest, grizzly; merchant, lava): also what the page replays with ?rejoue= (perf study)
const { RUN_A, RUN_B } = await import('./bench-runs.js');

export const TIERS = ['low', 'medium', 'high'];

/** The situations, measured in this order on one renderer per tier (as a player: the menu, then runs). A
 *  run is drawn from tick `from` (the ticks before: the sim alone), `warmup` frames then `frames` measured,
 *  2 ticks a frame (30 fps, the slow devices). */
export const SITUATIONS = [
  // the menu behind the title: the camera still at the start line, the world going on (app/menu-bg.js)
  { id: 'menu', run: RUN_A, menu: true, warmup: 25, frames: 15 },
  // the start: the start line, its fence, the crowd and the board, then the first pieces of the map
  { id: 'start', run: RUN_A, from: 0, warmup: 15, frames: 60 },
  // a village, the forest and its grizzly (roar at tick 2265, maul at 2330)
  { id: 'grizzly', run: RUN_A, from: 2200, warmup: 20, frames: 70 },
  // the merchant's stall (a purchase at tick 1946), then the lava field's edge
  { id: 'merchant', run: RUN_B, from: 1800, warmup: 20, frames: 60 },
];
const FRAME_MS = 1000 / 30;
const TICKS_PER_FRAME = 2;
// RENDER_BENCH_FRAMES=1 (test/study/replay-check.mjs): each measured frame's counts kept in the result
// (drawsPerFrame, switchesPerFrame, catsPerFrame: the main pass by category)
const PER_FRAME = process.env.RENDER_BENCH_FRAMES === '1';
const START_Y = 330; // the menu camera's point (app/menu-bg.js)
const menuCam = { x: 160, y: START_Y, h: 40, maxProgress: START_Y, vx: 0, vy: 0 };
// falls of other players along the way (their fall markers, `falls`)
const FALLS = Array.from({ length: 60 }, (_, i) => ({
  x: 40 + ((i * 97) % 240),
  y: -300 - i * 70,
  skin: i % 3 ? 'classique' : 'o:roi.or.carotte.lanterne.charbon.neige',
  score: 30 + i * 7,
  u: 'u' + i,
  name: 'n' + i,
}));
const inputsOf = new Map();
/** The inputs of a run (botRun records them, as the determinism test plays it), up to the last tick drawn. */
function inputs(run) {
  if (!inputsOf.has(run)) {
    const upto = Math.max(...SITUATIONS.filter((s) => s.run === run).map((s) => (s.from || 0) + (s.warmup + s.frames) * TICKS_PER_FRAME));
    inputsOf.set(run, botRun(run.seed, { ...run, ticks: upto, record: true }).inputs);
  }
  return inputsOf.get(run);
}

const median = (a) => {
  if (!a.length) return 0;
  const s = a.slice().sort((x, y) => x - y);
  return s[s.length >> 1];
};

/** Lets the renderer's dynamic imports (the composer, its passes) land. */
async function settle(r) {
  const wants = r.q.bloom || (r.q.light && r.lightLook !== 'aucun');
  for (let i = 0; i < 2000 && wants && !r.composer; i++) await new Promise((res) => setTimeout(res, 10));
  if (wants && !r.composer) throw new Error(`render bench: the composer of ${r.quality} never loaded`);
}

/**
 * Measures one tier: a fresh renderer, every situation in turn. Per situation: `main`, `shadow` (category →
 * the most draw calls it made in one frame), `draws`, `switches` (median GL draw calls and useProgram calls
 * per frame), `reselects` and `empty` (what → count over the measured frames, and their totals), `glEmpty`
 * (GL draw calls of 0 vertices or instances). `missingQ`: quality keys read that the level being drawn does
 * not define; `presets`: every level's keys.
 */
export async function measureTier(tier) {
  seed = 0x9e3779b9 ^ TIERS.indexOf(tier);
  clock = 0;
  const canvas = document.createElement('canvas');
  canvas.width = 600;
  canvas.height = 900;
  const r = new Renderer3D(canvas, tier);
  await settle(r);

  // the profiler, for its categories (never on its own clock: no window lines, no walks between frames)
  const prof = attachProfiler(r, { cat: true, caps: false, log: () => {}, idle: () => {} });
  let walking = false;
  const retag = () => {
    walking = true;
    prof.retag();
    walking = false;
  };

  // the keys of the quality preset the renderer reads that its level does not define (checked against
  // every level's keys by the test)
  const missingQ = new Set();
  const watchQ = (preset) =>
    new Proxy(preset, {
      get(t, k) {
        if (!walking && typeof k === 'string' && !(k in t)) missingQ.add(k);
        return t[k];
      },
    });
  let q = watchQ(r.q);
  Object.defineProperty(r, 'q', { get: () => q, set: (v) => void (q = watchQ(v)), configurable: true, enumerable: true });
  const three = r.gl;
  const props = three.properties;
  const ctx = three.getContext();

  // per frame: draw calls by pass and object, empty draws, program re-selections and switches
  let frame = null; // the frame being measured, else null
  let current = null; // the draw being made: [pass, object, material]
  const hooked = new WeakSet();
  const useProgram = ctx.useProgram;
  ctx.useProgram = function (p) {
    if (frame) frame.switches++;
    return useProgram.call(this, p);
  };
  const rbd = three.renderBufferDirect;
  three.renderBufferDirect = function (camera, scene, geometry, material, object, group) {
    const pass = scene === r.scene ? 'main' : scene === null ? 'shadow' : null;
    current = [pass, object, material];
    const c0 = three.info.render.calls;
    const out = rbd.call(this, camera, scene, geometry, material, object, group);
    const n = three.info.render.calls - c0;
    current = null;
    // three's program look-up of a material (getProgram): one `programs.get` each time (renderer, setProgram)
    const mp = props.get(material);
    if (mp.programs && !hooked.has(mp.programs)) {
      hooked.add(mp.programs);
      mp.programs.get = function (k) {
        if (frame && current) frame.reselects.push(current);
        return Map.prototype.get.call(this, k);
      };
    }
    if (frame && pass) {
      frame.draws.push([pass, object, n]);
      const index = geometry.index;
      const verts = index ? index.count : geometry.attributes.position?.count;
      if ((object.isInstancedMesh && object.count === 0) || geometry.drawRange.count === 0 || group?.count === 0 || verts === 0)
        frame.empty.push([pass, object]);
    }
    return out;
  };

  const permanentOther = new WeakSet(); // drawn objects no field of the renderer holds (the start line…)
  const categorize = (list) => {
    let fresh = false;
    for (const e of list) if (prof.catOf(e[1]) === 'other' && !permanentOther.has(e[1])) fresh = true;
    if (fresh) {
      retag(); // built since the last walk: walked now, as the profiler would a few frames later
      for (const e of list) if (prof.catOf(e[1]) === 'other') permanentOther.add(e[1]);
    }
    return list.map(([pass, o, n]) => [pass, prof.catOf(o), n, o]);
  };
  const named = (x, type) => `${type}${x?.name ? ` "${x.name}"` : ''}`;
  const label = (o, m) => `${named(o, o.isInstancedMesh ? 'InstancedMesh' : o.type)} with ${named(m, m?.type || '?')}`;

  const situations = [];
  let t = 0; // the device's clock (ms)
  for (const s of SITUATIONS) {
    const ins = inputs(s.run);
    const sim = new Sim(s.run.seed, { startTick: s.run.startTick });
    let tick = 0;
    const step = () => sim.step(s.menu ? PAUSE : (ins[tick++] ?? PAUSE));
    while (tick < (s.from || 0)) step(); // the sim alone up to the first frame drawn
    r.clearFx();
    r.follow(s.menu ? menuCam : sim.p, 16, true);
    let walk = 0;
    const out = { id: s.id, frames: s.frames, main: {}, shadow: {}, drawsPerFrame: [], switchesPerFrame: [], reselects: {}, empty: {}, glEmpty: 0 };
    let reselects = 0;
    let empty = 0;
    for (let i = 0; i < s.warmup + s.frames; i++) {
      t += FRAME_MS;
      clock = Math.max(clock, t);
      const path = [];
      for (let k = 0; k < TICKS_PER_FRAME && !sim.p.dead; k++) {
        step();
        path.push(sim.p.x, sim.p.y, sim.p.w, sim.p.life);
      }
      if (sim.p.dead && !s.menu) throw new Error(`render bench: ${s.id} ends at tick ${tick} (the run died): fewer frames`);
      walk += 0.6;
      r.idle = Boolean(s.menu); // the menus give the build jobs more time (app/loop.js)
      r.update(FRAME_MS);
      r.follow(s.menu ? menuCam : sim.p, FRAME_MS);
      const measured = i >= s.warmup;
      frame = measured ? { draws: [], empty: [], reselects: [], switches: 0 } : null;
      const gl0 = glStats.draws;
      const glEmpty0 = glStats.empty;
      r.draw({
        sim,
        time: t,
        wtime: sim.t,
        serverNow: Date.now(),
        fans: null,
        me: !s.menu ? { face: -Math.PI / 2, walk, skin: 'classique', squash: 0, frozen: false, path, dashPath: [0], emote: null } : null,
        others: [],
        carrots: FALLS,
        lines: [],
        board: null,
        monthBest: 0,
        playing: !s.menu,
        village: 'Test',
        danger: 0,
        moment: s.menu && (tier === 'high' || tier === 'ultra') ? 'menu' : null, // the live painting (menu-bg.js)
        still: false,
      });
      if (!frame) continue;
      const cats = { main: new Map(), shadow: new Map() };
      for (const [pass, c, n] of categorize(frame.draws)) if (n) cats[pass].set(c, (cats[pass].get(c) || 0) + n);
      for (const pass of ['main', 'shadow']) for (const [c, n] of cats[pass]) out[pass][c] = Math.max(out[pass][c] || 0, n);
      out.drawsPerFrame.push(glStats.draws - gl0);
      if (PER_FRAME) (out.catsPerFrame ||= []).push(Object.fromEntries(cats.main));
      out.glEmpty += glStats.empty - glEmpty0;
      out.switchesPerFrame.push(frame.switches);
      for (const [pass, o, m] of frame.reselects) {
        const k = `${pass} ${prof.catOf(o)}: ${label(o, m)}`;
        out.reselects[k] = (out.reselects[k] || 0) + 1;
        reselects++;
      }
      for (const [pass, o] of frame.empty) {
        const k = `${pass} ${prof.catOf(o)}: ${label(o, o.material)}`;
        out.empty[k] = (out.empty[k] || 0) + 1;
        empty++;
      }
      frame = null;
    }
    out.draws = median(out.drawsPerFrame);
    out.drawsMax = Math.max(...out.drawsPerFrame);
    out.switches = median(out.switchesPerFrame);
    out.reselectsTotal = reselects;
    out.emptyTotal = empty;
    out.ticks = [s.from || 0, tick];
    if (!PER_FRAME) {
      delete out.drawsPerFrame;
      delete out.switchesPerFrame;
    }
    situations.push(out);
  }
  // every level's keys, for the quality keys read above
  const presets = {};
  for (const level of ['low', 'medium', 'high', 'ultra']) {
    r.setQuality(level, true);
    presets[level] = Object.keys(r.q);
  }
  return { tier, situations, missingQ: [...missingQ].sort(), presets };
}

// as a child process (the test runs the tiers side by side): node test/lib/render-bench.js <tier>
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const res = await measureTier(process.argv[2] || 'low');
  if (process.send) process.send(res);
  else process.stdout.write(JSON.stringify(res, null, 1) + '\n');
}
