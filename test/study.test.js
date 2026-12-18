// The perf study flags (render3d/study.js) and the profiler's pure parts (render3d/profiler.js): without any
// flag everything has its neutral value, and every console line fits what the jeux test lab keeps (300 chars).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseQx, parseStudy, parseRejoue, takeAb, STUDY, STUDY_KEYS, SF } from '../game/src/render3d/study.js';
import {
  registerToggle,
  setToggle,
  getToggle,
  refreshToggles,
  makeAb,
  stateLabel,
  windowHooks,
  mixToggle,
  toggleNames,
} from '../game/src/render3d/study-ab.js';
import { Jobs } from '../game/src/render3d/jobs.js';
import { SH, PRE, onFrame, onFrameEnd } from '../game/src/app/study-hooks.js';
import { installRunStudy } from '../game/src/app/study-run.js';
import { RUNS as REPLAY_RUNS } from '../game/src/app/study-replay-data.js';
import { decodeRle, RULES } from '../game/src/sim/sim.js';
import {
  attachProfiler,
  quantile,
  fitLines,
  perFrame,
  perfLine,
  panelText,
  fieldCategory,
  manCategory,
  hazardCategory,
  zoneCategory,
} from '../game/src/render3d/profiler.js';

test('no flag: neutral values', () => {
  const none = { profil: false, glcount: false, banc: 1, hold: false, qx: null, fige: Infinity, q: null, cat: false, ab: null, rejoue: null };
  assert.deepEqual(parseStudy(''), none);
  assert.deepEqual(parseStudy('?online=localhost:8787&room=ABCD&lang=en'), none);
  assert.deepEqual({ ...STUDY }, none); // node: no location
  assert.ok(Object.isFrozen(STUDY));
});

test('qx: numbers, booleans, strings, empty values', () => {
  assert.equal(parseQx(''), null);
  assert.equal(parseQx(null), null);
  assert.equal(parseQx(','), null);
  assert.deepEqual(parseQx('shadows:0,pixel:1.25,glints:false,bloom:true,light:mild,msaa:8'), {
    shadows: 0,
    pixel: 1.25,
    glints: false,
    bloom: true,
    light: 'mild',
    msaa: 8,
  });
  assert.deepEqual(parseQx('light:,fogBanks'), { light: '', fogBanks: true }); // `key:` is '', a bare key true
  assert.deepEqual(parseQx(' shadows : 1024 , newToggle:1 '), { shadows: 1024, newToggle: 1 }); // unknown keys kept
  assert.deepEqual(parseQx('a:1:2'), { a: '1:2' }); // the value is all after the first ':'
  assert.deepEqual(parseQx('__proto__:1,constructor:2,ok:3'), { ok: 3 });
  assert.equal(Object.getPrototypeOf(parseQx('x:1')), Object.prototype);
  // as the address gives it
  assert.deepEqual(parseStudy('?qx=shadows%3A0%2Clight%3A').qx, { shadows: 0, light: '' });
});

test('flags', () => {
  const s = parseStudy('?profil=1&glcount=1&banc=4&fige=600&q=high&qx=shadows:0');
  assert.deepEqual(s, { profil: true, glcount: true, banc: 4, hold: true, qx: { shadows: 0 }, fige: 600, q: 'high', cat: false, ab: null, rejoue: null });
  assert.equal(parseStudy('?glcount=1').glcount, false); // only with profil
  assert.equal(parseStudy('?profil=0').profil, false);
  assert.equal(parseStudy('?profil').profil, false);
  // banc: 1..16, and any banc holds the adaptation (banc=1: one picture, the level and resolution stay)
  for (const [v, n] of [
    ['1', 1],
    ['0', 1],
    ['x', 1],
    ['', 1],
    ['2.7', 2],
    ['99', 16],
    ['-3', 1],
  ]) {
    const b = parseStudy(`?banc=${v}`);
    assert.equal(b.banc, n, v);
    assert.equal(b.hold, true, v);
  }
  // fige: a tick count, else never
  for (const [v, n] of [
    ['0', 0],
    ['600', 600],
    ['', Infinity],
    ['-1', Infinity],
    ['1e3', Infinity],
    ['abc', Infinity],
  ])
    assert.equal(parseStudy(`?fige=${v}`).fige, n, v);
});

test('profiler: quantiles and means per frame', () => {
  const s = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
  assert.equal(quantile([], 0.5), 0);
  assert.equal(quantile(s, 0), 1);
  assert.equal(quantile(s, 1), 10);
  assert.equal(quantile(s, 0.5), 6);
  assert.equal(quantile(s, 0.95), 10);
  const m = perFrame(
    new Map([
      ['decor', 80],
      ['cars', 200],
      ['none', 0],
    ]),
    20,
  );
  assert.deepEqual(Object.entries(m), [
    ['cars', 10],
    ['decor', 4],
  ]);
});

test('profiler: categories', () => {
  assert.equal(fieldCategory('faune'), 'fauna');
  assert.equal(fieldCategory('carFleet'), 'cars');
  assert.equal(fieldCategory('flakeFleet'), 'gold');
  assert.equal(fieldCategory('somethingNew'), 'somethingNew'); // a field not listed: its own name
  assert.equal(manCategory('me', {}), 'snowman');
  assert.equal(manCategory('best', { echo: true }), 'echoes');
  assert.equal(manCategory('u42', { echo: false }), 'players');
  assert.equal(hazardCategory({ bear: {} }), 'grizzly');
  assert.equal(hazardCategory({ body: {}, beam: {} }), 'ufo');
  assert.equal(hazardCategory({ root: {} }), 'hazards');
  assert.equal(zoneCategory({ root: {}, peds: null }), 'crossroads');
  assert.equal(zoneCategory({ root: {} }), 'zones');
});

