// The grizzly of the pine forests (rules ≥ GRIZZLY_RULES): he wakes when the snowman comes near, stands up and
// roars (GRIZ_REAR), charges, and a swipe takes GRIZ_MAUL of snow (two at most). A roll gets away from him.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  Sim,
  generateChunk,
  DASH,
  JUMP,
  GRIZZLY_RULES,
  GRIZ_SEE,
  GRIZ_REAR,
  GRIZ_CD,
  GRIZ_MAUL,
  GRIZ_MAULS,
  GRIZ_KNOCK,
  GRIZ_V,
} from '../game/src/sim/sim.js';

const SEED = 'jour:2026121310'; // its first grizzly lives in a calm forest (no cannon fires there)
const UP = 25; // direction: up the map
const DOWN = 9; // direction: down the map
const ticks = (ms) => Math.ceil(ms / (1000 / 60));
const bearsOf = (seed, rules, n = 80) =>
  Array.from({ length: n }, (_, i) => generateChunk(seed, i, rules).hazards || [])
    .flat()
    .filter((h) => h.kind === 'grizzly');

/** A run where the snowman stands `d` from the first grizzly, towards the middle of the field, a little below him. */
function nearBear(d = 100, rules = GRIZZLY_RULES) {
  const sim = new Sim(SEED, { rules });
  const h = bearsOf(SEED, rules)[0];
  const sx = h.x < 160 ? 1 : -1;
  const x = h.x + sx * d * 0.8;
  const y = h.y + d * 0.6;
  sim.step(0);
  ((sim.p.x = x), (sim.p.y = y), (sim.p.maxProgress = y), (sim.p.life = 300));
  return { sim, h, x, y };
}

/** Steps n ticks with input(i); returns the events of kind k. */
function play(sim, n, input = () => 0, ks = ['roar', 'maul', 'rollSmash']) {
  const out = [];
  for (let i = 0; i < n && !sim.p.dead; i++) {
    sim.step(input(i));
    out.push(...sim.events.filter((e) => ks.includes(e.k)));
  }
  return out;
}

test('no grizzly before GRIZZLY_RULES, and the rest of the map is the same', () => {
  for (const seed of ['jour:2026121300', 'jour:2026121303', 'heure:2026121417']) {
    assert.equal(bearsOf(seed, GRIZZLY_RULES - 1).length, 0);
    for (let i = 0; i < 80; i++) {
      const a = generateChunk(seed, i, GRIZZLY_RULES - 1);
      const b = generateChunk(seed, i, GRIZZLY_RULES);
      if (b.hazards) b.hazards = b.hazards.filter((h) => h.kind !== 'grizzly');
      assert.deepEqual(JSON.parse(JSON.stringify(b)), JSON.parse(JSON.stringify(a)), `${seed} chunk ${i}`);
    }
  }
  assert.ok(bearsOf(SEED, GRIZZLY_RULES).length > 0);
});

test('only in pine forests, at the edge of the field, rarer than the dog', () => {
  let bears = 0;
  let dogs = 0;
  for (let s = 0; s < 20; s++) {
    const seed = `jour:20261213${String(s).padStart(2, '0')}`;
    for (let i = 0; i < 80; i++) {
      const c = generateChunk(seed, i, GRIZZLY_RULES);
      for (const h of c.hazards || []) {
        if (h.kind === 'dog') dogs++;
        if (h.kind !== 'grizzly') continue;
        bears++;
        assert.equal(c.zone.kind, 'forest');
        assert.ok(h.y > c.zone.y0 && h.y < c.zone.y1);
        assert.ok(h.x === 20 || h.x === 300);
      }
    }
  }
  assert.ok(bears > 5 && bears < dogs / 2, `${bears} grizzlies, ${dogs} dogs`);
});

