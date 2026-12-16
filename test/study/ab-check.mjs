// Checks the study toggles (docs/PERF.md « Study branch only ») in Node: the real renderer on the fake WebGL 2
// of test/lib, with the page's address simulated, the profiler attached as in ?profil=1, the frames driven
// through requestAnimationFrame on fake clocks. No browser, counts only.
//   node test/study/ab-check.mjs              every case, one process at a time
//   node test/study/ab-check.mjs cut flat     only the cases whose name contains one of these
//   node test/study/ab-check.mjs --list
// Each case runs the same address twice: as given, and « dry » (same modules, same warm-up, but the toggles'
// set() does nothing): the reference picture, frame by frame. Then it checks the [perf] lines (v, gap, tk, n,
// the states' cycle), what each state draws, and that every frame of state "0" (the toggle back off) is drawn
// exactly as the reference: the same draw calls (object, geometry, material, program, instances, matrices)
// and, at the fake context, the same GL draws under the same state, and the same buffers, vertex arrays,
// uniforms, textures at the end.
//   child: node test/study/ab-check.mjs --child '<json>'
import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

const SELF = fileURLToPath(import.meta.url);
const FRAME_MS = 1000 / 30; // the game's clock: 2 sim ticks a frame
const CLOCK_MS = 260; // the page's clock (performance.now) per frame: a profiler window (2.5 s) is 10 frames
const PER_STATE = 25; // frames per state: 15 left out after a flip + 10 of window

