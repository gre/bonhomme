import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dopplerFactor, passing, isCloseCall, HORN, audio } from '../game/src/audio/audio.js';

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

test('horns are a rare surprise: the chance roll and the cooldown', () => {
  // a fake WebAudio context: every node and param accepts anything; count the horn oscillators
  let oscs = 0;
  const node = () => new Proxy(() => {}, { get: (_, k) => (k === 'connect' ? () => node() : node()), set: () => true, apply: () => node() });
  const ctx = new Proxy(
    { state: 'running', currentTime: 0 },
    { get: (o, k) => (k in o ? o[k] : k === 'createOscillator' ? () => (oscs++, node()) : () => node()) },
  );
  const saved = { ctx: audio.ctx, master: audio.master, muted: audio.muted, random: Math.random };
  Object.assign(audio, { ctx, master: node(), muted: false, hornAt: -Infinity });
  const p = { x: 200, y: 0, h: 30 };
  const pass = (key, roll) => {
    Math.random = () => roll;
    audio.honks([{ key, x: 190, y: -50, vx: 0.5 }], p);
    audio.honks([{ key, x: 205, y: -50, vx: 0.5 }], p);
  };
  try {
    pass('a', HORN.chance + 0.01); // a close call, not picked
    assert.equal(oscs, 0);
    pass('b', 0); // picked: beep-beep (2 blasts x 2 tones)
    assert.equal(oscs, 4);
    ctx.currentTime = HORN.every - 1;
    pass('c', 0); // picked, but too soon after the last one
    assert.equal(oscs, 4);
    ctx.currentTime = HORN.every + 1;
    pass('d', 0);
    assert.equal(oscs, 8);
    assert.ok(HORN.chance <= 0.2 && HORN.every >= 20); // a surprise now and then
  } finally {
    Math.random = saved.random;
    Object.assign(audio, { ctx: saved.ctx, master: saved.master, muted: saved.muted });
  }
});
