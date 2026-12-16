/*
 * Bonhomme: a snowman runner. https://github.com/gre/bonhomme
 * Copyright (C) 2014-2026 @greweb
 *
 * This program is free software: you can redistribute it and/or modify it under the terms of the
 * GNU General Public License as published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version. See LICENSE.
 */

// road crossings (rules ≥ 23): roundabout, traffic lights, stops. PART OF THE SIMULATION:
// sim.js puts a crossing in some chunks (generateChunk), its cars hit the snowman, the server replays them.
//
// Everything here is a pure function of (seed, chunk, world time) and uses deterministic math only
// (no Math.sin / cos / atan2 / exp / hypot: their last bit may differ between browsers and the server):
//  - geometry: polylines built once per chunk with dsin / dcos (same series as sim.js) and Math.sqrt;
//    each segment keeps its unit direction, so a car's heading needs no trigonometry at tick time;
//  - traffic: each crossing has a cycle (T ms) and a timetable of cars repeating every cycle (when a car
//    reaches its waiting spot, when it is let go). Cars never look at each other nor at the snowman: the
//    timetable is built so that they never meet (tests/carrefours.mjs checks every cycle). They stop at
//    their line whether somebody is there or not;
//  - a car waiting at its line is a solid obstacle (it stops you, no damage); a moving one hits (sim.js).
//
// World units like the game: field W = 320 wide, y grows downwards (the snowman climbs towards -y).
// The crossing fills its chunk: centre (160, y0 + 250), nothing reaches past y0 + 5 … y0 + 495.

export const W = 320;
const CHUNK = 500;
const PI = 3.141592653589793;
const TWO_PI = 6.283185307179586;
const HALF_PI = 1.5707963267948966;
const TICK = 1000 / 60;
// the same series as sim.js (kept here so that this module does not import sim.js: no import cycle)
function dsin(x) {
  x -= TWO_PI * Math.floor(x / TWO_PI + 0.5);
  if (x > HALF_PI) x = PI - x;
  else if (x < -HALF_PI) x = -PI - x;
  const x2 = x * x;
  return x * (1 + x2 * (-1 / 6 + x2 * (1 / 120 + x2 * (-1 / 5040 + x2 * (1 / 362880 + x2 * (-1 / 39916800 + x2 / 6227020800))))));
}
const dcos = (x) => dsin(x + HALF_PI);

export const LANE = 60; // one lane of the straight crossings (like ROAD_H): roads of two lanes, 120 wide
export const LANE_OFF = 32; // the cars' lanes, from the centre line (a little apart: they pass in the bends)
export const ROND = { ri: 80, ro: 140, rc: 110, lane: 54, v: 0.14, mound: 76, summit: 18 };
export const FAR = 760; // the roads go on this far beyond the field (cars come in from off screen)
export const CAR_HALF = 44; // half a car (86 long + bumpers): its centre when its nose is at a line
const ACCEL_MS = 900; // from standstill to full speed
const BRAKE = 40; // braking distance (it stops BRAKE / v after its free arrival)
export const BIAIS = 0.5585053606381855; // 32°: the slanted crossings (an X of two roads)
export const CROSSWALK = 48; // feux: width of the zebra crossings, 6 from the box
export const MOUND = { climb: 0.5, down: 1.3, gift: 10 }; // tumulus: ×0.5 going up, sliding down, +10 at the top
export const FOUNTAIN_R = 58; // frozen fountain: ice inside the basin

// ── polylines ─────────────────────────────────────────────────────────────────────────────────
/** A polyline with cumulative lengths and the unit direction of each segment. */
export class Path {
  constructor(xs, ys) {
    const n = xs.length;
    this.n = n;
    this.xs = Float64Array.from(xs);
    this.ys = Float64Array.from(ys);
    this.len = new Float64Array(n);
    this.ux = new Float64Array(Math.max(1, n - 1));
    this.uy = new Float64Array(Math.max(1, n - 1));
    for (let i = 1; i < n; i++) {
      const dx = this.xs[i] - this.xs[i - 1];
      const dy = this.ys[i] - this.ys[i - 1];
      const l = Math.sqrt(dx * dx + dy * dy);
      this.len[i] = this.len[i - 1] + l;
      this.ux[i - 1] = l > 0 ? dx / l : 1;
      this.uy[i - 1] = l > 0 ? dy / l : 0;
    }
    this.length = this.len[n - 1];
  }
  /** Point and unit direction at distance s (clamped), into o. */
  at(s, o = {}) {
    const { len } = this;
    if (s < 0) s = 0;
    else if (s > this.length) s = this.length;
    let lo = 0;
    let hi = this.n - 1;
    while (hi - lo > 1) {
      const m = (lo + hi) >> 1;
      if (len[m] <= s) lo = m;
      else hi = m;
    }
    const d = s - len[lo];
    o.ux = this.ux[lo];
    o.uy = this.uy[lo];
    o.x = this.xs[lo] + o.ux * d;
    o.y = this.ys[lo] + o.uy * d;
    return o;
  }
  /** The same path moved sideways by d (d > 0: on the right of the direction of travel, y down). */
  offset(d) {
    const { xs, ys, n } = this;
    const ox = [];
    const oy = [];
    for (let i = 0; i < n; i++) {
      const a = Math.max(0, i - 1);
      const b = Math.min(n - 1, i + 1);
      const dx = xs[b] - xs[a];
      const dy = ys[b] - ys[a];
      const l = Math.sqrt(dx * dx + dy * dy) || 1;
      ox.push(xs[i] - (dy / l) * d);
      oy.push(ys[i] + (dx / l) * d);
    }
    return new Path(ox, oy);
  }
  reversed() {
    return new Path(Array.from(this.xs).reverse(), Array.from(this.ys).reverse());
  }
  /** First distance along the path where pred(x, y) holds (sampled every 2 units), else the length. */
  first(pred) {
    const o = {};
    for (let s = 0; s <= this.length; s += 2) {
      this.at(s, o);
      if (pred(o.x, o.y)) return s;
    }
    return this.length;
  }
  /** Squared distance from (x, y) to the polyline (exact, per segment). */
  dist2(x, y) {
    const { xs, ys, n } = this;
    let best = Infinity;
    for (let i = 1; i < n; i++) {
      const ax = xs[i - 1];
      const ay = ys[i - 1];
      const dx = xs[i] - ax;
      const dy = ys[i] - ay;
      const l2 = dx * dx + dy * dy;
      let k = l2 > 0 ? ((x - ax) * dx + (y - ay) * dy) / l2 : 0;
      k = k < 0 ? 0 : k > 1 ? 1 : k;
      const ex = ax + dx * k - x;
      const ey = ay + dy * k - y;
      const d = ex * ex + ey * ey;
      if (d < best) best = d;
    }
    return best;
  }
}

