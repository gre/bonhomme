import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dopplerFactor, passing, isCloseCall, HORN } from '../game/src/audio/audio.js';

const semis = (f) => 12 * Math.log2(f);

test('doppler: higher coming, lower going, a few semitones at most', () => {
  // a fast car (0.58 px/ms) on a lane 40 px from the snowman
  const coming = semis(dopplerFactor(-300, -40, 0.58, 0));
  const going = semis(dopplerFactor(300, -40, 0.58, 0));
  assert.ok(coming > 2.5 && coming < 4, `coming ${coming}`);
  assert.ok(going < -2 && going > -4, `going ${going}`);
  assert.equal(dopplerFactor(0, -40, 0.58, 0), 1); // right beside him: no radial speed
  // a slow car bends a little, a very fast one is capped
  assert.ok(Math.abs(semis(dopplerFactor(-300, -40, 0.08, 0))) < 0.6);
  assert.ok(semis(dopplerFactor(-300, 0, 3, 0)) <= 4 + 1e-9);
  // a crossroads car coming down toward him (vy)
  assert.ok(semis(dopplerFactor(0, -200, 0, 0.4)) > 2);
});

test('close call: past him, just beside his hit box', () => {
  const p = { x: 200, y: 0, h: 30 };
  const car = (x, y) => passing({ x, y, vx: 0.5 }, p);
  const before = car(190, -50);
  const after = car(205, -50);
  assert.ok(isCloseCall(before.along, after.along, after.aside, p));
  const far = car(205, -120);
  assert.ok(!isCloseCall(before.along, far.along, far.aside, p)); // a lane further: no
  assert.ok(!isCloseCall(after.along, car(215, -50).along, 50, p)); // already past
  const through = car(205, -5);
  assert.ok(!isCloseCall(before.along, through.along, through.aside, p)); // through him (roll, jump)
});

test('horns are a rare surprise', () => {
  assert.ok(HORN.chance <= 0.2 && HORN.every >= 20);
});
