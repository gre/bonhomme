/*
 * Bonhomme: a snowman runner. https://github.com/gre/bonhomme
 * Copyright (C) 2014-2026 @greweb
 *
 * This program is free software: you can redistribute it and/or modify it under the terms of the
 * GNU General Public License as published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version. See LICENSE.
 */

// drawing of the decorative rocks (rochers.js places them; Kanban #174). Each group goes into
// the chunk's merged decor mesh (decor3d.js Pieces: vertex colours, no extra draw call), from a few unit
// templates sculpted once: smooth pebbles (A, C) keep their normals, granite (B) and basalt (D) stay
// faceted. Low poly on purpose (weak tablets), with a level of detail per quality:
//   2 (high, ultra): everything; 1 (medium): no tiny stones, fewer snow collars;
//   0 (low): only the main blocks of each group, plainest templates, no snow.
import * as THREE from '../../vendor/three/three.module.min.js';
import { rngInt } from '../sim/sim.js';
import { ROCK_K as K } from '../sim/rocks.js';

const SNOW = '#f7fbff';
const DRIFT = '#eef5fe';
const COLS = {
  A: ['#78889b', '#8a99ab', '#66768a'],
  B: ['#7d858f', '#646c77', '#8e96a0', '#727a84'],
  C: ['#8f877d', '#737b86', '#aba49a', '#636a74'],
  D: ['#444e5e', '#343d4b', '#586578'],
};
const MOSS = '#6d8750';
const LICHEN = '#a3a07a';

/** Deterministic smooth hash-noise on the unit sphere (rock sculpting). */
function noise(x, y, z, seed) {
  return (
    Math.sin(x * 2.13 + y * 1.47 + z * 2.71 + seed * 1.3) * 0.5 +
    Math.cos(x * 3.41 - y * 2.89 + z * 1.93 + seed * 2.7) * 0.3 +
    Math.sin(x * 1.27 + y * 3.63 - z * 2.21 + seed * 4.1) * 0.2
  );
}

/** A unit rock sitting on y = 0 (slightly sunk), sculpted from `base`; flat: faceted (non-indexed). */
function sculpt(base, seed, { amp = 0.14, flatBottom = 0.2, ridge = 0, shear = 0, flat = false } = {}) {
  const geo = flat && base.index ? base.toNonIndexed() : base.clone();
  const pos = geo.attributes.position;
  const v = new THREE.Vector3();
  let minY = Infinity;
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i);
    const len = v.length() || 1;
    const nx = v.x / len;
    const ny = v.y / len;
    const nz = v.z / len;
    let n = noise(nx, ny, nz, seed);
    if (ridge) n += ridge * (1 - Math.abs(nx * 0.9 - nz * 0.45)) * Math.max(0, ny + 0.3);
    const k = 1 + n * amp;
    let x = v.x * k;
    let y = v.y * k;
    const z = v.z * k;
    if (shear) x += Math.max(0, y) * shear;
    if (y < -flatBottom) y = -flatBottom + (y + flatBottom) * 0.2;
    pos.setXYZ(i, x, y, z);
    minY = Math.min(minY, y);
  }
  geo.translate(0, -minY - 0.06, 0);
  geo.deleteAttribute('uv');
  geo.computeVertexNormals();
  return geo;
}