/** Polyline builder: a pen with a heading (radians, y down), straight runs and turns of a given radius. */
class Pen {
  constructor(x, y, h) {
    this.x = x;
    this.y = y;
    this.h = h;
    this.xs = [x];
    this.ys = [y];
  }
  #put(x, y) {
    this.x = x;
    this.y = y;
    this.xs.push(x);
    this.ys.push(y);
  }
  /** Straight on for len (a point every ~40 units). */
  line(len) {
    const n = Math.max(1, Math.ceil(len / 40));
    const cx = dcos(this.h);
    const sy = dsin(this.h);
    const x0 = this.x;
    const y0 = this.y;
    for (let i = 1; i <= n; i++) this.#put(x0 + (cx * len * i) / n, y0 + (sy * len * i) / n);
    return this;
  }
  /** Turn by `sweep` radians (> 0: clockwise on screen, the heading grows) on a circle of radius r. */
  turn(sweep, r) {
    const sg = sweep > 0 ? 1 : -1;
    const ccx = this.x + dcos(this.h + sg * HALF_PI) * r;
    const ccy = this.y + dsin(this.h + sg * HALF_PI) * r;
    const a0 = this.h - sg * HALF_PI;
    const n = Math.max(2, Math.ceil((Math.abs(sweep) * r) / 4));
    for (let i = 1; i <= n; i++) {
      const a = a0 + (sweep * i) / n;
      this.#put(ccx + dcos(a) * r, ccy + dsin(a) * r);
    }
    this.h += sweep;
    return this;
  }
  path() {
    return new Path(this.xs, this.ys);
  }
}

/** A road through the centre, point-symmetric: the half from the centre outwards, mirrored. */
function symmetric(half, cx, cy) {
  const xs = [];
  const ys = [];
  for (let i = half.xs.length - 1; i > 0; i--) (xs.push(2 * cx - half.xs[i]), ys.push(2 * cy - half.ys[i]));
  return new Path(xs.concat(Array.from(half.xs)), ys.concat(Array.from(half.ys)));
}

/** Join polylines end to end (a cubic curve between two of them when `curves` asks for it). */
function joined(...parts) {
  const xs = [];
  const ys = [];
  for (const p of parts) {
    for (let i = 0; i < p.xs.length; i++) {
      const x = p.xs[i];
      const y = p.ys[i];
      const l = xs.length - 1;
      if (l >= 0 && Math.abs(xs[l] - x) < 0.01 && Math.abs(ys[l] - y) < 0.01) continue;
      xs.push(x);
      ys.push(y);
    }
  }
  return new Path(xs, ys);
}
function bezier(a, b, c, d) {
  const xs = [];
  const ys = [];
  for (let i = 0; i <= 24; i++) {
    const t = i / 24;
    const u = 1 - t;
    xs.push(u * u * u * a.x + 3 * u * u * t * b.x + 3 * u * t * t * c.x + t * t * t * d.x);
    ys.push(u * u * u * a.y + 3 * u * u * t * b.y + 3 * u * t * t * c.y + t * t * t * d.y);
  }
  return { xs, ys };
}
function arcPts(cx, cy, r, a0, a1) {
  const n = Math.max(2, Math.ceil((Math.abs(a1 - a0) * r) / 4));
  const xs = [];
  const ys = [];
  for (let i = 0; i <= n; i++) {
    const a = a0 + ((a1 - a0) * i) / n;
    xs.push(cx + dcos(a) * r);
    ys.push(cy + dsin(a) * r);
  }
  return { xs, ys };
}

// ── traffic ───────────────────────────────────────────────────────────────────────────────────
// braking: from BRAKE before the spot, a quadratic ease that stops exactly on it (no exp: deterministic)
const approach = (f, S) => (f < S - BRAKE ? f : f > S + BRAKE ? S : S - ((S + BRAKE - f) * (S + BRAKE - f)) / (4 * BRAKE));
/** Distance travelled by a car at time t: free until its spot, waits there until `release`, then speeds
 *  up again. Pure, no transcendental function. */
export function carS(car, t) {
  const free = car.v * (t - car.t0);
  if (car.stop == null) return free;
  const S = car.stop;
  const tA = car.t0 + S / car.v;
  if (car.release <= tA) return free; // nobody to wait for: drives through
  if (t < car.release) return approach(free, S);
  const s0 = approach(car.v * (car.release - car.t0), S);
  const tau = t - car.release;
  return s0 + (tau < ACCEL_MS ? (car.v * tau * tau) / (2 * ACCEL_MS) : car.v * (tau - ACCEL_MS / 2));
}

/** Timetable entry → car of cycle n. e = { route, arrive (ms in the cycle: free arrival at its waiting
 *  spot, or at the reference line for a car that drives through), queue, release (ms, may be > T) or null }; r: its
 *  route, z.routes[e.route]. */
function carOf(z, e, r, n, o = {}) {
  const spot = r.stop - CAR_HALF - (e.queue || 0) * z.queueGap;
  const arrive = e.arrive + n * z.T - z.off;
  o.r = r;
  o.e = e;
  o.n = n;
  o.v = z.v;
  if (e.release == null) ((o.t0 = arrive - r.ref / z.v), (o.stop = null), (o.release = -Infinity));
  else ((o.t0 = arrive - spot / z.v), (o.stop = spot), (o.release = e.release + n * z.T - z.off));
  return o;
}

/** The key of car n of timetable entry e, made once while it drives (as for the cars of a road). The entries
 *  of a timetable all have a queue (undefined: none, as `e.queue || 0` and JSON take it) and their KEYS and PRE
 *  slots from the start (finish): one hidden class for those of a kind of crossing, read by crossCars every tick. */
const KEYS = Symbol('keys');
function crossKey(z, e, n) {
  let m = e[KEYS];
  if (!m || n < m.lo || n >= m.lo + 256) Object.defineProperty(e, KEYS, { value: (m = { lo: n, key: [] }), writable: true, configurable: true });
  return (m.key[n - m.lo] ??= z.id + ':' + e.id + ':' + n);
}

/** What crossCars needs of timetable entry e that never changes, worked out once: [lead, D, v T] (below) and its
 *  route z.routes[e.route] (looked up once: route names are keys of objects of many shapes). The entries of a
 *  timetable are its own (made with the crossing), as are its routes. */
const PRE = Symbol('pre');
function entryPre(z, e) {
  let p = e[PRE];
  if (!p) {
    const r = z.routes[e.route];
    const v = z.v;
    const lead = e.release == null ? r.ref / v : (r.stop - CAR_HALF - (e.queue || 0) * z.queueGap) / v; // t0 = arrive - lead
    const D = e.release == null ? 0 : Math.max(v * (e.release - e.arrive), BRAKE) + (v * ACCEL_MS) / 2;
    Object.defineProperty(e, PRE, { value: (p = [lead, D, v * z.T, r]), writable: true, configurable: true }); // (not enumerable; as finish made it)
  }
  return p;
}

const tmp = {};
const cur = {}; // (carOf, reused)
/** Cars of a crossing at world time t (ms): { key, x, y, ca, sa (heading), v, vx, vy (velocity now),
 *  moving, look }. field: only those that can touch the field (the simulation); else all (drawing). */