// ───────────────────────────── child: one page ─────────────────────────────
async function child(opt) {
  const { installFakeDom } = await import('../lib/fake-dom.js');
  const { glStats } = await import('../lib/fake-webgl.js');
  const { trackGL } = await import('./track-gl.js');
  installFakeDom({ width: 600, height: 900 });
  location.search = opt.search;
  let clock = 0;
  performance.now = () => (clock += 0.05);
  let gameT = 0;
  const DATE0 = Date.UTC(2026, 11, 16, 17, 0, 0);
  Date.now = () => DATE0 + Math.floor(gameT);
  let seed = 0x9e3779b9;
  Math.random = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  globalThis.requestIdleCallback = undefined;
  let pending = null;
  globalThis.requestAnimationFrame = (cb) => void (pending = cb);
  const lines = [];
  const log = console.log;
  console.log = (...a) => (typeof a[0] === 'string' && a[0].startsWith('[perf') ? lines.push([frameNo, a[0]]) : log(...a));
  let frameNo = -1;

  const canvas = document.createElement('canvas');
  canvas.width = 600;
  canvas.height = 900;
  const ctx = canvas.getContext('webgl2');
  const base = { uniform1f: ctx.uniform1f, drawElements: ctx.drawElements, bufferSubData: ctx.bufferSubData, enable: ctx.enable, useProgram: ctx.useProgram };
  const track = opt.plainGl ? null : trackGL(ctx);
  const tracked = {
    uniform1f: ctx.uniform1f,
    drawElements: ctx.drawElements,
    bufferSubData: ctx.bufferSubData,
    enable: ctx.enable,
    useProgram: ctx.useProgram,
  };

  const { Renderer3D } = await import('../../game/src/render3d/renderer.js');
  const { STUDY } = await import('../../game/src/render3d/study.js');
  const { getToggle, registerToggle } = await import('../../game/src/render3d/study-ab.js');
  const { Sim, PAUSE } = await import('../../game/src/sim/sim.js');
  const { botRun } = await import('../lib/determinism.js');
  const RUN = { seed: 'jour:2026121303', botSeed: 4, startTick: 4_752_000 + 3 * 12_345 };
  const inputs = botRun(RUN.seed, { ...RUN, ticks: opt.frames * 2 + 10, record: true }).inputs;

  const r = new Renderer3D(canvas, opt.tier || 'low');
  // the dynamic imports of the page: the composer, the profiler, the study toggles
  const wants = r.q.bloom || (r.q.light && r.lightLook !== 'aucun');
  for (let i = 0; i < 3000; i++) {
    if ((!wants || r.composer) && (!STUDY.profil || r.prof) && (!STUDY.qx || getToggle('hide'))) break;
    await new Promise((res) => setTimeout(res, 5));
  }
  await new Promise((res) => setTimeout(res, 50)); // ([perf-caps])
  if (STUDY.profil && !r.prof) throw new Error('the profiler never attached');
  const wrapped = { useProgram: ctx.useProgram }; // (the profiler's counter)
  if (opt.dry) {
    // the reference: every toggle registered and warmed as in the real run, but never set
    for (const n of ['null', 'finish', 'cut', 'nullgl', 'flat', 'hide', 'cat']) {
      const t = getToggle(n);
      if (t) ((t.set = () => {}), (t.refresh = undefined));
    }
    if (STUDY.ab && !getToggle(STUDY.ab.name)) registerToggle({ name: STUDY.ab.name, set() {} });
  }

  const three = r.gl;
  const props = three.properties;
  const keyHash = new WeakMap();
  const fnv = (h, s) => {
    for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
    return h;
  };
  let rec = null;
  const rbd = three.renderBufferDirect;
  three.renderBufferDirect = function (camera, scene, geometry, material, object, group) {
    const c0 = three.info.render.calls;
    const out = rbd.call(this, camera, scene, geometry, material, object, group);
    const n = three.info.render.calls - c0;
    if (!rec || !n) return out;
    const pass = scene === r.scene ? 'main' : scene === null ? 'shadow' : 'other';
    rec[pass] += n;
    const prog = props.get(material).currentProgram;
    let k = prog ? keyHash.get(prog) : 0;
    if (prog && k === undefined) keyHash.set(prog, (k = fnv(0x811c9dc5, prog.cacheKey) >>> 0));
    let mw = 0;
    const e = object.matrixWorld.elements;
    for (let i = 0; i < 16; i++) mw += e[i] * (i + 1);
    // (opt.shadowPrograms === false: not the program of a shadow draw, see the flatMedium case)
    const line = `${pass}|${object.id}|${geometry.id}|${material.type}|${material.name}|${pass === 'shadow' && opt.shadowPrograms === false ? '' : k}|${object.count ?? ''}|${group ? group.start : ''}|${geometry.drawRange.start},${geometry.drawRange.count}|${mw.toFixed(2)}\n`;
    rec.h = fnv(rec.h, line);
    if (rec.log) rec.log.push(`${line.trim()}  (${opt.cats ? r.prof.catOf(object) : object.type} "${object.name}")`);
    if (pass !== 'other') {
      if (object.isMesh && prog) rec.meshProgs.add(prog.id);
      if (String(material.name).startsWith('flat.'))
        ((rec.flat += n), rec.flatProgs.add(prog.id), (rec.flatKinds[material.name] = (rec.flatKinds[material.name] || 0) + n));
      else if (object.isMesh) rec.notFlat.push(`${material.type} "${material.name}"`);
      if (opt.cats) {
        const c = r.prof.catOf(object);
        rec.cats[c] = (rec.cats[c] || 0) + n;
      }
    }
    return out;
  };

  const sim = new Sim(RUN.seed, { startTick: RUN.startTick });
  let tick = 0;
  let walk = 0;
  r.clearFx();
  r.follow(sim.p, 16, true);
  const frames = [];
  const deep = {};
  const ab = r.prof?.ab || null;
  for (let i = 0; i < opt.frames; i++) {
    frameNo = i;
    // Math.random starts each frame from the frame's number: three draws its uuids from it when it first builds
    // something (a shadow map, a depth material), which a cut or a hidden object moves to another frame; the
    // game's own draws (particles) must not move with it
    seed = (0x9e3779b9 ^ Math.imul(i + 1, 0x85ebca6b)) | 0;
    gameT += FRAME_MS;
    clock = Math.max(clock, (i + 1) * CLOCK_MS);
    const path = [];
    if (opt.run || i < opt.warm) {
      for (let k = 0; k < 2 && !sim.p.dead; k++) {
        sim.step(inputs[tick++] ?? PAUSE);
        path.push(sim.p.x, sim.p.y, sim.p.w, sim.p.life);
      }
      walk += 0.6;
    }
    if (sim.p.dead) throw new Error(`the run died at tick ${tick}`);
    if (opt.cats) r.prof.retag();
    rec = {
      i,
      v: ab ? ab.state : null,
      main: 0,
      shadow: 0,
      other: 0,
      h: 0x811c9dc5,
      meshProgs: new Set(),
      flatProgs: new Set(),
      flatKinds: {},
      notFlat: [],
      flat: 0,
      cats: {},
    };
    // what the frame is drawn with: the cuts' switches, the context's methods (nullgl puts its own in their place)
    rec.layers = r.camera.layers.mask;
    rec.sceneVisible = r.scene.visible;
    rec.mwAuto = r.scene.matrixWorldAutoUpdate;
    rec.same = Object.keys(tracked).filter((k) => ctx[k] === (k === 'useProgram' ? wrapped.useProgram : tracked[k]));
    rec.flatLeft = 0; // meshes holding a material of the flat toggle
    r.scene.traverse(
      (o) => o.isMesh && (Array.isArray(o.material) ? o.material : [o.material]).some((m) => String(m?.name).startsWith('flat.')) && rec.flatLeft++,
    );
    const gl0 = glStats.draws;
    track?.take();
    if (track && i === opt.frames - 10) track.mark();
    if (track) track.trace = opt.traceAt === i ? [] : null;
    if (opt.traceAt === i) rec.log = []; // (--trace <frame>: every GL draw of that frame, with its state)
    requestAnimationFrame(() => {
      r.idle = false;
      r.update(FRAME_MS);
      r.follow(sim.p, FRAME_MS);
      r.draw({
        sim,
        time: gameT,
        wtime: sim.t,
        serverNow: DATE0 + Math.floor(gameT),
        fans: null,
        me: { face: -Math.PI / 2, walk, skin: 'classique', squash: 0, frozen: false, path, dashPath: [0], emote: null },
        others: [],
        carrots: [],
        lines: [],
        board: null,
        monthBest: 0,
        playing: true,
        village: 'Test',
        danger: 0,
        moment: null,
        still: false,
      });
    });
    const cb = pending;
    pending = null;
    cb(gameT);
    await new Promise((res) => setTimeout(res, 0)); // between frames: what the page left for later (the category walk)
    const f = rec;
    rec = null;
    f.h >>>= 0;
    f.calls = three.info.render.calls;
    f.gl = glStats.draws - gl0;
    f.meshProgs = f.meshProgs.size;
    f.flatProgs = f.flatProgs.size;
    f.buf = `${canvas.width}x${canvas.height}`;
    if (track) {
      f.reach = track.take();
      [f.gh, f.gd] = track.takeDraws();
    }
    if (track?.trace) f.trace = track.trace;
    frames.push(f);
    if (track && (opt.deepAt || []).includes(i)) deep[i] = track.deep();
  }
  let why = null;
  if (opt.why && track) {
    // who owns each buffer (the attribute whose array was last sent to it), and the uniforms of each program
    const owner = new Map();
    const note = (a, what) => a && owner.set((a.isInterleavedBufferAttribute ? a.data : a).array, what);
    const walk = (root, where) =>
      root.traverse((o) => {
        const tag = `${where} ${r.prof?.catOf(o) || ''} ${o.type}${o.isInstancedMesh ? '(inst)' : ''} "${o.name}" material ${o.material?.type} "${o.material?.name}"`;
        if (o.geometry) (note(o.geometry.index, `${tag} index`), Object.entries(o.geometry.attributes).forEach(([k, a]) => note(a, `${tag} ${k}`)));
        if (o.isInstancedMesh) (note(o.instanceMatrix, `${tag} instanceMatrix`), note(o.instanceColor, `${tag} instanceColor`));
      });
    r.prof?.retag();
    walk(r.scene, 'scene');
    for (const sc of [r.trails?.scene, r.trails?.clearScene]) if (sc) walk(sc, 'trails');
    const d = track.detail();
    why = { bufs: d.bufs.map(([h, src]) => [h, owner.get(src) || `? (${src?.constructor?.name} ${src?.length})`]), progs: d.progs };
  }
  process.send({ why, lines, frames, deep, errors: track ? track.errors : [], ticks: tick, base: Object.keys(base).length });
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
    c.on('exit', (code) =>
      res && code === 0 ? resolve(res) : reject(new Error(`page ${opt.search}${opt.dry ? ' (dry)' : ''} failed, exit ${code}\n${err.slice(-3000)}`)),
    );
  });
}
const perf = (res, tag = '[perf]') =>
  res.lines.filter(([, l]) => l.startsWith(tag + ' ')).map(([i, l]) => ({ frame: i, ...JSON.parse(l.slice(tag.length + 1)) }));
