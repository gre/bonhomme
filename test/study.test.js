// The perf study flags (render3d/study.js) and the profiler's pure parts (render3d/profiler.js): without any
// flag everything has its neutral value, and every console line fits what the jeux test lab keeps (300 chars).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseQx, parseStudy, STUDY, STUDY_KEYS } from '../game/src/render3d/study.js';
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
  const none = { profil: false, glcount: false, banc: 1, hold: false, qx: null, fige: Infinity, q: null };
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
  assert.deepEqual(s, { profil: true, glcount: true, banc: 4, hold: true, qx: { shadows: 0 }, fige: 600, q: 'high' });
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

test('the study keys: every flag, left out of shared links', () => {
  const all = `?${STUDY_KEYS.map((k) => `${k}=1`).join('&')}`;
  const s = parseStudy(all);
  assert.deepEqual(
    Object.keys(s)
      .filter((k) => k !== 'hold')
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
  attachProfiler(r, { now: () => t, idle: (f) => (walks++, f()), log: (l) => lines.push(l) });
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