export function crossCars(z, t, out = [], field = true) {
  const { T } = z;
  for (const e of z.table) {
    // cycles whose car may be on its route now (a route takes at most ~3 cycles to drive)
    const nHi = Math.floor((t + z.off - e.arrive) / T) + z.ahead;
    // The cycles worth looking at: carS is at most the free run v (t - t0), and at least the free run minus
    // what waiting cost it (D, bound below). The others are not on the stretch asked (beyond its ends by a
    // margin far above rounding): only the tests below decide, on fewer cycles.
    // (lead: t0 = arrive - lead; D: what waiting may cost; vT = v T: entryPre, the same numbers each time; r: the route)
    // Exactly, free - D ≤ carS ≤ free: approach(f, S) is f, S < f (and f - S < v (release - arrive) while it
    // waits) or within BRAKE under f; after the release the start is under the free run by at most v ACCEL_MS / 2.
    // So a car on [lo, hi] has free - D ≤ hi and free ≥ lo; the ± 2 units are far more than the rounding of f,
    // of n v T and of carS (some 1e-8 here: t ~ 1e8 ms, v < 1), so no cycle further needs looking at.
    const [lead, D, vT, r] = entryPre(z, e);
    const lo = field ? r.f0 : 0;
    const hi = field ? r.f1 : r.path.length;
    const f = z.v * (t - e.arrive + z.off + lead); // the free run of cycle 0 (cycle n: f - n v T)
    const nFrom = Math.max(nHi - z.span, Math.ceil((f - hi - D - 2) / vT));
    const nTo = Math.min(nHi, Math.floor((f - lo + 2) / vT));
    for (let n = nFrom; n <= nTo; n++) {
      const car = carOf(z, e, r, n, cur);
      const s = carS(car, t);
      if (s < 0 || s > r.path.length) continue;
      if (field && (s < r.f0 || s > r.f1)) continue;
      const sp = s - carS(car, t - TICK);
      r.path.at(s, tmp);
      const moving = sp > 0.02 * TICK;
      out.push({
        key: crossKey(z, e, n),
        x: tmp.x,
        y: tmp.y,
        ca: tmp.ux,
        sa: tmp.uy,
        v: z.v,
        vx: (tmp.ux * sp) / TICK,
        vy: (tmp.uy * sp) / TICK,
        moving,
        look: (e.look * 7919 + n * 104729 + z.id * 31) >>> 0,
        road: z.id,
        cross: true,
      });
    }
  }
  return out;
}

/** Where the cars crossCars(z, t, …, true) gives are, as the shots look at them (carOverlaps): their x, y,
 *  ca, sa written into pool[n], pool[n + 1]… (objects reused from tick to tick, made when missing), in the same
 *  order, by the same steps (the same numbers); the new count returned. */
export function crossShotCars(z, t, pool, n) {
  const { T } = z;
  for (const e of z.table) {
    // (crossCars, field: the same cycles, the same tests; not what the shots do not read)
    const nHi = Math.floor((t + z.off - e.arrive) / T) + z.ahead;
    const [lead, D, vT, r] = entryPre(z, e);
    const lo = r.f0;
    const hi = r.f1;
    const f = z.v * (t - e.arrive + z.off + lead);
    const nFrom = Math.max(nHi - z.span, Math.ceil((f - hi - D - 2) / vT));
    const nTo = Math.min(nHi, Math.floor((f - lo + 2) / vT));
    for (let k = nFrom; k <= nTo; k++) {
      const car = carOf(z, e, r, k, cur);
      const s = carS(car, t);
      if (s < 0 || s > r.path.length) continue;
      if (s < r.f0 || s > r.f1) continue;
      r.path.at(s, tmp);
      const o = pool[n] || (pool[n] = { x: 0, y: 0, ca: 0, sa: 0 });
      o.x = tmp.x;
      o.y = tmp.y;
      o.ca = tmp.ux;
      o.sa = tmp.uy;
      n++;
    }
  }
  return n;
}

// ── lights (feux): a 20 s cycle ─────────────────────────────────────────────────────────────────
// 0–7 s axis A green, 7–9 orange, 9–10 all red, 10–17 axis B green, 17–19 orange, 19–20 all red.
export const FEUX = { T: 20000, aGreen: [0, 7000], aOrange: [7000, 9000], bGreen: [10000, 17000], bOrange: [17000, 19000] };
const inside = (t, [a, b]) => t >= a && t < b;
/** Light colours at world time t: car lights of each road, and the pedestrian lights (green snowman
 *  across a road while its cars are held, blinking for the last 2 s). Drawing only (the timetable obeys). */
export function lightsAt(z, t) {
  const c = (((t + z.off) % FEUX.T) + FEUX.T) % FEUX.T;
  const A = inside(c, FEUX.aGreen) ? 'green' : inside(c, FEUX.aOrange) ? 'orange' : 'red';
  const B = inside(c, FEUX.bGreen) ? 'green' : inside(c, FEUX.bOrange) ? 'orange' : 'red';
  const pedA = inside(c, [10000, 15000]) ? 'green' : inside(c, [15000, 17000]) ? 'blink' : 'red';
  const pedB = inside(c, [0, 5000]) ? 'green' : inside(c, [5000, 7000]) ? 'blink' : 'red';
  return { A, B, pedA, pedB, c };
}

// ── the crossings ────────────────────────────────────────────────────────────────────────────
// ── road shapes (rules 23) ───────────────────────────────────────────────────────────────────────
// Past the straight core around the crossing, each road picks its own curve (drawn per crossing):
// 'redresse' bends back to horizontal (the first version), 'biais' keeps going on a slant (a bit
// flatter than at the crossing), 'serpente' winds gently. Every road stays inside its chunk's band
// (|y - cy| + LANE ≤ 245, flattening as late as its curvature allows) and away from the other roads
// (else it falls back to 'redresse', then all of them: the first version, always valid).
export const SHAPES = ['redresse', 'biais', 'serpente'];
const BAND = CHUNK / 2 - 5 - LANE; // 185: the farthest a road's centre line goes from the chunk's middle
const STEP = 8;
const SHAPE_R = 140; // the smallest radius of a shape's bends

/** One half of a road: from (x, y) heading h, straight for `core`, then steering by its shape; it ends
 *  going outwards on `side` (+1: towards +x, -1: towards -x). β = how much it goes down (y+). */
function half(x, y, h, side, core, R, shape, cy, band, settle = false, calm = 0) {
  let beta = side > 0 ? h : PI - h;
  beta -= TWO_PI * Math.floor(beta / TWO_PI + 0.5);
  const xs = [x];
  const ys = [y];
  const end = W / 2 + FAR;
  const x0 = x;
  let s = 0;
  let turned = false;
  let level = !settle; // settle: back to level first (the roundabout's branches), then the shape
  let from = core; // where the shape starts
  let k = 0;
  while (Math.abs(x - x0) < end && s < 2600) {
    if (s >= core) {
      if (!level && beta > -1e-9 && beta < 1e-9) ((level = true), (from = s + calm)); // (then straight on for calm)
      const t = s - from;
      let target = 0;
      if (!level || t < 0) target = 0;
      else if (shape.kind === 'biais') target = shape.keep;
      else if (shape.kind === 'serpente') target = shape.base + shape.amp * dsin((TWO_PI * t) / shape.wave + shape.phase);
      // never out of the band: flatten when the bend back to level would end past it
      const sg = beta > 0 ? 1 : beta < 0 ? -1 : 0;
      const dev = y - cy;
      const sb = dsin(beta);
      const Re = level && t >= 0 ? (R > SHAPE_R ? R : SHAPE_R) : R; // the shapes bend gently
      const reach = Re * (1 - dcos(beta)) + STEP * (sb > 0 ? sb : -sb); // (+ one step: the bend is made of steps)
      if ((sg * dev > 0 && Math.abs(dev + sg * reach) > band - 2) || (target * dev > 0 && Math.abs(dev) > band - 6)) target = 0; // (going outwards only)
      const d = target - beta;
      const lim = STEP / Re;
      const db = d > lim ? lim : d < -lim ? -lim : d;
      beta += db;
      turned = db > 1e-6 || db < -1e-6;
    }
    const hh = side > 0 ? beta : PI - beta;
    x += dcos(hh) * STEP;
    y += dsin(hh) * STEP;
    s += STEP;
    k++;
    if (turned || k % 5 === 0) (xs.push(x), ys.push(y)); // a point every step in bends, every 40 on straights
  }
  if (xs[xs.length - 1] !== x) (xs.push(x), ys.push(y));
  return { xs, ys };
}
/** A road through (cx, cy): its half towards +x side (heading h, ending on side `side`) and the other
 *  half (heading h + π, the other side). Returns the Path from the far -side end to the far +side end. */
