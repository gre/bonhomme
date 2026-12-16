/*
 * Bonhomme: a snowman runner. https://github.com/gre/bonhomme
 * Copyright (C) 2014-2026 @greweb
 *
 * This program is free software: you can redistribute it and/or modify it under the terms of the
 * GNU General Public License as published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version. See LICENSE.
 */

// Objects of the merchant (retours 48, 49, 50; rules ≥ ITEM_RULES), shared by the simulation
// (client/sim.js, replayed by server.js) and the client (HUD, pockets, shop panel, 3D).
//
// - Golden snowflakes picked in a run fill a purse (stats.flakes − spent): they only buy objects
//   from the merchant, nothing else.
// - The merchant has his stall beside the track every 800 m ± 400 m (a pure function of the seed:
//   the server chooses the seed, so it chooses where he stands). His offer (3 objects, a stock for
//   each) also comes from the seed. Passing beside his stall is enough to buy (no stop).
// - Three pockets. An object bought goes into the first free pocket; using it launches its effect,
//   the pocket stays busy (and shows the time left) until the effect is over. The endless roll stops
//   when its pocket is pressed again.
// - Everything happens in the simulation from the inputs (bits 8..10 of a tick's input: one action),
//   so the server replays purchases, stocks, effects and collisions: a client cannot cheat.
//
// Import note: sim.js imports this module and this module imports sim.js (cycle). Nothing from
// sim.js is used at the top level here, only inside functions.

import { W, ROAD_H, MAX_LIFE, RULES, rng, dashTicks, CHUNK, RULES_DTRIG, dsin, dcos, EDGE_RULES, edgeHalf } from './sim.js';

export const ITEM_RULES = 31;
export const ITEM_RULES_35 = 35; // rules 35: doubled prices (B11), spring multi-bounce (B18), magnet ground snow (B17)
export const ITEM_RULES_37 = 37; // rules 37: stone lasts 10 s (retour #71)
export const ITEM_RULES_41 = 41; // rules 41: rocket removed from shops (#120); crossing wrecks pushed by cars (#122)
export const POCKETS = 3;
/** Input action (bits 8..10): 1..3 = use pocket 1..3, 4..6 = buy the merchant's object 1..3. */
export const ACT_SHIFT = 8;
export const ACT_MAX = 6;
export const actUse = (s) => (1 + s) << ACT_SHIFT;
export const actBuy = (j) => (4 + j) << ACT_SHIFT;

const ROLL_V = 0.44; // px/ms: the endless roll (walking 0.25, a roll's launch 0.78)
const ROCKET_MULT = 1.7; // speed of the rocket
const STONE_MULT = 0.85; // a stone is heavy
const BUCKET_GIFT = 80;
const MAGNET_R = 90; // the golden magnet: golden snowflakes are taken this much further
const SPRING_AIR = 1.75; // rules 31..34: the spring makes jumps last this much longer…
export const SPRING_LIFT = 1.6; // …and go higher (drawn)
/** Rules ≥ 35 (B18, retour #61): 4 successive bounces, getting shorter and lower; the first flies over everything. */
export const SPRING_BOUNCES = [
  { air: 96, vy: 0.55, lift: 3.6 },
  { air: 66, vy: 0.44, lift: 2.3 },
  { air: 44, vy: 0.35, lift: 1.45 },
  { air: 28, vy: 0.28, lift: 0.95 },
];
const SPRING_TICKS_35 = SPRING_BOUNCES.reduce((a, b) => a + b.air, 0) + 4; // 238 ticks (~4 s)