const sum = (o) => Object.values(o || {}).reduce((a, b) => a + b, 0);
const reach = (f, names) => names.reduce((a, n) => a + (f.reach?.[n] || 0), 0);
const DRAWS = ['drawArrays', 'drawElements', 'drawArraysInstanced', 'drawElementsInstanced', 'drawRangeElements'];
const STATES = [
  'enable',
  'disable',
  'depthMask',
  'depthFunc',
  'blendFunc',
  'blendFuncSeparate',
  'viewport',
  'clear',
  'clearColor',
  'colorMask',
  'cullFace',
  'frontFace',
];
const BINDS = ['useProgram', 'bindVertexArray', 'bindBuffer', 'bindTexture', 'activeTexture', 'bindFramebuffer'];
const DEFS = [
  'bufferData',
  'vertexAttribPointer',
  'enableVertexAttribArray',
  'texImage2D',
  'texSubImage2D',
  'texStorage2D',
  'createVertexArray',
  'createBuffer',
  'createTexture',
  'createProgram',
];

/** The checks every alternated case shares. Returns { on, ref, lines, byState } for the case's own checks. */
async function alternate(
  name,
  search,
  {
    states,
    frames = null,
    warm = 60,
    run = false,
    tier = 'low',
    cats = false,
    settle = 0,
    exactGl = true,
    sameCounts = true,
    extra = [],
    bufs = true,
    deep = true,
    shadowPrograms = true,
  },
) {
  // the page ends on the last frame of a window of state "0" (the first window, "0" too, has no flip before it)
  const n = frames ?? 10 + PER_STATE * states.length * Math.max(2, Math.ceil(8 / states.length));
  const deepAt = [n - 1];
  const opt = { search, frames: n, warm, run, tier, cats, deepAt, shadowPrograms };
  const on = await page(opt);
  const ref = await page({ ...opt, dry: true });
  const lines = perf(on);
  assert.ok(lines.length >= states.length * 2, `${name}: ${lines.length} [perf] lines`);
  // the [perf] lines: v, gap, tk, n; the states in a cycle; a window after a flip holds 10 frames, not the 15 left out
  lines.forEach((l, k) => {
    assert.equal(l.v, states[k % states.length], `${name}: window ${k} is state ${l.v}, expected ${states[k % states.length]}`);
    for (const key of ['gap', 'tk', 'n', 'fps', 'js']) assert.ok(key in l, `${name}: [perf] without "${key}"`);
    assert.ok(Number.isFinite(l.gap), `${name}: gap ${l.gap}`);
    if (k > 0) assert.ok(l.n >= 9 && l.n <= 11, `${name}: window ${k} holds ${l.n} frames`);
    if (k > 0) assert.equal(l.frame - lines[k - 1].frame, PER_STATE, `${name}: windows ${k - 1} and ${k} are ${l.frame - lines[k - 1].frame} frames apart`);
    assert.ok(Math.abs(l.tk - (run || l.frame < warm ? 2 : 0)) < 0.35 || (l.frame - 10 < warm && l.frame >= warm), `${name}: window ${k} tk ${l.tk}`);
    assert.ok(Math.abs(l.fps - 1000 / CLOCK_MS) < 0.3, `${name}: fps ${l.fps} (frames of ${CLOCK_MS} ms)`);
  });
  for (const [, l] of on.lines) assert.ok(l.length <= 300, `${name}: a line of ${l.length} characters: ${l.slice(0, 80)}…`);
  assert.deepEqual(perf(on, '[perf-ab]')[0]?.states, states, `${name}: [perf-ab] states`);
  assert.deepEqual(on.errors, [], `${name}: calls a real context would refuse`);
  assert.deepEqual(ref.errors, [], `${name} (dry): calls a real context would refuse`);
  // every frame of state "0" is drawn as the reference draws it (after `settle` frames once back off)
  const byState = {};
  let since = 0; // frames since the state last changed
  let exact = 0;
  on.frames.forEach((f, i) => {
    since = i && on.frames[i - 1].v === f.v ? since + 1 : 0;
    f.since = since;
    f.last = on.frames[i + 1]?.v !== f.v; // (the flip is at the end of this frame)
    (byState[f.v] ||= []).push(f);
    const d = ref.frames[i];
    if (f.v !== '0') return;
    assert.equal(f.same.length, on.base, `${name}: frame ${i} (state 0): context methods still replaced (${f.same})`);
    assert.equal(f.flatLeft, 0, `${name}: frame ${i} (state 0): ${f.flatLeft} meshes still hold a flat material`);
    assert.ok(f.layers === d.layers && f.sceneVisible === d.sceneVisible && f.mwAuto === d.mwAuto, `${name}: frame ${i}: the cut left something`);
    if (since < settle) return;
    if (sameCounts)
      assert.deepEqual(
        [f.main, f.shadow, f.other, f.calls],
        [d.main, d.shadow, d.other, d.calls],
        `${name}: frame ${i} (state 0, ${since} frames after the flip): draw calls main/shadow/other/all`,
      );
    assert.equal(f.h, d.h, `${name}: frame ${i} (state 0, ${since} frames after the flip): the draw log differs from the reference`);
    if (exactGl)
      assert.deepEqual(
        [f.gd, f.gh],
        [d.gd, d.gh],
        `${name}: frame ${i} (state 0, ${since} frames after the flip): the GL draws or the state they are made under differ`,
      );
    exact++;
  });
  assert.ok(exact >= PER_STATE, `${name}: only ${exact} frames compared`);
  if (exactGl && deep) {
    // at the end, every GL object of the reference exists here with the same content (and no other, unless
    // the toggle builds its own: `extra`)
    const a = on.deep[n - 1];
    const b = ref.deep[n - 1];
    for (const kind of Object.keys(b)) {
      // (buffers: the bytes each draw reads are in the frames' hashes; a pool's unused end may hold older data)
      if (kind === 'buf' && !bufs) continue;
      const left = new Map();
      for (const x of a[kind]) left.set(x, (left.get(x) || 0) + 1);
      const missing = b[kind].filter((x) => (left.get(x) ? (left.set(x, left.get(x) - 1), false) : true));
      const more = a[kind].length - (b[kind].length - missing.length);
      assert.ok(
        !missing.length && (extra.includes(kind) || !more),
        `${name}: at the end, ${missing.length} of the reference's ${b[kind].length} ${kind} objects are not found here as they are there (${missing.slice(0, 4)}), ${more} here are not in the reference`,
      );
    }
  }
  return { on, ref, lines, byState, n };
}
const mid = (list) => list.filter((f) => f.since >= 15 && !f.last); // the frames of the profiler's window