function road(cx, cy, h, side, core, R, shapes, settle = false, calm = 0) {
  const a = half(cx, cy, h, side, core, R, shapes[0], cy, BAND, settle, calm);
  const b = half(cx, cy, h + PI, -side, core, R, shapes[1], cy, BAND, settle, calm);
  const first = side > 0 ? b : a; // the half ending towards -x comes first
  const last = side > 0 ? a : b;
  const xs = [];
  const ys = [];
  for (let i = first.xs.length - 1; i > 0; i--) (xs.push(first.xs[i]), ys.push(first.ys[i]));
  for (let i = 0; i < last.xs.length; i++) (xs.push(last.xs[i]), ys.push(last.ys[i]));
  return new Path(xs, ys);
}
/** The shape of road k from the crossing's drawn numbers (spec.shape, 4 per road); none: 'redresse'. */
function shapeOf(vals, k, slope) {
  if (!vals) return { name: 'redresse', halves: [{ kind: 'redresse' }, { kind: 'redresse' }] };
  const [p, a, b, c] = vals.slice(k * 4, k * 4 + 4);
  const name = p < 0.3 ? 'redresse' : p < 0.64 ? 'biais' : 'serpente'; // (some fall back to 'redresse': ~half in the end)
  const halves = [0, 1].map((j) => {
    if (name === 'redresse') return { kind: 'redresse' };
    // a slanted core keeps 55–85 % of its slant; a level one (or upright) takes one of ±(13–22°)
    const sgn = (j === 0) === a < 0.5 ? 1 : -1;
    const keep = Math.abs(slope[j]) > 0.05 && Math.abs(slope[j]) < 1.2 ? slope[j] * (0.55 + 0.3 * b) : sgn * (0.22 + 0.16 * b);
    if (name === 'biais') return { kind: 'biais', keep };
    return { kind: 'serpente', base: keep * 0.3, amp: 0.14 + 0.14 * a, wave: 460 + 240 * c, phase: TWO_PI * ((b + j * 0.37) % 1) };
  });
  return { name, halves };
}
/** Are the roads apart beyond r0 from the middle (≥ 2 lanes + a little between their centre lines)? */
function apart(paths, cx, cy, r0, gap) {
  for (let i = 0; i < paths.length; i++) {
    const P = paths[i];
    for (let q = 0; q < P.n; q++) {
      const dx = P.xs[q] - cx;
      const dy = P.ys[q] - cy;
      if (dx * dx + dy * dy < r0 * r0) continue;
      for (let j = 0; j < paths.length; j++) if (j !== i && paths[j].dist2(P.xs[q], P.ys[q]) < gap * gap) return false;
    }
  }
  return true;
}
/** Build roads with their drawn shapes; if two come too close: one of them back to 'redresse' (each in
 *  turn), then more of them, at last all of them (the first version). */
function shaped(n, build, vals, slopes, cx, cy, r0, gap) {
  const shapes = Array.from({ length: n }, (_, k) => shapeOf(vals, k, slopes[k]));
  const level = shapeOf(null);
  const tries = [shapes];
  for (let k = 0; k < n; k++) tries.push(shapes.map((sh, j) => (j === k ? level : sh))); // one road back to level…
  for (let k = 1; k < n; k++) tries.push(shapes.map((sh, j) => (j <= k ? level : sh))); // …then more, then all
  for (const t of tries) {
    const paths = t.map((sh, k) => build(k, sh.halves));
    if (apart(paths, cx, cy, r0, gap)) return { paths, names: t.map((sh) => sh.name) };
  }
  return null; // (never: the last try is the first version)
}

/** The two roads of a straight or slanted crossing, as centre lines through (cx, cy) (left → right).
 *  Straight: A level; B goes down through the crossing (an S: it comes in from one side above it and
 *  leaves on the other below it). Slanted: an X of two roads at ±32°. Past the crossing, each road
 *  follows its own shape (shaped above). */
function twoRoads(cx, cy, biais, vals) {
  const slopes = biais
    ? [
        [-BIAIS, BIAIS],
        [BIAIS, -BIAIS],
      ]
    : [
        [0, 0],
        [HALF_PI, HALF_PI],
      ];
  const reach = 150 / dcos(BIAIS);
  const build = (k, halves) => {
    if (biais) return k === 0 ? road(cx, cy, -BIAIS, 1, reach, 120, halves) : road(cx, cy, BIAIS, 1, reach, 120, halves);
    // (the S: back to level first, and straight on a little, past the cars waiting in its bends)
    return k === 0 ? road(cx, cy, 0, 1, 150, 110, halves) : road(cx, cy, HALF_PI, 1, 115, 70, halves, true, 120);
  };
  const r = shaped(2, build, vals, slopes, cx, cy, 250, 2 * LANE + 8);
  return { A: r.paths[0], B: r.paths[1], names: r.names };
}

/** The part of a route that can touch the field (sim cars): [f0, f1] along it. */
function fieldSpan(path) {
  const o = {};
  let f0 = path.length;
  let f1 = 0;
  for (let s = 0; s <= path.length; s += 4) {
    path.at(s, o);
    if (o.x > -150 && o.x < W + 150) {
      if (s < f0) f0 = s;
      f1 = s;
    }
  }
  return [Math.max(0, f0 - 8), Math.min(path.length, f1 + 8)];
}

/** Shaped roads (rules 23) are the level ones near the middle: their routes take the level crossing's
 *  stop lines, entries and reference points (the timetables were made on those), measured from the
 *  middle, so that the same timetable holds to the hundredth of a unit. */
