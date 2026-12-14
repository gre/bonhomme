// Flocks of birds on the snow (render-only): placed from the village and the chunk alone, now and then,
// never on a road, a map piece (water, rails, lava…), a hazard's lane, nor by a merchant.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Sim, CHUNK, ROAD_H } from '../game/src/sim/sim.js';
import { flockOf, FLOCK_R } from '../game/src/sim/flocks.js';
import { shopBox } from '../game/src/sim/items.js';

const SEEDS = ['jour:2026-12-14', 'jour:2026-12-18', 'heure:2026-12-14T10'];
const N = 160; // chunks (8 km)

function flocks(seed) {
  const sim = new Sim(seed, {});
  const out = [];
  for (let i = 1; i < N; i++) {
    const c = sim.chunk(i);
    const y0 = -i * CHUNK;
    const boxes = sim.shops.upTo(y0).map((sh) => shopBox(sh));
    const f = flockOf(seed, c, (k) => sim.chunk(k), boxes);
    if (f) out.push({ f, c, boxes, near: [sim.chunk(i - 1), sim.chunk(i + 1)] });
  }
  return out;
}

test('flocks: the same for everybody, now and then', () => {
  for (const seed of SEEDS) {
    const a = flocks(seed).map((o) => o.f);
    const b = flocks(seed).map((o) => o.f);
    assert.deepEqual(a, b);
    // one every few hundred metres
    assert.ok(a.length >= N / 16 && a.length <= N / 3, `${seed}: ${a.length} flocks in ${N} chunks`);
    for (const f of a) assert.ok(f.n >= 2 && f.n <= 25 && f.x > 0 && f.x < 320);
  }
});

test('flocks: on open snow only', () => {
  for (const seed of SEEDS) {
    for (const { f, c, boxes, near } of flocks(seed)) {
      assert.ok(c.i >= 3 && c.type !== 'carrefour');
      const pad = FLOCK_R;
      for (const rd of [c, ...near].flatMap((k) => k.roads)) assert.ok(f.z < rd.y - pad || f.z > rd.y + ROAD_H + pad, `road at ${f.id}`);
      for (const z of [c.zone, ...near.map((n) => n.zone)].filter(Boolean)) assert.ok(f.z < z.y0 - pad || f.z > z.y1 + pad, `${z.kind} at ${f.id}`);
      for (const h of [c, ...near].flatMap((k) => k.hazards || [])) {
        if (h.y == null) continue;
        if (c.hazards.includes(h)) assert.ok(!['dog', 'sun', 'ufo'].includes(h.kind));
        assert.ok(Math.abs(h.y - f.z) > (h.h || 0) / 2 + pad, `${h.kind} at ${f.id}`);
      }
      for (const [x0, y0, x1, y1] of boxes) assert.ok(!(f.x > x0 - pad && f.x < x1 + pad && f.z > y0 - pad && f.z < y1 + pad), `merchant at ${f.id}`);
    }
  }
});
