/*
 * Bonhomme: a snowman runner. https://github.com/gre/bonhomme
 * Copyright (C) 2014-2026 @greweb
 *
 * This program is free software: you can redistribute it and/or modify it under the terms of the
 * GNU General Public License as published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version. See LICENSE.
 */

// Trees that catch fire. Render only: in the simulation a fireball flies through a tree, untouched,
// and so it still does; here the first fireball that touches a tree sets it on fire: it burns for a few
// seconds (flames, smoke, its snow gone in a puff of steam), then stays a burnt tree for the rest of the
// run (a charred trunk, blackened needles, a few embers that fade).
// From the simulation: the fireballs are the world's (sim.active, a pure function of the seed and the world
// tick, minus the ones the snowman ate), and the moment a tree catches is the exact world time the straight
// path of the fireball enters it (a swept segment, whatever the frame rate), not the frame where it was
// seen. A forest tree catches from the moment its piece of the map is alive in the run (sim.active, from
// his progress): the same tree at the same moment on every screen that has it alive, and again in a replay
// of the run. The border pines are laid out for the screen (its width, the quality), so they burn as they
// stand on that screen. The state lives for the run (a new Sim: every tree green again).
import * as THREE from '../../vendor/three/three.module.min.js';
import { withTwin, twinOf } from './instanced.js';

export const BURN_MS = 5000; // on fire this long, then burnt
const EMBERS_MS = 20000; // the embers of a burnt tree, then nothing
const MAX_STEP = 500; // a long frame (or a jump of the world clock): no fireball is followed further back

/** First time (fraction 0..1 of the segment) the segment a→b enters the circle (cx, cy, R), or -1. */
function enters(ax, ay, bx, by, cx, cy, R) {
  const dx = bx - ax;
  const dy = by - ay;
  const fx = ax - cx;
  const fy = ay - cy;
  const c = fx * fx + fy * fy - R * R;
  if (c <= 0) return 0; // already in
  const a = dx * dx + dy * dy;
  if (a < 1e-9) return -1;
  const b = fx * dx + fy * dy;
  const disc = b * b - a * c;
  if (disc < 0 || b >= 0) return -1;
  const f = (-b - Math.sqrt(disc)) / a;
  return f <= 1 ? f : -1;
}

export class Wildfire {
  constructor() {
    this.lit = new Map(); // tree id -> world time (ms) it caught fire
    this.pines = []; // the border pines that caught (string ids), in order
    this.shown = new Set(); // border pines whose catching was shown (catchFx)
    this.sim = null;
    this.lastT = 0;
    this.trees = [];
  }

  /** The trees that can catch (forest trees of the live map pieces, border pines): [{ id, x, y, r }]. Then
   *  each fireball of the world, over the world time since the last call, against them. */
  scan(sim, trees) {
    if (sim !== this.sim) {
      this.sim = sim;
      this.lit.clear();
      this.pines.length = 0;
      this.shown.clear();
      this.lastT = sim.t;
    }
    const t1 = sim.t;
    const t0 = Math.max(this.lastT, t1 - MAX_STEP);
    this.lastT = t1;
    if (!(t1 > t0) || !trees.length || !sim.active) return;
    for (const cw of sim.active.values())
      for (const b of cw.balls) {
        if (b.kind !== 1) continue;
        const from = Math.max(t0, b.born);
        const dt = t1 - from;
        if (dt <= 0) continue;
        const x0 = b.x - b.vx * dt;
        const y0 = b.y - b.vy * dt;
        const br = 9.6 * b.target * 0.6; // its glowing core
        const lx = Math.min(x0, b.x);
        const hx = Math.max(x0, b.x);
        const ly = Math.min(y0, b.y);
        const hy = Math.max(y0, b.y);
        for (const tr of trees) {
          if (this.lit.has(tr.id)) continue;
          const R = tr.r + br;
          if (tr.x + R < lx || tr.x - R > hx || tr.y + R < ly || tr.y - R > hy) continue;
          const f = enters(x0, y0, b.x, b.y, tr.x, tr.y, R);
          if (f < 0) continue;
          this.lit.set(tr.id, from + f * dt);
          if (typeof tr.id === 'string') this.pines.push(tr.id);
        }
      }
  }

  /** How long tree `id` has been on fire at world time t (ms), or -1: never caught (or not yet). */
  age(id, t) {
    const t0 = this.lit.get(id);
    return t0 == null || t < t0 ? -1 : t - t0;
  }

  /** Burning trees (age < BURN_MS) and freshly burnt ones as fire sources near point (x, z) for the crowd. */
  sources(trees, t, out) {
    for (const tr of trees) {
      const a = this.age(tr.id, t);
      if (a >= 0 && a < BURN_MS + 1500) out.push({ x: tr.x, z: tr.y, r: tr.r * 2.2 + 40 });
    }
    return out;
  }
}

/** 0..1: how hard a tree burns, `age` ms after it caught (a quick flare, then it dies down). */
export const flameOf = (age) => (age < 0 || age >= BURN_MS ? 0 : Math.min(1, age / 450) * (age < 2800 ? 1 : 1 - (age - 2800) / (BURN_MS - 2800)));