const CASES = {
  // A/A: the toggle that does nothing; the profiler's new fields
  async null() {
    const { on, lines } = await alternate('null', '?profil=1&qx=ab:null', { states: ['0', '1'] });
    assert.ok(perf(on, '[perf-caps]').length >= 1, 'no [perf-caps] line');
    const caps = Object.assign({}, ...perf(on, '[perf-caps]'));
    for (const k of ['plat', 'chrome', 'cores', 'mem', 'gpu', 'samples', 'buf', 'ext', 'prec', 'cal']) assert.ok(k in caps, `[perf-caps] without ${k}`);
    assert.equal(perf(on, '[perf-cat]').length, 0, 'category lines without cat=1');
    return `${lines.length} windows, v ${lines.map((l) => l.v).join('')}, [perf-caps] ${JSON.stringify(caps)}`;
  },
  // the profiler alone: draws as a page without it; no v; no category walk
  async profil() {
    const opt = { frames: 120, warm: 60, deepAt: [119] };
    const a = await page({ ...opt, search: '?profil=1' });
    const b = await page({ ...opt, search: '' });
    const lines = perf(a);
    assert.ok(lines.length >= 10 && lines.every((l) => !('v' in l) && 'gap' in l && 'tk' in l && l.n === 10 && !('fin' in l)), 'profil=1: [perf] fields');
    assert.equal(perf(a, '[perf-cat]').length, 0);
    assert.equal(b.lines.length, 0, 'lines without profil');
    // (three's draw list and the GL draws; not the uniforms' values: the trails' clock uniform reads performance.now(),
    // which the fake clock moves at each read, and the profiler reads it)
    a.frames.forEach((f, i) => assert.deepEqual([f.h, f.gd], [b.frames[i].h, b.frames[i].gd], `profil=1: frame ${i} drawn differently`));
    for (const kind of ['buf', 'vao', 'tex', 'fb', 'rb']) assert.deepEqual(a.deep[119][kind], b.deep[119][kind], `profil=1: ${kind} at the end`);
    const c = await page({ ...opt, search: '?profil=1&cat=1' });
    const cats = perf(c, '[perf-cat]');
    assert.ok(cats.filter((l) => l.pass === 'main').length >= 10 && cats.some((l) => l.snowman > 0), 'cat=1: [perf-cat] lines');
    return `${lines.length} windows without v; cat=1: ${cats.length} [perf-cat] lines`;
  },
  // the category walk as a toggle
  async cat() {
    const { on, lines } = await alternate('cat', '?profil=1&qx=ab:cat', { states: ['0', '1'] });
    const cats = perf(on, '[perf-cat]').filter((l) => l.pass === 'main');
    const at = new Set(cats.map((l) => l.frame));
    for (const l of lines)
      assert.equal(at.has(l.frame), l.v === '1', `cat: window at frame ${l.frame} (v ${l.v}) ${at.has(l.frame) ? 'has' : 'lacks'} [perf-cat]`);
    // the walk is inside the window: its frames have their categories (all `other` before it)
    assert.ok(
      cats.every((l) => l.snowman > 5 && l.other < l.snowman),
      `cat: ${JSON.stringify(cats)}`,
    );
    return `[perf-cat] after the "1" windows only, e.g. ${JSON.stringify(cats.at(-1))}`;
  },
  async cut() {
    const states = ['0', 'nodraw', 'nowalk', 'nomw', 'fixed'];
    const { byState, lines, ref } = await alternate('cut', '?profil=1&qx=ab:cut,cut:nodraw|nowalk|nomw|fixed', { states, deep: false }); // (what only the cut frames would have drawn, warm-up samples, is never built: no end comparison)
    for (const s of ['nodraw', 'nowalk', 'fixed']) {
      for (const f of byState[s]) assert.deepEqual([f.main, f.shadow], [0, 0], `cut:${s}: frame ${f.i} draws ${f.main}+${f.shadow}`);
      for (const l of lines.filter((x) => x.v === s)) assert.deepEqual(l.pass.slice(0, 2), [0, 0], `cut:${s}: [perf] pass ${l.pass}`);
    }
    for (const f of byState.nomw) assert.equal(f.main, ref.frames[f.i].main, `cut:nomw: frame ${f.i} draws ${f.main}, reference ${ref.frames[f.i].main}`);
    assert.ok(byState.nodraw.every((f) => f.sceneVisible && f.mwAuto && f.layers !== 1) && byState.nowalk.every((f) => !f.sceneVisible && f.mwAuto));
    assert.ok(byState.nomw.every((f) => f.sceneVisible && !f.mwAuto) && byState.fixed.every((f) => !f.sceneVisible && !f.mwAuto));
    return `main draws per state: ${states.map((s) => `${s} ${byState[s].at(-1).main}`).join(' · ')}; calls ${states.map((s) => byState[s].at(-1).calls).join('/')}`;
  },
  async cutShadows() {
    const { byState } = await alternate('cut (medium)', '?profil=1&qx=ab:cut,cut:nodraw|nowalk', {
      states: ['0', 'nodraw', 'nowalk'],
      tier: 'medium',
      deep: false,
    });
    for (const s of ['nodraw', 'nowalk'])
      for (const f of byState[s]) assert.deepEqual([f.main, f.shadow], [0, 0], `cut:${s} (medium): frame ${f.i} draws ${f.main}+${f.shadow}`);
    return `medium: main/shadow/other ${['0', 'nodraw', 'nowalk'].map((s) => `${s} ${byState[s].at(-1).main}/${byState[s].at(-1).shadow}/${byState[s].at(-1).other}`).join(' · ')}`;
  },
  async finish() {
    const { byState, lines } = await alternate('finish', '?profil=1&qx=ab:finish', { states: ['0', '1'] });
    for (const f of byState['1']) assert.equal(f.reach.finish, 1, `finish: frame ${f.i} calls gl.finish ${f.reach.finish} times`);
    for (const f of byState['0']) assert.equal(f.reach.finish || 0, 0, `finish: frame ${f.i} (off) calls gl.finish`);
    const on = lines.filter((l) => l.v === '1');
    assert.ok(on.length && on.every((l) => Math.abs(l.fin - 0.05) < 0.011), `finish: fin ${on.map((l) => l.fin)} (one fake-clock step, 0.05 ms)`);
    assert.ok(
      lines.filter((l) => l.v === '0' && 'fin' in l).every((l) => l.fin === 0),
      'finish: fin in an off window',
    );
    // not in js[1] nor js[2]: both as in the windows without it (fake clock: 0.05 ms per clock read)
    return `fin ${on[0].fin} ms in the "1" windows (fake clock), js ${JSON.stringify(on[0].js)} vs off ${JSON.stringify(lines.find((l) => l.v === '0' && l.frame > on[0].frame).js)}`;
  },
  async nullgl() {
    const states = ['0', 'all', 'draw', 'uniform', 'buffer', 'state'];
    const { on, byState, ref } = await alternate('nullgl', '?profil=1&qx=ab:nullgl,nullgl:all|draw|uniform|buffer|state', {
      states,
      // not the whole contents of the buffers at the end: after a `buffer` or `all` window the attributes that
      // changed are sent again whole, where the game sends only the points in use (particles: sendFirst). The
      // unused tail of such a pool then differs from the reference; the bytes each draw reads are compared at
      // every state-"0" frame (the GL draw hash).
      bufs: false,
    });
    const out = [];
    for (const s of states) {
      for (const f of byState[s]) {
        const d = ref.frames[f.i];
        // (not the first and last frames of a set: three's reset reaches the context there)
        if (f.last || !f.since) continue;
        assert.deepEqual(
          [f.main, f.shadow, f.other, f.calls],
          [d.main, d.shadow, d.other, d.calls],
          `nullgl:${s}: frame ${f.i}: three's own draw counts changed`,
        );
        assert.equal(f.h, d.h, `nullgl:${s}: frame ${f.i}: three's draw list changed`);
        const none = (names, what) => assert.equal(reach(f, names), 0, `nullgl:${s}: frame ${f.i}: ${reach(f, names)} ${what} reached the context`);
        // in the frames of the profiler's window (the 15 before are left out: there three sends again what was dropped)
        const some = (names, what) =>
          f.since < 15 || assert.equal(reach(f, names), reach(d, names), `nullgl:${s}: frame ${f.i}: ${what} ${reach(f, names)}, reference ${reach(d, names)}`);
        const uniforms = Object.keys({ ...f.reach, ...d.reach }).filter((k) => /^uniform(\d|Matrix)/.test(k));
        if (s === 'all' || s === 'draw') (none(DRAWS, 'draw calls'), assert.equal(f.gl, 0));
        if (s === 'all' || s === 'uniform') none(uniforms, 'uniform uploads');
        if (s === 'all' || s === 'buffer') none(['bufferSubData'], 'bufferSubData');
        if (s === 'all' || s === 'state') none(STATES, 'state calls');
        if (s === 'draw') (some(uniforms, 'uniform uploads'), some(STATES, 'state calls'), some(BINDS, 'binds'), some(['bufferSubData'], 'bufferSubData'));
        if (s === 'uniform') (some(DRAWS, 'draw calls'), some(STATES, 'state calls'), some(['bufferSubData'], 'bufferSubData'));
        if (s === 'buffer') (some(DRAWS, 'draw calls'), some(uniforms, 'uniform uploads'), some(STATES, 'state calls'));
        if (s === 'state') (some(DRAWS, 'draw calls'), some(uniforms, 'uniform uploads'), some(BINDS, 'binds'), some(['bufferSubData'], 'bufferSubData'));
        if (s !== '0') assert.ok(f.same.length < 5, `nullgl:${s}: frame ${f.i}: nothing replaced`);
      }
      const f = mid(byState[s]).at(-1);
      const d = ref.frames[f.i];
      out.push(`${s}: ${sum(f.reach)} calls reach the context (reference ${sum(d.reach)}), three counts ${f.calls} draws`);
    }
    return out.join('\n   ');
  },
  // in a run: new pieces are built during the nulled windows (buffers, vertex arrays, textures, programs)
  async nullglRun() {
    const states = ['0', 'all', 'buffer', 'state'];
    const { on, byState, ref, n } = await alternate('nullgl (run)', '?profil=1&qx=ab:nullgl,nullgl:all|buffer|state', {
      states,
      run: true,
      settle: 1,
      bufs: false,
    });
    let defs = 0;
    for (const f of byState.all) {
      if (f.last || !f.since) continue;
      defs += reach(f, DEFS);
      const d = ref.frames[f.i];
      for (const k of DEFS)
        assert.equal(f.reach[k] || 0, d.reach[k] || 0, `nullgl:all (run): frame ${f.i}: ${k} ${f.reach[k] || 0}, reference ${d.reach[k] || 0}`);
    }
    assert.ok(defs > 50, `nullgl (run): only ${defs} defining calls during the "all" windows: the case does not test them`);
    return `${n} frames of a run: ${defs} defining calls (new buffers, vertex arrays, textures, programs) made during the "all" windows, each as in the reference; all GL objects equal at the end`;
  },
  async flat() {
    const { on, byState, ref } = await alternate('flat', '?profil=1&qx=ab:flat', { states: ['0', '1'], extra: ['prog', 'vao'] });
    for (const f of byState['1']) {
      const d = ref.frames[f.i];
      assert.deepEqual(
        [f.main, f.shadow, f.other, f.calls],
        [d.main, d.shadow, d.other, d.calls],
        `flat: frame ${f.i}: draw calls main/shadow/other/all, reference ${[d.main, d.shadow, d.other, d.calls]}`,
      );
      assert.equal(f.gl, d.gl, `flat: frame ${f.i}: GL draws`);
      assert.ok(f.flatProgs <= 6, `flat: frame ${f.i}: ${f.flatProgs} programs on the flat meshes`);
    }
    // a frozen frame: every mesh is flat, on a handful of programs
    const f = mid(byState['1']).at(-1);
    const d = ref.frames[f.i];
    assert.deepEqual(f.notFlat, [], 'flat: meshes not flat on a frozen frame');
    assert.ok(f.meshProgs <= 6, `flat: ${f.meshProgs} programs on the meshes`);
    assert.ok(f.flat >= f.main * 0.7, `flat: only ${f.flat} of ${f.main} main draws are flat`);
    const info = perf(on, '[perf-flat]');
    assert.ok(info.some((l) => l.on === 1 && l.n > 50) && info.filter((l) => l.on === 0).every((l) => l.lost === 0), `flat: ${JSON.stringify(info)}`);
    const sw = (x) => x.reach.useProgram || 0;
    return `${f.main} main draws (reference ${d.main}), ${f.flat} of them flat ${JSON.stringify(f.flatKinds)}, mesh programs ${f.meshProgs} (reference ${d.meshProgs}), useProgram ${sw(f)} (reference ${sw(d)}), uniform uploads ${Object.entries(
      f.reach,
    )
      .filter(([k]) => /^uniform/.test(k))
      .reduce((a, [, v]) => a + v, 0)} (reference ${Object.entries(d.reach)
      .filter(([k]) => /^uniform/.test(k))
      .reduce((a, [, v]) => a + v, 0)}); ${JSON.stringify(info.slice(0, 2))}`;
  },
  async flatMedium() {
    const { byState, ref } = await alternate('flat (medium, run)', '?profil=1&qx=ab:flat', {
      states: ['0', '1'],
      tier: 'medium',
      run: true,
      settle: 1,
      // With shadows, three draws most shadow casters with ONE depth material, and keeps the program that material
      // was last given unless the next object differs by instancing, instance colours, skinning or morphs: which
      // variant a shadow draw gets depends on what was drawn before. While flat is on, the objects whose own
      // material asks for its own depth variant (a map with alphaTest) use the shared one instead: after it, a
      // shadow draw may keep another variant of the depth program than in the reference (same draw, same object).
      // So here: three's draw list without the shadow draws' programs, and no GL comparison.
      shadowPrograms: false,
      exactGl: false,
    });
    for (const f of byState['1']) {
      const d = ref.frames[f.i];
      assert.deepEqual(
        [f.main, f.shadow, f.calls],
        [d.main, d.shadow, d.calls],
        `flat (medium): frame ${f.i}: draw calls main/shadow/all, reference ${[d.main, d.shadow, d.calls]}`,
      );
    }
    const f = byState['1'].at(-1);
    return `medium, in a run: ${f.main}+${f.shadow} draws as the reference, ${f.flat} flat (new objects wait for the next window), mesh programs ${f.meshProgs} (reference ${ref.frames[f.i].meshProgs})`;
  },
  async hide() {
    const states = ['0', 'cars', 'snowman', 'particles+balls+splashes', 'tp', 'nosuch'];
    const { on, byState, ref } = await alternate('hide', `?profil=1&qx=ab:hide,hide:${states.slice(1).join('|')}`, {
      states,
      cats: true,
      warm: 100,
      bufs: false,
    });
    const out = [];
    for (const s of states.slice(1)) {
      const gone = s.split('+');
      for (const f of byState[s]) {
        const d = ref.frames[f.i];
        const cats = new Set([...Object.keys(f.cats), ...Object.keys(d.cats)]);
        for (const c of cats) {
          if (gone.includes(c)) assert.equal(f.cats[c] || 0, 0, `hide:${s}: frame ${f.i}: ${f.cats[c]} draws of ${c}`);
          else if (s !== 'tp')
            assert.equal(f.cats[c] || 0, d.cats[c] || 0, `hide:${s}: frame ${f.i}: ${c} draws ${f.cats[c] || 0}, reference ${d.cats[c] || 0}`);
        }
        if (s === 'nosuch') assert.equal(f.h, d.h, `hide:nosuch: frame ${f.i} drawn differently`);
      }
      const f = byState[s].at(-1);
      const d = ref.frames[f.i];
      const was = gone.reduce((a, c) => a + (d.cats[c] || 0), 0);
      if (s !== 'nosuch' && s !== 'tp') assert.ok(was > 0, `hide:${s}: the reference draws none of it: the case tests nothing`);
      if (s === 'tp') assert.ok(f.main < d.main, 'hide:tp: nothing hidden');
      out.push(`${s}: ${f.main} main draws (reference ${d.main}${s === 'tp' || s === 'nosuch' ? '' : `, of which ${was} ${s}`})`);
    }
    const info = perf(on, '[perf-hide]');
    assert.ok(info.find((l) => l.v === 'cars').n > 0 && info.find((l) => l.v === 'nosuch').n === 0, `hide: ${JSON.stringify(info)}`);
    return out.join(' · ') + `\n   ${JSON.stringify(info.slice(0, 5))}`;
  },
  // a field of the quality preset alternated (no registered toggle of that name)
  async preset() {
    const { byState, lines, on } = await alternate('preset', '?profil=1&qx=ab:pixel,pixel:0.5|1', { states: ['0', '0.5', '1'], exactGl: false, settle: 1 });
    // (the canvas' size: the fake context's drawing buffer does not follow it)
    const px = (s) => [...new Set(lines.filter((l) => l.v === s).map((l) => `${l.px} ${mid(byState[s]).at(-1).buf}`))];
    assert.deepEqual([px('0'), px('0.5'), px('1')], [['0.75 450x675'], ['0.5 300x450'], ['1 600x900']]);
    assert.equal(perf(on, '[perf-ab]')[0].kind, 'preset');
    assert.ok(byState['0.5'].length > 0);
    return `px/buf per state: 0 → ${px('0')}, 0.5 → ${px('0.5')}, 1 → ${px('1')}`;
  },
  // the toggles given for the whole page (no alternation)
  async statics() {
    const opt = { frames: 100, warm: 60 };
    const ref = await page({ ...opt, search: '?profil=1' });
    const out = [];
    const a = await page({ ...opt, search: '?profil=1&qx=cut:nodraw' });
    assert.ok(a.frames.slice(5).every((f) => f.main === 0 && f.shadow === 0) && perf(a).every((l) => !('v' in l)), 'qx=cut:nodraw');
    out.push('cut:nodraw 0 main draws on every frame');
    const b = await page({ ...opt, search: '?profil=1&qx=finish:1' });
    assert.ok(perf(b).length && perf(b).every((l) => Math.abs(l.fin - 0.05) < 0.011), `qx=finish:1: fin ${perf(b).map((l) => l.fin)}`);
    b.frames.forEach((f, i) => assert.equal(f.h, ref.frames[i].h, `qx=finish:1: frame ${i} drawn differently`));
    out.push('finish:1 fin in every window, same picture');
    const c = await page({ ...opt, search: '?profil=1&qx=nullgl:draw' });
    assert.ok(
      c.frames.slice(5).every((f) => f.gl === 0 && f.calls === ref.frames[f.i].calls),
      'qx=nullgl:draw',
    );
    out.push('nullgl:draw no GL draw, three counts as the reference');
    const d = await page({ ...opt, search: '?profil=1&qx=flat:1' });
    const last = d.frames.at(-1);
    assert.ok(
      last.flat >= last.main * 0.7 && last.main === ref.frames.at(-1).main,
      `qx=flat:1: ${last.flat} flat of ${last.main} (reference ${ref.frames.at(-1).main})`,
    );
    out.push(`flat:1 ${last.flat} of ${last.main} main draws flat (new objects taken in at each window)`);
    const e = await page({ ...opt, search: '?profil=1&qx=hide:snowman', cats: true });
    const f = await page({ ...opt, search: '?profil=1', cats: true });
    assert.ok(!e.frames.at(-1).cats.snowman && f.frames.at(-1).cats.snowman > 0, 'qx=hide:snowman');
    out.push(`hide:snowman ${f.frames.at(-1).cats.snowman} snowman draws gone`);
    const g = await page({ ...opt, search: '?qx=hide:snowman,finish:1', cats: false });
    assert.equal(perf(g).length, 0);
    out.push('without profil: no line, no throw');
    return out.join(' · ');
  },
};