const FLAT = new Map();
function sameAsFlat(z) {
  if (!z.shapeVals) return;
  const key = `${z.type}${z.biais}${z.main}`;
  if (!FLAT.has(key)) {
    const f = makeCrossing({ type: z.type, biais: z.biais, main: z.main, centre: null, phase: 0, shape: [] }, 1);
    const m = {};
    for (const [name, r] of Object.entries(f.routes)) {
      const c = nearest(r.path, f.cx, f.cy);
      m[name] = { enter: r.enter - c, stop: r.stop - c, ref: r.ref - c };
    }
    FLAT.set(key, m);
  }
  const m = FLAT.get(key);
  for (const [name, r] of Object.entries(z.routes)) {
    const c = nearest(r.path, z.cx, z.cy);
    r.enter = m[name].enter + c;
    r.stop = m[name].stop + c;
    r.ref = m[name].ref + c;
  }
}
/** Distance along a path to its point nearest (x, y) (every 2 units). */
function nearest(path, x, y) {
  const o = {};
  let best = 0;
  let bd = Infinity;
  for (let s = 0; s <= path.length; s += 2) {
    path.at(s, o);
    const d = (o.x - x) * (o.x - x) + (o.y - y) * (o.y - y);
    if (d < bd) ((bd = d), (best = s));
  }
  // then to a hundredth
  const lo = best;
  for (let s = lo - 2; s <= lo + 2; s += 0.01) {
    if (s < 0 || s > path.length) continue;
    path.at(s, o);
    const d = (o.x - x) * (o.x - x) + (o.y - y) * (o.y - y);
    if (d < bd) ((bd = d), (best = s));
  }
  return best;
}

function finish(z, routes) {
  for (const e of z.table) {
    Object.defineProperty(e, KEYS, { value: undefined, writable: true, configurable: true }); // (crossKey)
    Object.defineProperty(e, PRE, { value: undefined, writable: true, configurable: true }); // (entryPre)
  }
  for (const r of Object.values(routes)) [r.f0, r.f1] = fieldSpan(r.path);
  z.routes = routes;
  let longest = 0;
  for (const r of Object.values(routes)) longest = Math.max(longest, r.path.length);
  z.ahead = Math.ceil(longest / z.v / z.T) + 1; // a car is on its route up to this many cycles before it arrives…
  z.span = z.ahead + Math.ceil((longest / z.v + 6000) / z.T) + 1; // …and this many in all (waiting included)
  return z;
}

/** Traffic lights (rules 23). Timetable of the crossings study, 14 cars per 20 s cycle. */
function feux(z) {
  const { A, B, names } = twoRoads(z.cx, z.cy, z.biais, z.shapeVals);
  z.roads = [
    { path: A, hw: LANE, shape: names[0] },
    { path: B, hw: LANE, shape: names[1] },
  ];
  const routes = {
    E: { path: A.offset(LANE_OFF), axis: 'A' },
    O: { path: A.reversed().offset(LANE_OFF), axis: 'A' },
    S: { path: B.offset(LANE_OFF), axis: 'B' },
    N: { path: B.reversed().offset(LANE_OFF), axis: 'B' },
  };
  for (const [name, r] of Object.entries(routes)) {
    r.name = name;
    const other = r.axis === 'A' ? B : A;
    const lim = (LANE + 1) * (LANE + 1);
    r.enter = r.path.first((x, y) => other.dist2(x, y) < lim); // nose enters the other road
    r.stop = r.enter - 8 - CROSSWALK - 6; // stop line before the zebra crossing
    r.ref = r.path.length / 2; // a car that drives through is at the centre at `arrive`
  }
  z.T = FEUX.T;
  z.v = 0.18;
  z.queueGap = 112;
  // per lane: cars meeting red queue (0, 1, 2) and leave one by one at the next green; one per lane drives through
  z.table = [
    { route: 'E', arrive: 11000, queue: 0, release: 20400 },
    { route: 'E', arrive: 13500, queue: 1, release: 21150 },
    { route: 'E', arrive: 16500, queue: 2, release: 21900 },
    { route: 'E', arrive: 6000, release: null },
    { route: 'O', arrive: 10500, queue: 0, release: 20500 },
    { route: 'O', arrive: 14500, queue: 1, release: 21250 },
    { route: 'O', arrive: 5500, release: null },
    { route: 'S', arrive: 1000, queue: 0, release: 10400 },
    { route: 'S', arrive: 3500, queue: 1, release: 11150 },
    { route: 'S', arrive: 6000, queue: 2, release: 11900 },
    { route: 'S', arrive: 16000, release: null },
    { route: 'N', arrive: 500, queue: 0, release: 10500 },
    { route: 'N', arrive: 4500, queue: 1, release: 11250 },
    { route: 'N', arrive: 15000, release: null },
  ].map((e, i) => ({ route: e.route, arrive: e.arrive, queue: e.queue, release: e.release, id: 'f' + i, look: 11 + i * 7 }));
  z.routes = routes;
  sameAsFlat(z);
  return finish(z, routes);
}

/** Stops (rules 23): one road has the right of way (chosen at random: z.main), the other has a stop on
 *  both sides. Every car of the minor road stops at its line itself (no queue: none rolls over the
 *  line), at least 1.2 s, then crosses in a gap of the main road's traffic. 12 s cycle: 4 cars on the
 *  main road, 4 on the other. */
export const STOP = { T: 12000 };
function stops(z) {
  const { A, B, names } = twoRoads(z.cx, z.cy, z.biais, z.shapeVals);
  z.roads = [
    { path: A, hw: LANE, shape: names[0] },
    { path: B, hw: LANE, shape: names[1] },
  ];
  const main = z.main === 'B' ? B : A;
  const minor = z.main === 'B' ? A : B;
  const routes = {
    E: { path: main.offset(LANE_OFF), axis: 'main' },
    O: { path: main.reversed().offset(LANE_OFF), axis: 'main' },
    S: { path: minor.offset(LANE_OFF), axis: 'minor' },
    N: { path: minor.reversed().offset(LANE_OFF), axis: 'minor' },
  };
  for (const [name, r] of Object.entries(routes)) {
    r.name = name;
    const other = r.axis === 'main' ? minor : main;
    const lim = (LANE + 1) * (LANE + 1);
    r.enter = r.path.first((x, y) => other.dist2(x, y) < lim);
    r.stop = r.enter - 10;
    r.ref = r.path.length / 2;
  }
  z.T = STOP.T;
  z.v = 0.16;
  z.queueGap = 104;
  // main road at the centre at 0 and 6000 (east), 1300 and 7300 (west): the crossing is busy from about
  // -700 to 2000 and from 5300 to 8000. The minor road's cars wait at their stop and go in the gaps.
  z.table = [
    { route: 'E', arrive: 0, release: null },
    { route: 'E', arrive: 6000, release: null },
    { route: 'O', arrive: 1300, release: null },
    { route: 'O', arrive: 7300, release: null },
    { route: 'S', arrive: 700, queue: 0, release: 2100 },
    { route: 'N', arrive: 1100, queue: 0, release: 2600 },
    { route: 'S', arrive: 6600, queue: 0, release: 8200 },
    { route: 'N', arrive: 7000, queue: 0, release: 8700 },
  ].map((e, i) => ({ route: e.route, arrive: e.arrive, queue: e.queue, release: e.release, id: 's' + i, look: 5 + i * 13 }));
  z.routes = routes;
  sameAsFlat(z);
  return finish(z, routes);
}

// branches: straight on to |dx| = edge, then a bend of radius r back to level (edge + 0.29 r ≤ 185)
const LSEP = 30; // a branch's lanes, from its centre line (like the other crossings: the cars leaving pass the
// one waiting to come in, in the next lane, even where the branch starts to bend)
const RBR = { edge: 150, r: 120 };
/** Roundabout (rules 23): 4 roads from the corners (45°, two lanes, bending to horizontal past the
 *  field's edges) around a ring of one lane; something in the middle (z.centre). Cars go round
 *  anticlockwise seen from above (French way) and give way when they come in. 6 cars per 9.7 s cycle. */
