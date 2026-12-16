// The perf study flags (render3d/study.js) and the profiler's pure parts (render3d/profiler.js): without any
// flag everything has its neutral value, and every console line fits what the jeux test lab keeps (300 chars).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseQx, parseStudy, STUDY } from '../game/src/render3d/study.js';
import { quantile, fitLines, perFrame, perfLine, panelText, fieldCategory, manCategory, hazardCategory, zoneCategory } from '../game/src/render3d/profiler.js';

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