/** Full catalogue including retired items (code = what a pocket holds in the simulation, 1..6) for historical replays (rules ≤ 40). */
export const ALL_SHOP_ITEMS = [
  { code: 1, id: 'seau', name: 'Snow bucket', short: '+80 snow right away', price: 6, priceOld: 3, ticks: 0, color: '#4aa3ff' },
  { code: 2, id: 'fusee', name: 'Rocket', short: 'Very fast for 4 s', price: 8, priceOld: 4, ticks: 240, color: '#ff6b35', retired: true },
  { code: 3, id: 'aimant', name: 'Golden magnet', short: 'Pulls snowflakes, grows fast on snow (12 s)', price: 6, priceOld: 3, ticks: 720, color: '#f2a900' },
  {
    code: 4,
    id: 'ressort',
    name: 'Spring',
    short: '4 big bounces over everything',
    price: 10,
    priceOld: 5,
    ticks: 600,
    ticks35: SPRING_TICKS_35,
    color: '#2e9e4f',
  },
  { code: 5, id: 'roulade', name: 'Endless roll', short: 'Invincible roll 5 s (press again: stop)', price: 14, priceOld: 7, ticks: 300, color: '#2f6fdf' },
  {
    code: 6,
    id: 'pierre',
    name: 'Stone',
    short: 'Invincible 10 s: smashes cars and trains',
    price: 28,
    priceOld: 14,
    ticks: 360,
    ticks37: 600,
    color: '#7d8597',
    rare: true,
  },
];
/** Active shop catalogue (rules ≥ 41: rocket removed, Kanban #120). */
export const SHOP_ITEMS = ALL_SHOP_ITEMS.filter((it) => !it.retired);
export const itemByCode = (code) => ALL_SHOP_ITEMS[code - 1] || null;
export const itemById = (id) => ALL_SHOP_ITEMS.find((it) => it.id === id) || null;
/** Price of an item under these rules (rules ≥ 35: doubled, B11). */
export const itemPrice = (it, rules = RULES) => (!it ? 0 : rules >= ITEM_RULES_35 ? it.price : it.priceOld);
/** Duration in ticks of an item under these rules (rules ≥ 35: spring covers its 4 bounces; rules ≥ 37: stone lasts 10 s). */
export const itemDuration = (it, rules = RULES) =>
  !it ? 0 : rules >= ITEM_RULES_37 && it.ticks37 ? it.ticks37 : rules >= ITEM_RULES_35 && it.ticks35 ? it.ticks35 : it.ticks;
/** Field of sim.p holding the ticks left of an effect. */
const FIELD = { fusee: 'fusee', aimant: 'aimant', ressort: 'ressort', roulade: 'roll', pierre: 'stone' };

// ── the merchant ────────────────────────────────────────────────────────────
export const SHOP_EVERY = 8000; // world units (800 m)…
export const SHOP_SPREAD = 4000; // …± 400 m
export const SHOP_HALF = 85; // the zone where one buys: this far above and below the stall…
export const SHOP_REACH = 165; // …and this far from his side of the track
const SHOP_CLEAR = 40; // no road, map piece or lane this close to the zone (a car's nose, a big snowman)…
const SHOP_MIN_HALF = 45; // …which may get smaller between two roads (never under this)
export const SHOP_SEARCH = 100; // steps of 25 units
const STONE_FROM = 1; // never at the first merchant (the stone is « un peu plus avancé »)
const STONE_CHANCE = 0.45;
const COMMON_40 = [1, 2, 3, 4, 5];
const COMMON_41 = [1, 3, 4, 5]; // rules ≥ 41: rocket (2) removed (Kanban #120)

/** Free room around y (world units, up and down): distance to the nearest road, map piece or lane. */
function freeAround(chunkOf, y) {
  let d = Infinity;
  const near = (a, b) => (d = Math.min(d, y < a ? a - y : y > b ? y - b : 0));
  for (let i = Math.floor(-(y + 400) / 500); i <= Math.floor(-(y - 400) / 500) + 1; i++) {
    if (i < 2) return 0;
    const c = chunkOf(i);
    if (c.zone) near(c.zone.y0 - 20, c.zone.y1 + 20);
    for (const r of c.roads) near(r.y, r.y + ROAD_H);
    for (const h of c.hazards || []) if (h.kind === 'plow' || h.kind === 'salt') near(h.y - h.h / 2, h.y + h.h / 2);
  }
  return d;
}

