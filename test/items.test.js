// The merchant and the pockets (items.js): what a purchase needs (zone, stock, purse, a free pocket), what
// each item does when used, and how the effects run out. The server replays these inputs: a rule that
// drifts here changes the score of a run already played.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Sim, RULES, MAX_LIFE, W } from '../game/src/sim/sim.js';
import { itemsStep, itemByCode, itemPrice, itemDuration, purseOf, stockLeft, actBuy, actUse, SPRING_BOUNCES, SHOP_ITEMS } from '../game/src/sim/items.js';

const SEED = 'jour:2026121300';

/** A run with `flakes` golden snowflakes, standing in the zone of the first merchant whose offer holds `code`. */
function atShop(code, flakes = 100) {
  const sim = new Sim(SEED, { rules: RULES });
  sim.events = [];
  sim.stats.flakes = flakes;
  const shop = sim.shops.upTo(-80_000).find((s) => s.offer.includes(code));
  assert.ok(shop, `a merchant sells item ${code}`);
  sim.p.x = shop.side < 0 ? 40 : W - 40;
  sim.p.y = shop.y;
  return { sim, shop, j: shop.offer.indexOf(code) };
}

const buy = (sim, j) => itemsStep(sim, 4 + j);
const use = (sim, s) => itemsStep(sim, 1 + s);
const lastEvent = (sim) => sim.events.at(-1);

test('the merchants of a seed are always the same, the rocket is no longer sold', () => {
  const a = new Sim(SEED, { rules: RULES }).shops.upTo(-40_000);
  const b = new Sim(SEED, { rules: RULES }).shops.upTo(-40_000);
  assert.deepEqual(a, b);
  assert.ok(a.length >= 4);
  for (const s of a) {
    assert.ok(!s.offer.includes(2), 'no rocket');
    assert.equal(s.offer.length, 3); // 3 common, or 2 common + the stone
    assert.ok(s.half >= 45 && s.half <= 85);
  }
  assert.ok(!a[0].offer.includes(6), 'no stone at the first merchant');
  assert.ok(!SHOP_ITEMS.some((it) => it.id === 'fusee'));
});

test('buying: in the zone, with the purse, while in stock, into the first free pocket', () => {
  const { sim, shop, j } = atShop(1);
  const price = itemPrice(itemByCode(1), sim.rules);
  buy(sim, j);
  assert.equal(lastEvent(sim).k, 'buy');
  assert.deepEqual(sim.p.pockets, [1, 0, 0]);
  assert.equal(purseOf(sim), 100 - price);
  assert.equal(sim.stats.bought, 1);
  assert.equal(stockLeft(sim, shop, j), 1);
  buy(sim, j);
  assert.deepEqual(sim.p.pockets, [1, 1, 0]);
  buy(sim, j);
  assert.deepEqual(lastEvent(sim), { k: 'buyNo', why: 'stock', x: sim.p.x, y: sim.p.y });
  assert.equal(purseOf(sim), 100 - 2 * price);
});

test('buying is refused: an empty purse, far from the merchant, full pockets', () => {
  const { sim, shop, j } = atShop(1, 5);
  buy(sim, j);
  assert.equal(lastEvent(sim).why, 'purse');
  const n = sim.events.length;
  itemsStep(sim, 7); // beyond the last slot: not an action
  assert.equal(sim.events.length, n);
  sim.stats.flakes = 100;
  sim.p.x = shop.side < 0 ? W - 40 : 40; // the other side of the track
  buy(sim, j);
  assert.equal(lastEvent(sim).why, 'far');
  sim.p.x = shop.side < 0 ? 40 : W - 40;
  sim.p.y = shop.y + shop.half + 1;
  buy(sim, j);
  assert.equal(lastEvent(sim).why, 'far');
  sim.p.y = shop.y;
  sim.p.pockets = [3, 3, 3];
  buy(sim, j);
  assert.equal(lastEvent(sim).why, 'full');
  assert.equal(sim.stats.bought, 0);
  assert.equal(sim.spent, 0);
});

test('the bucket gives snow at once, up to the most he can hold, and frees its pocket', () => {
  const { sim } = atShop(1);
  sim.p.pockets = [1, 1, 0];
  sim.p.life = 100;
  use(sim, 0);
  assert.equal(sim.p.life, 180);
  assert.deepEqual(sim.p.pockets, [0, 1, 0]);
  sim.p.life = MAX_LIFE - 10;
  use(sim, 1);
  assert.equal(sim.p.life, MAX_LIFE);
  assert.equal(sim.stats.used, 2);
  use(sim, 2); // an empty pocket: nothing
  assert.equal(sim.stats.used, 2);
});

test('an effect runs its time, then its pocket is empty', () => {
  const { sim } = atShop(3);
  sim.p.pockets = [3, 0, 0];
  use(sim, 0);
  const ticks = itemDuration(itemByCode(3), sim.rules);
  assert.equal(sim.p.using[0], ticks);
  assert.equal(sim.p.aimant, ticks);
  for (let t = 1; t < ticks; t++) itemsStep(sim, 0);
  assert.equal(sim.p.aimant, 1);
  itemsStep(sim, 0);
  assert.equal(sim.p.aimant, 0);
  assert.deepEqual(sim.p.pockets, [0, 0, 0]);
  assert.equal(lastEvent(sim).k, 'itemEnd');
});

test('the same effect in two pockets: the second waits for the first to end', () => {
  const { sim } = atShop(3);
  sim.p.pockets = [3, 3, 0];
  use(sim, 0);
  use(sim, 1);
  assert.deepEqual(sim.p.using.map(Boolean), [true, false, false]);
  assert.equal(sim.stats.used, 1);
});

test('the endless roll: pressed again it stops, the others just run their time', () => {
  const { sim } = atShop(5);
  sim.p.pockets = [5, 3, 0];
  use(sim, 0);
  use(sim, 1);
  assert.ok(sim.p.roll > 0 && sim.p.aimant > 0);
  use(sim, 0);
  assert.equal(sim.p.roll, 0);
  assert.equal(sim.p.dash, 0);
  assert.equal(lastEvent(sim).early, 1);
  use(sim, 1);
  assert.ok(sim.p.aimant > 0, 'the magnet does not stop');
});

test('the stone lasts 10 s, the spring launches its first bounce at once', () => {
  const { sim } = atShop(6);
  assert.equal(itemDuration(itemByCode(6), sim.rules), 600);
  sim.p.pockets = [6, 4, 0];
  use(sim, 0);
  assert.equal(sim.p.stone, 600);
  use(sim, 1);
  assert.equal(sim.p.hop, 1);
  assert.equal(sim.p.air, SPRING_BOUNCES[0].air);
  assert.equal(sim.p.springLeft, SPRING_BOUNCES.length - 1);
});

test('the actions come in the high byte of the input', () => {
  const { sim, j } = atShop(1);
  const y = sim.p.y;
  sim.step(actBuy(j));
  assert.ok(
    sim.events.some((e) => e.k === 'buy'),
    'bought through Sim.step',
  );
  assert.deepEqual(sim.p.pockets, [1, 0, 0]);
  sim.p.life = 100;
  sim.step(actUse(0));
  assert.ok(sim.p.life > 150, 'used through Sim.step');
  assert.ok(Math.abs(sim.p.y - y) < 20);
});