test('he roars, charges, and a swipe costs GRIZ_MAUL; standing there, two swipes, then he goes home', () => {
  const { sim, h } = nearBear(100);
  const life = sim.p.life;
  const ev = play(sim, ticks(12000));
  const roar = ev.filter((e) => e.k === 'roar');
  const mauls = ev.filter((e) => e.k === 'maul');
  assert.equal(roar.length, 1);
  assert.equal(mauls.length, GRIZ_MAULS);
  assert.ok(mauls.every((e, i) => e.v === -GRIZ_MAUL && e.n === i + 1));
  const lost = life - sim.p.life;
  assert.ok(lost >= GRIZ_MAULS * GRIZ_MAUL && lost < GRIZ_MAULS * GRIZ_MAUL + 40, `lost ${lost}`);
  assert.equal(sim.stats.grizzly, GRIZ_MAULS);
  const b = sim.bears.get(h.id);
  assert.ok(b.mode === 'back' || b.mode === 'done', b.mode);
  assert.ok(!sim.p.dead);
});

test('the tell: no swipe before GRIZ_REAR, and the swipe throws him back', () => {
  const { sim, h, x, y } = nearBear(60);
  let woke = -1;
  let first = -1;
  let at = null;
  for (let i = 0; i < ticks(4000); i++) {
    const p0 = { x: sim.p.x, y: sim.p.y };
    sim.step(0);
    if (woke < 0 && sim.events.some((e) => e.k === 'roar')) woke = sim.t;
    if (first < 0 && sim.events.some((e) => e.k === 'maul')) ((first = sim.t), (at = p0));
  }
  assert.ok(woke > 0 && first > 0);
  assert.ok(first - woke >= GRIZ_REAR, `${first - woke} ms`);
  const moved = Math.hypot(sim.p.x - x, sim.p.y - y);
  assert.ok(moved > GRIZ_KNOCK * 0.9, `thrown ${moved}`);
  assert.ok(at && h);
});

test('rolling away when he roars: no swipe', () => {
  const { sim } = nearBear(110);
  let rolled = false;
  const ev = play(sim, ticks(9000), (i) => {
    if (!rolled && sim.bears.size && [...sim.bears.values()][0].mode === 'rear') return (rolled = true), DOWN + DASH;
    return rolled ? DOWN : 0;
  });
  assert.ok(rolled);
  assert.equal(ev.filter((e) => e.k === 'roar').length, 1);
  assert.equal(ev.filter((e) => e.k === 'maul').length, 0);
});

test('walking away is not enough: he is faster than a walk', () => {
  const { sim } = nearBear(110);
  let go = false;
  const ev = play(sim, ticks(9000), () => {
    go ||= [...sim.bears.values()][0]?.mode === 'charge';
    return go ? DOWN : 0;
  });
  assert.ok(GRIZ_V > 0.29);
  assert.ok(ev.filter((e) => e.k === 'maul').length >= 1);
});

test('rolling into him: no snow lost, he pauses', () => {
  const { sim, h } = nearBear(110);
  const ev = [];
  let rolls = 0;
  for (let i = 0; i < ticks(6000) && !ev.some((e) => e.k === 'maul'); i++) {
    const b = sim.bears.get(h.id);
    const near = b && b.mode === 'charge' && Math.hypot(b.x - sim.p.x, b.y - sim.p.y) < 60;
    const roll = near && !sim.p.dash && !sim.p.dashCd && rolls < 1;
    if (roll) rolls++;
    const life = sim.p.life;
    sim.step(roll ? (h.x < 160 ? 17 : 1) + DASH : 0); // towards him
    const got = sim.events.filter((e) => e.k === 'rollSmash' && e.what === 'grizzly');
    if (got.length) {
      assert.ok(sim.p.life > life - 1);
      assert.equal(sim.bears.get(h.id).mode, 'stun');
      return;
    }
    ev.push(...sim.events);
  }
  assert.fail('no roll into the grizzly');
});

test('a jump: the swipe misses him in the air', () => {
  const { sim, h } = nearBear(110);
  let jumped = -1;
  for (let i = 0; i < ticks(4000); i++) {
    const b = sim.bears.get(h.id);
    const close = b && b.mode === 'charge' && Math.hypot(b.x - sim.p.x, b.y - sim.p.y) < sim.p.w * 0.25 + 40;
    const jump = close && jumped < 0;
    if (jump) jumped = i;
    sim.step(jump ? JUMP : 0);
    if (jumped >= 0 && sim.p.air > 0) assert.ok(!sim.events.some((e) => e.k === 'maul'));
    if (jumped >= 0 && !sim.p.air) break;
  }
  assert.ok(jumped >= 0);
  assert.ok(GRIZ_SEE > 0 && GRIZ_CD > 0);
});