if (process.argv[2] === '--child') await child(JSON.parse(process.argv[3]));
else if (process.argv[2] === '--why') {
  // node test/study/ab-check.mjs --why '<search>' <frames> [run]: at the end, the buffers and uniforms that differ from the dry page
  const [search, frames, run] = [process.argv[3], Number(process.argv[4]), process.argv[5] === 'run'];
  const opt = { search, frames, warm: 60, run, why: true };
  const a = (await page(opt)).why;
  const b = (await page({ ...opt, dry: true })).why;
  const count = (list) => list.reduce((m, [h]) => m.set(h, (m.get(h) || 0) + 1), new Map());
  const [ca, cb] = [count(a.bufs), count(b.bufs)];
  for (const [h, who] of a.bufs) if ((cb.get(h) || 0) < ca.get(h)) console.log(`buffer here only  ${h}  ${who}`);
  for (const [h, who] of b.bufs) if ((ca.get(h) || 0) < cb.get(h)) console.log(`buffer dry only   ${h}  ${who}`);
  const byKey = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k.split(':')[0], v]));
  const [pa, pb] = [byKey(a.progs), byKey(b.progs)];
  for (const k of Object.keys(pb)) for (const n of Object.keys(pb[k])) if (pa[k] && pa[k][n] !== pb[k][n]) console.log(`program ${k}: uniform ${n} differs`);
} else if (process.argv[2] === '--trace') {
  // node test/study/ab-check.mjs --trace <frame> '<search>' <frames> [run] [tier]: the draws of one frame (three's, then the GL's), as given and dry, where they differ
  // (a last argument: another address to compare with, instead of the dry page)
  const [frame, search, frames, run, tier, other] = [
    Number(process.argv[3]),
    process.argv[4],
    Number(process.argv[5]),
    process.argv[6] === 'run',
    process.argv[7] || 'low',
    process.argv[8],
  ];
  const opt = { search, frames, warm: 60, run, tier, traceAt: frame };
  const fa = (await page(opt)).frames[frame];
  const fb = (await page(other === undefined ? { ...opt, dry: true } : { ...opt, search: other })).frames[frame];
  for (const [what, a, b] of [
    ['three draw', fa.log, fb.log],
    ['GL draw', fa.trace, fb.trace],
  ]) {
    console.log(`${what}s: ${a.length}, dry ${b.length}`);
    for (let i = 0; i < Math.max(a.length, b.length); i++) if (a[i] !== b[i]) console.log(`${what} ${i}\n  here ${a[i]}\n  dry  ${b[i]}`);
  }
} else if (process.argv.includes('--list')) console.log(Object.keys(CASES).join('\n'));
else {
  const want = process.argv.slice(2).filter((a) => !a.startsWith('--'));
  const names = Object.keys(CASES).filter((n) => !want.length || want.some((w) => n.toLowerCase().includes(w.toLowerCase())));
  let failed = 0;
  for (const n of names) {
    const t0 = Date.now();
    try {
      const said = await CASES[n]();
      console.log(`ok ${n} (${((Date.now() - t0) / 1000).toFixed(1)} s)\n   ${said}`);
    } catch (e) {
      failed++;
      console.log(
        `FAILED ${n} (${((Date.now() - t0) / 1000).toFixed(1)} s)\n   ${String(e.message || e)
          .split('\n')
          .slice(0, 12)
          .join('\n   ')}`,
      );
    }
  }
  console.log(failed ? `\n${failed} of ${names.length} cases failed` : `\nall ${names.length} cases pass`);
  process.exit(failed ? 1 : 0);
}
