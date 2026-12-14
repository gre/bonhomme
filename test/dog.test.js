// The neighbour's dog keeps biting (rules ≥ DOG_GNAW_RULES): DOG_NIP of snow every DOG_NIP_GAP while he is on
// the snowman, until he gets away or the dog has had enough (DOG_HOLD). Before, a single bite and he was done.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Sim, generateChunk, DASH, DOG_GNAW_RULES, DOG_NIP, DOG_NIP_GAP, DOG_HOLD } from '../game/src/sim/sim.js';

const SEED = 'jour:2026121300';
const UP = 25; // direction: up the map

/** A run where the snowman is put a little way beside the first dog's kennel (its chunk generated, then active). */
function nearDog(rules) {
  const sim = new Sim(SEED, { rules });
  const h = Array.from({ length: 40 }, (_, i) => generateChunk(SEED, i, rules).hazards || [])
    .flat()
    .find((h) => h.kind === 'dog');
  const x = h.x < 160 ? h.x + 70 : h.x - 70;
  const y = h.y + 40;
  sim.step(0);
  ((sim.p.x = x), (sim.p.y = y), (sim.p.maxProgress = y), (sim.p.life = 300));
  return { sim, h, x, y };
}

/** Steps n ticks, the snowman put where `at(i)` says; returns the bites ('dog' events). */
function play(sim, n, at, input = () => 0) {
  const bites = [];
  for (let i = 0; i < n; i++) {
    const { x, y } = at(i);
    sim.p.x = x;
    sim.p.y = y;
    sim.step(input(i));
    bites.push(...sim.events.filter((e) => e.k === 'dog'));
  }
  return bites;
}

const ticks = (ms) => Math.ceil(ms / (1000 / 60));

test('rules before DOG_GNAW_RULES: one bite of 12, then the dog is done', () => {
  const { sim, h, x, y } = nearDog(DOG_GNAW_RULES - 1);
  const life = sim.p.life;
  const bites = play(sim, ticks(4000), () => ({ x, y }));
  assert.deepEqual(
    bites.map((e) => e.v),
    [-12],
  );
  assert.equal(sim.dogs.get(h.id).mode, 'done');
  assert.ok(life - sim.p.life < 12 + 15); // the bite and a few seconds of melting
});

test('the dog keeps biting while he stands there, then has had enough', () => {
  const { sim, h, x, y } = nearDog(DOG_GNAW_RULES);
  const bites = play(sim, ticks(8000), () => ({ x, y }));
  const n = Math.floor(DOG_HOLD / DOG_NIP_GAP) + 1;
  assert.ok(bites.length >= n - 1 && bites.length <= n, `${bites.length} bites`);
  assert.ok(bites.every((e, i) => e.v === -DOG_NIP && e.n === i + 1));
  assert.equal(sim.dogs.get(h.id).mode, 'done');
  assert.equal(sim.stats.dogs, 1);
});

test('he walks off faster than the dog: the bites stop', () => {
  const { sim, h, x, y } = nearDog(DOG_GNAW_RULES);
  let t0 = -1;
  // he waits for the first bites, then walks straight down the field at 0.3 px/ms
  const bites = play(sim, ticks(6000), (i) => {
    if (t0 < 0 && sim.dogs.get(h.id)?.bites >= 3) t0 = i;
    return { x, y: t0 < 0 ? y : y + (i - t0) * 0.3 * (1000 / 60) };
  });
  // the third bite, perhaps a fourth before he is out of reach, and no more though the dog keeps chasing
  assert.ok(bites.length === 3 || bites.length === 4, `${bites.length} bites`);
});

test('a roll gets rid of him', () => {
  const { sim, h, x, y } = nearDog(DOG_GNAW_RULES);
  let rolled = -1;
  const bites = [];
  for (let i = 0; i < ticks(5000); i++) {
    if (rolled < 0) ((sim.p.x = x), (sim.p.y = y));
    const roll = rolled < 0 && sim.dogs.get(h.id)?.bites >= 2;
    if (roll) rolled = i;
    sim.step(roll ? UP + DASH : 0);
    bites.push(...sim.events.filter((e) => e.k === 'dog'));
    if (roll) assert.ok(sim.events.some((e) => e.k === 'rollSmash' && e.what === 'dog'));
  }
  assert.ok(rolled > 0);
  assert.equal(bites.length, 2);
  assert.equal(sim.dogs.get(h.id).mode, 'done');
});