/** The merchants of a map, made on demand in order (pure: seed + map). */
export class ShopLine {
  constructor(seed, chunkOf, rules = RULES) {
    this.r = rng(String(seed) + ':marchand');
    this.chunkOf = chunkOf;
    this.rules = rules;
    this.list = [];
    this.lastY = 0;
    this.extra = []; // rules ≥ 32: the stalls of the practice village (below the start, positive y)
  }

  #next() {
    const r = this.r;
    const n = this.list.length;
    const target = this.lastY - (SHOP_EVERY - SHOP_SPREAD + r() * 2 * SHOP_SPREAD);
    const side = r() < 0.5 ? -1 : 1;
    const stone = n >= STONE_FROM && r() < STONE_CHANCE;
    const pool = (this.rules >= ITEM_RULES_41 ? COMMON_41 : COMMON_40).slice();
    const offer = [];
    for (let k = 0; k < (stone ? 2 : 3); k++) offer.push(pool.splice(Math.floor(r() * pool.length), 1)[0]);
    offer.sort((a, b) => a - b);
    if (stone) offer.push(6);
    const stock = offer.map((code) => (code === 6 ? 1 : 2));
    // a free place for the stall: from the target up the map, by steps of 25 (up to 250 m), the first
    // with room for the whole zone, else the roomiest (the zone is then smaller: between two roads)
    let best = { y: target, room: -1 };
    for (let k = 0; k < SHOP_SEARCH; k++) {
      const y = target - k * 25;
      const room = freeAround(this.chunkOf, y);
      if (room > best.room) best = { y, room };
      if (room >= SHOP_HALF + SHOP_CLEAR) break;
    }
    const y = best.y;
    this.lastY = y;
    const half = Math.round(Math.max(SHOP_MIN_HALF, Math.min(SHOP_HALF, best.room - SHOP_CLEAR)));
    const shop = { n, y: Math.round(y), half, side, x: side < 0 ? -26 : W + 26, offer, stock };
    this.list.push(shop);
    return shop;
  }

  /** Merchants down to the world y (included, up the map is negative y). */
  upTo(y) {
    while (this.lastY > y - SHOP_EVERY - SHOP_SPREAD - 400) this.#next();
    return this.list;
  }

  /** Merchants down to y, and those of the practice village (to draw, to buy). */
  shown(y) {
    return this.extra.length ? this.upTo(y).concat(this.extra) : this.upTo(y);
  }

  /** The merchant whose zone holds (x, y), or null. */
  at(x, y) {
    for (const s of this.shown(y)) if (Math.abs(y - s.y) < s.half && (s.side < 0 ? x < SHOP_REACH : x > W - SHOP_REACH)) return s;
    return null;
  }

  /** The next merchant up the map from y (for the HUD: « Marchand dans 230 m »). */
  ahead(y) {
    for (const s of this.upTo(y)) if (s.y < y + s.half) return s;
    return null;
  }
}

// ── calm around the merchant ────────────────────────────────────────────────
const CALM_MARGIN = 50; // ball half size + snowman half size: a shot this close to the zone could touch him

/** The zone where one buys, widened by CALM_MARGIN: [x0, y0, x1, y1]. */
export function shopBox(shop, margin = CALM_MARGIN) {
  const x0 = shop.side < 0 ? -60 : W - SHOP_REACH;
  const x1 = shop.side < 0 ? SHOP_REACH : W + 60;
  return [x0 - margin, shop.y - shop.half - margin, x1 + margin, shop.y + shop.half + margin];
}