let R = null;
/** The unit templates, built once (shared by every chunk). */
function templates() {
  if (R) return R;
  const ball = new THREE.SphereGeometry(1, 9, 6);
  const pebble = new THREE.SphereGeometry(1, 6, 4);
  const dome = new THREE.SphereGeometry(1, 8, 3, 0, Math.PI * 2, 0, Math.PI * 0.5);
  const ico0 = new THREE.IcosahedronGeometry(1, 0);
  const ico1 = new THREE.IcosahedronGeometry(1, 1);
  const dode = new THREE.DodecahedronGeometry(1, 0);
  R = {
    A: [0, 1, 2].map((k) => sculpt(ball, 5.7 + k * 3.1, { amp: 0.1, flatBottom: 0.15 })),
    B: [0, 1, 2, 3].map((k) => sculpt(k % 2 ? ico0 : dode, 7.3 + k * 2.3, { amp: 0.22, flatBottom: 0.1, ridge: 0.28, flat: true })),
    C: [0, 1, 2, 3].map((k) => sculpt(pebble, 13.7 + k * 4.4, { amp: 0.12, flatBottom: 0.2 })),
    D: [0, 1, 2].map((k) => sculpt(ico1, 11.1 + k * 3.7, { amp: 0.16, flatBottom: 0.35, shear: 0.45, flat: true })),
    low: [0, 1].map((k) => sculpt(ico0, 3.3 + k * 5.1, { amp: 0.18, flatBottom: 0.15, flat: true })), // low quality, and the tiny stones
    aCap: sculpt(dome, 41, { amp: 0.05, flatBottom: 0 }),
    bCap: sculpt(dode, 19, { amp: 0.12, flatBottom: 0.05, flat: true }),
    drift: sculpt(dome, 3, { amp: 0.08, flatBottom: 0 }),
  };
  for (const g of [ball, pebble, dome, ico0, ico1, dode]) g.dispose();
  return R;
}

const pick = (r, list) => list[Math.floor(r() * list.length)];
const SMOOTH = { A: true, C: true };

/** One rock of a look, of size sz (its half width), at (x, z): sunk a little or a lot in the snow, turned
 *  and tilted at random, its snow (A, B: a pillow or a dusting on top, a soft collar at its foot). */
function rock(P, style, x, z, sz, r, lod, { cap = true, collar = true } = {}) {
  const T = templates();
  const u = sz / K; // size in template units (the thresholds below)
  const yaw = r() * Math.PI * 2;
  const col = pick(r, COLS[style]);
  if (lod === 0) {
    const h = style === 'D' ? 0.45 : style === 'C' ? 0.55 : 0.85;
    P.put(pick(r, T.low), col, x, -sz * 0.15, z, sz, sz * h, sz * 0.85, yaw);
    return;
  }
  const sink = 0.05 + r() * 0.3; // how deep it sits in the snow
  const small = u < 3.2; // small stones: the cheap templates (40 or 20 triangles), no snow of their own
  if (small && style !== 'C') {
    const h = style === 'D' ? 0.5 : style === 'A' ? 0.7 : 0.9;
    if (style === 'A') P.putSmooth(pick(r, T.C), col, x, -sz * h * sink, z, sz, sz * h, sz * 0.85, yaw);
    else P.put(pick(r, T.low), col, x, -sz * h * sink, z, sz, sz * h, sz * 0.8, yaw, (r() - 0.5) * 0.3, (r() - 0.5) * 0.3);
    return;
  }
  if (style === 'A') {
    const sy = sz * (0.72 + r() * 0.16);
    const sd = sz * (0.82 + r() * 0.12);
    const y = -sy * sink;
    P.putSmooth(pick(r, T.A), col, x, y, z, sz, sy, sd, yaw);
    if (cap && u > 3) P.putSmooth(T.aCap, SNOW, x - sz * 0.06, y + sy * 0.93, z - sd * 0.06, sz * 0.68, sy * 0.3, sd * 0.66, yaw);
    if (collar && (lod === 2 || u > 5)) P.putSmooth(T.drift, DRIFT, x + sz * 0.06, 0, z + sd * 0.06, sz * 1.2, Math.max(1, sy * 0.2), sd * 1.16, yaw);
  } else if (style === 'B') {
    const sy = sz * (0.95 + r() * 0.45);
    const sd = sz * (0.75 + r() * 0.2);
    const tx = (r() - 0.5) * 0.35;
    const tz = (r() - 0.5) * 0.45;
    const y = -sy * sink * 0.7;
    P.put(pick(r, T.B), col, x, y, z, sz, sy, sd, yaw, tx, tz);
    if (cap && (u > 4.5 || r() < 0.35))
      P.put(T.bCap, SNOW, x - sz * 0.06, y + sy * 1.0, z - sd * 0.05, sz * 0.52, sy * 0.18, sd * 0.48, yaw, tx * 0.5, tz * 0.5);
    if (collar && u > 5 && lod === 2) P.putSmooth(T.drift, DRIFT, x, 0, z + sz * 0.2, sz * 1.25, Math.max(1, sz * 0.12), sd * 1.1, yaw);
  } else if (style === 'C') {
    P.putSmooth(pick(r, T.C), col, x, -sz * 0.08, z, sz, sz * (0.48 + r() * 0.22), sz * (0.78 + r() * 0.18), yaw, (r() - 0.5) * 0.18, (r() - 0.5) * 0.18);
    if (lod === 2 && u > 2.5 && r() < 0.3)
      P.putSmooth(pick(r, T.C), r() < 0.5 ? MOSS : LICHEN, x + sz * 0.2, sz * 0.32, z, sz * 0.5, sz * 0.12, sz * 0.45, yaw);
  } else {
    const sy = sz * (0.4 + r() * 0.14);
    const sd = sz * (0.66 + r() * 0.12);
    P.put(pick(r, T.D), col, x, -sy * (0.1 + sink * 0.8), z, sz, sy, sd, (r() - 0.5) * 1.4 + yaw * 0.2, 0.06, (r() - 0.5) * 0.3);
    if (collar && u > 5 && lod >= 1)
      P.putSmooth(T.drift, DRIFT, x + sz * 0.5 * (r() - 0.5), 0, z + sd * 0.7, sz * 0.9, Math.max(1.2, sy * 0.3), sd * 0.6, r() * 3);
  }
}