test('profiler: console lines fit 300 characters', () => {
  // the longest [perf] line: big numbers everywhere
  const s = {
    t: 12345.6,
    m: 'pause',
    tick: 71999,
    q: 'medium',
    auto: 1,
    px: 1.13,
    scale: 0.51,
    buf: '3840x2160',
    mpx: 8.29,
    banc: 16,
    fps: 119.9,
    ft: [16.7, 133.3, 1999.9],
    js: [12.34, 23.45, 34.56, 99.99],
    calls: 12345,
    ktri: 1234.5,
    pass: [9999, 9999, 999, 999],
    progs: 123,
    sw: 9999,
    tex: 1234,
    geo: 12345,
  };
  assert.ok(perfLine(s).length <= 300, perfLine(s).length);
  // with the study branch's fields (v, n, gap, tk, fin; an alternated line has no mpx, tex, geo): a usual line keeps every field…
  const usual = {
    t: 161.2,
    v: 'pines+crowd+fences',
    m: 'run',
    tick: 1300,
    q: 'low',
    auto: 0,
    px: 0.75,
    scale: 1,
    buf: '418x234',
    n: 132,
    fps: 55.8,
    ft: [17, 24.1, 58.3],
    js: [1.37, 2.85, 10.42, 14.91],
    gap: 3.02,
    tk: 0,
    fin: 2.31,
    calls: 78,
    ktri: 81.2,
    pass: [76, 0, 0, 2],
    progs: 61,
    sw: 39,
  };
  assert.ok(perfLine(usual).length <= 280, perfLine(usual).length);
  assert.deepEqual(JSON.parse(perfLine(usual).slice(7)), usual);
  // …and the longest drops what can be found again rather than be cut by the lab (a cut line is not JSON)
  const long = { ...s, v: 'particles+balls+splashes', n: 299, gap: 1999.99, tk: 12.34, fin: 99.99 };
  assert.ok(`[perf] ${JSON.stringify(long)}`.length > 300);
  const kept = JSON.parse(perfLine(long).slice(7));
  assert.ok(perfLine(long).length <= 300, perfLine(long).length);
  for (const k of ['t', 'v', 'n', 'fps', 'ft', 'js', 'gap', 'tk', 'fin', 'calls', 'pass', 'sw', 'buf']) assert.deepEqual(kept[k], long[k], k);
  assert.equal(kept.mpx, undefined);
  assert.equal(kept.auto, 1); // (known: kept)
  // categories over several lines when they don't fit one, each a JSON object with its pass
  const cats = {};
  for (let i = 0; i < 60; i++) cats[`category${i}`] = 100 + i + 0.5;
  const lines = fitLines('[perf-cat]', { pass: 'main' }, cats);
  assert.ok(lines.length > 1);
  const back = {};
  for (const l of lines) {
    assert.ok(l.length <= 300, l.length);
    assert.ok(l.startsWith('[perf-cat] '));
    const o = JSON.parse(l.slice('[perf-cat] '.length));
    assert.equal(o.pass, 'main');
    delete o.pass;
    Object.assign(back, o);
  }
  assert.deepEqual(back, cats);
  assert.deepEqual(fitLines('[perf-cat]', { pass: 'shadow' }, {}), ['[perf-cat] {"pass":"shadow"}']);
  const text = panelText(s, { cars: 10, decor: 4 }, {});
  assert.match(text, /medium auto px 1.13 ×0.51 3840x2160 8.29 Mpx banc 16/);
  assert.match(text, /main: cars 10 · decor 4/);
});

test('ab: one toggle alternated, its states from its own qx value', () => {
  // a bare toggle: off, on
  let s = parseStudy('?profil=1&qx=ab:progSort');
  assert.deepEqual(s.ab, { name: 'progSort', values: [true] });
  assert.deepEqual(s.qx, {}); // an object even when empty: the preset is then a copy the alternation may write
  assert.equal(s.hold, true); // the quality adaptation is held, as with banc: it would answer each state's frame times
  // a cycle: the toggle's own values, and the key leaves the preset
  s = parseStudy('?profil=1&qx=ab:cut,cut:nodraw|nowalk|nomw,shadows:0');
  assert.deepEqual(s.ab, { name: 'cut', values: ['nodraw', 'nowalk', 'nomw'] });
  assert.deepEqual(s.qx, { shadows: 0 });
  assert.deepEqual(parseStudy('?qx=ab:pixel,pixel:0.75|1|1.25').ab, { name: 'pixel', values: [0.75, 1, 1.25] });
  assert.deepEqual(parseStudy('?qx=ab:cap,cap:30').ab, { name: 'cap', values: [30] });
  // `+` in an address is a space: one state of several categories keeps its `+`
  assert.deepEqual(parseStudy('?qx=ab:hide,hide:cars|particles+balls+splashes').ab, { name: 'hide', values: ['cars', 'particles+balls+splashes'] });
  assert.deepEqual(parseStudy('?qx=ab:hide,hide:cars%7Ctp').ab.values, ['cars', 'tp']);
  // not an alternation
  for (const q of ['ab', 'ab:', 'ab:1', 'ab:true', 'ab:__proto__', 'ab:constructor']) assert.equal(parseStudy(`?qx=${q}`).ab, null, q);
  assert.equal(parseStudy('?qx=ab:1').qx, null);
  assert.deepEqual(parseStudy('?qx=ab:1,shadows:0').qx, { shadows: 0 });
  assert.equal(takeAb(null), null);
  // cat: only with the profiler
  assert.equal(parseStudy('?profil=1&cat=1').cat, true);
  assert.equal(parseStudy('?cat=1').cat, false);
  assert.deepEqual(['0', '1', 'nodraw', '0.75'], [false, true, 'nodraw', 0.75].map(stateLabel));
});