/** Does the segment (x, y) → (x + dx, y + dy) touch the box? (slabs) */
function segBox(x, y, dx, dy, [x0, y0, x1, y1]) {
  let t0 = 0;
  let t1 = 1;
  for (const [p, d, lo, hi] of [
    [x, dx, x0, x1],
    [y, dy, y0, y1],
  ]) {
    if (Math.abs(d) < 1e-9) {
      if (p < lo || p > hi) return false;
      continue;
    }
    let a = (lo - p) / d;
    let b = (hi - p) / d;
    if (a > b) [a, b] = [b, a];
    t0 = Math.max(t0, a);
    t1 = Math.min(t1, b);
    if (t0 > t1) return false;
  }
  return true;
}

/** Can this cannon's shots reach the box? Every direction it may fire (head drift, random spread) and its
 *  longest shot; shots leave the field past x −60 / W + 60 (Sim keeps none there). dt (rules ≥
 *  RULES_DTRIG): the game's own trigonometry and a plain sqrt (Math's may differ by a bit between engines). */
export function cannonReaches(sp, box, dt = false) {
  const len = sp.vel * (1 + (sp.randVel || 0) / 2) * sp.life + (sp.front || 0);
  if (sp.x < box[0] - len || sp.x > box[2] + len || sp.y < box[1] - len || sp.y > box[3] + len) return false;
  // a turning cannon fires, over time, in every direction: within reach of the box is enough
  if (sp.rot) {
    const dx = Math.max(box[0] - sp.x, 0, sp.x - box[2]);
    const dy = Math.max(box[1] - sp.y, 0, sp.y - box[3]);
    return (dt ? Math.sqrt(dx * dx + dy * dy) : Math.hypot(dx, dy)) <= len;
  }
  const spread = (sp.randAng || 0) / 2;
  for (const da of spread ? [-spread, -spread / 2, 0, spread / 2, spread] : [0]) {
    const a = sp.ang + da;
    if (segBox(sp.x, sp.y, (dt ? dcos(a) : Math.cos(a)) * len, (dt ? dsin(a) : Math.sin(a)) * len, box)) return true;
  }
  return false;
}

/** The chunk without the cannons (snowballs, fireballs, chimneys) that could fire into a merchant's zone:
 *  he must never get shot while buying. Same chunk if none. Rules ≥ 31 (Sim.chunk). */
export function calmChunk(sim, c) {
  const guns = c.spawners.filter((sp) => sp.kind !== 'car');
  if (!guns.length && !c.rocks) return c;
  const yTop = -(c.i * CHUNK) - 2500;
  const yBot = -((c.i - 1) * CHUNK) + 2500;
  const boxes = sim.shops
    .upTo(yTop)
    .filter((sh) => sh.y > yTop && sh.y < yBot)
    .map((sh) => shopBox(sh));
  if (!boxes.length) return c;
  const dt = sim.rules >= RULES_DTRIG;
  const spawners = c.spawners.filter((sp) => sp.kind === 'car' || !boxes.some((b) => cannonReaches(sp, b, dt)));
  let out = spawners.length === c.spawners.length ? c : { ...c, spawners, calmed: c.spawners.length - spawners.length };
  if (c.rocks) {
    // rules ≥ 45 (Kanban #183): no rock of the field in front of a stall (only rocks go: the way stays open)
    const rocks = c.rocks.filter((o) => !boxes.some((b) => o.x + o.r > b[0] && o.x - o.r < b[2] && o.y + o.r > b[1] && o.y - o.r < b[3]));
    if (rocks.length !== c.rocks.length) out = { ...out, rocks };
  }
  return out;
}

