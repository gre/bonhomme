// Checks the replay and the run-side study tools (docs/PERF.md « Study branch only ») in Node: the real app
// (game/src/app/main.js: the menu, the frame loop, the run, the HUD) on a fake page (fake-page.js) and the fake
// WebGL 2 of test/lib, with the page's address simulated and the frames driven through requestAnimationFrame
// on fake clocks, 2 sim ticks a frame as the render bench. No browser, counts only.
//   node test/study/replay-check.mjs              every case, one process at a time
//   node test/study/replay-check.mjs fige hitch   only the cases whose name contains one of these
//   node test/study/replay-check.mjs --list
//   child: node test/study/replay-check.mjs --child '<json>'
import { fork } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

const SELF = fileURLToPath(import.meta.url);
const FRAME_MS = 1000 / 30; // the page's clock per frame: 2 sim ticks a frame, a profiler window is 75 frames

// ───────────────────────────── child: one page ─────────────────────────────
async function child(opt) {
  const { installFakePage } = await import('./fake-page.js');
  const { glStats } = await import('../lib/fake-webgl.js');
  const page = installFakePage({ width: 600, height: 900, search: opt.search });
  let clock = 0;
  performance.now = () => (clock += 0.05);
  // the wall clock moves between frames only, on the frames' grid plus 2 µs a frame (a frame is then always
  // just past a tick of the world clock, never just before it): backend.worldTick gives 2 ticks to each frame,
  // and a replayed run draws the ticks the bench draws (a real page's Date.now() is in whole ms: 1 to 3 ticks
  // a frame at 30 fps)
  const DATE0 = Date.UTC(2026, 11, 16, 17, 0, 0);
  let wall = 0;
  Date.now = () => DATE0 + wall;
  let seed = 0x9e3779b9;
  Math.random = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  // idle callbacks: kept, and run between frames only when the case asks (opt.idle)
  const idles = [];
  let idleAsked = 0;
  globalThis.requestIdleCallback = opt.idle ? (f) => (idleAsked++, idles.push(f)) : undefined;
  let pending = null;
  globalThis.requestAnimationFrame = (cb) => void (pending = cb);
  const fetches = [];
  globalThis.fetch = (u) => (fetches.push(String(u)), Promise.reject(new Error('no network')));
  const lines = [];
  const warns = [];
  let frameNo = -1;
  const log = console.log;
  console.log = (...a) => (typeof a[0] === 'string' && a[0].startsWith('[perf') ? lines.push([frameNo, a[0]]) : log(...a));
  console.warn = (...a) => void warns.push(a.map(String).join(' ').slice(0, 300));
  console.error = (...a) =>
    void warns.push(
      'ERROR ' +
        a
          .map((x) => x?.stack || String(x))
          .join(' ')
          .slice(0, 600),
    );

  await import('../../game/src/app/main.js');
  const { app, ctx } = await import('../../game/src/app/state.js');
  const { SH } = await import('../../game/src/app/study-hooks.js');
  const { STUDY } = await import('../../game/src/render3d/study.js');
  const { getToggle } = await import('../../game/src/render3d/study-ab.js');
  const r = ctx.renderer;
  // the dynamic imports of the page: the composer, the profiler, the study toggles
  for (let i = 0; i < 3000; i++) {
    if ((!STUDY.profil || r.prof) && (!STUDY.qx || (getToggle('hide') && getToggle('hitch')))) break;
    await new Promise((res) => setTimeout(res, 5));
  }
  await new Promise((res) => setTimeout(res, 50));
  const loaded = { profiler: Boolean(r.prof), tools: Boolean(getToggle('hide')), run: Boolean(getToggle('hitch')), replay: Boolean(SH.replay) };
  const hooksOff =
    SH.frame === null &&
    SH.frameEnd === null &&
    SH.replay === null &&
    SH.pre === null &&
    SH.noHud === 0 &&
    SH.note === null &&
    SH.cap === null &&
    SH.lean === null;
  // what the HUD shows (domLean): distance, size, rank, the touch buttons' classes
  const el = (id) => page.byId.get(id) || document.getElementById(id);
  const domNow = () =>
    [
      el('hud-dist').innerHTML,
      el('hud-size').textContent,
      el('hud-rank').textContent,
      el('btn-dash').classList.contains('cool'),
      el('btn-dash').classList.contains('too-small'),
      el('btn-jump').classList.contains('cool'),
      el('stick').hidden,
    ].join('|');

  const gl = r.gl.getContext();
  let switches = 0;
  const useProgram = gl.useProgram;
  gl.useProgram = function (p) {
    switches++;
    return useProgram.call(this, p);
  };
  // job steps, by where they ran (the case's own count, next to the hitch toggle's hook)
  let between = false;
  const steps = { frame: 0, idle: 0 };
  const jobStep = () => void (between ? steps.idle++ : steps.frame++);
  if (opt.countSteps) {
    let own = r.jobs.onStep;
    Object.defineProperty(r.jobs, 'onStep', {
      get: () => (j, ms) => (jobStep(), own?.(j, ms)),
      set: (f) => void (own = f),
      configurable: true,
    });
  }

  // (--cats: the main pass's draw calls of each frame by profiler category; needs ?profil=1&cat=1)
  let cats = null;
  if (opt.cats) {
    const rbd = r.gl.renderBufferDirect;
    r.gl.renderBufferDirect = function (camera, scene, geometry, material, object, group) {
      const c0 = r.gl.info.render.calls;
      const out = rbd.call(this, camera, scene, geometry, material, object, group);
      const n = r.gl.info.render.calls - c0;
      if (cats && n && scene === r.scene) {
        let c = r.prof.catOf(object);
        if (c === 'other') (r.prof.retag(), (c = r.prof.catOf(object)));
        cats[c] = (cats[c] || 0) + n;
      }
      return out;
    };
  }

  const frames = [];
  const events = new Map((opt.events || []).map((e) => [e.at, e]));
  let t = 0;
  let clicked = false;
  for (let i = 0; i < opt.frames; i++) {
    frameNo = i;
    const ev = events.get(i);
    // (late: this frame starts that much later, a hitch; lateAfterStart: so does the frame after a replay's start)
    const started = opt.lateAfterStart && lines.some(([n, l]) => n === i - 1 && l.startsWith('[perf-rejoue]') && !l.includes('"end"'));
    // lateAfterWindow: and the frame after the one a profiler window ended in
    const windowed = opt.lateAfterWindow && lines.some(([n, l]) => n === i - 1 && l.startsWith('[perf] '));
    t += FRAME_MS + (ev?.late || 0) + (started ? opt.lateAfterStart : 0) + (windowed ? opt.lateAfterWindow : 0);
    clock = Math.max(clock, t);
    t = clock; // (a frame that took longer than its slot: the clock stays ahead)
    wall = t + i * 0.002;
    if (ev?.shot) r.canvas.toDataURL();
    if (opt.click != null && i === opt.click && !clicked) ((clicked = true), page.byId.get('btn-play').dispatch('click'));
    const gl0 = glStats.draws;
    const sw0 = switches;
    const w0 = page.writes;
    const cb = pending;
    pending = null;
    if (opt.cats) cats = {};
    cb(clock);
    const f = {
      cats: cats || undefined,
      i,
      mode: app.mode,
      screen: app.screen,
      tick: app.sim?.tick ?? -1,
      score: app.sim?.score ?? 0,
      x: app.sim?.p.x ?? 0,
      y: app.sim?.p.y ?? 0,
      life: app.sim?.p.life ?? 0,
      gl: glStats.draws - gl0,
      sw: switches - sw0,
      writes: page.writes - w0,
      ready: r.ready !== false,
      v: r.prof?.ab?.state ?? null,
      used: Math.round(clock - t), // fake ms the frame callback took (0.05 per performance.now() call)
      noHud: SH.noHud,
      lean: SH.lean !== null,
      cap: SH.cap !== null,
      dom: opt.dom ? domNow() : undefined,
      noIdle: r.jobs.noIdle,
    };
    between = true;
    await new Promise((res) => setTimeout(res, 0)); // between frames: what the page left for later
    if (opt.idle) for (const cbk of idles.splice(0)) cbk({ timeRemaining: () => 6, didTimeout: false });
    between = false;
    f.idleSteps = steps.idle;
    f.frameSteps = steps.frame;
    frames.push(f);
  }
  const done = (msg) => new Promise((res) => process.send(msg, res));
  await done({
    lines,
    frames,
    warns,
    loaded,
    hooksOff,
    storageWrites: page.storageWrites,
    stored: [...localStorage.map.keys(), ...sessionStorage.map.keys()],
    sockets: page.sockets || 0,
    fetches,
    idleAsked,
    backend: ctx.backend.kind,
    inputsKept: app.run?.inputs.length ?? 0,
    recorded: app.run?.recorded ?? null,
    result: app.run?.result ?? null,
  });
}

