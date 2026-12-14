// He goes left and right up to the fence along the track (rules ≥ EDGE_RULES): his body (radius w / 4)
// touches the inner side of its posts, small or big. Before, his centre stayed half his width inside the field.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Sim, W, FENCE_X, EDGE_RULES, playerSize } from '../game/src/sim/sim.js';

const SEED = 'jour:2026121300';
const LEFT = 17; // direction π
const RIGHT = 1; // direction 0

/** Pushes him against one side in the start area (nothing in the way), his size held at life: his x. */
function pushed(rules, input, life) {
  const sim = new Sim(SEED, { rules });
  for (let i = 0; i < 400; i++) {
    sim.p.life = life;
    sim.step(input);
  }
  return { x: sim.p.x, w: playerSize(sim.p.life).w };
}

for (const life of [40, 201, 700]) {
  test(`life ${life}: before EDGE_RULES, his centre stops half his width inside the field`, () => {
    const l = pushed(EDGE_RULES - 1, LEFT, life);
    const r = pushed(EDGE_RULES - 1, RIGHT, life);
    assert.ok(Math.abs(l.x - l.w / 2) < 1, `${l.x} vs ${l.w / 2}`);
    assert.ok(Math.abs(r.x - (W - r.w / 2)) < 1, `${r.x} vs ${W - r.w / 2}`);
  });

  test(`life ${life}: from EDGE_RULES, his body touches the fence on both sides`, () => {
    const l = pushed(EDGE_RULES, LEFT, life);
    const r = pushed(EDGE_RULES, RIGHT, life);
    // the body's side (x ∓ w / 4) at the posts' inner side (FENCE_X - 2, they are 2.2 thick)
    assert.ok(Math.abs(l.x - l.w / 4 - -(FENCE_X - 2)) < 1, `${l.x - l.w / 4}`);
    assert.ok(Math.abs(r.x + r.w / 4 - (W + FENCE_X - 2)) < 1, `${r.x + r.w / 4}`);
    // his centre never leaves the field
    assert.ok(l.x > 0 && r.x < W);
  });
}