test('the toggles: registered, set, put back, alternated', () => {
  const log = [];
  const t = registerToggle({ name: 't-test', set: (v) => log.push(v), refresh: () => log.push('refresh') }, { 't-test': 'a', other: 1 });
  assert.deepEqual(log, ['a']); // the address gives its key: on when it registers
  assert.equal(t.value, 'a');
  assert.equal(refreshToggles(), true);
  assert.equal(refreshToggles('t-test'), false);
  setToggle('t-test', false);
  assert.equal(refreshToggles(), false); // off: nothing to refresh
  assert.equal(setToggle('nobody', 1), false);
  for (const off of [0, '', false, null, undefined]) (setToggle('t-test', off), assert.equal(getToggle('t-test').value, false));
  assert.deepEqual(log, ['a', 'refresh', false, false, false, false, false, false]);
  // a toggle that throws does not take the page down
  registerToggle({
    name: 't-bad',
    set() {
      throw new Error('no');
    },
  });
  const warn = console.warn;
  console.warn = () => {};
  assert.equal(setToggle('t-bad', 1), true);
  console.warn = warn;
  // the alternation: "0", each value, "0" again; the toggle found at the first flip
  log.length = 0;
  const lines = [];
  const ab = makeAb({ name: 't-test', values: ['x', 2] }, {}, (l) => lines.push(l));
  assert.equal(ab.state, '0');
  assert.deepEqual([ab.flip(), ab.flip(), ab.flip(), ab.flip()], ['x', '2', '0', 'x']);
  assert.deepEqual(log, ['x', 2, false, 'x']);
  assert.deepEqual(lines, ['[perf-ab] {"ab":"t-test","states":["0","x","2"],"kind":"toggle"}']);
  assert.equal(makeAb(null, {}), null);
  // a name nobody registered: a field of the renderer's preset, put back as it was
  const r = { q: { pixel: 0.75 }, resized: 0, resize: () => r.resized++ };
  const px = makeAb({ name: 'pixel', values: [1] }, r, () => {});
  (px.flip(), assert.deepEqual(r.q, { pixel: 1 }));
  (px.flip(), assert.deepEqual(r.q, { pixel: 0.75 }));
  const extra = makeAb({ name: 'trailEvery', values: [2] }, r, () => {});
  (extra.flip(), assert.deepEqual(r.q, { pixel: 0.75, trailEvery: 2 }));
  (extra.flip(), assert.deepEqual(r.q, { pixel: 0.75 })); // (the key was not there: gone again)
  assert.equal(r.resized, 4);
  setToggle('t-test', false);
});

test('the study keys: every flag, left out of shared links', () => {
  const all = `?${STUDY_KEYS.map((k) => `${k}=1`).join('&')}`;
  const s = parseStudy(all);
  assert.deepEqual(
    Object.keys(s)
      .filter((k) => k !== 'hold' && k !== 'ab') // (ab: read from qx)
      .sort(),
    [...STUDY_KEYS].sort(),
  );
  // what app/online-ui.js roomLink does with them
  const u = new URL(`https://example.org/bonhomme/${all}&room=ABCD&lang=fr`);
  for (const k of STUDY_KEYS) u.searchParams.delete(k);
  assert.equal(u.search, '?room=ABCD&lang=fr');
});

// a renderer reduced to what the profiler touches: a field-held mesh, one no field holds (as the start line)
function fakeRenderer() {
  const info = { autoReset: true, render: { calls: 0, triangles: 0 }, memory: { textures: 1, geometries: 2 }, programs: [] };
  info.reset = () => ((info.render.calls = 0), (info.render.triangles = 0));
  const ctx = { drawingBufferWidth: 300, drawingBufferHeight: 200, useProgram() {} };
  const scene = { isObject3D: true, parent: null };
  const held = { isObject3D: true, parent: scene };
  const loose = { isObject3D: true, parent: scene };
  const gl = {
    info,
    getContext: () => ctx,
    getPixelRatio: () => 1,
    renderBufferDirect(cam, sc) {
      info.render.calls++;
      info.render.triangles += 2;
    },
    render(sc, cam) {
      ctx.useProgram(1);
      for (const o of [held, loose]) this.renderBufferDirect(cam, sc, null, null, o);
      this.renderBufferDirect(cam, null, null, null, held); // its shadow
    },
  };
  const r = { scene, gl, pines: held, quality: 'medium', draw: () => gl.render(scene, null) };
  return { r, held, loose };
}

test('profiler on a fake renderer: counts by pass and category, one walk for an unheld object', () => {
  const { r } = fakeRenderer();
  let t = 1000;
  let walks = 0;
  const lines = [];
  attachProfiler(r, { cat: true, caps: false, now: () => t, idle: (f) => (walks++, f()), log: (l) => lines.push(l) });
  for (let i = 0; i < 300; i++) ((t += 16), r.draw({ playing: true, sim: { tick: i } }));
  // before: the unheld mesh asked for a walk every 250 ms (~19 over 4.8 s); now one, plus one per window
  assert.ok(walks <= 3, `walks ${walks}`);
  const perf = lines.filter((l) => l.startsWith('[perf] ')).map((l) => JSON.parse(l.slice(7)));
  const cats = lines.filter((l) => l.startsWith('[perf-cat] ')).map((l) => JSON.parse(l.slice(11)));
  assert.ok(perf.length >= 1);
  assert.equal(perf[0].calls, 3);
  assert.deepEqual(perf[0].pass, [2, 1, 0, 0]);
  assert.equal(perf[0].sw, 1);
  assert.equal(perf[0].m, 'run');
  const main = cats.find((c) => c.pass === 'main');
  const shadow = cats.find((c) => c.pass === 'shadow');
  assert.equal(main.pines, 1);
  assert.equal(main.other, 1);
  assert.deepEqual(shadow, { pass: 'shadow', pines: 1 });
  for (const l of lines) assert.ok(l.length <= 300);
});