// ───────────────────────────── parent: the cases ─────────────────────────────
function page(opt) {
  return new Promise((resolve, reject) => {
    const c = fork(SELF, ['--child', JSON.stringify(opt)], { stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
    let err = '';
    let res = null;
    c.stderr.on('data', (d) => (err += d));
    c.on('message', (m) => (res = m));
    c.on('error', reject);
    c.on('exit', (code) => (res && code === 0 ? resolve(res) : reject(new Error(`page ${opt.search} failed, exit ${code}\n${err.slice(-3000)}`))));
  });
}
const tagged = (res, tag) => res.lines.filter(([, l]) => l.startsWith(tag + ' ')).map(([i, l]) => ({ frame: i, ...JSON.parse(l.slice(tag.length + 1)) }));
const median = (a) => (a.length ? a.slice().sort((x, y) => x - y)[a.length >> 1] : 0);
const BUDGET = JSON.parse(readFileSync(new URL('../render-budget.json', import.meta.url), 'utf8')).tiers.low.frames;
const { RUNS } = await import('../../game/src/app/study-replay-data.js');
const noTrouble = (name, res) => {
  assert.deepEqual(res.warns, [], `${name}: console warnings or errors`);
  for (const [, l] of res.lines) assert.ok(l.length <= 300, `${name}: a line of ${l.length} characters: ${l}`);
};
/** A replay page keeps nothing and talks to nobody. */
const keepsNothing = (name, res) => {
  assert.equal(res.storageWrites, 0, `${name}: storage written (${res.stored})`);
  assert.equal(res.sockets, 0, `${name}: a WebSocket`);
  assert.deepEqual(res.fetches, [], `${name}: a request`);
  assert.equal(res.backend, 'local', `${name}: backend`);
  assert.ok(!res.result || (res.result.at === 0 && res.result.hourBest === 0), `${name}: a run was kept: ${JSON.stringify(res.result)}`);
};
/** Frames of a run whose tick is in (from, to], by pass (a pass: the ticks going up). */
function passes(res, from, to) {
  const out = [];
  let cur = null;
  let last = Infinity;
  for (const f of res.frames) {
    if (f.mode !== 'playing') continue;
    if (f.tick < last) out.push((cur = []));
    last = f.tick;
    if (f.tick > from && f.tick <= to) cur.push(f);
  }
  return out.filter((p) => p.length);
}

const CASES = {
  // no study flag: nothing of the study is loaded, the hooks are off, a click starts a run, the page keeps what it kept
  async plain() {
    const res = await page({ search: '?q=low', frames: 260, click: 100 });
    noTrouble('plain', res);
    assert.deepEqual(res.loaded, { profiler: false, tools: false, run: false, replay: false });
    assert.ok(res.hooksOff, 'plain: a study hook is set');
    assert.equal(res.lines.length, 0);
    assert.equal(res.frames[99].mode, 'menu', 'plain: the run started without a click');
    const last = res.frames.at(-1);
    assert.equal(last.mode, 'playing');
    assert.ok(last.tick > 250 && last.tick < 330, `plain: tick ${last.tick}`);
    assert.ok(res.storageWrites > 0, 'plain: the page writes what it always wrote (the first scarf)');
    return `a click at frame 100 starts the run, tick ${last.tick} at frame 259; no study module loaded, hooks all off; storage writes ${res.storageWrites} (${res.stored})`;
  },

  // ?rejoue=A: starts by itself 3 s after the menu is ready, plays the record to the death at its tick, starts again 2 s later
  async full() {
    const A = RUNS.A;
    const n = Math.ceil(A.ticks / 2) + 400;
    const res = await page({ search: '?profil=1&q=low&rejoue=A', frames: n });
    noTrouble('full', res);
    keepsNothing('full', res);
    assert.deepEqual(res.loaded, { profiler: true, tools: false, run: false, replay: true });
    const rj = tagged(res, '[perf-rejoue]');
    assert.equal(rj.length, 3, `full: [perf-rejoue] lines ${JSON.stringify(rj)}`);
    const [s1, e1, s2] = rj;
    assert.deepEqual([s1.run, s1.pass, s1.from, s1.to, s1.tick], ['A', 1, 0, null, 0]);
    // the start: the first frame the 3D view is ready on the home screen, then 3 s (90 frames)
    const ready = res.frames.findIndex((f) => f.ready && f.mode === 'menu' && f.screen === 'home');
    assert.ok(ready >= 0 && Math.abs(s1.frame - ready - 90) <= 1, `full: ready at frame ${ready}, started at ${s1.frame}`);
    assert.deepEqual([e1.pass, e1.end, e1.tick], [1, 'dead', A.ticks], `full: the end ${JSON.stringify(e1)}`);
    const dead = res.frames.find((f) => f.mode === 'dead');
    assert.equal(dead.tick, A.ticks);
    assert.equal(dead.score, A.score, "full: the score at the death is the recorded run's");
    assert.deepEqual([s2.pass, s2.tick], [2, 0]);
    assert.ok(Math.abs(s2.frame - dead.i - 60) <= 2, `full: died at frame ${dead.i}, again at ${s2.frame}`);
    assert.ok(!res.frames.some((f) => f.screen === 'dead'), 'full: the end screen showed');
    // 2 ticks a frame all along, and the second pass goes the same way
    const p = passes(res, 0, A.ticks);
    assert.equal(p.length, 2);
    const at = (pass) => new Map(pass.map((f) => [f.tick, f]));
    const [a, b] = [at(p[0]), at(p[1])];
    let same = 0;
    for (const [tick, f] of b) {
      const g = a.get(tick);
      if (!g) continue;
      assert.deepEqual([f.x, f.y, f.life, f.score], [g.x, g.y, g.life, g.score], `full: pass 2 differs at tick ${tick}`);
      same++;
    }
    assert.ok(same > 100, `full: ${same} ticks of pass 2 compared`);
    const perf = tagged(res, '[perf]').filter((l) => l.frame > s1.frame + 75 && l.frame < dead.i);
    assert.ok(
      perf.length > 15 && perf.every((l) => l.m === 'run' && Math.abs(l.tk - 2) < 0.1),
      `full: [perf] lines of the run: ${JSON.stringify(perf.slice(0, 3))}`,
    );
    for (let k = 1; k < perf.length; k++) assert.ok(perf[k].tick > perf[k - 1].tick);
    return `auto start at frame ${s1.frame} (ready at ${ready}), died at tick ${dead.tick} score ${dead.score} (frame ${dead.i}), pass 2 at frame ${s2.frame}, ${same} ticks of pass 2 equal to pass 1; ${perf.length} [perf] lines m:"run"; storage writes 0, no socket, no request`;
  },

  // the bench's situations, in a loop: the same GL draws and program switches per frame as test/render-budget.json
  async grizzly() {
    return situation('grizzly', 'A', 2200, 2380, 2240);
  },
  async merchant() {
    return situation('merchant', 'B', 1800, 1960, 1840);
  },

  // ?fige= with the replay: starts 120 ticks before, freezes at the tick, stays in the run
  async fige() {
    const out = [];
    for (const [run, tick, sit] of [
      ['A', 2300, 'grizzly'],
      ['B', 1900, 'merchant'],
    ]) {
      const res = await page({ search: `?profil=1&cat=1&q=low&rejoue=${run}&fige=${tick}&qx=falls:60`, frames: 420, cats: true });
      const name = `fige ${run}`;
      noTrouble(name, res);
      keepsNothing(name, res);
      const rj = tagged(res, '[perf-rejoue]');
      assert.equal(rj.length, 1, `${name}: ${JSON.stringify(rj)}`);
      assert.deepEqual([rj[0].from, rj[0].tick], [tick - 120, tick - 120]);
      const frozen = res.frames.filter((f) => f.tick === tick);
      assert.ok(frozen.length > 150, `${name}: ${frozen.length} frames at tick ${tick}`);
      assert.ok(
        frozen.every((f) => f.mode === 'playing'),
        `${name}: left the run`,
      );
      assert.equal(res.frames.at(-1).tick, tick);
      const tail = frozen.slice(-100);
      const draws = median(tail.map((f) => f.gl));
      const spread = [Math.min(...tail.map((f) => f.gl)), Math.max(...tail.map((f) => f.gl))];
      const perf = tagged(res, '[perf]').at(-1);
      assert.deepEqual([perf.m, perf.tick, perf.tk], ['run', tick, 0]);
      assert.equal(res.inputsKept, 120, `${name}: inputs kept`);
      const [lo, hi] = [BUDGET[sit].draws[0] * 0.8, BUDGET[sit].draws[0] * 1.2];
      assert.ok(draws > lo && draws < hi, `${name}: ${draws} draws frozen, the bench's ${sit} has ${BUDGET[sit].draws[0]}`);
      // the frame it freezes on is the bench's frame of that tick (but the particle pools), then the particles die out
      const b = (await bench()).situations.find((s) => s.id === sit);
      const i = (tick - (b.ticks[1] - 2 * b.frames)) / 2 - 1;
      const bc = b.catsPerFrame[i];
      const first = frozen[0];
      const diff = [...new Set([...Object.keys(first.cats), ...Object.keys(bc)])].filter((c) => (first.cats[c] || 0) !== (bc[c] || 0));
      assert.ok(
        diff.every((c) => c === 'particles'),
        `${name}: the frame at tick ${tick} against the bench's: ${JSON.stringify(diff.map((c) => [c, first.cats[c] || 0, bc[c] || 0]))}`,
      );
      const lastCats = frozen.at(-1).cats;
      const gone = Object.keys(first.cats)
        .filter((c) => (lastCats[c] || 0) !== first.cats[c])
        .map((c) => `${c} ${first.cats[c]}→${lastCats[c] || 0}`);
      out.push(
        `rejoue=${run}&fige=${tick}: starts at tick ${tick - 120}, ${frozen.length} frames at tick ${tick}; the first one: ${first.gl} GL draws (the bench at that tick: ${b.drawsPerFrame[i]}), main pass by category as the bench's${diff.length ? ' but particles' : ''}; then ${draws} GL draws per frozen frame (${spread.join('..')} over the last 100; main pass changes: ${gone.join(', ') || 'none'}); [perf] m:"run" tick ${perf.tick} tk 0`,
      );
    }
    return out.join('\n     ');
  },

  // the replay frozen and a toggle alternated on it (the village's categories hidden in turn, plan D6)
  async figeAb() {
    const res = await page({ search: '?profil=1&q=low&rejoue=A&fige=2300&qx=ab:hide,hide:cannons|zones|grizzly|barriers', frames: 900 });
    noTrouble('figeAb', res);
    keepsNothing('figeAb', res);
    const states = ['0', 'cannons', 'zones', 'grizzly', 'barriers'];
    const perf = tagged(res, '[perf]');
    perf.forEach((l, k) => assert.equal(l.v, states[k % states.length], `figeAb: window ${k} is ${l.v}`));
    const frozen = perf.filter((l) => l.tick === 2300 && l.tk === 0);
    assert.ok(frozen.length >= 6, `figeAb: ${frozen.length} windows on the frozen frame`);
    assert.ok(frozen.every((l) => l.m === 'run'));
    const base = frozen.filter((l) => l.v === '0').map((l) => l.pass[0]);
    assert.ok(base.length >= 1);
    const said = [`base ${base.join(', ')} main draws`];
    for (const c of states.slice(1)) {
      const w = frozen.filter((l) => l.v === c);
      assert.ok(w.length, `figeAb: no frozen window with ${c} hidden`);
      assert.ok(
        w.every((l) => l.pass[0] < Math.min(...base)),
        `figeAb: ${c} hidden draws ${w.map((l) => l.pass[0])}, base ${base}`,
      );
      said.push(`${c} hidden ${w.map((l) => l.pass[0]).join(', ')}`);
    }
    const hide = tagged(res, '[perf-hide]').filter((h) => h.frame > frozen[0].frame && h.v !== '0');
    assert.ok(hide.length && hide.every((h) => h.n > 0), `figeAb: [perf-hide] ${JSON.stringify(hide)}`);
    return `rejoue=A&fige=2300&qx=ab:hide,hide:cannons|zones|grizzly|barriers: ${frozen.length} windows at tick 2300, m:"run"; ${said.join('; ')}`;
  },

  // qx=preSplit and qx=hitch: well-formed lines; the parts add up to the profiler's « pre »; a late frame gets its line
  async lines() {
    const events = [{ at: 300, late: 80 }, { at: 340, late: 200, shot: true }, ...Array.from({ length: 75 }, (_, k) => ({ at: 400 + k * 2 + 1, late: 60 }))];
    const res = await page({ search: '?profil=1&q=low&rejoue=A&qx=preSplit:1,hitch:1', frames: 620, events, lateAfterStart: 90, lateAfterWindow: 70 });
    noTrouble('lines', res);
    keepsNothing('lines', res);
    assert.deepEqual(res.loaded, { profiler: true, tools: true, run: true, replay: true });
    const pre = tagged(res, '[perf-pre]');
    assert.ok('clock' in pre[0], `lines: the legend first: ${JSON.stringify(pre[0])}`);
    const perf = tagged(res, '[perf]');
    const start = tagged(res, '[perf-rejoue]')[0].frame;
    const F = ['head', 'loop', 'cos', 'snd', 'upd', 'hud', 'cam', 'view', 'post'];
    const K = ['in', 'sim', 'net', 'dom', 'ev', 'fx', 'hint', 'rest'];
    let checked = 0;
    for (const l of pre.slice(1)) {
      assert.deepEqual(Object.keys(l.f), F);
      for (const k of F) assert.ok(Number.isFinite(l.f[k]) && l.f[k] >= 0, `lines: f.${k} ${l.f[k]}`);
      const p = perf.find((x) => x.frame === l.frame);
      assert.ok(p, 'lines: a [perf-pre] line without its [perf] line');
      assert.equal(l.t, p.t);
      assert.equal(l.n, p.n);
      if (l.frame < start + 80 || p.m !== 'run') continue; // (the menu, the window the run starts in)
      assert.deepEqual(Object.keys(l.k), K);
      for (const k of K) assert.ok(Number.isFinite(l.k[k]) && l.k[k] >= 0, `lines: k.${k} ${l.k[k]}`);
      assert.ok(Math.abs(l.tk - p.tk) < 0.05, `lines: tk ${l.tk} against ${p.tk}`);
      // the parts before the draw add up to the profiler's « pre » (its clock starts a little before, at the frame callback)
      const sum = F.slice(0, 8).reduce((a, k) => a + l.f[k], 0) + l.tk * K.reduce((a, k) => a + l.k[k], 0);
      assert.ok(Math.abs(sum - p.js[0]) < 0.15 * p.js[0] + 0.3, `lines: parts ${sum.toFixed(2)} against js[0] ${p.js[0]}`);
      checked++;
    }
    assert.ok(checked >= 4, `lines: ${checked} [perf-pre] lines of the run checked`);
    const hit = tagged(res, '[perf-hitch]');
    assert.equal(hit.length, 60, `lines: ${hit.length} [perf-hitch] lines (more than 80 late frames asked, 60 lines at most)`);
    for (const h of hit) {
      for (const k of ['t', 'dt', 'm', 'tick', 'tk', 'js', 'gap', 'new', 'gl']) assert.ok(k in h, `lines: [perf-hitch] without ${k}: ${JSON.stringify(h)}`);
      assert.ok(h.dt > 50 && h.js.length === 5 && h.js.every(Number.isFinite) && h.new.length === 3 && h.gl.length === 4);
      assert.ok(Math.abs(h.gap - (h.dt - h.js[4])) < 0.11);
      for (const j of h.jobs || []) assert.ok(typeof j[0] === 'string' && j[1] > 0 && j[2] >= 0 && /^[fdi]+$/.test(j[3]), `lines: job ${JSON.stringify(j)}`);
    }
    const h300 = hit.find((h) => h.frame === 300);
    assert.ok(h300 && Math.abs(h300.dt - (80 + FRAME_MS)) < 3 && h300.m === 'playing' && h300.tk === 2, `lines: the late frame 300: ${JSON.stringify(h300)}`);
    const h340 = hit.find((h) => h.frame === 340);
    assert.ok(h340 && /shot/.test(h340.at), `lines: the screenshot of frame 340: ${JSON.stringify(h340)}`);
    // the frame after a late one catches up: more ticks
    const h301 = res.frames[300];
    assert.ok(h301.tick - res.frames[299].tick > 2, 'lines: no catch-up after the late frame');
    const first = hit[0];
    assert.ok(/start/.test(first.at) && first.frame === start + 1, `lines: the first line is the run's start: ${JSON.stringify(first)}`);
    const withJobs = hit.filter((h) => h.jobs);
    assert.ok(withJobs.length, 'lines: no [perf-hitch] line names a build job');
    const win = hit.filter((h) => /win/.test(h.at || ''));
    const windows = perf.filter((p) => p.m === 'run' && p.frame < hit.at(-1).frame).map((p) => p.frame + 1);
    assert.deepEqual(
      win.map((h) => h.frame),
      windows,
      'lines: the late frames after a window say "win"',
    );
    return `${pre.length - 1} [perf-pre] lines, ${checked} of the run add up to [perf].js[0] within 15 %; e.g. ${JSON.stringify(pre.at(-1))}\n     60 [perf-hitch] lines for more than 80 late frames; the start: ${JSON.stringify(first)}\n     a late frame: ${JSON.stringify(h300)}; with a canvas read-back: at "${h340.at}"; ${win.length} with "win"; ${withJobs.length} with build jobs, e.g. ${JSON.stringify(withJobs[0])}`;
  },

  // qx=ab:noHud: the frame's writes on the page stop in the "1" windows, the run goes the same way
  async noHud() {
    const ref = await page({ search: '?profil=1&q=low&rejoue=A', frames: 560 });
    const out = [];
    for (const [search, states] of [
      ['?profil=1&q=low&rejoue=A&qx=ab:noHud', ['0', '1']],
      ['?profil=1&q=low&rejoue=A&qx=ab:noHud,noHud:all', ['0', 'all']],
    ]) {
      const res = await page({ search, frames: 560 });
      noTrouble(search, res);
      keepsNothing(search, res);
      const perf = tagged(res, '[perf]');
      perf.forEach((l, k) => assert.equal(l.v, states[k % 2], `${search}: window ${k} is ${l.v}`));
      // the run is the same run (the draws: but a particle pool; the page's fake clock moves with each
      // performance.now() call, so code left out shifts what depends on it)
      res.frames.forEach((f, i) => {
        const g = ref.frames[i];
        assert.deepEqual(
          [f.mode, f.tick, f.x, f.y, f.life],
          [g.mode, g.tick, g.x, g.y, g.life],
          `${search}: frame ${i} differs from the run without the toggle`,
        );
        assert.ok(Math.abs(f.gl - g.gl) <= 3, `${search}: frame ${i}: ${f.gl} GL draws, ${g.gl} without the toggle`);
      });
      const run = res.frames.filter((f) => f.mode === 'playing' && f.tick > 60);
      const off = run.filter((f) => f.noHud === 0).map((f) => f.writes);
      const on = run.filter((f) => f.noHud > 0).map((f) => f.writes);
      assert.ok(off.length > 100 && on.length > 100, `${search}: frames off ${off.length}, on ${on.length}`);
      const mean = (a) => a.reduce((x, y) => x + y, 0) / a.length;
      assert.ok(mean(on) < mean(off) * 0.6, `${search}: writes per frame ${mean(on)} on, ${mean(off)} off`);
      if (states[1] === 'all') assert.ok(mean(on) < 1, `${search}: writes per frame ${mean(on)} with noHud:all`);
      out.push(
        `${search.split('qx=')[1]}: page writes per run frame ${mean(off).toFixed(1)} off, ${mean(on).toFixed(1)} on; ticks and positions equal to the run without it on every frame, GL draws within 3`,
      );
    }
    return out.join('\n     ');
  },

  // qx=ab:domLean: far fewer writes on the page, the same HUD on every frame, the same run
  async domLean() {
    const frames = 900;
    const ref = await page({ search: '?profil=1&q=low&rejoue=A', frames, dom: true });
    const search = '?profil=1&q=low&rejoue=A&qx=ab:domLean';
    const res = await page({ search, frames, dom: true });
    noTrouble('domLean', res);
    keepsNothing('domLean', res);
    const perf = tagged(res, '[perf]');
    perf.forEach((l, k) => assert.equal(l.v, ['0', '1'][k % 2], `domLean: window ${k} is ${l.v}`));
    res.frames.forEach((f, i) => {
      const g = ref.frames[i];
      assert.deepEqual([f.mode, f.tick, f.x, f.y, f.life], [g.mode, g.tick, g.x, g.y, g.life], `domLean: frame ${i} differs from the run without the toggle`);
      assert.equal(f.dom, g.dom, `domLean: frame ${i} (lean ${f.lean}): the HUD shows something else than without the toggle`);
      assert.ok(Math.abs(f.gl - g.gl) <= 3, `domLean: frame ${i}: ${f.gl} GL draws, ${g.gl} without the toggle`);
    });
    const run = res.frames.filter((f) => f.mode === 'playing' && f.tick > 60);
    const off = run.filter((f) => !f.lean).map((f) => f.writes);
    const on = run.filter((f) => f.lean).map((f) => f.writes);
    assert.ok(off.length > 150 && on.length > 150, `domLean: frames off ${off.length}, on ${on.length}`);
    const mean = (a) => a.reduce((x, y) => x + y, 0) / a.length;
    assert.ok(mean(on) < mean(off) * 0.4, `domLean: writes per frame ${mean(on)} on, ${mean(off)} off`);
    const shown = new Set(run.map((f) => f.dom)).size;
    assert.ok(shown > 50, `domLean: the HUD only showed ${shown} different things: the case tests nothing`);
    // for the whole page, without the profiler: the same HUD too
    const all = await page({ search: '?q=low&rejoue=A&qx=domLean:1', frames, dom: true });
    noTrouble('domLean:1', all);
    all.frames.forEach((f, i) => f.mode === 'playing' && assert.equal(f.dom, ref.frames[i].dom, `domLean:1: frame ${i}: the HUD shows something else`));
    return `page writes per run frame ${mean(off).toFixed(1)} off, ${mean(on).toFixed(1)} on; the HUD (distance, size, rank, button classes, ${shown} different states) equal to the run without it on every frame, ticks and positions too`;
  },

  // qx=cap:<fps>: frames drawn at the cap, the world clock goes on
  async cap() {
    const frames = 640;
    const ref = await page({ search: '?profil=1&q=low&rejoue=A', frames });
    const res = await page({ search: '?profil=1&q=low&rejoue=A&qx=ab:cap,cap:15', frames });
    noTrouble('cap', res);
    const perf = tagged(res, '[perf]');
    assert.ok(perf.length >= 4, `cap: ${perf.length} [perf] lines`);
    perf.forEach((l, k) => assert.equal(l.v, ['0', '15'][k % 2], `cap: window ${k} is ${l.v}`));
    const run = perf.filter((l) => l.m === 'run' && l.tick > 200);
    const [on, off] = [run.filter((l) => l.v === '15'), run.filter((l) => l.v === '0')];
    assert.ok(on.length && off.length, `cap: run windows on ${on.length}, off ${off.length}`);
    for (const l of on)
      assert.ok(Math.abs(l.fps - 15) < 0.8 && Math.abs(l.tk - 4) < 0.3 && Math.abs(l.ft[0] - 66.7) < 2, `cap: a capped window ${JSON.stringify(l)}`);
    for (const l of off) assert.ok(Math.abs(l.fps - 30) < 1 && Math.abs(l.tk - 2) < 0.3, `cap: a window without the cap ${JSON.stringify(l)}`);
    // capped: one frame in two draws; the run is where the clock says, as without the cap
    const capped = res.frames.filter((f) => f.cap && f.mode === 'playing');
    const drawn = capped.filter((f) => f.gl > 0).length;
    assert.ok(Math.abs(drawn / capped.length - 0.5) < 0.03, `cap: ${drawn} of ${capped.length} capped frames drew`);
    let worst = 0;
    res.frames.forEach((f, i) => f.mode === 'playing' && ref.frames[i].mode === 'playing' && (worst = Math.max(worst, Math.abs(f.tick - ref.frames[i].tick))));
    assert.ok(worst <= 4, `cap: the run is up to ${worst} ticks away from the run without the cap`);
    // for the whole page, without the profiler
    const ten = await page({ search: '?q=low&rejoue=A&qx=cap:10', frames: 400 });
    noTrouble('cap:10', ten);
    const play = ten.frames.filter((f) => f.cap && f.mode === 'playing');
    const d10 = play.filter((f) => f.gl > 0).length;
    assert.ok(play.length > 100 && Math.abs(d10 / play.length - 1 / 3) < 0.03, `cap:10: ${d10} of ${play.length} frames drew`);
    return `cap:15 alternated on frames of 33.3 ms: capped windows ${on[0].fps} fps, ${on[0].tk} ticks per frame, frame p50 ${on[0].ft[0]} ms (without: ${off[0].fps} fps, ${off[0].tk} ticks); ${drawn} of ${capped.length} capped frames drew; the run never more than ${worst} ticks from the run without the cap; cap:10 for the whole page: ${d10} of ${play.length} frames drew`;
  },

  // qx=busy: each frame callback padded to its ms with the timed workload, `ref` in [perf], the run unchanged
  async busy() {
    const frames = 420;
    const ref = await page({ search: '?profil=1&q=low&rejoue=A', frames });
    const res = await page({ search: '?profil=1&q=low&rejoue=A&qx=ab:busy,busy:20', frames });
    noTrouble('busy', res);
    keepsNothing('busy', res);
    const perf = tagged(res, '[perf]');
    assert.ok(perf.length >= 4, `busy: ${perf.length} [perf] lines`);
    perf.forEach((l, k) => assert.equal(l.v, ['0', '20'][k % 2], `busy: window ${k} is ${l.v}`));
    for (const l of perf) {
      // (this clock: 0.05 ms per look at it, one look per lot of 100 products: 50 ms per 100 000)
      if (l.v === '20') assert.ok(l.ref === 50 && Math.abs(l.js[3] - 20) < 0.3, `busy: a padded window ${JSON.stringify(l)}`);
      else assert.ok(l.ref === undefined && l.js[3] < 10, `busy: a window without the padding ${JSON.stringify(l)}`);
    }
    res.frames.forEach((f, i) => {
      const g = ref.frames[i];
      assert.deepEqual([f.mode, f.tick, f.x, f.y], [g.mode, g.tick, g.x, g.y], `busy: frame ${i} differs from the run without the toggle`);
      assert.ok(Math.abs(f.gl - g.gl) <= 3, `busy: frame ${i}: ${f.gl} GL draws, ${g.gl} without the toggle`); // (the trails' flush: as the other cases)
    });
    // bare, for the whole page: 75 % of the smallest step between two frames (33.3 ms on this clock)
    const bare = await page({ search: '?profil=1&q=low&rejoue=A&qx=busy', frames: 240 });
    noTrouble('busy (bare)', bare);
    const lines = tagged(bare, '[perf]').slice(1);
    assert.ok(lines.length >= 2);
    // (one frame in 32 is left alone: the mean is a little under 25)
    for (const l of lines) assert.ok(l.ref === 50 && l.js[3] > 23.5 && l.js[3] < 25.2, `busy (bare): ${JSON.stringify(l)}`);
    const on = perf.find((l) => l.v === '20');
    const off = perf.find((l) => l.v === '0' && l.m === on.m);
    return `busy:20 alternated: frame callback ${on.js[3]} ms in the padded windows (${off?.js[3]} without), ref ${on.ref} (the fake clock's), js[0..2] ${on.js.slice(0, 3)} against ${off?.js.slice(0, 3)}; same ticks and positions on every frame, GL draws within 3; bare busy on 33.3 ms frames: frame callback ${lines[0].js[3]} ms`;
  },

  // qx=ab:noIdle: no job step from an idle callback in the "1" windows
  async noIdle() {
    const search = '?profil=1&q=low&rejoue=A&qx=ab:noIdle';
    const res = await page({ search, frames: 640, idle: true, countSteps: true });
    noTrouble('noIdle', res);
    const d = (k) => res.frames.map((f, i) => f[k] - (i ? res.frames[i - 1][k] : 0));
    const idle = d('idleSteps');
    const inFrame = d('frameSteps');
    let on = 0;
    let off = 0;
    let onFrame = 0;
    // (the frame a window ends on flips the toggle after its draw: its idle time is already the next state's)
    res.frames.forEach((f, i) => (f.noIdle ? ((on += idle[i]), (onFrame += inFrame[i])) : (off += idle[i])));
    assert.ok(res.frames.some((f) => f.noIdle) && res.frames.some((f) => !f.noIdle));
    assert.equal(on, 0, `noIdle: ${on} idle steps while on`);
    assert.ok(off > 0, 'noIdle: no idle step while off (nothing to compare)');
    assert.ok(onFrame > 0, 'noIdle: no step inside the frames while on');
    return `job steps from idle callbacks: ${off} while off, ${on} while on (${onFrame} steps inside the frames while on)`;
  },

  // qx=ab:cat in a replayed run: [perf-cat] only after the "1" windows
  async cat() {
    const res = await page({ search: '?profil=1&q=low&rejoue=A&qx=ab:cat', frames: 560 });
    noTrouble('cat', res);
    const perf = tagged(res, '[perf]');
    const cats = tagged(res, '[perf-cat]');
    assert.ok(cats.length >= 2);
    for (const c of cats)
      assert.equal(perf.find((p) => p.frame === c.frame)?.v, '1', `cat: a [perf-cat] line after a window of state ${perf.find((p) => p.frame === c.frame)?.v}`);
    const run = cats.filter((c) => c.pass === 'main' && c.snowman);
    assert.ok(run.length, 'cat: no snowman in the categories of the run');
    return `${cats.length} [perf-cat] lines, all after "1" windows; e.g. ${JSON.stringify(run.at(-1)).slice(0, 160)}`;
  },

  // each toggle for the whole page, without the profiler: no line but the replay's, no throw
  async statics() {
    const res = await page({ search: '?q=low&rejoue=B:100-200&qx=noHud:all,noIdle:1,preSplit:1,hitch:1,falls:20', frames: 420, idle: true });
    noTrouble('statics', res);
    keepsNothing('statics', res);
    assert.ok(res.frames.at(-1).noHud === 2 && res.frames.at(-1).noIdle === true);
    const pre = tagged(res, '[perf-pre]');
    assert.ok(pre.length >= 4, `statics: ${pre.length} [perf-pre] lines on the module's own clock`);
    const rj = tagged(res, '[perf-rejoue]').filter((l) => !l.end);
    assert.ok(rj.length >= 3 && rj.every((l) => l.tick === 100), `statics: passes ${JSON.stringify(rj)}`);
    assert.ok(
      rj.slice(1).every((l) => l.ahead === 1),
      `statics: ahead ${JSON.stringify(rj)}`,
    );
    const ahead = tagged(res, '[perf-hitch]').filter((h) => String(h.at).includes('ahead'));
    assert.ok(ahead.length <= rj.length);
    return `B:100-200 with every run-side toggle on and no profiler: ${rj.length} passes, ${pre.length} [perf-pre] lines, no warning`;
  },
};

let benchLow = null;
/** The render bench at low, with each measured frame's counts (test/lib/render-bench.js, RENDER_BENCH_FRAMES=1). */
function bench() {
  benchLow ||= new Promise((resolve, reject) => {
    const c = fork(fileURLToPath(new URL('../lib/render-bench.js', import.meta.url)), ['low'], {
      stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
      env: { ...process.env, RENDER_BENCH_FRAMES: '1' },
    });
    let err = '';
    let res = null;
    c.stderr.on('data', (d) => (err += d));
    c.on('message', (m) => ((res = m), c.kill()));
    c.on('error', reject);
    c.on('exit', () => (res ? resolve(res) : reject(new Error(`render bench failed\n${err.slice(-2000)}`))));
  });
  return benchLow;
}

/** A bench situation replayed in a loop (?rejoue=<run>:<from>-<to>&qx=falls:60): its measured frames against
 *  the bench's own, frame by frame (the same ticks), and against test/render-budget.json. */
async function situation(name, run, from, to, measuredFrom) {
  const want = BUDGET[name];
  const res = await page({ search: `?profil=1&cat=1&q=low&rejoue=${run}:${from}-${to}&qx=falls:60`, frames: 200 + 3 * ((to - from) / 2 + 8), cats: true });
  noTrouble(name, res);
  keepsNothing(name, res);
  const ps = passes(res, measuredFrom, to);
  assert.ok(ps.length >= 3, `${name}: ${ps.length} passes`);
  const rj = tagged(res, '[perf-rejoue]');
  assert.ok(rj.filter((l) => l.end === 'to').every((l) => l.tick === to));
  assert.ok(rj.filter((l) => !l.end).every((l) => l.tick === from && l.from === from && l.to === to));
  // the first pass steps its ticks before <from> at its start, the next ones had theirs ready (between two frames)
  assert.deepEqual(
    rj.filter((l) => !l.end).map((l) => l.ahead || 0),
    rj.filter((l) => !l.end).map((l, k) => (k ? 1 : 0)),
    `${name}: ahead ${JSON.stringify(rj)}`,
  );
  const rows = ps.slice(0, 3).map((p) => [p.length, median(p.map((f) => f.gl)), median(p.map((f) => f.sw)), Math.max(...p.map((f) => f.gl))]);
  for (const [n, draws, sw] of rows) {
    assert.equal(n, (to - measuredFrom) / 2, `${name}: frames measured per pass`);
    assert.ok(Math.abs(draws - want.draws[0]) <= 1, `${name}: median GL draws per frame ${draws}, the bench ${want.draws[0]}`);
    assert.ok(Math.abs(sw - want.switches[0]) <= 2, `${name}: median program switches ${sw}, the bench ${want.switches[0]}`);
  }
  // frame by frame against the bench: the same ticks drawn, the main pass the same by category. Two things
  // may differ: the particle pools (four of them, each one draw, not drawn with nothing alive: the app gives
  // the renderer the run's events, which the bench does not, and its random draws are not the bench's), and
  // by one the whole frame's GL draws (the trails are flushed on every other frame, and the app's count of
  // frames is not the bench's).
  const b = (await bench()).situations.find((s) => s.id === name);
  assert.equal(b.draws, want.draws[0], 'the bench no longer measures what test/render-budget.json says');
  const said = [];
  for (const [k, p] of ps.slice(0, 3).entries()) {
    let sameGl = 0;
    let sameCats = 0;
    let particles = 0;
    p.forEach((f, i) => {
      assert.equal(f.tick, measuredFrom + 2 * (i + 1), `${name}: pass ${k + 1} frame ${i} is tick ${f.tick}`);
      const bc = b.catsPerFrame[i];
      const diff = [...new Set([...Object.keys(f.cats), ...Object.keys(bc)])].filter((c) => (f.cats[c] || 0) !== (bc[c] || 0));
      if (!diff.length) sameCats++;
      else {
        assert.deepEqual(
          diff,
          ['particles'],
          `${name}: pass ${k + 1} tick ${f.tick}: categories ${JSON.stringify(diff.map((c) => [c, f.cats[c] || 0, bc[c] || 0]))}`,
        );
        assert.ok(Math.abs(f.cats.particles - bc.particles) <= 2, `${name}: particles ${f.cats.particles} against ${bc.particles}`);
        particles++;
      }
      assert.ok(Math.abs(f.gl - b.drawsPerFrame[i]) <= 3, `${name}: pass ${k + 1} tick ${f.tick}: ${f.gl} GL draws, the bench ${b.drawsPerFrame[i]}`);
      if (f.gl === b.drawsPerFrame[i]) sameGl++;
    });
    said.push(
      `pass ${k + 1}: ${sameCats}/${p.length} frames with the bench's main-pass draws in every category (${particles}: but a particle pool or two), ${sameGl} with the same GL draws (the others within 3)`,
    );
  }
  // the passes draw the same frames
  ps.slice(1, 3).forEach((p, k) =>
    p.forEach((f, i) => assert.deepEqual([f.tick, f.x, f.y], [ps[0][i].tick, ps[0][i].x, ps[0][i].y], `${name}: pass ${k + 2} is not pass 1 at frame ${i}`)),
  );
  // without the bench's fall markers: what the device draws by default
  const bare = await page({ search: `?q=low&rejoue=${run}:${from}-${to}`, frames: 200 + (to - from) / 2 + 8 });
  const bp = passes(bare, measuredFrom, to)[0];
  return `rejoue=${run}:${from}-${to}&qx=falls:60, ticks ${measuredFrom + 2}..${to}, 3 passes: [frames, median draws, median switches, max draws] ${JSON.stringify(rows)}; test/render-budget.json ${name} at low: draws ${want.draws[0]}, switches ${want.switches[0]}\n     ${said.join('\n     ')}\n     without falls: median draws ${median(bp.map((f) => f.gl))}, switches ${median(bp.map((f) => f.sw))}`;
}

if (process.argv[2] === '--cats') {
  // debug: node test/study/replay-check.mjs --cats '<search with profil=1&cat=1>' <frames> <tick from> <tick to>
  const [, , , search, n, from, to] = process.argv;
  const res = await page({ search, frames: Number(n), cats: true });
  for (const f of res.frames)
    if (f.mode === 'playing' && f.tick > Number(from) && f.tick <= Number(to)) console.log(JSON.stringify({ tick: f.tick, gl: f.gl, cats: f.cats }));
  process.exit(0);
}
if (process.argv[2] === '--child') {
  await child(JSON.parse(process.argv[3]));
  process.exit(0);
} else if (process.argv[2] === '--list') {
  console.log(Object.keys(CASES).join('\n'));
} else {
  const only = process.argv.slice(2);
  let failed = 0;
  for (const [name, run] of Object.entries(CASES)) {
    if (only.length && !only.some((o) => name.toLowerCase().includes(o.toLowerCase()))) continue;
    const t0 = Date.now();
    try {
      const said = await run();
      console.log(`ok   ${name} (${((Date.now() - t0) / 1000).toFixed(0)} s)\n     ${said}`);
    } catch (e) {
      failed++;
      console.log(`FAIL ${name} (${((Date.now() - t0) / 1000).toFixed(0)} s)\n     ${e.message}`);
    }
  }
  process.exit(failed ? 1 : 0);
}
