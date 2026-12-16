// The perf study flags (render3d/study.js) and the profiler's pure parts (render3d/profiler.js): without any
// flag everything has its neutral value, and every console line fits what the jeux test lab keeps (300 chars).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseQx, parseStudy, takeAb, STUDY, STUDY_KEYS } from '../game/src/render3d/study.js';
import { registerToggle, setToggle, getToggle, refreshToggles, makeAb, stateLabel } from '../game/src/render3d/study-ab.js';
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
  const none = { profil: false, glcount: false, banc: 1, hold: false, qx: null, fige: Infinity, q: null, cat: false, ab: null };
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
  assert.deepEqual(s, { profil: true, glcount: true, banc: 4, hold: true, qx: { shadows: 0 }, fige: 600, q: 'high', cat: false, ab: null });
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
  for (const p of perf) assert.equal(p.js[1], p.fin ? -1.5 : 0); // (this clock stands still during a frame: only the part taken out shows)
  for (const l of lines) assert.ok(l.length <= 300);
});
