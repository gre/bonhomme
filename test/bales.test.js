// A hay bale pushed onto a road (rules ≥ BALE_FLAT_RULES): the first car that reaches it bursts it, it lies
// flat for the rest of the run and no longer blocks. Before, the cars went through it and it stayed solid.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Sim, BALE_FLAT_RULES } from '../game/src/sim/sim.js';

const SEED = 'jour:2026121300';
const ID = 777001;

/** A run standing above the first road with cars, a bale on that road with a car coming at it. */
function baleOnRoad(rules) {
  const sim = new Sim(SEED, { rules });
  for (let i = 0; i < 30; i++) sim.step(0);
  const cw = [...sim.active.values()].sort((a, b) => a.chunk.i - b.chunk.i).find((cw) => cw.chunk.i >= 2 && cw.chunk.spawners.some((s) => s.kind === 'car'));
  const y = cw.chunk.spawners.find((s) => s.kind === 'car').y;
  for (let i = 0; i < 2000; i++) {
    sim.p.x = 160;
    sim.p.y = y - 70;
    sim.step(0);
    const c = sim.cars.find((c) => !c.cross && c.y === y && c.x + Math.sign(c.vx) * 130 > 40 && c.x + Math.sign(c.vx) * 130 < 280);
    if (!c) continue;
    const x = c.x + Math.sign(c.vx) * 130;
    sim.bales.set(ID, { id: ID, x, y, w: 40, h: 30, a: 0, a0: 0, v: 0, roll: 0 });
    return { sim, x, y };
  }
  assert.fail('no car on the road');
}

/** Steps (standing still, out of the way) until the car is well past the bale. */
function drive(sim, y) {
  const events = [];
  for (let i = 0; i < 90; i++) {
    sim.p.x = 160;
    sim.p.y = y - 70;
    sim.step(0);
    events.push(...sim.events);
  }
  return events;
}

test('a car bursts a pushed hay bale: flat where it was, for the run, no longer solid', () => {
  const { sim, x, y } = baleOnRoad(BALE_FLAT_RULES);
  const events = drive(sim, y);
  const st = sim.bales.get(ID);
  assert.ok(sim.broken.has(ID));
  assert.equal(typeof st.flat, 'number');
  assert.equal(st.x, x);
  assert.equal(st.y, y);
  const e = events.find((e) => e.k === 'baleFlat');
  assert.deepEqual([e.id, e.by], [ID, 'car']);
  // he walks over it: not pushed out
  sim.p.x = x;
  sim.p.y = y;
  sim.step(0);
  assert.ok(Math.abs(sim.p.x - x) < 1 && Math.abs(sim.p.y - y) < 1);
  assert.equal(events.filter((e) => e.k === 'baleFlat').length, 1);
});

test('rules before BALE_FLAT_RULES: the car goes through the bale, it stays whole', () => {
  const { sim, y } = baleOnRoad(BALE_FLAT_RULES - 1);
  const events = drive(sim, y);
  assert.ok(!sim.broken.has(ID));
  assert.equal(sim.bales.get(ID).flat, undefined);
  assert.ok(!events.some((e) => e.k === 'baleFlat'));
});