// ── in the simulation ───────────────────────────────────────────────────────
/** Sets up the objects of a run (rules ≥ ITEM_RULES). */
export function itemsInit(sim) {
  const p = sim.p;
  p.pockets = [0, 0, 0];
  p.using = [0, 0, 0];
  p.roll = p.stone = p.fusee = p.ressort = p.aimant = p.hop = 0;
  p.springLeft = p.springV = p.springLift = 0;
  // the merchants are placed on the map as generated (roads, map pieces, lanes: no cannon matters), then
  // sim.chunk() takes away the cannons that could fire into their zones (calmChunk)
  const raw = new Map();
  sim.shops = new ShopLine(
    sim.seed,
    (i) => {
      let c = raw.get(i);
      if (!c) {
        c = sim.maker.raw(i);
        raw.set(i, c);
        if (raw.size > 32) raw.delete(raw.keys().next().value);
      }
      return c;
    },
    sim.rules,
  );
  sim.bought = new Map(); // `${shop.n}:${slot}` → how many bought
  sim.spent = 0;
  sim.wrecks = new Map(); // car key → { t, x, y, vx, vy, look, cross… }: cars broken on a stone
  sim.derails = new Map(); // zone id * 1000 + passage → { t, x, zid, k }: trains derailed by a stone
  sim.derailedZones = new Set(); // rules ≥ 36 (B15): railway zones whose train derailed (no more trains)
  sim.trainWrecks = []; // rules ≥ 36 (B15): solid overturned wagons left on/beside the rails
  Object.assign(sim.stats, { spent: 0, bought: 0, used: 0, wrecks: 0, derails: 0 });
}

/** Golden snowflakes left to spend. */
export const purseOf = (sim) => Math.max(0, (sim.stats.flakes || 0) - (sim.spent || 0));
/** Stock left of a merchant's slot. */
export const stockLeft = (sim, shop, j) => (shop && j < shop.offer.length ? shop.stock[j] - (sim.bought?.get(`${shop.n}:${j}`) || 0) : 0);

function syncFields(p) {
  p.roll = p.stone = p.fusee = p.ressort = p.aimant = 0;
  for (let s = 0; s < POCKETS; s++) {
    if (!p.using[s]) continue;
    const it = itemByCode(p.pockets[s]);
    if (it && FIELD[it.id]) p[FIELD[it.id]] = p.using[s];
  }
}

/** One tick of the objects, before the move: effects run down, then this tick's action (buy / use). */
export function itemsStep(sim, act) {
  const p = sim.p;
  for (let s = 0; s < POCKETS; s++) {
    if (!p.using[s]) continue;
    p.using[s]--;
    if (!p.using[s]) {
      const it = itemByCode(p.pockets[s]);
      p.pockets[s] = 0;
      if (it?.id === 'roulade') p.dash = 0;
      sim.events.push({ k: 'itemEnd', id: it?.id || '', s, x: p.x, y: p.y });
    }
  }
  if (act >= 4 && act <= 6) buy(sim, act - 4);
  else if (act >= 1 && act <= 3) use(sim, act - 1);
  syncFields(p);
}

function buy(sim, j) {
  const p = sim.p;
  const shop = sim.shops.at(p.x, p.y);
  const no = (why) => sim.events.push({ k: 'buyNo', why, x: p.x, y: p.y });
  if (!shop || j >= shop.offer.length) return no('far');
  const it = itemByCode(shop.offer[j]);
  const price = itemPrice(it, sim.rules);
  if (stockLeft(sim, shop, j) <= 0) return no('stock');
  if (purseOf(sim) < price) return no('purse');
  const s = p.pockets.findIndex((c, k) => !c && !p.using[k]);
  if (s < 0) return no('full');
  p.pockets[s] = it.code;
  sim.spent += price;
  sim.stats.spent += price;
  sim.stats.bought++;
  const key = `${shop.n}:${j}`;
  sim.bought.set(key, (sim.bought.get(key) || 0) + 1);
  sim.events.push({ k: 'buy', id: it.id, s, j, shop: shop.n, x: p.x, y: p.y });
}