/** The shared materials of the burning and the burnt trees (one each, whatever the number of trees). */
export function fireMaterials(kit) {
  kit.charWood ||= withTwin(new THREE.MeshStandardMaterial({ color: 0x241a14, roughness: 0.95 }));
  kit.charPine ||= withTwin(new THREE.MeshStandardMaterial({ color: 0x1e1915, roughness: 1, flatShading: true }));
  kit.burnPine ||= withTwin(
    new THREE.MeshStandardMaterial({ color: 0x1e140e, roughness: 0.95, flatShading: true, emissive: 0xff7410, emissiveIntensity: 0.35 }),
  );
  return kit;
}

/** Flicker of the burning needles (one material for every burning tree). */
export function flicker(kit, time) {
  if (kit.burnPine)
    twinOf(kit.burnPine).emissiveIntensity = kit.burnPine.emissiveIntensity = 0.32 + 0.1 * Math.sin(time * 0.017) + 0.07 * Math.sin(time * 0.041 + 1.3);
}

const rand = (a, b) => a + Math.random() * (b - a);
const FLAME = [
  [1, 0.82, 0.3],
  [1, 0.55, 0.1],
  [1, 0.32, 0.04],
];
const SMOKE = [0.3, 0.28, 0.29]; // (shared too: only read)
const WISP = [0.42, 0.41, 0.43];

/** Particles of one tree (x, z, size r: the canopy is about r × 1.9 wide, r × 3.4 tall) `age` ms after it
 *  caught, for a frame of dt ms: flames licking up the needles, dark smoke, embers; then, burnt, a few
 *  embers and a thin wisp that fade. Cosmetic: Math.random. */
export function treeFx(r, x, z, size, age, dt) {
  const fx = r.fx;
  if (fx.length > 1250 || age < 0) return;
  const k = dt / 16.7;
  const s = size / 20;
  if (age < BURN_MS) {
    const f = flameOf(age);
    for (let i = 0; i < 2.4 * f * k; i++) {
      const h = rand(0.15, 0.95);
      const rad = size * 1.1 * (1 - h) * Math.sqrt(Math.random());
      const a = Math.random() * Math.PI * 2;
      fx.push({
        x: x + Math.cos(a) * rad,
        y: size * (0.6 + h * 2.6),
        z: z + Math.sin(a) * rad,
        vx: rand(-0.01, 0.01),
        vz: rand(-0.01, 0.01),
        vy: rand(0.08, 0.13),
        age: 0,
        life: rand(300, 650),
        size: rand(3.5, 7.5) * s * (0.6 + 0.4 * f),
        color: FLAME[(Math.random() * 3) | 0],
        add: true,
        drag: 0.97,
        grow: -0.7,
        alpha: 1,
      });
    }
    if (Math.random() < 0.16 * f * k)
      fx.push({
        x: x + rand(-4, 4) * s,
        y: size * rand(2.6, 3.4),
        z: z + rand(-4, 4) * s,
        vx: rand(-0.012, 0.012),
        vz: -0.006,
        vy: rand(0.04, 0.07),
        age: 0,
        life: rand(1400, 2000),
        size: rand(6, 9) * s,
        color: SMOKE,
        add: false,
        drag: 0.99,
        grow: 2,
        alpha: 0.42,
      });
    if (Math.random() < 0.3 * f * k)
      fx.push({
        x: x + rand(-8, 8) * s,
        y: size * rand(1, 3),
        z: z + rand(-8, 8) * s,
        vx: rand(-0.04, 0.04),
        vz: rand(-0.04, 0.04),
        vy: rand(0.06, 0.12),
        age: 0,
        life: rand(700, 1200),
        size: rand(1, 1.8),
        color: FLAME[(Math.random() * 2) | 0],
        add: true,
        drag: 0.97,
        grow: 0,
        alpha: 1,
      });
    return;
  }
  // burnt: the embers die out, a thin wisp of smoke
  const left = 1 - (age - BURN_MS) / EMBERS_MS;
  if (left <= 0) return;
  if (Math.random() < 0.05 * left * k)
    fx.push({
      x: x + rand(-6, 6) * s,
      y: size * rand(0.4, 2),
      z: z + rand(-6, 6) * s,
      vx: rand(-0.01, 0.01),
      vz: rand(-0.01, 0.01),
      vy: rand(0.03, 0.06),
      age: 0,
      life: rand(600, 1000),
      size: rand(0.9, 1.5),
      color: FLAME[1 + ((Math.random() * 2) | 0)],
      add: true,
      drag: 0.98,
      grow: 0,
      alpha: 1,
    });
  if (Math.random() < 0.035 * left * k)
    fx.push({
      x: x + rand(-2, 2),
      y: size * 2.6,
      z: z + rand(-2, 2),
      vx: rand(-0.006, 0.006),
      vz: -0.004,
      vy: rand(0.025, 0.04),
      age: 0,
      life: 1800,
      size: rand(4, 6) * s,
      color: WISP,
      add: false,
      drag: 0.99,
      grow: 2,
      alpha: 0.3 * left,
    });
}

/** The moment a tree catches (in view): its snow goes up in steam, a burst of flame. */
export function catchFx(r, x, z, size) {
  const s = size / 20;
  r.burst(x, z, 8, { color: [0.9, 0.93, 0.97], speed: 0.05, size: 8 * s, life: 1000, grow: 1.8, up: 0.12, alpha: 0.55 });
  r.burst(x, z, 14, { color: [1, 0.55, 0.08], speed: 0.1, size: 3.5 * s, life: 500, add: true, up: 0.16 });
}