function rond(z) {
  const { cx, cy } = z;
  const { ri, ro, rc, lane } = ROND;
  // branches in the order the cars go round (anticlockwise on screen = angle decreasing, y down):
  // bottom-left, bottom-right, top-right, top-left
  const angs = [(3 * PI) / 4, PI / 4, -PI / 4, (-3 * PI) / 4];
  // outwards from the ring: straight to |dx| = 150, a bend (r 120) back to level (the cars waiting to
  // come in stay on the straight), then its own shape: level, a slant or winding (towards the middle:
  // they start at the band's edge)
  const d0 = ro + 4;
  const one = (k, halves) => {
    const a = angs[k];
    const ux = dcos(a);
    const h = half(cx + ux * d0, cy + dsin(a) * d0, a, ux > 0 ? 1 : -1, RBR.edge / (ux > 0 ? ux : -ux) - d0, RBR.r, halves[0], cy, BAND, true, 40);
    return new Path(h.xs, h.ys);
  };
  // their slant or winding goes towards the middle line (they are at the band's edge once level)
  const slopes = angs.map((a) => (dsin(a) > 0 ? [-0.45, -0.45] : [0.45, 0.45]));
  const sh = shaped(4, one, z.shapeVals, slopes, cx, cy, 215, 2 * lane + 8);
  const branches = angs.map((a, k) => {
    const out = sh.paths[k]; // centre line, from the ring outwards
    return { a, ux: dcos(a), uy: dsin(a), out, shape: sh.names[k], inLane: out.offset(-LSEP).reversed(), outLane: out.offset(LSEP) };
  });
  z.branches = branches.map((b) => ({ a: b.a, ux: b.ux, uy: b.uy, path: b.out }));
  z.roads = branches.map((b) => ({ path: b.out, hw: lane, shape: b.shape }));
  z.ring = [ri, ro];
  const D = 0.65; // the cars join / leave the ring this far (radians) from the branch's axis
  const routes = {};
  for (let j = 0; j < 4; j++) {
    const b = branches[j];
    const A = { x: b.inLane.xs[b.inLane.n - 1], y: b.inLane.ys[b.inLane.n - 1] };
    const aIn = b.a - D;
    const Bp = { x: cx + dcos(aIn) * rc, y: cy + dsin(aIn) * rc };
    for (const m of [1, 2, 3]) {
      const c = branches[(j + m) % 4];
      let a1 = c.a + D;
      while (a1 > aIn) a1 -= TWO_PI;
      while (a1 < aIn - TWO_PI) a1 += TWO_PI;
      const E = { x: cx + dcos(a1) * rc, y: cy + dsin(a1) * rc };
      const F = { x: c.outLane.xs[0], y: c.outLane.ys[0] };
      const k1 = 40;
      const ti = { x: dsin(aIn), y: -dcos(aIn) }; // direction of travel on the ring at angle a
      const to = { x: dsin(a1), y: -dcos(a1) };
      const path = joined(
        b.inLane,
        bezier(A, { x: A.x - b.ux * k1, y: A.y - b.uy * k1 }, { x: Bp.x - ti.x * k1, y: Bp.y - ti.y * k1 }, Bp),
        arcPts(cx, cy, rc, aIn, a1),
        bezier(E, { x: E.x + to.x * k1, y: E.y + to.y * k1 }, { x: F.x - c.ux * k1, y: F.y - c.uy * k1 }, F),
        c.outLane,
      );
      // give-way line where the lane meets the outer edge of the ring (+16)
      const stop = b.inLane.length - 12;
      routes[`${j}>${m}`] = { path, stop, ref: stop, branch: j };
    }
  }
  z.yieldAt = ro + 16;
  z.v = ROND.v;
  const quarter = (rc * PI) / 2 / z.v; // ms for a quarter of the ring
  z.T = Math.round((4 * (quarter + 1200)) / 100) * 100;
  z.queueGap = 100;
  const step = z.T / 4;
  const table = [];
  const exits = [2, 1, 3, 2, 1, 2, 3, 1];
  for (let j = 0; j < 4; j++) {
    table.push({ id: `r${j}`, route: `${j}>${exits[j]}`, arrive: j * step - 1300, queue: 0, release: j * step, look: 3 + j * 17 });
    if (j % 2 === 0)
      table.push({ id: `w${j}`, route: `${j}>${exits[j + 4]}`, arrive: j * step + z.T / 2 + 600, queue: undefined, release: null, look: 40 + j * 11 });
  }
  z.table = table;
  finish(z, routes);
  // what stands in the middle
  const { centre } = z;
  z.solids = [];
  if (centre === 'sapin') z.solids.push({ kind: 'xmas', round: true, x: cx, y: cy, r: 40, w: 80, h: 80 });
  else if (centre === 'statue') z.solids.push({ kind: 'statue', round: true, x: cx, y: cy, r: 34, w: 68, h: 68 });
  else if (centre === 'fontaine') z.solids.push({ kind: 'column', round: true, x: cx, y: cy, r: 10, w: 20, h: 20 });
  return z;
}

// ── the first version (rules 23 to 25), kept as it was: the same crossings for those runs ─────────
/** The two roads of a straight or slanted crossing, as centre lines through (cx, cy) (left → right).
 *  Straight: A horizontal; B comes in from the left above the crossing by a bend, goes straight down
 *  through it and leaves to the right below it by another bend (an S: it cannot climb forever).
 *  Slanted: an X of two roads at ±32° across the field, bending back to horizontal just past its edges. */
function twoRoads23(cx, cy, biais) {
  const far = W / 2 + FAR;
  if (!biais) {
    const A = symmetric(new Pen(cx, cy, 0).line(far).path(), cx, cy);
    // B: from the centre down 115, bend (r 70) to the right, then off to the right
    const B = symmetric(
      new Pen(cx, cy, HALF_PI)
        .line(115)
        .turn(-HALF_PI, 70)
        .line(far - 70)
        .path(),
      cx,
      cy,
    );
    return { A, B };
  }
  const reach = 150 / dcos(BIAIS); // straight run from the centre to x = cx ± 150
  const A = symmetric(new Pen(cx, cy, -BIAIS).line(reach).turn(BIAIS, 120).line(far).path(), cx, cy);
  const B = symmetric(new Pen(cx, cy, BIAIS).line(reach).turn(-BIAIS, 120).line(far).path(), cx, cy);
  return { A, B };
}

