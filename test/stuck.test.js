// « Too big to pass? Roll » (game/src/app/stuck.js): the free gaps of the row ahead, the watch over 2.5 s,
// and a real alley of a village: a big snowman held back by the houses, a smaller one going through.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Sim, playerSize } from '../game/src/sim/sim.js';
import { widestGap, tooWide, createStuckWatch, pushesUp, tooBigAhead, rollReady } from '../game/src/app/stuck.js';

const UP = 25; // direction index of up the map

test('widestGap: the widest free span between blocked spans', () => {
  assert.equal(widestGap([], 0, 320), 320);
  assert.equal(
    widestGap(
      [
        [100, 150],
        [20, 60],
      ],
      0,
      320,
    ),
    170,
  );
  assert.equal(
    widestGap(
      [
        [-10, 100],
        [90, 200],
        [260, 330],
      ],
      0,
      320,
    ),
    60,
  );
});

test('tooWide: no gap for him, one for a snowman of the start size', () => {
  assert.equal(tooWide(80, 45), true);
  assert.equal(tooWide(100, 45), false); // he fits
  assert.equal(tooWide(20, 45), false); // a wall: nobody fits
});

test('pushesUp: up, up-left, up-right; not sideways, not down, not idle', () => {
  assert.equal(pushesUp(UP), true);
  assert.equal(pushesUp(UP - 3), true);
  assert.equal(pushesUp(UP + 3), true);
  assert.equal(pushesUp(UP + 64), true); // with the roll bit
  assert.equal(pushesUp(1), false);
  assert.equal(pushesUp(9), false);
  assert.equal(pushesUp(0), false);
});

test('the watch: 150 ticks held back, with a roll ready; progress or letting go starts over', () => {
  const held = { progress: -1000, up: true, bump: true, tooBig: true, ready: true };
  let w = createStuckWatch();
  for (let k = 1; k < 150; k++) assert.equal(w(held), false);
  assert.equal(w(held), true);

  w = createStuckWatch();
  for (let k = 0; k < 140; k++) w(held);
  w({ ...held, progress: -1010 }); // he went further
  for (let k = 1; k < 149; k++) assert.equal(w(held), false);

  w = createStuckWatch();
  for (let k = 0; k < 140; k++) w(held);
  for (let k = 0; k < 30; k++) w({ ...held, up: false }); // let go for half a second
  for (let k = 1; k < 149; k++) assert.equal(w(held), false);

  w = createStuckWatch();
  for (let k = 0; k < 200; k++) assert.equal(w({ ...held, ready: false }), false); // no roll yet
  assert.equal(w(held), true); // then it is ready

  w = createStuckWatch();
  for (let k = 0; k < 300; k++) assert.equal(w({ ...held, tooBig: false }), false); // held back, but not by his size
});

/** In the first village of the seed, below an alley of its lower row, pushing up for 6 s at this size. */
function alley(life) {
  const sim = new Sim('quiet-28', {});
  const z = [0, 1, 2, 3, 4, 5, 6].map((i) => sim.chunk(i).zone).find((z) => z?.kind === 'village');
  const row = z.solids.filter((o) => o.kind === 'house' && o.row === 1).sort((a, b) => a.x - b.x);
  const x = (row[0].x + row[0].w / 2 + row[1].x - row[1].w / 2) / 2;
  for (let k = 0; k < 20; k++) {
    Object.assign(sim.p, { x, y: row[0].y + 90, life }, playerSize(life));
    sim.p.maxProgress = Math.min(sim.p.maxProgress, sim.p.y);
    sim.step(0);
  }
  const watch = createStuckWatch();
  let at = -1;
  for (let k = 0; k < 360 && at < 0; k++) {
    sim.p.life = Math.max(sim.p.life, life); // no melting meanwhile
    sim.step(UP);
    const p = sim.p;
    if (watch({ progress: p.maxProgress, up: true, bump: !!p.bump, tooBig: tooBigAhead(sim), ready: rollReady(sim) })) at = k;
  }
  return { at, passed: sim.p.y < row[0].y - 30 };
}

test('a village alley: too narrow for a big snowman (the hint), wide enough for a smaller one (none)', () => {
  const big = alley(520);
  assert.equal(big.passed, false);
  assert.ok(big.at >= 150 && big.at < 200, `hint at tick ${big.at}`);
  const small = alley(260);
  assert.equal(small.passed, true);
  assert.equal(small.at, -1);
});