function use(sim, s) {
  const p = sim.p;
  const it = itemByCode(p.pockets[s]);
  if (!it) return;
  if (p.using[s]) {
    // pressed again while it runs: the endless roll stops (the others just run their time)
    if (it.id !== 'roulade') return;
    p.using[s] = 0;
    p.pockets[s] = 0;
    p.dash = 0;
    sim.events.push({ k: 'itemEnd', id: it.id, s, x: p.x, y: p.y, early: 1 });
    return;
  }
  // the same effect already running from another pocket: wait for it to end
  for (let k = 0; k < POCKETS; k++) if (k !== s && p.using[k] && p.pockets[k] === it.code) return;
  sim.stats.used++;
  if (it.id === 'seau') {
    p.life = Math.min(MAX_LIFE, p.life + BUCKET_GIFT);
    p.pockets[s] = 0;
    sim.snowMark = p.maxProgress;
  } else {
    p.using[s] = sim.itemTicks?.[it.id] || itemDuration(it, sim.rules); // itemTicks: visual studies only (client)
    if (it.id === 'roulade') p.dashDir = p.dir || 25;
    if (it.id === 'ressort' && sim.rules >= ITEM_RULES_35) springLaunch(sim);
  }
  sim.events.push({ k: 'use', id: it.id, s, x: p.x, y: p.y, v: it.id === 'seau' ? BUCKET_GIFT : 0 });
}

/** Rules ≥ 35 (B18): start bounce #idx of the spring sequence (0..SPRING_BOUNCES.length - 1). */
export function springBounce(sim, idx) {
  const p = sim.p;
  const b = SPRING_BOUNCES[idx];
  if (!b) return false;
  p.air = p.airMax = b.air;
  p.hop = idx + 1;
  p.springLeft = SPRING_BOUNCES.length - 1 - idx;
  p.springV = b.vy;
  p.springLift = b.lift;
  p.jumpCd = 0;
  p.dash = 0;
  sim.stats.jumps++;
  sim.events.push({ k: 'jump', x: p.x, y: p.y, spring: idx + 1 });
  return true;
}

/** Rules ≥ 35: using the spring immediately launches bounce 0 (cancels roll/sled). */
export function springLaunch(sim) {
  springBounce(sim, 0);
}

/** Rules ≥ 35: launch the next bounce in the sequence, or end the spring pocket when done. */
export function springNext(sim) {
  const p = sim.p;
  if (p.springLeft > 0) {
    const idx = SPRING_BOUNCES.length - p.springLeft;
    return springBounce(sim, idx);
  }
  p.hop = 0;
  p.springV = 0;
  p.springLift = 0;
  // finish the spring pocket if it still has a couple of ticks left
  for (let s = 0; s < POCKETS; s++) {
    if (p.using[s] && itemByCode(p.pockets[s])?.id === 'ressort') {
      p.using[s] = 0;
      p.pockets[s] = 0;
      p.ressort = 0;
      sim.events.push({ k: 'itemEnd', id: 'ressort', s, x: p.x, y: p.y });
    }
  }
  return false;
}

/** The endless roll moves him (instead of walking): steered by the stick, fast, invulnerable like a roll.
 *  p.dash cycles so that everything that knows the roll (collisions, drawing) sees him rolling. */
export function rollMove(sim, dir, dirX, dirY) {
  const p = sim.p;
  if (dir) p.dashDir = dir;
  const n = dashTicks(sim.rules) - 1;
  p.dash = 1 + (p.roll % n);
  p.moving++;
  p.vx = dirX[p.dashDir] * ROLL_V;
  p.vy = dirY[p.dashDir] * ROLL_V;
}

/** Walking speed factor of the objects. */
export const speedMult = (p) => (p.fusee > 0 ? ROCKET_MULT : 1) * (p.stone > 0 ? STONE_MULT : 1);
/** A jump launched with the spring: longer. */
export const springAir = (ticks) => Math.round(ticks * SPRING_AIR);
/** Extra reach for golden snowflakes (golden magnet). */
export const flakeReach = (p) => (p.aimant > 0 ? MAGNET_R : 0);