test('profiler: no category walk without cat; gap, tk and n; an alternated window leaves out the frames after a flip', () => {
  const { r } = fakeRenderer();
  let t = 1000;
  let walks = 0;
  let lines = [];
  attachProfiler(r, { caps: false, now: () => t, idle: (f) => (walks++, f()), log: (l) => lines.push(l) });
  const sim = { tick: 0 };
  for (let i = 0; i < 400; i++) ((t += 20), (sim.tick += 2), r.draw({ playing: true, sim }));
  assert.equal(walks, 0);
  assert.equal(lines.filter((l) => l.startsWith('[perf-cat]')).length, 0);
  let perf = lines.filter((l) => l.startsWith('[perf] ')).map((l) => JSON.parse(l.slice(7)));
  assert.equal(perf.length, 3);
  for (const p of perf) {
    assert.equal('v' in p, false);
    assert.equal('fin' in p, false);
    assert.equal('ref' in p, false);
    assert.equal(p.tk, p === perf[0] ? 1.98 : 2); // (the very first frame has no tick before it)
    assert.equal(p.gap, 20); // frames 20 ms apart, a frame callback of 0 ms on this clock
    assert.equal(p.fps, 50);
    assert.deepEqual(p.pass, [2, 1, 0, 0]);
  }
  assert.deepEqual(
    perf.map((p) => p.n),
    [125, 125, 125],
  );

  // alternated: 15 frames left out after each flip, the window still 2.5 s of frames of one state
  const b = fakeRenderer().r;
  const states = [];
  registerToggle({ name: 't-ab', set: (v) => states.push(v) });
  lines = [];
  t = 1000;
  b.studyFin = 0;
  attachProfiler(b, { caps: false, ab: { name: 't-ab', values: ['on'] }, now: () => t, idle: () => {}, log: (l) => lines.push(l) });
  for (let i = 0; i < 600; i++) {
    t += 20;
    if (states.at(-1) === 'on') b.studyFin += 1.5; // (as qx=finish does while on)
    b.draw({ playing: true, sim });
    if (i === 300) b.studyRef = [0, 0]; // (qx=busy, set from there on)
    if (b.studyRef) ((b.studyRef[0] += 6), (b.studyRef[1] += 3000)); // 6 ms spun over 3000 lots of 100 products
  }
  perf = lines.filter((l) => l.startsWith('[perf] ')).map((l) => JSON.parse(l.slice(7)));
  assert.deepEqual(
    perf.map((p) => p.v),
    ['0', 'on', '0', 'on'],
  );
  assert.deepEqual(states, ['on', false, 'on', false]);
  assert.deepEqual(
    perf.map((p) => p.n),
    [125, 125, 125, 125],
  );
  // each window ends 125 + 15 frames after the one before
  assert.deepEqual(
    perf.map((p) => p.t),
    [3.5, 6.3, 9.1, 11.9],
  );
  for (const p of perf) (assert.equal(p.fps, 50), assert.equal('mpx' in p || 'tex' in p || 'geo' in p, false));
  // fin: its own field, not in js[1]
  assert.deepEqual(
    perf.map((p) => p.fin),
    [undefined, 1.5, 0, 1.5],
  );
  // ref (qx=busy): ms per 100 000 products of the padding, over the window's frames
  assert.deepEqual(
    perf.map((p) => p.ref),
    [undefined, undefined, 2, 2],
  );
  for (const p of perf) assert.equal(p.js[1], p.fin ? -1.5 : 0); // (this clock stands still during a frame: only the part taken out shows)
  for (const l of lines) assert.ok(l.length <= 300);
});

test('rejoue: a run, a run from a tick, a range of ticks', () => {
  assert.equal(parseRejoue(''), null);
  assert.equal(parseRejoue(null), null);
  for (const bad of ['1', 'C', 'a', 'A:', 'A:x', 'A:10-', 'A:20-10', 'A:10-10', 'AB', 'A:123456', '__proto__']) assert.equal(parseRejoue(bad), null, bad);
  assert.deepEqual(parseRejoue('A'), { run: 'A', from: null, to: null });
  assert.deepEqual(parseRejoue('B:1800'), { run: 'B', from: 1800, to: null });
  assert.deepEqual(parseRejoue('A:2200-2380'), { run: 'A', from: 2200, to: 2380 });
  const s = parseStudy('?profil=1&q=low&rejoue=A:2200-2380&fige=2300&qx=ab:hide,hide:cannons|zones,noHud:all,preSplit:1,hitch:1,falls:60');
  assert.deepEqual(s.rejoue, { run: 'A', from: 2200, to: 2380 });
  assert.equal(s.fige, 2300);
  assert.deepEqual(s.ab, { name: 'hide', values: ['cannons', 'zones'] });
  assert.deepEqual(s.qx, { noHud: 'all', preSplit: 1, hitch: 1, falls: 60 });
  // a replay does not hold the quality by itself (?q= or ?banc= do), and is left out of a shared link with the rest
  assert.equal(parseStudy('?rejoue=A').hold, false);
  assert.ok(STUDY_KEYS.includes('rejoue'));
  const u = new URL('https://example.org/bonhomme/?profil=1&rejoue=B:100-200&fige=150&qx=noHud:all,hitch:1,ab:noIdle&room=ABCD&period=daily');
  for (const k of STUDY_KEYS) u.searchParams.delete(k);
  assert.equal(u.search, '?room=ABCD&period=daily');
});

test("rejoue: the recorded runs are the bench's, played to the end", async () => {
  const { botRun } = await import('./lib/determinism.js');
  const { RUNS } = await import('./lib/bench-runs.js');
  assert.deepEqual(Object.keys(REPLAY_RUNS), Object.keys(RUNS));
  for (const [id, run] of Object.entries(RUNS)) {
    const rec = REPLAY_RUNS[id];
    assert.deepEqual([rec.seed, rec.startTick, rec.rules], [run.seed, run.startTick, RULES], `${id}: generate again (node test/study/gen-replay.mjs)`);
    const inputs = decodeRle(rec.rle, [], rec.ticks);
    assert.equal(inputs.length, rec.ticks);
    // what the bench feeds its situations (it records up to the last tick it draws: 2380, 1960) is the start of it
    const bench = botRun(run.seed, { ...run, ticks: 2400, record: true });
    assert.deepEqual(inputs.slice(0, bench.inputs.length), bench.inputs, `${id}: not the bench's inputs: node test/study/gen-replay.mjs`);
    assert.ok(rec.dead && rec.ticks > 2400, `${id}: ${rec.ticks} ticks`);
  }
  assert.match(REPLAY_RUNS.A.seed, /^jour:\d{10}$/); // an hourly village (study-replay.js replayBackend)
  assert.match(REPLAY_RUNS.B.seed, /^jour:\d{10}$/);
});

test('the run-side hooks: all off by default, chained in order', () => {
  assert.deepEqual(SH, { frame: null, frameEnd: null, replay: null, noHud: 0, pre: null, note: null, cap: null, lean: null });
  const said = [];
  onFrame((now) => said.push(['a', now]));
  onFrame((now) => said.push(['b', now]));
  onFrameEnd(() => said.push('end'));
  SH.frame(7);
  SH.frameEnd();
  assert.deepEqual(said, [['a', 7], ['b', 7], 'end']);
  SH.frame = SH.frameEnd = null;
  assert.equal(new Set(Object.values(PRE)).size, Object.keys(PRE).length);
});