/** Size of the main block per look (before the group's scale). */
const MAIN = { A: 7.5, B: 7, C: 4.2, D: 10 };

/** 'amas' / 'rive': a block and smaller ones around (a little cairn among C stones), a few tiny stones. */
function amas(P, cl, r, lod) {
  const { style, x, z, s } = cl;
  const main = MAIN[style] * s * (0.85 + r() * 0.35);
  if (style === 'C' && cl.cairn && lod > 0) {
    const T = templates();
    let y = 0;
    [
      [4.6, 1.9, 3.9],
      [3.4, 1.5, 2.9],
      [2.2, 1.1, 1.9],
    ].forEach(([sx, sy, sz], k) => {
      P.putSmooth(T.C[k], COLS.C[(k + 1) % 4], x + (r() - 0.5) * 0.6, y, z, sx * s, sy * s, sz * s, r() * 3, (r() - 0.5) * 0.1, (r() - 0.5) * 0.1);
      y += sy * s * 1.12;
    });
    P.putSmooth(T.drift, SNOW, x, y - 0.2, z, 1.8 * s, 0.8 * s, 1.6 * s);
  } else rock(P, style, x, z, main, r, lod);
  const n = lod === 0 ? 1 : (style === 'C' ? 5 : 2) + Math.floor(r() * 3);
  for (let k = 0; k < n; k++) {
    const a = (k / n) * Math.PI * 2 + r() * 0.8;
    const sz = main * (0.28 + r() * 0.4);
    const d = main * 0.75 + sz + r() * 4 * s;
    rock(P, style, x + Math.cos(a) * d * 1.15, z + Math.sin(a) * d * 0.85, sz, r, lod, { collar: r() < 0.5 });
  }
  if (lod === 2) tinies(P, style, x, z, 16 * s, 11 * s, 3 + Math.floor(r() * 3), r);
}

/** 'gros': a big outcrop, a second block leaning on it, a skirt of fallen stones on the field's side. */
function gros(P, cl, r, lod) {
  const { style, x, z, s } = cl;
  const main = (style === 'D' ? 20 : 15) * s;
  rock(P, style, x, z, main, r, lod);
  const lean = main * (0.5 + r() * 0.2);
  const a0 = r() * Math.PI * 2;
  rock(P, style, x + Math.cos(a0) * main * 0.85, z + Math.sin(a0) * main * 0.6, lean, r, lod);
  const n = lod === 0 ? 1 : 3 + Math.floor(r() * 3);
  const toward = x < 0 ? 1 : -1; // the stones that fell roll toward the field (the ground is flat: a short skirt)
  for (let k = 0; k < n; k++) {
    const sz = main * (0.14 + r() * 0.24);
    rock(P, style, x + toward * (main * (0.9 + r() * 0.7)), z + (r() - 0.5) * main * 2.2, sz, r, lod, { collar: false });
  }
  if (lod === 2) tinies(P, style, x + toward * main * 1.3, z, main * 0.6, main * 1.3, 5 + Math.floor(r() * 4), r);
}