/** A car runs into the stone / roll: broken (gone from traffic). Rules ≥ 36 (B16): stays on the road and is pushed by following cars. */
export function wreckCar(sim, c, x, y) {
  sim.hitCars.add(c.key);
  sim.stats.wrecks++;
  const vx = c.cross ? c.v * c.ca : c.vx;
  const vy = c.cross ? c.v * c.sa : 0;
  sim.wrecks.set(c.key, {
    key: c.key,
    t: sim.t,
    x: c.x,
    y: c.y,
    vx,
    vy,
    look: c.look,
    hx: x,
    hy: y,
    cross: Boolean(c.cross),
    dir: vx >= 0 ? 1 : -1,
    pushed: false,
  });
  if (sim.rules < 36) {
    for (const [k, w] of sim.wrecks) if (sim.t - w.t > 30000) sim.wrecks.delete(k);
  }
  sim.events.push({ k: 'wreck', x, y, vx, vy, key: c.key });
}

/** (stepWrecks) Car c pushes the wrecks of list it runs into. */
function pushWrecks(sim, c, list, dt) {
  // (whether it hit him is looked up only once it touches a wreck: before, nothing happens either way)
  let hit = null;
  if (c.cross) {
    if (sim.rules < ITEM_RULES_41 || !c.moving || !c.v) return;
    const cvx = c.v * c.ca;
    const cvy = c.v * c.sa;
    for (let wI = 0, wA = list; wI < wA.length; wI++) {
      const w = wA[wI];
      if (w.x < -80 || w.x > W + 80) continue;
      const dx = w.x - c.x;
      const dy = w.y - c.y;
      const along = dx * c.ca + dy * c.sa;
      const perp = Math.abs(-dx * c.sa + dy * c.ca);
      if (along >= -10 && along < 76 && perp < 34) {
        if ((hit ??= sim.hitCars.has(c.key))) break;
        w.x += cvx * dt;
        w.y += cvy * dt;
        w.pushed = true;
      }
    }
    return;
  }
  if (!c.vx) return;
  for (let wI = 0, wA = list; wI < wA.length; wI++) {
    const w = wA[wI];
    if (w.cross || w.x < -56 || w.x > W + 56) continue;
    if (Math.abs(c.y - w.y) > 32) continue;
    const ahead = c.vx > 0 ? w.x >= c.x - 10 && w.x - c.x < 78 : w.x <= c.x + 10 && c.x - w.x < 78;
    if (!ahead) continue;
    if ((hit ??= sim.hitCars.has(c.key))) break;
    const dx = c.vx * dt;
    w.x += dx;
    w.pushed = true;
    // chain-push any other wreck directly in front on the same lane
    for (let w2I = 0, w2A = list; w2I < w2A.length; w2I++) {
      const w2 = w2A[w2I];
      if (w2 === w || w2.cross || w2.x < -56 || w2.x > W + 56) continue;
      if (Math.abs(w2.y - w.y) > 32) continue;
      const hit = dx > 0 ? w2.x >= w.x && w2.x - w.x < 74 : w2.x <= w.x && w.x - w2.x < 74;
      if (hit) {
        w2.x += dx;
        w2.pushed = true;
      }
    }
  }
}