test('jobs: noIdle keeps the steps inside the frames, onStep tells each step', () => {
  const idle = [];
  globalThis.requestIdleCallback = (f) => idle.push(f);
  try {
    const jobs = new Jobs();
    assert.equal(jobs.noIdle, false);
    assert.equal(jobs.onStep, null);
    const make = () =>
      (function* () {
        yield;
        yield;
        return 'piece';
      })();
    const steps = [];
    jobs.onStep = (j, ms) => steps.push([j.label, typeof ms]);
    const a = jobs.want('a', 0, 'decor', make);
    assert.equal(idle.length, 1); // a new job asks for idle time
    idle.shift()({ timeRemaining: () => 5 });
    assert.ok(a.steps >= 1 && steps.length === a.steps && steps.every(([l, t]) => l === 'decor' && t === 'number'));
    // noIdle: nothing asked, and a callback asked before does nothing
    jobs.clear();
    idle.length = 0;
    const b = jobs.want('b', 0, 'zone-lake', make);
    assert.equal(idle.length, 1);
    jobs.setNoIdle(true);
    idle.shift()({ timeRemaining: () => 5 });
    assert.equal(b.steps, 0);
    jobs.want('c', 1, 'decor', make);
    assert.equal(idle.length, 0);
    jobs.run(5); // the frame's own budget still steps them
    assert.ok(b.steps + jobs.map.get('c').steps > 0);
    // off again with work left: idle time asked at once
    jobs.clear();
    jobs.want('d', 0, 'decor', make);
    assert.equal(idle.length, 0);
    jobs.setNoIdle(false);
    assert.equal(idle.length, 1);
  } finally {
    delete globalThis.requestIdleCallback;
  }
});

