/*
 * Bonhomme: a snowman runner. https://github.com/gre/bonhomme
 * Copyright (C) 2014-2026 @greweb
 *
 * This program is free software: you can redistribute it and/or modify it under the terms of the
 * GNU General Public License as published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version. See LICENSE.
 */

// attract mode: behind the menus, a bot snowman runs the daily course by itself.
// Pure logic on the Sim (no DOM, no sound, nothing sent): main.js feeds botInput() to the menu's own Sim.
// Cheap: one decision every few ticks, a handful of straight-line futures checked against the cars,
// the shots, the barriers and the pickups ahead (a few thousand comparisons per decision).

import { W, TICK_MS, DIR_X, DIR_Y, JUMP, ballHalf, barExt } from './sim.js';
import { ROCK_CRUSH_LIFE } from './rock-track.js';

const CAR_HW = 33.6; // as in sim.js
const CAR_HH = 22;
const SPEED = 0.25 * TICK_MS; // walking, world units per tick
const HORIZON = 44; // ticks looked ahead
const STEP = 4; // ticks between two checked points
const DECIDE = 3; // ticks between two decisions
// up, up a bit left/right, diagonals, sideways, wait, back
const CANDIDATES = [25, 23, 27, 21, 29, 17, 1, 0, 9];

/** A new bot memory (one per run of the bot). */
export function newBot(seed = 1) {
  return { t: 0, dir: 25, best: Infinity, bestAt: 0, side: seed % 2 ? 1 : 17, sideUntil: 0, rnd: seed >>> 0 || 1 };
}

const rand = (m) => (m.rnd = (Math.imul(m.rnd, 1664525) + 1013904223) >>> 0) / 4294967296;

/** Danger and gain of walking in `dir` for HORIZON ticks from now. */
function score(sim, dir, cars, balls, barriers, pickups, rocks, path) {
  const p = sim.p;
  const pw = p.w * 0.25 + 8; // a margin: the bot is careful
  const ph = p.h * 0.3 + 6;
  const dx = DIR_X[dir] * SPEED;
  const dy = DIR_Y[dir] * SPEED;
  let x = p.x;
  let y = p.y;
  let s = 0;
  let blocked = false;
  for (let t = STEP; t <= HORIZON; t += STEP) {
    if (!blocked && dir) {
      const nx = Math.max(12, Math.min(W - 12, x + dx * STEP));
      const ny = y + dy * STEP;
      let hit = false;
      for (const b of barriers) if (Math.abs(nx - b.x) < pw + barExt(b)[0] && Math.abs(ny - b.y) < ph + barExt(b)[1]) ((hit = true), (s -= 25));
      for (const o of rocks) if (Math.abs(nx - o.x) < pw - 4 + o.r && Math.abs(ny - o.y) < ph - 4 + o.r) ((hit = true), (s -= 25)); // rules ≥ 45
      if (hit) blocked = true;
      else ((x = nx), (y = ny));
    }
    const ms = t * TICK_MS;
    const near = 1 + (HORIZON - t) / HORIZON; // sooner = worse
    for (const c of cars) {
      const cx = c.x + c.vx * ms;
      const cy = c.y + (c.vy || 0) * ms; // (a car of a road crossing may go any way: a rough round box then)
      if (
        c.cross
          ? Math.abs(x - cx) < pw + CAR_HW + 6 && Math.abs(y - cy) < ph + CAR_HW + 4
          : Math.abs(x - cx) < pw + CAR_HW + 6 && Math.abs(y - c.y) < ph + CAR_HH + 4
      )
        s -= 600 * near;
    }
    for (const b of balls) {
      const bx = b.x + b.vx * ms;
      const by = b.y + b.vy * ms;
      const r = ballHalf(b) + pw;
      if (Math.abs(bx - x) < r && Math.abs(by - y) < r) s += b.kind === 0 ? 6 : -90 * near;
    }
  }
  for (const it of pickups) {
    const d = Math.abs(it.x - x) + Math.abs(it.y - y);
    if (d < 40) s += 14;
  }
  s += (p.y - y) * 1.2; // progress up
  // rules ≥ 45: among the rocks of the field, keep to their winding path (always free)
  if (path.length) {
    let best = null;
    for (const q of path) if (q[1] < y && (!best || q[1] > best[1])) best = q;
    if (best) s -= Math.abs(x - best[0]) * 0.12;
  }
  s -= Math.abs(x - W / 2) * 0.03; // the middle of the field shows best behind the menu
  return s;
}

/** The input for the next tick (0 idle, 1..32 direction, + JUMP). */
export function botInput(sim, m) {
  const p = sim.p;
  if (p.dead) return 0;
  m.t++;
  if (p.maxProgress < m.best - 2) ((m.best = p.maxProgress), (m.bestAt = m.t));
  // stuck against something (a house, a fence…): sideways for a moment, the other way next time
  if (m.t - m.bestAt > 110 && m.t > m.sideUntil) {
    m.side = m.side === 1 ? 17 : 1;
    m.sideUntil = m.t + 40 + Math.floor(rand(m) * 30);
    m.bestAt = m.t;
  }
  if (m.t < m.sideUntil) return m.side;
  if (m.t % DECIDE && m.dir !== undefined) return m.dir | m.jump;
  m.jump = 0;
  const y0 = p.y - HORIZON * SPEED - 60;
  const y1 = p.y + 60;
  const cars = sim.cars.filter((c) => c.y > y0 && c.y < y1);
  const balls = [];
  const barriers = [];
  const pickups = [];
  const rocks = [];
  const path = [];
  const giant = p.life >= ROCK_CRUSH_LIFE;
  for (const cw of sim.active.values()) {
    if (cw.chunk.rocks && !giant) {
      for (const o of cw.chunk.rocks) if (o.y > y0 - 30 && o.y < y1 + 30) rocks.push(o);
      for (const q of cw.chunk.rockPath) if (q[1] > y0 - 120 && q[1] < y1) path.push(q);
    }
    for (const b of cw.balls) if (b.y > y0 - 80 && b.y < y1 + 80) balls.push(b);
    for (const b of cw.chunk.barriers) if (!sim.broken.has(b.id) && b.y > y0 && b.y < y1) barriers.push(b);
    for (const it of cw.chunk.pickups) if (!sim.taken.has(it.id) && it.y > y0 && it.y < y1) pickups.push(it);
  }
  let best = -Infinity;
  let pick = 25;
  for (const d of CANDIDATES) {
    const s = score(sim, d, cars, balls, barriers, pickups, rocks, path) + (d === m.dir ? 4 : 0) + rand(m) * 2;
    if (s > best) ((best = s), (pick = d));
  }
  m.dir = pick;
  // a fireball about to land on him: a small jump (rules ≥ 3)
  if (sim.rules >= 3 && !p.air && !p.jumpCd) {
    const pw = p.w * 0.25;
    for (const b of balls)
      if (b.kind === 1 && Math.abs(b.x + b.vx * 120 - p.x) < pw + ballHalf(b) + 4 && Math.abs(b.y + b.vy * 120 - p.y) < pw + ballHalf(b) + 4) {
        m.jump = JUMP;
        break;
      }
  }
  return m.dir | m.jump;
}