/** Rules ≥ 36 (B16): following cars push wrecked cars along the lane (chain-pushing multiple wrecks) until off the road. */
export function stepWrecks(sim, dt, pw, ph, crushes) {
  if (!sim.wrecks?.size) return;
  const list = [...sim.wrecks.values()];
  if (!sim.carsLazy) for (let cI = 0, cA = sim.cars; cI < cA.length; cI++) pushWrecks(sim, cA[cI], list, dt);
  else {
    // the cars not made yet: the same ones in the same order, chunk by chunk (Sim.carsIn), but the chunks whose
    // cars are all too far in y from every wreck as they are when it gets there (cars push them): a car of a road
    // moves one only within 32 of it in y, a crossing's only with |along| ≤ 76 and |perp| < 34 from it (a unit
    // heading), so within 110; 2 px more for the rounding (also of a crossing car's y on its path, in its band)
    let lo = NaN;
    let hi = NaN;
    for (let i = 0, n = sim.act.length; i < n; i++) {
      const band = sim.carBand(i);
      if (!band) continue;
      if (lo !== lo) {
        lo = Infinity;
        hi = -Infinity;
        for (let wI = 0; wI < list.length; wI++) ((lo = Math.min(lo, list[wI].y)), (hi = Math.max(hi, list[wI].y)));
      }
      if (band[0] - hi > 112 || lo - band[1] > 112) continue;
      const cars = sim.carsIn(i);
      for (let cI = 0; cI < cars.length; cI++) pushWrecks(sim, cars[cI], list, dt);
      lo = NaN; // (they may have moved: taken anew)
    }
  }
  // A wreck pushed onto the snowman nudges him aside without hurting him (and rolling/stone shoves the wreck in rules ≥ 41).
  const p = sim.p;
  if (!p.dead && !p.air) {
    for (let wI = 0, wA = list; wI < wA.length; wI++) {
      const w = wA[wI];
      if (w.x < -56 || w.x > W + 56) continue;
      const ox = pw + 30 - Math.abs(p.x - w.x);
      const oy = ph + 18 - Math.abs(p.y - w.y);
      if (ox > 0 && oy > 0) {
        if (crushes) {
          if (sim.rules >= ITEM_RULES_41) {
            const ndx = w.x - p.x;
            const ndy = w.y - p.y;
            const nd = Math.sqrt(ndx * ndx + ndy * ndy) || 1;
            w.x += (ndx / nd) * 4;
            w.y += (ndy / nd) * 4;
            w.pushed = true;
          }
          continue;
        }
        if (ox < oy) p.x += p.x < w.x ? -ox : ox;
        else p.y += p.y < w.y ? -oy : oy;
        const ew = sim.rules >= EDGE_RULES ? edgeHalf(p.w, sim.rules) : pw;
        p.x = Math.max(ew, Math.min(W - ew, p.x));
      }
    }
  }
}

/** A train runs into the stone / roll: it derails. Rules ≥ 36 (B15): no more trains on this track for the run, overturned wagons become solid (breakable by roll). */
export function derailTrain(sim, z, tr, key) {
  sim.trainHits.add(key);
  sim.stats.derails++;
  const dir = z.train.dir;
  sim.derails.set(key, { t: sim.t, x: sim.p.x, front: tr.front, x0: tr.x0, zid: z.id, k: tr.k, dir });
  if (sim.rules >= 36) {
    sim.derailedZones.add(z.id);
    const cy = (z.y0 + z.y1) / 2;
    const h = z.y1 - z.y0;
    const cw = 120;
    const front = tr.front + dir * (0.9 * 620 * 0.5); // matches marchand3d resting position
    for (let i = 0; i < 6; i++) {
      const sgn = i % 2 ? -1 : 1;
      const fold = i === 0 ? 0 : 0.16 + 0.05 * i;
      const wx = front - dir * (cw / 2 + i * cw * (1 - fold));
      const off = i === 0 ? 46 : sgn * (14 + 4 * i);
      if (wx < -80 || wx > W + 80) continue;
      sim.trainWrecks.push({
        id: `${key}:${i}`,
        key,
        i,
        zid: z.id,
        x: wx,
        y: cy + off,
        hw: 52,
        hh: Math.max(14, (h - 8) / 2),
        broken: false,
      });
    }
  } else {
    for (const [k, d] of sim.derails) if (sim.t - d.t > 60000) sim.derails.delete(k);
  }
  sim.events.push({ k: 'derail', x: sim.p.x, y: sim.p.y, vx: dir });
}