test('preSplit and hitch: well-formed lines within 300 characters, 60 hitch lines at most', () => {
  // a renderer reduced to what the two toggles touch, a clock moved by hand
  const realNow = performance.now;
  let clock = 1000;
  performance.now = () => clock;
  const info = { render: { calls: 0 }, memory: { textures: 3, geometries: 10 }, programs: [1, 2] };
  const ctx = { bufferData() {}, bufferSubData() {}, texImage2D() {}, linkProgram() {} };
  const glBase = { ...ctx };
  const three = { info, getContext: () => ctx, render: () => void (clock += 1.5) };
  const jobs = new Jobs();
  const canvas = { toDataURL: () => '' };
  const work = { job: null };
  const r = {
    gl: three,
    jobs,
    canvas,
    // the frame's draw: 2 ms, of which 1.5 in three's render; buffers sent, a texture, a program, 2 geometries
    draw() {
      ctx.bufferData(0, new Float32Array(1024), 0);
      ctx.bufferSubData(0, 0, new Float32Array(4096), 0, 512);
      ctx.texImage2D();
      ctx.linkProgram({});
      three.render();
      info.programs.push(3);
      info.memory.geometries += 2;
      if (work.job) (jobs.want(work.job, 0, work.job, () => 1), jobs.run(1));
      clock += 0.5;
    },
  };
  const baseDraw = r.draw;
  const lines = [];
  const app = { mode: 'playing', sim: { tick: 100 } };
  const hitches = () => lines.filter((l) => l.startsWith('[perf-hitch] ')).map((l) => JSON.parse(l.slice(13)));
  try {
    installRunStudy(r, { qx: { preSplit: 1, hitch: 1 }, profil: true }, { mode: () => app.mode, sim: () => app.sim, log: (l) => lines.push(l) });
    assert.equal(getToggle('noHud').value, false);
    assert.equal(SH.noHud, 0);
    assert.ok(SH.pre && SH.frame && SH.frameEnd && SH.note);
    assert.notEqual(r.draw, baseDraw);
    assert.match(lines[0], /^\[perf-pre\] \{"clock":/);
    // one frame, `late` ms after the end of the one before: part i takes (i + 1) × `unit` ms, 3 ticks
    const frame = (late = 0, unit = 0.01) => {
      clock += late;
      SH.frame(clock);
      const P = SH.pre;
      const part = (i) => ((clock += (i + 1) * unit), P.mark(i));
      part(PRE.head);
      for (let k = 0; k < 3; k++) {
        for (const i of [PRE.in, PRE.sim, PRE.net, PRE.dom, PRE.ev, PRE.fx, PRE.hint, PRE.rest]) part(i);
        app.sim.tick++;
      }
      for (const i of [PRE.loop, PRE.cos, PRE.snd, PRE.upd, PRE.hud, PRE.cam, PRE.view]) part(i);
      r.draw({});
      P.mark(PRE.draw);
      part(PRE.post);
      SH.frameEnd();
    };
    for (let i = 0; i < 4; i++) frame();
    for (const w of windowHooks) w.report({ t: 12.5, v: 'nodraw' }, (l) => lines.push(l));
    assert.deepEqual(JSON.parse(lines.at(-1).slice('[perf-pre] '.length)), {
      t: 12.5,
      v: 'nodraw',
      n: 4,
      tk: 3,
      f: { head: 0.01, loop: 0.02, cos: 0.03, snd: 0.04, upd: 0.05, hud: 0.06, cam: 0.07, view: 0.08, post: 0.1 },
      k: { in: 0.11, sim: 0.12, net: 0.13, dom: 0.14, ev: 0.15, fx: 0.16, hint: 0.17, rest: 0.18 },
    });
    for (const w of windowHooks) w.start();
    assert.equal(hitches().length, 0); // frames 6 ms apart

    // a frame 80 ms late: the line tells the frame before it (its JS, its ticks, what it made) and the gap
    frame(80);
    // (at "win": the window reported above ended in that frame)
    assert.deepEqual(hitches(), [
      {
        t: r1((clock - 5.94) / 1000),
        dt: 85.9,
        m: 'playing',
        tick: 112,
        tk: 3,
        js: [3.8, 0.5, 1.5, 0.1, 5.9],
        gap: 80,
        new: [1, 2, 0],
        gl: [4, 2, 1, 1],
        at: 'win',
      },
    ]);
    // what fell in the span: a build job in the frame's budget (f), finished on a deadline (d), in idle time (i);
    // a profiler window; the canvas read back; a word from a frame-start hook (the replay's start)
    work.job = 'decor';
    SH.note('start'); // (for the frame about to start)
    frame();
    work.job = null;
    for (const w of windowHooks) w.report({ t: 1 }, () => {});
    canvas.toDataURL();
    jobs.finish(jobs.want('zone-lake-of-the-long-name', 0, 'zone-lake-of-the-long-name', () => 1));
    jobs.want('chute', 0, 'chute', () => 1);
    jobs.run(1);
    frame(70);
    const h = hitches().at(-1);
    assert.deepEqual(h.jobs.map(([label, n, , where]) => [label, n, where]).sort(), [
      ['chute', 1, 'i'],
      ['decor', 1, 'f'],
      ['zone-lake-of-the', 1, 'd'],
    ]);
    assert.equal(h.at, 'start+win+shot');
    SH.note('ahead', false); // (for the frame going on)
    frame(70);
    assert.equal(hitches().at(-1).at, 'ahead');
    // the menu's frames say nothing; 60 lines at most, none over 300 characters even with big numbers
    app.mode = 'menu';
    frame();
    frame(200);
    assert.equal(hitches().length, 3);
    app.mode = 'dead';
    for (let i = 0; i < 80; i++) frame(123456.7, 12345.678 / 18);
    assert.equal(hitches().length, 60);
    for (const l of lines) assert.ok(l.length <= 300, `${l.length} characters: ${l}`);
    for (const w of windowHooks) w.report({ t: 12345.6, v: 'particles+balls+splashes+cannons' }, (l) => lines.push(l));
    assert.ok(lines.at(-1).startsWith('[perf-pre] ') && lines.at(-1).length <= 300, `${lines.at(-1).length} characters`);
    assert.equal(Object.keys(JSON.parse(lines.at(-1).slice(11)).k).length, 8);

    // off: everything the toggles wrapped is put back, the hooks are off again
    setToggle('hitch', false);
    setToggle('preSplit', false);
    setToggle('noHud', 'all');
    assert.equal(SH.noHud, 2);
    setToggle('noHud', 1);
    assert.equal(SH.noHud, 1);
    setToggle('noHud', false);
    assert.deepEqual([SH.noHud, SH.pre, SH.note, jobs.onStep], [0, null, null, null]);
    // cap: a grid of 1000 / fps ms, 2 ms of slack; a late frame starts the grid again; off: the hook is gone
    setToggle('cap', 30);
    const drawnAt = (times) => times.filter((t) => !SH.cap(t));
    assert.deepEqual(drawnAt([0, 16.7, 33.3, 50, 66.7, 83.3, 100]), [0, 33.3, 66.7, 100]); // a 60 Hz screen: one in two
    assert.deepEqual(drawnAt([122, 144, 166, 188, 210]), [144, 166, 210]); // frames every 22 ms: 30 a second on average
    assert.deepEqual(drawnAt([1000, 1010, 1033]), [1000, 1033]); // a long pause: from there again
    setToggle('cap', true);
    assert.deepEqual(drawnAt([5000, 5020, 5032]), [5000, 5032]); // bare: 30
    setToggle('cap', false);
    assert.equal(SH.cap, null);
    // domLean: the hook object on, off
    setToggle('domLean', 1);
    assert.equal(typeof SH.lean?.tick, 'function');
    const g1 = SH.lean.gen;
    setToggle('domLean', false);
    assert.equal(SH.lean, null);
    setToggle('domLean', 1);
    assert.ok(SH.lean.gen > g1); // a new generation at each flip: everything is written once again
    setToggle('domLean', false);
    // busy: the frame callback padded with a timed workload until it has lasted its ms (a clock that moves when read)
    performance.now = () => (clock += 0.01);
    setToggle('busy', 5);
    assert.deepEqual(r.studyRef, [0, 0]);
    let at = clock;
    SH.frame(at);
    SH.frameEnd();
    assert.ok(clock - at >= 5 && clock - at < 5.1, `busy:5 lasted ${clock - at} ms`);
    assert.ok(r.studyRef[1] > 400 && Math.abs(r.studyRef[0] / r.studyRef[1] - 0.01) < 1e-6, `busy: ${r.studyRef}`);
    SH.frame(clock);
    clock += 30; // a frame already longer than its ms: the least workload, for `ref`
    r.studyRef[0] = r.studyRef[1] = 0;
    SH.frameEnd();
    assert.equal(r.studyRef[1], 10);
    // bare: 75 % of the display's frame, the smallest step between two frames' timestamps after a frame left alone
    // (one in 32 is): a first step of 33.3 ms (a slow frame) pads to 25 ms, then the steps of 8.3 ms are found
    setToggle('busy', true);
    const lasted = [];
    for (let k = 0, stamp = 10000; k < 70; k++, stamp += k === 1 ? 33.3 : 8.3) {
      at = clock;
      SH.frame(stamp);
      SH.frameEnd();
      lasted.push(clock - at);
    }
    assert.ok(lasted[0] < 0.5 && Math.abs(lasted[1] - 25) < 0.1, `busy: first frames lasted ${lasted.slice(0, 3)}`);
    assert.ok(
      Math.abs(lasted[40] - 0.75 * 8.3) < 0.1 && Math.abs(lasted[69] - 0.75 * 8.3) < 0.1,
      `busy lasted ${lasted[40]}, ${lasted[69]} ms of a 8.3 ms frame`,
    );
    assert.equal(lasted.filter((x) => x < 0.5).length, 3); // the first frame, then one in 32
    setToggle('busy', false);
    assert.equal(r.studyRef, null);
    at = clock;
    SH.frame(at);
    SH.frameEnd();
    assert.ok(clock - at < 0.5, 'busy off still spins');
    performance.now = () => clock;
    assert.equal(r.draw, baseDraw);
    for (const k of Object.keys(glBase)) assert.equal(ctx[k], glBase[k], k);
    assert.equal(canvas.toDataURL.name, 'toDataURL');
  } finally {
    performance.now = realNow;
    SH.frame = SH.frameEnd = null;
    windowHooks.length = 0;
  }
});

const r1 = (x) => Math.round(x * 10) / 10;

test('the experiments: page-level keys stay in the preset, an alternated one holds the adaptation', () => {
  // qx=ab:pixel: the cycle's values leave the preset (its base stays the level's own), the adaptation is held
  let s = parseStudy('?profil=1&q=low&qx=ab:pixel,pixel:1|1.25');
  assert.deepEqual([s.ab, s.qx, s.hold, s.q], [{ name: 'pixel', values: [1, 1.25] }, {}, true, 'low']);
  // a cycle over several toggles: mix, each state `name=value`, `+` between two set together
  s = parseStudy('?profil=1&qx=ab:mix,mix:trailEvery=2%7CfogStep=0.02%7CprogSort+tpBands');
  assert.deepEqual(s.ab, { name: 'mix', values: ['trailEvery=2', 'fogStep=0.02', 'progSort+tpBands'] });
  // page-level keys: fields of the preset like any other (read where the renderer is built)
  s = parseStudy('?q=low&qx=aa:true,pixel:1,matte:1,shaderCheck:0,warmAsync:1');
  assert.deepEqual(s.qx, { aa: true, pixel: 1, matte: 1, shaderCheck: 0, warmAsync: 1 });
  assert.equal(s.hold, false);
  // abLead: more windows of "0" first; out of the preset
  s = parseStudy('?profil=1&qx=ab:progSort,abLead:1');
  assert.deepEqual([s.ab, s.qx], [{ name: 'progSort', values: [true], lead: 1 }, {}]);
  assert.deepEqual(parseStudy('?profil=1&qx=abLead:1,shadows:0').qx, { shadows: 0, abLead: 1 }); // (without ab: a key like any other, read by nobody)
  const led = [];
  registerToggle({ name: 'l-test', set: (v) => led.push(v) });
  const lab = makeAb({ name: 'l-test', values: [true], lead: 2 }, {}, (l) => led.push(l));
  assert.deepEqual([lab.flip(), lab.flip(), lab.flip(), lab.flip(), lab.flip()], ['0', '0', '1', '0', '1']);
  assert.deepEqual(led, ['[perf-ab] {"ab":"l-test","states":["0","1"],"kind":"toggle","lead":2}', true, false, true]);
  setToggle('l-test', false);
  // one toggle on for the page, another alternated
  s = parseStudy('?profil=1&qx=progSort:1,ab:tpBands');
  assert.deepEqual([s.ab, s.qx], [{ name: 'tpBands', values: [true] }, { progSort: 1 }]);
  // the switches the game's modules test are off without their keys
  assert.deepEqual(SF, { jobSlice: false, send: null });
});

test('mix: several toggles and preset fields as one, each put back', () => {
  const log = [];
  registerToggle({ name: 'm-a', set: (v) => log.push(['a', v]) });
  registerToggle({ name: 'm-b', set: (v) => log.push(['b', v]) });
  const r = { q: { mField: 0.75 }, resize() {} }; // (a field no other test has made a toggle of)
  const mix = registerToggle(mixToggle(r));
  setToggle('mix', 'm-a=2+m-b');
  assert.deepEqual(log, [
    ['a', 2],
    ['b', true],
  ]);
  setToggle('mix', 'mField=1 m-b=x'); // (a `+` of the address read as a space)
  assert.deepEqual(log.slice(2), [
    ['a', false],
    ['b', false],
    ['b', 'x'],
  ]);
  assert.deepEqual(r.q, { mField: 1 });
  setToggle('mix', false);
  assert.deepEqual(r.q, { mField: 0.75 });
  assert.deepEqual(log.at(-1), ['b', false]);
  assert.equal(mix.value, false);
  // a toggle whose module loads after a mix named it: the stand-in preset field is taken back, the toggle set
  setToggle('mix', 'm-late=5');
  assert.equal(r.q['m-late'], 5);
  registerToggle({ name: 'm-late', set: (v) => log.push(['late', v]) });
  assert.equal('m-late' in r.q, false);
  assert.deepEqual(log.at(-1), ['late', 5]);
  setToggle('mix', false);
  assert.deepEqual(log.at(-1), ['late', false]);
  assert.ok(toggleNames().includes('mix'));
});

test('the runtime experiments on a reduced renderer: each off again as it was', async () => {
  const THREE = await import('../game/vendor/three/three.module.min.js');
  const { installStudyThree } = await import('../game/src/render3d/study-three.js');
  const { sendFirst } = await import('../game/src/render3d/fleets.js');
  const progs = new Map();
  const sorts = { opaque: null, transparent: null };
  const fog = new THREE.Fog('#fff', 800, 1800);
  const r = {
    gl: {
      properties: { get: (m) => ({ currentProgram: progs.get(m) || null }) },
      info: { render: { frame: 0 } },
      setOpaqueSort: (f) => void (sorts.opaque = f),
      setTransparentSort: (f) => void (sorts.transparent = f),
    },
    scene: { fog },
    kit: {},
    studyFx: null,
  };
  installStudyThree(r, {});
  // progSort: by program, then material, then near to far
  const mat = (id, prog) => {
    const m = { id };
    progs.set(m, { id: prog });
    return m;
  };
  const [m1, m2, m3] = [mat(1, 7), mat(2, 3), mat(3, 7)];
  const item = (material, z, id) => ({ groupOrder: 0, renderOrder: 0, material, materialVariant: 0, z, id });
  const list = [item(m1, 5, 1), item(m2, 1, 2), item(m3, 2, 3), item(m1, 1, 4)];
  setToggle('progSort', 1);
  assert.deepEqual(
    list
      .slice()
      .sort(sorts.opaque)
      .map((x) => x.id),
    [2, 4, 1, 3],
  ); // program 3 first, then program 7: material 1 (near first), material 3
  setToggle('progSort', false);
  assert.equal(sorts.opaque, null);
  // the two see-through orders share three's one slot: tpBands wins, each off leaves the other
  setToggle('blobFirst', 1);
  const blob = sorts.transparent;
  setToggle('tpBands', 1);
  assert.ok(sorts.transparent && sorts.transparent !== blob);
  setToggle('tpBands', false);
  assert.ok(sorts.transparent && sorts.transparent !== null);
  setToggle('blobFirst', false);
  assert.equal(sorts.transparent, null);
  // fogStep: what is written is snapped to the grid, within the step; off: the plain values written last
  setToggle('fogStep', 0.02);
  fog.near = 1015;
  const a = fog.near;
  fog.near = 1018;
  assert.equal(fog.near, a); // a breath smaller than the step: the same value
  assert.ok(Math.abs(a / 1015 - 1) <= 0.0101);
  fog.near = 1100;
  assert.ok(fog.near !== a && Math.abs(fog.near / 1100 - 1) <= 0.0101);
  setToggle('fogStep', false);
  assert.deepEqual([fog.near, fog.far, Object.getOwnPropertyDescriptor(fog, 'near').get], [1100, 1800, undefined]);
  // mwDirty: the same matrices as three's own update, when things move and when they do not
  const P = THREE.Object3D.prototype;
  const own = P.updateMatrixWorld;
  const build = () => {
    const root = new THREE.Group();
    const kid = new THREE.Mesh();
    const still = new THREE.Mesh();
    root.add(kid, still);
    kid.add(new THREE.Object3D());
    return { root, kid, still };
  };
  const [x, y] = [build(), build()];
  const move = (o, k) => (o.root.position.set(k, 0, 1), o.kid.rotation.set(0, k * 0.3, 0), o.kid.scale.setScalar(1 + (k % 3)));
  const elems = (o) => [o.root, o.kid, o.still, o.kid.children[0]].flatMap((n) => [...n.matrixWorld.elements]);
  for (let k = 0; k < 6; k++) {
    const moving = k !== 2 && k !== 3; // two frames where nothing moves
    if (moving) (move(x, k), move(y, k));
    if (k === 4) setToggle('mwDirty', false); // off then on again: the caches of before are not trusted
    if (k === 4) (move(x, 9), x.root.updateMatrixWorld(), move(x, k));
    if (k === 4) setToggle('mwDirty', 1);
    if (k === 0) setToggle('mwDirty', 1);
    assert.notEqual(P.updateMatrixWorld, own);
    x.root.updateMatrixWorld();
    own.call(y.root);
    assert.deepEqual(elems(x), elems(y), `frame ${k}`);
  }
  x.kid.matrixWorldNeedsUpdate = true; // (asked by hand: honoured)
  x.kid.matrix.elements[12] = 42;
  x.kid.matrixAutoUpdate = false;
  x.root.updateMatrixWorld();
  assert.equal(x.kid.children[0].matrixWorld.elements[12], x.kid.matrixWorld.elements[12]);
  setToggle('mwDirty', false);
  assert.equal(P.updateMatrixWorld, own);
  // upMerge: a range sent only when it changed since it was last sent
  const attr = new THREE.BufferAttribute(new Float32Array(12), 3);
  const sent = () => {
    const out = attr.updateRanges.map((u) => [u.start, u.count]);
    const v = attr.version;
    return [v, out];
  };
  sendFirst(attr, 2);
  assert.deepEqual(sent(), [1, [[0, 6]]]); // (three's own: always)
  sendFirst(attr, 2);
  assert.equal(attr.version, 2);
  setToggle('upMerge', 1);
  assert.equal(typeof SF.send, 'function');
  sendFirst(attr, 2);
  assert.deepEqual(sent(), [3, [[0, 6]]]); // the first time: what the GPU holds is not known
  sendFirst(attr, 2);
  sendFirst(attr, 1);
  assert.deepEqual(sent(), [3, []]); // the same items: nothing
  sendFirst(attr, 3);
  assert.deepEqual(sent(), [4, [[0, 9]]]); // one more item: sent (never sent before)
  attr.array[4] = 1;
  sendFirst(attr, 1);
  assert.deepEqual(sent(), [4, []]); // a change beyond the range asked: not this time
  sendFirst(attr, 2);
  assert.deepEqual(sent(), [5, [[0, 6]]]);
  sendFirst(attr, 0);
  assert.deepEqual(sent(), [5, []]);
  setToggle('upMerge', false);
  assert.equal(SF.send, null);
  attr.array[4] = 2;
  sendFirst(attr, 2); // (sent while off)
  attr.array[4] = 1;
  setToggle('upMerge', 1);
  sendFirst(attr, 2);
  assert.deepEqual(sent(), [7, [[0, 6]]]); // back on: the copy of before is not trusted
  setToggle('upMerge', false);
  // leanFx and jobSlice: their switches
  setToggle('leanFx', 1);
  assert.equal(typeof r.studyFx, 'function');
  setToggle('leanFx', false);
  assert.equal(r.studyFx, null);
  setToggle('jobSlice', 1);
  assert.equal(SF.jobSlice, true);
  setToggle('jobSlice', false);
  assert.equal(SF.jobSlice, false);
});

test('matte: the physical fragment shader patched once, Lambert in place of GGX', async () => {
  const THREE = await import('../game/vendor/three/three.module.min.js');
  const { matteShader } = await import('../game/src/render3d/study-page.js');
  const before = THREE.ShaderLib.physical.fragmentShader;
  assert.ok(before.includes('#include <lights_physical_fragment>') && before.includes('#include <lights_physical_pars_fragment>'));
  assert.equal(matteShader(1), 1);
  const src = THREE.ShaderLib.physical.fragmentShader;
  assert.ok(!src.includes('lights_physical') && src.includes('RE_Direct_Lambert') && src.includes('#undef STANDARD'));
  assert.ok(src.includes('material.diffuseColor = diffuseColor.rgb * ( 1.0 - metalnessFactor );'));
  assert.equal((src.match(/varying vec3 vViewPosition;/g) || []).length, 1);
  assert.equal(THREE.ShaderLib.standard.fragmentShader, src);
  assert.equal(matteShader(2), 1); // (once per page: the first kind stays)
  assert.equal(THREE.ShaderLib.physical.fragmentShader, src);
});