/** Traffic lights (rules 23). Timetable of the crossings study, 14 cars per 20 s cycle. */
function feux23(z) {
  const { A, B } = twoRoads23(z.cx, z.cy, z.biais);
  z.roads = [
    { path: A, hw: LANE },
    { path: B, hw: LANE },
  ];
  const routes = {
    E: { path: A.offset(LANE / 2), axis: 'A' },
    O: { path: A.reversed().offset(LANE / 2), axis: 'A' },
    S: { path: B.offset(LANE / 2), axis: 'B' },
    N: { path: B.reversed().offset(LANE / 2), axis: 'B' },
  };
  for (const r of Object.values(routes)) {
    const other = r.axis === 'A' ? B : A;
    const lim = (LANE + 1) * (LANE + 1);
    r.enter = r.path.first((x, y) => other.dist2(x, y) < lim); // nose enters the other road
    r.stop = r.enter - 8 - CROSSWALK - 6; // stop line before the zebra crossing
    r.ref = r.path.length / 2; // a car that drives through is at the centre at `arrive`
  }
  z.T = FEUX.T;
  z.v = 0.18;
  z.queueGap = 112;
  // per lane: cars meeting red queue (0, 1, 2) and leave one by one at the next green; one per lane drives through
  z.table = [
    { route: 'E', arrive: 11000, queue: 0, release: 20400 },
    { route: 'E', arrive: 13500, queue: 1, release: 21150 },
    { route: 'E', arrive: 16500, queue: 2, release: 21900 },
    { route: 'E', arrive: 6000, release: null },
    { route: 'O', arrive: 10500, queue: 0, release: 20500 },
    { route: 'O', arrive: 14500, queue: 1, release: 21250 },
    { route: 'O', arrive: 5500, release: null },
    { route: 'S', arrive: 1000, queue: 0, release: 10400 },
    { route: 'S', arrive: 3500, queue: 1, release: 11150 },
    { route: 'S', arrive: 6000, queue: 2, release: 11900 },
    { route: 'S', arrive: 16000, release: null },
    { route: 'N', arrive: 500, queue: 0, release: 10500 },
    { route: 'N', arrive: 4500, queue: 1, release: 11250 },
    { route: 'N', arrive: 15000, release: null },
  ].map((e, i) => ({ route: e.route, arrive: e.arrive, queue: e.queue, release: e.release, id: 'f' + i, look: 11 + i * 7 }));
  return finish(z, routes);
}

function stops23(z) {
  const { A, B } = twoRoads23(z.cx, z.cy, z.biais);
  z.roads = [
    { path: A, hw: LANE },
    { path: B, hw: LANE },
  ];
  const main = z.main === 'B' ? B : A;
  const minor = z.main === 'B' ? A : B;
  const routes = {
    E: { path: main.offset(LANE / 2), axis: 'main' },
    O: { path: main.reversed().offset(LANE / 2), axis: 'main' },
    S: { path: minor.offset(LANE / 2), axis: 'minor' },
    N: { path: minor.reversed().offset(LANE / 2), axis: 'minor' },
  };
  for (const r of Object.values(routes)) {
    const other = r.axis === 'main' ? minor : main;
    const lim = (LANE + 1) * (LANE + 1);
    r.enter = r.path.first((x, y) => other.dist2(x, y) < lim);
    r.stop = r.enter - 6;
    r.ref = r.path.length / 2;
  }
  z.T = STOP.T;
  z.v = 0.16;
  z.queueGap = 104;
  // main road at the centre at 0 and 6000 (east), 1300 and 7300 (west): the crossing is busy from about
  // -700 to 2000 and from 5300 to 8000. The minor road's cars wait at their stop and go in the gaps.
  z.table = [
    { route: 'E', arrive: 0, release: null },
    { route: 'E', arrive: 6000, release: null },
    { route: 'O', arrive: 1300, release: null },
    { route: 'O', arrive: 7300, release: null },
    { route: 'S', arrive: 700, queue: 0, release: 2100 },
    { route: 'N', arrive: 1100, queue: 0, release: 2600 },
    { route: 'S', arrive: 6600, queue: 0, release: 8200 },
    { route: 'N', arrive: 7000, queue: 0, release: 8700 },
  ].map((e, i) => ({ route: e.route, arrive: e.arrive, queue: e.queue, release: e.release, id: 's' + i, look: 5 + i * 13 }));
  return finish(z, routes);
}

function rond23(z) {
  const { cx, cy } = z;
  const { ri, ro, rc, lane } = ROND;
  // branches in the order the cars go round (anticlockwise on screen = angle decreasing, y down):
  // bottom-left, bottom-right, top-right, top-left
  const angs = [(3 * PI) / 4, PI / 4, -PI / 4, (-3 * PI) / 4];
  const branches = angs.map((a) => {
    const ux = dcos(a);
    const uy = dsin(a);
    // outwards from the ring: straight to |dx| = 150, then a bend (r 120) back to horizontal, off the field
    const d0 = ro + 4;
    const pen = new Pen(cx + ux * d0, cy + uy * d0, a);
    const toEdge = 150 / Math.abs(ux) - d0;
    pen.line(toEdge);
    const sweep = ux < 0 === uy > 0 ? PI / 4 : -PI / 4; // the heading turns towards ±x (0 or ±π)
    pen.turn(sweep, 120).line(FAR);
    const out = pen.path(); // centre line, from the ring outwards
    return { a, ux, uy, out, inLane: out.offset(-lane / 2).reversed(), outLane: out.offset(lane / 2) };
  });
  z.branches = branches.map((b) => ({ a: b.a, ux: b.ux, uy: b.uy, path: b.out }));
  z.roads = branches.map((b) => ({ path: b.out, hw: lane }));
  z.ring = [ri, ro];
  const D = 0.65; // the cars join / leave the ring this far (radians) from the branch's axis
  const routes = {};
  for (let j = 0; j < 4; j++) {
    const b = branches[j];
    const A = { x: b.inLane.xs[b.inLane.n - 1], y: b.inLane.ys[b.inLane.n - 1] };
    const aIn = b.a - D;
    const Bp = { x: cx + dcos(aIn) * rc, y: cy + dsin(aIn) * rc };
    for (const m of [1, 2, 3]) {
      const c = branches[(j + m) % 4];
      let a1 = c.a + D;
      while (a1 > aIn) a1 -= TWO_PI;
      while (a1 < aIn - TWO_PI) a1 += TWO_PI;
      const E = { x: cx + dcos(a1) * rc, y: cy + dsin(a1) * rc };
      const F = { x: c.outLane.xs[0], y: c.outLane.ys[0] };
      const k1 = 40;
      const ti = { x: dsin(aIn), y: -dcos(aIn) }; // direction of travel on the ring at angle a
      const to = { x: dsin(a1), y: -dcos(a1) };
      const path = joined(
        b.inLane,
        bezier(A, { x: A.x - b.ux * k1, y: A.y - b.uy * k1 }, { x: Bp.x - ti.x * k1, y: Bp.y - ti.y * k1 }, Bp),
        arcPts(cx, cy, rc, aIn, a1),
        bezier(E, { x: E.x + to.x * k1, y: E.y + to.y * k1 }, { x: F.x - c.ux * k1, y: F.y - c.uy * k1 }, F),
        c.outLane,
      );
      // give-way line where the lane meets the outer edge of the ring (+16)
      const stop = b.inLane.length - 12;
      routes[`${j}>${m}`] = { path, stop, ref: stop, branch: j };
    }
  }
  z.yieldAt = ro + 16;
  z.v = ROND.v;
  const quarter = (rc * PI) / 2 / z.v; // ms for a quarter of the ring
  z.T = Math.round((4 * (quarter + 1200)) / 100) * 100;
  z.queueGap = 100;
  const step = z.T / 4;
  const table = [];
  const exits = [2, 1, 3, 2, 1, 2, 3, 1];
  for (let j = 0; j < 4; j++) {
    table.push({ id: `r${j}`, route: `${j}>${exits[j]}`, arrive: j * step - 1300, queue: 0, release: j * step, look: 3 + j * 17 });
    if (j % 2 === 0)
      table.push({ id: `w${j}`, route: `${j}>${exits[j + 4]}`, arrive: j * step + z.T / 2 + 600, queue: undefined, release: null, look: 40 + j * 11 });
  }
  z.table = table;
  finish(z, routes);
  // what stands in the middle
  const { centre } = z;
  z.solids = [];
  if (centre === 'sapin') z.solids.push({ kind: 'xmas', round: true, x: cx, y: cy, r: 40, w: 80, h: 80 });
  else if (centre === 'statue') z.solids.push({ kind: 'statue', round: true, x: cx, y: cy, r: 34, w: 68, h: 68 });
  else if (centre === 'fontaine') z.solids.push({ kind: 'column', round: true, x: cx, y: cy, r: 10, w: 20, h: 20 });
  return z;
}

