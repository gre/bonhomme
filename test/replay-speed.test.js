// What makes a replay quicker must leave it the same run: the chunks shared by the runs of a village
// (chunkStore), the cycles of a crossing's timetable looked at (crossCars), and a chimney left without its
// village (rules 33 to 43), which stopped the run once he had wrecked something, and the warm-up of a chunk.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Sim, chunkStore, generateChunk, worldAt, PAUSE } from '../game/src/sim/sim.js';
import { crossCars, carS, CAR_HALF } from '../game/src/sim/crossroads.js';
import { botRun, worldHash } from './lib/determinism.js';

const TICK = 1000 / 60;

test('runs of one village, one after the other on a shared chunk store, play as without it', () => {
  for (const rules of [52, 41, 31]) {
    const seed = 'jour:2026121305';
    const store = chunkStore(seed, rules);
    for (let r = 0; r < 3; r++) {
      const startTick = 3_000_000 + r * 50_000;
      const { inputs } = botRun(seed, { rules, ticks: 1500 + r * 700, botSeed: r + 2, startTick, shop: true, pause: r === 1, record: true });
      const a = new Sim(seed, { rules, startTick, track: true });
      const b = new Sim(seed, { rules, startTick, track: true, chunks: store });
      for (let i = 0; i < inputs.length; i++) {
        a.step(inputs[i]);
        b.step(inputs[i]);
        assert.deepEqual(b.events, a.events, `rules ${rules}, run ${r}, tick ${a.tick}: events`);
        if (i % 50 === 0) assert.equal(worldHash(b), worldHash(a), `rules ${rules}, run ${r}, tick ${a.tick}`);
      }
      assert.equal(worldHash(b), worldHash(a));
      assert.deepEqual(b.track, a.track);
    }
  }
});

/** crossCars as it was: every cycle from nHi - span to nHi. */
function crossCarsAll(z, t, field) {
  const out = [];
  const tmp = {};
  for (const e of z.table) {
    const r = z.routes[e.route];
    const nHi = Math.floor((t + z.off - e.arrive) / z.T) + z.ahead;
    for (let n = nHi - z.span; n <= nHi; n++) {
      const spot = r.stop - CAR_HALF - (e.queue || 0) * z.queueGap;
      const arrive = e.arrive + n * z.T - z.off;
      const car =
        e.release == null
          ? { t0: arrive - r.ref / z.v, v: z.v, stop: null, release: -Infinity }
          : { t0: arrive - spot / z.v, v: z.v, stop: spot, release: e.release + n * z.T - z.off };
      const s = carS(car, t);
      if (s < 0 || s > r.path.length) continue;
      if (field && (s < r.f0 || s > r.f1)) continue;
      r.path.at(s, tmp);
      out.push(`${e.id}:${n}:${tmp.x}:${tmp.y}`);
    }
  }
  return out;
}

test('a crossing: the cars of the cycles looked at are those of every cycle', () => {
  let zones = 0;
  let cars = 0;
  let k = 1;
  const rnd = () => (k = (Math.imul(k, 1664525) + 1013904223) >>> 0) / 4294967296;
  for (const seed of ['jour:2026121300', 'jour:2026121307', 'jour:20261214', 'jour:2026121511'])
    for (const rules of [52, 23])
      for (let i = 1; i < 90; i++) {
        const z = generateChunk(seed, i, rules).zone;
        if (z?.kind !== 'carrefour') continue;
        zones++;
        for (let j = 0; j < 300; j++) {
          const t = (rnd() - 0.1) * 4e8 + (j % 30) * TICK;
          for (const field of [true, false]) {
            const got = crossCars(z, t, [], field).map((c) => `${c.key.split(':').slice(1).join(':')}:${c.x}:${c.y}`);
            const all = crossCarsAll(z, t, field);
            assert.deepEqual(got, all, `${seed} chunk ${i} rules ${rules} t ${t} field ${field}`);
            cars += all.length;
          }
        }
      }
  assert.ok(zones >= 10 && cars > 1000, `${zones} crossings, ${cars} cars`);
});

test('rules 33 to 43: a chimney whose village went (a sled run below) does not stop the run', () => {
  // this run wrecks something, then meets such a chimney (it threw at tick 4345)
  const r = botRun('jour:2026121101', { rules: 41, ticks: 4400, botSeed: 4, startTick: 4_007_777, shop: true });
  assert.ok(r.ticks >= 4345, `${r.ticks}`);
});

test('worldAt (renderer, tests) still gives the shots of chunks at a time', () => {
  for (const rules of [10, 35, 52]) {
    const w = worldAt('jour:2026121305', [2, 3, 4, 5, 6], 5000, new Map(), rules);
    assert.ok(w, `rules ${rules}`);
  }
});

test('a chunk warmed up now has the shots of a chunk alive since long (the warm-up skips the shots gone by then)', () => {
  const seed = 'jour:2026121207';
  for (const rules of [10, 23, 41, 52]) {
    const a = new Sim(seed, { rules, startTick: 4_000_000 });
    a.watchY = -1800; // the menu's camera: the same chunks stay alive, the world goes on
    let n = 0;
    for (let i = 0; i < 1300; i++) {
      a.step(PAUSE);
      if (i < 400 || i % 150) continue;
      const b = new Sim(seed, { rules, startTick: a.w - 1 });
      b.watchY = a.watchY;
      b.step(PAUSE);
      assert.equal(b.w, a.w);
      for (const [k, cw] of a.active) {
        if (!b.active.has(k)) continue;
        assert.deepEqual(b.active.get(k).balls, cw.balls, `rules ${rules}, tick ${a.w}, chunk ${k}`);
        n += cw.balls.length;
      }
    }
    assert.ok(n > 50, `rules ${rules}: ${n} shots compared`);
  }
});