/** 'eboulis': a scree along the field, a long fan of stones, bigger at its head, smaller and sparser
 *  toward its tail (a few hide under the snow). */
function eboulis(P, cl, r, lod) {
  const { style, x, z, s } = cl;
  const len = (cl.hd || 50 * s) * 0.85;
  const head = r() < 0.5 ? -1 : 1;
  const n = lod === 0 ? 3 : lod === 1 ? 7 : 11;
  for (let k = 0; k < n; k++) {
    const t = k / (n - 1); // 0: head, 1: tail
    const zz = z + head * len * (t * 2 - 1) * 0.9 + (r() - 0.5) * 6 * s;
    const spread = (cl.hw || 18 * s) * (0.35 + t * 0.5);
    const xx = x + (r() - 0.5) * 2 * spread;
    const sz = (k === 0 ? 6.5 : (5.2 - 3.6 * t) * (0.6 + r() * 0.6)) * s * (style === 'D' ? 1.2 : style === 'C' ? 0.7 : 1);
    rock(P, style, xx, zz, Math.max(1.1 * K, sz), r, lod, { cap: sz > 3.2 * K, collar: k === 0 });
  }
  if (lod === 2) tinies(P, style, x, z, 14 * s, len * 0.8, 6 + Math.floor(r() * 4), r);
}

/** 'ligne': a row of rocks along the field's edge (a buried ridge showing through the snow). */
function ligne(P, cl, r, lod) {
  const { style, x, z, s } = cl;
  const len = (cl.hd || 36 * s) * 0.85;
  const n = lod === 0 ? 2 : 4 + Math.floor(r() * 3);
  for (let k = 0; k < n; k++) {
    const zz = z - len + (2 * len * (k + 0.5)) / n + (r() - 0.5) * 5 * s;
    const sz = (2.6 + r() * 3.6) * s * (style === 'D' ? 1.3 : style === 'C' ? 0.75 : 1);
    rock(P, style, x + (r() - 0.5) * 6 * s, zz, sz, r, lod, { collar: r() < 0.4 });
  }
}

/** A few tiny stones scattered in an ellipse (high quality only): 20 triangles each. */
function tinies(P, style, x, z, rx, rz, n, r) {
  const T = templates();
  for (let k = 0; k < n; k++) {
    const a = r() * Math.PI * 2;
    const d = Math.sqrt(r());
    const sz = (0.9 + r() * 1.3) * K * 0.8;
    P.put(pick(r, T.low), pick(r, COLS[style]), x + Math.cos(a) * d * rx, -sz * 0.2, z + Math.sin(a) * d * rz, sz, sz * 0.6, sz * 0.85, r() * 6);
  }
}

const FORMS = { amas, rive: amas, gros, eboulis, ligne };

/** Draws one group of rochers.js into the chunk's pieces P; lod 2 (high), 1 (medium) or 0 (low). */
export function buildRocks(P, cl, lod = 2) {
  const r = rngInt(cl.seed >>> 0);
  (FORMS[cl.form] || amas)(P, { ...cl, s: cl.s * K }, r, lod);
}

/** Triangles a list of groups would add (tests, perf budget): counts what buildRocks puts. */
export function rockTriangles(groups, lod = 2) {
  let n = 0;
  const count = (geo) => (n += (geo.index ? geo.index.count : geo.attributes.position.count) / 3);
  const P = { put: count, putSmooth: count };
  for (const cl of groups) buildRocks(P, cl, lod);
  return n;
}

/** The rocks on the field (rules ≥ 45, rochers-piste.js): one rock each, of the size of its hit circle
 *  (a little more: the snow at its foot), in the same merged mesh. */
export function buildTrackRocks(P, rocks, lod = 2) {
  for (const o of rocks) {
    const r = rngInt(o.seed >>> 0);
    rock(P, o.s, o.x, o.y, o.r * 1.15, r, lod, { collar: o.r > 10 });
  }
}