/** Kinds and frequencies (rules 23), one random stream per block of 5 chunks (250 m): half of the blocks
 *  from the 2nd one (chunks 5–9) have one crossing, on one of the 3 chunks in the middle of the block
 *  (never two side by side). Stops and lights from 300 m, the roundabout from 600 m. */
export const CROSS = { block: 5, p: 0.5, rondFrom: 12 };
export const SHAPE_RULES = 26; // roads that choose their curve (before: the first version, kept as it was)
export function crossingSpec(r, i, rules = SHAPE_RULES) {
  const b = Math.floor(i / CROSS.block);
  if (b < 1 || r() >= CROSS.p) return null;
  if (CROSS.block * b + 1 + Math.floor(r() * 3) !== i) return null;
  const u = r();
  const type = i < CROSS.rondFrom ? (u < 0.55 ? 'stop' : 'feux') : u < 0.4 ? 'rond' : u < 0.7 ? 'feux' : 'stop';
  const biais = type !== 'rond' && r() < 0.5;
  const c = r();
  const centre = c < 0.5 ? 'tumulus' : c < 0.75 ? 'sapin' : c < 0.875 ? 'fontaine' : 'statue';
  const main = r() < 0.5 ? 'A' : 'B';
  const phase = r();
  const gift = ['scarf', 'magnet', 'cocoa'][Math.floor(r() * 3)];
  const spec = { type, biais, centre: type === 'rond' ? centre : null, main: type === 'stop' ? main : null, phase, gift };
  if (rules >= SHAPE_RULES) spec.shape = Array.from({ length: 16 }, () => r()); // the roads' curves (4 per road), drawn last
  return spec;
}

/** The crossing of chunk i (the map piece of a crossing chunk, sim.js): zone { kind: 'carrefour', … }.
 *  spec.shape (rules ≥ 26): the roads choose their curve ([]: all back to level, the new lanes);
 *  without it: the first version (rules 23 to 25), as it was. */
export function makeCrossing(spec, i) {
  const y0 = -i * CHUNK;
  const v2 = Array.isArray(spec.shape);
  const z = {
    kind: 'carrefour',
    type: spec.type,
    biais: spec.biais,
    centre: spec.centre,
    main: spec.main,
    id: i * 100 + 99,
    y0: y0 + 5,
    y1: y0 + CHUNK - 5,
    cx: W / 2,
    cy: y0 + CHUNK / 2,
    solids: [],
  };
  if (v2) {
    z.shapeVals = spec.shape.length ? spec.shape : null;
    z.laneOff = LANE_OFF;
    if (spec.type === 'rond') rond(z);
    else if (spec.type === 'feux') feux(z);
    else stops(z);
  } else {
    if (spec.type === 'rond') rond23(z);
    else if (spec.type === 'feux') feux23(z);
    else stops23(z);
  }
  z.off = Math.floor(spec.phase * z.T); // every crossing at its own moment of the cycle
  return z;
}

/** Pickups of a crossing chunk: the present at the foot of the Christmas tree (a power-up). */
export function crossingPickups(z, spec, i) {
  if (z.centre !== 'sapin') return [];
  return [{ id: i * 100 + 70, kind: spec.gift, x: z.cx + 22, y: z.cy + 56 }];
}

/** Is (x, y) on one of the crossing's roads (+ margin)? (fresh snow, trees and props keep off) */
export function onCrossRoad(z, x, y, margin = 0) {
  if (y < z.y0 - 200 - margin || y > z.y1 + 200 + margin) return false;
  if (z.type === 'rond') {
    const dx = x - z.cx;
    const dy = y - z.cy;
    const d2 = dx * dx + dy * dy;
    if (d2 < (ROND.ro + margin) * (ROND.ro + margin)) return d2 > (ROND.ri - 4 - margin) * (ROND.ri - 4 - margin) || margin > 0;
  }
  for (const rd of z.roads) {
    const lim = rd.hw + margin;
    if (rd.path.dist2(x, y) < lim * lim) return true;
  }
  return false;
}

/** Roundabout in the middle: the tumulus slows the climb (×0.5) and speeds the way down; inside the
 *  frozen fountain's basin, ice. Returns 'mound' | 'ice' | null for (x, y). */
export function centreAt(z, x, y) {
  if (z.type !== 'rond' || (z.centre !== 'tumulus' && z.centre !== 'fontaine')) return null;
  const dx = x - z.cx;
  const dy = y - z.cy;
  const d2 = dx * dx + dy * dy;
  if (z.centre === 'tumulus') return d2 < ROND.mound * ROND.mound ? 'mound' : null;
  return d2 < FOUNTAIN_R * FOUNTAIN_R ? 'ice' : null;
}

/** Overlap of a box (half sizes hx, hy, axis aligned) at (x, y) with a car (half length hl along its
 *  heading, half width hw): [ox, oy, lu, lv] in the car's frame (ox, oy > 0: they overlap). */
/** carOverlap(…)[0] > 0 && [1] > 0, the same arithmetic without an array (the shots ask it every tick). */
export function carOverlaps(c, x, y, hx, hy, hl, hw) {
  const ca = c.ca;
  const sa = c.sa;
  const dx = x - c.x;
  const dy = y - c.y;
  const lu = dx * ca + dy * sa;
  const lv = -dx * sa + dy * ca;
  const aca = ca < 0 ? -ca : ca;
  const asa = sa < 0 ? -sa : sa;
  return hx * aca + hy * asa + hl - (lu < 0 ? -lu : lu) > 0 && hx * asa + hy * aca + hw - (lv < 0 ? -lv : lv) > 0;
}

export function carOverlap(c, x, y, hx, hy, hl, hw) {
  const ca = c.ca;
  const sa = c.sa;
  const dx = x - c.x;
  const dy = y - c.y;
  const lu = dx * ca + dy * sa;
  const lv = -dx * sa + dy * ca;
  const aca = ca < 0 ? -ca : ca;
  const asa = sa < 0 ? -sa : sa;
  const ox = hx * aca + hy * asa + hl - (lu < 0 ? -lu : lu);
  const oy = hx * asa + hy * aca + hw - (lv < 0 ? -lv : lv);
  return [ox, oy, lu, lv];
}
