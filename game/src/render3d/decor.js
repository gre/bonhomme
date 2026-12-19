/*
 * Bonhomme: a snowman runner. https://github.com/gre/bonhomme
 * Copyright (C) 2014-2026 @greweb
 *
 * This program is free software: you can redistribute it and/or modify it under the terms of the
 * GNU General Public License as published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version. See LICENSE.
 */

// festive decorations of the 3D view: strings of coloured bulbs (along the crowd barrier
// at the start, under the eaves of some village houses, sometimes across an alley, on the workshop
// sign, at the railway crossing; festoons on posts along some roads, on river bridges and at village
// entrances) and, rarely, a small prop outside the field (decorated fir with gifts, lantern and bench,
// bunting, a sled with a present).
// Purely visual: reads what the simulation produced, never changes it. Placement comes from the
// village seed (same for everybody), never from Math.random. Per chunk: one merged mesh with vertex
// colours (props + wires), one merged glowing mesh (stars, lanterns) and one InstancedMesh of bulbs
// that twinkle slowly in the shader (no per-frame CPU work, no real light).
import * as THREE from '../../vendor/three/three.module.min.js';
import { InstancedMesh } from './instanced.js';
import { W, CHUNK, ROAD_H, rngInt, hashStr, FENCE_X } from '../sim/sim.js';
import { mergeColoredSteps, bridgeSpan } from './models.js';
import { gfx } from './flags.js';
import { audio } from '../audio/audio.js';
import { buildSignDecor, buildSignDecorSteps, disposeSign } from './signs.js';
import { elfParts } from './biomes.js';
import { postPose } from './edges.js';
import { crowdSigns as fanSigns, pickFans, FAN_WINDOW } from '../sim/placards.js';
import { FanSigns } from './placards.js';
import { fansDraw } from '../sim/fans.js';
import { rochersOf } from '../sim/rocks.js';
import { buildRocks, buildTrackRocks } from './rocks.js';
import { t, num } from '../i18n/i18n.js';

const IGLOO_SCALE = 2; // retour 36: « l'igloo doit être 2 fois plus gros »

const ROPE_N = 20; // points of a garland rope
const ROPE_MAX = 3; // ropes simulated at once
const ROPE_BULBS = 40;

const BULB = ['#ff4d4d', '#ffd23f', '#3ddc97', '#4cc9f0', '#ff9f1c'];
const GIFTS = ['#e63946', '#2a9d8f', '#3a6fd8', '#f4a300', '#8e44ad', '#ff7aa8'];
const BAUBLES = ['#d62828', '#f4b400', '#2a6fdb', '#e9ecef', '#d62828', '#f4b400'];
const FLAGS = ['#e63946', '#f4b400', '#2fb35a', '#3a6fd8', '#ffffff'];
const WIRE = '#23262d';
const UP = new THREE.Vector3(0, 1, 0);

// unit template geometries (cloned and transformed into the merged chunk geometry)
const T = {};
function tpl() {
  if (T.box) return T;
  T.box = new THREE.BoxGeometry(1, 1, 1);
  T.cyl = new THREE.CylinderGeometry(1, 1, 1, 8);
  T.wire = new THREE.CylinderGeometry(1, 1, 1, 4);
  T.cone = new THREE.ConeGeometry(1, 1, 8);
  T.ball = new THREE.SphereGeometry(1, 8, 6);
  T.blob = new THREE.SphereGeometry(1, 10, 6, 0, Math.PI * 2, 0, Math.PI / 2); // a snow mound (half sphere)
  T.star = new THREE.OctahedronGeometry(1);
  T.flag = new THREE.CylinderGeometry(1, 1, 1, 3); // a thin triangular pennant once squashed
  T.bulb = new THREE.SphereGeometry(1, 8, 6);
  T.pool = new THREE.RingGeometry(0.001, 1, 28, 5).rotateX(-Math.PI / 2); // a flat pool of light on the snow
  return T;
}
const m4 = new THREE.Matrix4();
const q = new THREE.Quaternion();
const v3 = new THREE.Vector3();
const s3 = new THREE.Vector3();
const d3 = new THREE.Vector3();
const ZERO = new THREE.Matrix4().makeScale(0, 0, 0);
/** Matrix of a unit (y-axis) cylinder stretched from (ax, ay, az) to (bx, by, bz). No allocation. */
function segMatrix(ax, ay, az, bx, by, bz, r) {
  d3.set(bx - ax, by - ay, bz - az);
  const len = d3.length() || 1e-3;
  q.setFromUnitVectors(UP, d3.multiplyScalar(1 / len));
  return m4.compose(v3.set((ax + bx) / 2, (ay + by) / 2, (az + bz) / 2), q, s3.set(r, len, r));
}

/** Bulbs: instance colour × a slow twinkle (phase from the bulb's position), brighter at night. */
function bulbMaterial(timeU, gainU) {
  const mat = new THREE.MeshBasicMaterial({ color: 0xffffff });
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.uTime = timeU;
    sh.uniforms.uGain = gainU;
    sh.vertexShader =
      'uniform float uTime;\nuniform float uGain;\n' +
      sh.vertexShader.replace(
        '#include <color_vertex>',
        `#include <color_vertex>
      #ifdef USE_INSTANCING_COLOR
        float ph = instanceMatrix[3][0] * 0.31 + instanceMatrix[3][2] * 0.17;
        vColor.xyz *= uGain * (0.82 + 0.22 * sin(uTime * 1.3 + ph) + 0.12 * sin(uTime * 0.47 + ph * 2.3));
      #endif`,
      );
  };
  mat.customProgramCacheKey = () => 'decor-bulbs';
  return mat;
}

/** Collects the pieces of one chunk (world coordinates), then turns them into three meshes. */
class Pieces {
  constructor() {
    this.parts = []; // { geo, color }
    this.glow = []; // { geo, color } (unlit, colours above 1 bloom)
    this.bulbs = []; // [x, y, z, colour, size]
    this.pools = []; // { geo, shade }: soft light on the snow, added on top (one draw for the chunk)
    this.twires = []; // wire segments of the garlands that can be torn off: [a, b] (instanced, hideable)
    this.tears = []; // those garlands: { a, b, pts, b0, nb, w0, nw, k0, keys }
    this.snaps = []; // garlands hung on a house a roll can wreck (rules ≥ 33): { keys, b0, nb, w0, nw }, hidden with it
  }
  put(geo, color, x, y, z, sx, sy = sx, sz = sx, ry = 0, rx = 0, rz = 0, list = this.parts) {
    q.setFromEuler(new THREE.Euler(rx, ry, rz, 'YXZ'));
    const glow = list === this.glow ? () => 1.8 : undefined; // above 1: the bloom catches it
    list.push({ tpl: geo, m: new THREE.Matrix4().compose(v3.set(x, y, z), q, s3.set(sx, sy, sz)), color, shade: glow }); // (placed by the merge: cheap here)
  }
  /** As put, but the piece keeps the smooth normals of its template (rounded pebbles, snow pillows). */
  putSmooth(geo, color, x, y, z, sx, sy = sx, sz = sx, ry = 0, rx = 0, rz = 0) {
    this.put(geo, color, x, y, z, sx, sy, sz, ry, rx, rz);
    this.parts[this.parts.length - 1].smooth = true;
  }
  /** A soft pool of warm light on the snow (ellipse rx × rz), strongest at the centre, nothing at the rim. */
  pool(x, z, rx, rz, color = '#ff9a3c', k = 1) {
    const c = new THREE.Color(color).multiplyScalar(k);
    const out = new THREE.Color();
    const m = new THREE.Matrix4().compose(v3.set(x, 0.35, z), q.identity(), s3.set(rx, 1, rz));
    const shade = (px, py, pz) => {
      const d = Math.min(1, Math.hypot((px - x) / rx, (pz - z) / rz));
      return out.copy(c).multiplyScalar((1 - d) ** 2);
    };
    this.pools.push({ tpl: T.pool, m, color, shade });
  }
  /** A cone of light on the snow from (x, z) towards +z (the camera side): w0 wide at the door, w1 at
   *  the far end, len long; continuous from the door, fading with the distance and to the sides. */
  beam(x, z, len, w0, w1, color = '#ff9a3c', k = 1) {
    const c = new THREE.Color(color).multiplyScalar(k);
    const NA = 10; // along
    const NX = 8; // across
    const pos = [];
    const col = [];
    const vert = (i, j) => {
      const u = i / NA;
      const t = j / NX - 0.5;
      const w = w0 + (w1 - w0) * u;
      const along = (1 - u) ** 1.7;
      const across = Math.max(0, 1 - (2 * t) ** 2) ** 1.5;
      const f = along * across;
      pos.push(x + t * w * 2, 0.36, z + u * len);
      col.push(c.r * f, c.g * f, c.b * f);
    };
    for (let i = 0; i < NA; i++)
      for (let j = 0; j < NX; j++)
        for (const [a, b] of [
          [0, 0],
          [1, 0],
          [1, 1],
          [0, 0],
          [1, 1],
          [0, 1],
        ])
          vert(i + a, j + b);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    const cols = col.slice();
    this.pools.push({
      geo,
      color,
      shade: (() => {
        let n = 0;
        const o = new THREE.Color();
        return () => o.setRGB(cols[n++ * 3], cols[n * 3 - 2], cols[n * 3 - 1]);
      })(),
    });
  }
  /** A thin cylinder from a to b. */
  stick(geo, color, a, b, r) {
    const d = new THREE.Vector3(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
    const len = d.length();
    q.setFromUnitVectors(UP, d.normalize());
    this.parts.push({
      tpl: geo,
      m: new THREE.Matrix4().compose(v3.set((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2), q, s3.set(r, len, r)),
      color,
    });
  }
  /** A string of bulbs hanging between a and b (parabolic sag), on a thin dark wire. `hot`: the red
   *  string of the railway crossing, each bulb brighter than the one before, every fifth back to the
   *  start (2.2 to 2.2^5: the brightest ones bloom; feedback 31); a number below 1 softens the ramp. */
  garland(a, b, sag, spacing = 4.6, k0 = 0, wire = true, tear = false, hot = 0, keys = null) {
    const at = (t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t - sag * 4 * t * (1 - t), a[2] + (b[2] - a[2]) * t];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
    const nb = Math.max(2, Math.round(len / spacing));
    if (tear) {
      // kept apart: the snowman may run through it and drag it away (ropes, below)
      const pts = [];
      for (let i = 0; i < ROPE_N; i++) pts.push(at(i / (ROPE_N - 1)));
      this.tears.push({ a, b, pts, b0: this.bulbs.length, nb, w0: this.twires.length, nw: ROPE_N - 1, k0, torn: false, keys });
      for (let i = 0; i + 1 < ROPE_N; i++) this.twires.push([pts[i], pts[i + 1]]);
    } else if (wire && keys) {
      // on a house a roll can wreck: its wire instanced too, to hide it with the house (Decor.#syncWrecks)
      const n = 8;
      this.snaps.push({ keys, b0: this.bulbs.length, nb, w0: this.twires.length, nw: n });
      for (let i = 0; i < n; i++) this.twires.push([at(i / n), at((i + 1) / n)]);
    } else if (wire) {
      const n = 8;
      for (let i = 0; i < n; i++) this.stick(T.wire, WIRE, at(i / n), at((i + 1) / n), 0.4);
    }
    for (let i = 0; i < nb; i++) {
      const p = at((i + 0.5) / nb);
      const m = (((i + Math.round(k0)) % BULB.length) + BULB.length) % BULB.length;
      this.bulbs.push([p[0], p[1] - 1.4, p[2], hot ? BULB[0] : BULB[m], 2.2, hot ? 2.2 ** (1 + m * hot) : 2.2]);
    }
    return nb;
  }
  build(kit, root) {
    const it = this.buildSteps(kit, root);
    let r;
    do r = it.next();
    while (!r.done);
    return r.value;
  }
  *buildSteps(kit, root) {
    const out = { bulbs: null, wires: null, tears: this.tears, snaps: this.snaps };
    if (this.twires.length) {
      const im = new InstancedMesh(T.wire, kit.decorWire, this.twires.length);
      this.twires.forEach(([a, b], i) => im.setMatrixAt(i, segMatrix(a[0], a[1], a[2], b[0], b[1], b[2], 0.4)));
      im.computeBoundingSphere();
      root.add((out.wires = im));
    }
    if (this.parts.length) {
      yield 'fils';
      const m = new THREE.Mesh(yield* mergeColoredSteps(this.parts), kit.decorMat);
      m.castShadow = true;
      m.receiveShadow = true;
      root.add(m);
    }
    if (this.glow.length) {
      yield 'fusion';
      root.add(new THREE.Mesh(yield* mergeColoredSteps(this.glow), kit.decorGlow));
    }
    if (this.pools.length) {
      yield 'fusion';
      const m = new THREE.Mesh(yield* mergeColoredSteps(this.pools), kit.decorPool);
      m.renderOrder = 1;
      root.add(m);
    }
    if (this.bulbs.length) {
      yield 'fusion';
      const im = new InstancedMesh(T.bulb, kit.decorBulbs, this.bulbs.length);
      const c = new THREE.Color();
      this.bulbs.forEach(([x, y, z, col, s, gain = 2.2], i) => {
        im.setMatrixAt(i, m4.compose(v3.set(x, y, z), q.identity(), s3.set(s, s, s)));
        im.setColorAt(i, c.set(col).multiplyScalar(gain));
      });
      im.computeBoundingSphere();
      root.add((out.bulbs = im));
    }
    for (const p of [...this.parts, ...this.glow, ...this.pools]) p.geo?.dispose();
    return out;
  }
}

// ── props (local origin on the ground, the camera looks towards -z) ─────────────────────────────
function propFir(P, x, z, r, rot) {
  // a small fir dressed for Christmas: baubles, a spiral of bulbs, a star, presents underneath
  const H = 50;
  P.put(T.blob, '#f4f8ff', x, 0, z, 22, 4, 20);
  P.put(T.cyl, '#6a4a2e', x, 4, z, 2.4, 8, 2.4);
  [
    [17, 20, 14],
    [13, 17, 26],
    [9, 14, 37],
  ].forEach(([w, h, y], i) => P.put(T.cone, i % 2 ? '#24704c' : '#1d5e40', x, y, z, w, h, w, rot + i));
  P.put(T.cone, '#f7fbff', x, 43, z, 5.5, 6, 5.5, rot);
  P.put(T.star, '#ffd84a', x, H, z, 3.4, 4, 1.2, rot * 0.2, 0, 0, P.glow);
  for (let k = 0; k < 9; k++) {
    const y = 10 + (k % 3) * 11 + r() * 4;
    const rad = (1 - (y - 6) / 44) * 16 + 0.5;
    const a = r() * Math.PI * 2;
    P.put(T.ball, BAUBLES[k % BAUBLES.length], x + Math.cos(a) * rad, y, z + Math.sin(a) * rad, 1.8);
  }
  for (let k = 0; k < 16; k++) {
    // the bulbs wind up the tree
    const t = k / 16;
    const a = t * Math.PI * 5 + rot;
    const rad = (1 - t) * 15 + 2;
    P.bulbs.push([x + Math.cos(a) * rad, 9 + t * 33, z + Math.sin(a) * rad, BULB[k % BULB.length], 1.1]);
  }
  for (let k = 0; k < 3; k++) {
    const gx = x + (k - 1) * 9 + (r() - 0.5) * 3;
    const gz = z + 12 + r() * 4;
    const s = 4 + r() * 2.5;
    const col = GIFTS[Math.floor(r() * GIFTS.length)];
    const ry = r() * 1.2;
    P.put(T.box, col, gx, s / 2, gz, s * 1.2, s, s, ry);
    P.put(T.box, '#fff2c0', gx, s / 2 + 0.05, gz, s * 1.25, s * 1.02, 1, ry);
    P.put(T.box, '#fff2c0', gx, s + 0.3, gz, 1.6, 0.8, 1.6, ry + 0.8);
  }
  return [x - 24, x + 24, z - 22, z + 22];
}
function lantern(P, x, z, h = 30) {
  P.put(T.cyl, '#2e3442', x, h / 2, z, 1.1, h, 1.1);
  P.put(T.box, '#2e3442', x, h + 0.6, z, 5.4, 1.2, 5.4);
  P.put(T.box, '#ffcf7a', x, h + 4.2, z, 4, 6, 4, 0, 0, 0, P.glow);
  P.put(T.cone, '#2e3442', x, h + 9, z, 4.4, 3.2, 4.4, Math.PI / 4);
  P.put(T.cone, '#f7fbff', x, h + 10.2, z, 3.4, 1.8, 3.4, Math.PI / 4);
}
function propBench(P, x, z, side, r) {
  // a wooden bench under the snow, a lit lantern beside it
  const len = 22;
  for (const dx of [-8, 8]) P.put(T.box, '#3b3f48', x + dx, 2.5, z, 1.4, 5, 6);
  P.put(T.box, '#7a4e2c', x, 5.4, z, len, 1.2, 7);
  P.put(T.box, '#7a4e2c', x, 9.5, z - 3.4, len, 4, 1);
  P.put(T.box, '#f7fbff', x, 6.5, z + 0.2, len - 1, 1.4, 6.4); // snow on the seat
  P.put(T.box, '#f7fbff', x, 11.8, z - 3.4, len - 1, 0.9, 1.6);
  const lx = x - side * (len / 2 + 6);
  lantern(P, lx, z - 1);
  if (r() < 0.5) P.put(T.box, GIFTS[Math.floor(r() * GIFTS.length)], x + 4, 8.5, z + 0.5, 4.4, 4, 4, 0.3);
  return [Math.min(x - len / 2, lx) - 6, Math.max(x + len / 2, lx) + 6, z - 10, z + 8];
}
function propBunting(P, x0, x1, z, r) {
  // two poles and a sagging line of little flags across (it faces the camera)
  const H = 30;
  for (const x of [x0, x1]) {
    P.put(T.cyl, '#6a4a2e', x, H / 2, z, 1.2, H, 1.2);
    P.put(T.ball, '#f7fbff', x, H + 0.6, z, 1.7, 1, 1.7);
    P.put(T.blob, '#f4f8ff', x, 0, z, 5, 2, 5);
  }
  const sag = 7;
  const at = (t) => [x0 + (x1 - x0) * t, H - 1 - sag * 4 * t * (1 - t), z];
  for (let i = 0; i < 8; i++) P.stick(T.wire, WIRE, at(i / 8), at((i + 1) / 8), 0.3);
  const n = Math.round(Math.abs(x1 - x0) / 6);
  const k0 = Math.floor(r() * FLAGS.length);
  for (let i = 0; i < n; i++) {
    const p = at((i + 0.5) / n);
    // a triangle pointing down (the 3-sided cylinder, squashed flat in z)
    P.put(T.flag, FLAGS[(i + k0) % FLAGS.length], p[0], p[1] - 3, p[2], 2.6, 0.5, 2.6, 0, Math.PI / 2);
  }
  return [Math.min(x0, x1) - 6, Math.max(x0, x1) + 6, z - 6, z + 6];
}
function propSled(P, x, z, r) {
  // a red sled resting in the snow, a present and a scarf on it
  const rot = (r() - 0.5) * 0.8;
  const c = Math.cos(rot);
  const s = Math.sin(rot);
  const L = (lx, lz) => [x + lx * c + lz * s, z - lx * s + lz * c];
  for (const lx of [-5, 5]) {
    const [rx, rz] = L(lx, 0);
    P.put(T.box, '#c1121f', rx, 1.2, rz, 1.2, 1.6, 26, rot);
    const [fx, fz] = L(lx, -13.5);
    P.put(T.cyl, '#c1121f', fx, 3, fz, 1.3, 5, 1.3, rot, 0.5);
  }
  P.put(T.box, '#a8743f', x, 3, z, 13, 1.4, 22, rot);
  for (const lz of [-7, 0, 7]) {
    const [bx, bz] = L(0, lz);
    P.put(T.box, '#8a5a2b', bx, 3.9, bz, 13.2, 0.5, 2, rot);
  }
  const [gx, gz] = L(0, 4);
  const col = GIFTS[Math.floor(r() * GIFTS.length)];
  P.put(T.box, col, gx, 7.6, gz, 7, 6, 7, rot + 0.2);
  P.put(T.box, '#fff2c0', gx, 7.65, gz, 7.3, 6.1, 1.2, rot + 0.2);
  P.put(T.box, '#fff2c0', gx, 7.65, gz, 1.2, 6.1, 7.3, rot + 0.2);
  P.put(T.blob, '#f4f8ff', x + 3, 0, z - 6, 14, 2.5, 18);
  return [x - 14, x + 14, z - 16, z + 16];
}
function propSantaSleigh(P, x, z, r) {
  // B4: Santa's big red sleigh parked near the workshop with matte gift sacks (no halo)
  const rot = (r() - 0.5) * 0.45;
  const c = Math.cos(rot);
  const s = Math.sin(rot);
  const L = (lx, lz) => [x + lx * c + lz * s, z - lx * s + lz * c];
  for (const lx of [-10, 10]) {
    const [rx, rz] = L(lx, 0);
    P.put(T.box, '#c99b2e', rx, 1.8, rz, 1.8, 2.2, 42, rot);
    const [fx, fz] = L(lx, -21);
    P.put(T.cyl, '#c99b2e', fx, 5.2, fz, 1.8, 9, 1.8, rot, 0.55);
  }
  P.put(T.box, '#9e1c24', x, 7.5, z + 2, 22, 9, 34, rot);
  P.put(T.box, '#7d151c', x, 13, z + 15, 22, 8, 6, rot); // high back
  P.put(T.box, '#c99b2e', x, 12.2, z + 2, 23, 1.2, 34.5, rot); // gold trim
  // matte sacks of presents in the back
  for (const [lx, lz, col] of [
    [-4, 8, '#7a5c3a'],
    [4, 7, '#5c6b4a'],
    [0, 11, '#85463a'],
  ]) {
    const [sx, sz] = L(lx, lz);
    P.put(T.blob, col, sx, 13, sz, 6, 6.5, 6);
  }
  P.put(T.blob, '#f4f8ff', x, 0, z, 26, 2.6, 40);
  return [x - 24, x + 24, z - 26, z + 26];
}
function propSledFlags(P, x, z, r) {
  // B4: decorative colourful flags planted outside the sled run walls (not gates)
  const cols = ['#d63846', '#2e72c9', '#e5a922', '#2d9c58'];
  for (let k = 0; k < 3; k++) {
    const dz = (k - 1) * 18;
    const col = cols[(Math.floor(r() * 4) + k) % cols.length];
    P.put(T.cyl, '#7a5434', x, 12, z + dz, 1.1, 24, 1.1);
    P.put(T.box, col, x + (x < 0 ? -5.5 : 5.5), 21, z + dz, 10, 6, 0.8);
    P.put(T.blob, '#f4f8ff', x, 0, z + dz, 4, 1.4, 4);
  }
  return [x - 14, x + 14, z - 24, z + 24];
}

// ── small props (votes of 6 Dec 2026, lot 1: fixed ones). Merged with the rest of the chunk: no draw call
// of their own. Same rule as the others: outside the field, from the village seed, nothing that looks
// like something to pick up (no gold, no halo).
function pineCones(P, x, z, r, n = 3, spread = 10) {
  for (let k = 0; k < n; k++) {
    const a = r() * Math.PI * 2;
    const d = 3 + r() * spread;
    const cx = x + Math.cos(a) * d;
    const cz = z + Math.sin(a) * d;
    P.put(T.cone, '#7a4a26', cx, 1.1, cz, 1.3, 3.2, 1.3, r() * 3, Math.PI / 2 - 0.2, r() * 3);
  }
}
function propStumps(P, x, z, r) {
  // two or three sawn stumps with a cap of snow, sometimes red mushrooms, pine cones around
  const n = 2 + (r() < 0.4 ? 1 : 0);
  for (let k = 0; k < n; k++) {
    const sx = x + (k - (n - 1) / 2) * 17 + (r() - 0.5) * 5;
    const sz = z + (r() - 0.5) * 12;
    const rad = 5.5 + r() * 2.5;
    const h = 6 + r() * 5;
    P.put(T.cyl, '#6a4a2e', sx, h / 2, sz, rad, h, rad, r());
    P.put(T.cyl, '#c9a46c', sx, h + 0.05, sz, rad * 0.86, 0.3, rad * 0.86); // the cut, under the snow
    P.put(T.blob, '#f7fbff', sx - rad * 0.25, h, sz - rad * 0.2, rad * 0.6, 1.2, rad * 0.55); // a lump of snow: the rings still show
    if (r() < 0.35) {
      for (let m = 0; m < 2; m++) {
        const mx = sx + rad + 1 + m * 2.2;
        P.put(T.cyl, '#f2ead8', mx, 1, sz + m * 1.5, 0.45, 2, 0.45);
        P.put(T.blob, '#d62828', mx, 2, sz + m * 1.5, 1.4, 1, 1.4);
      }
    }
  }
  pineCones(P, x, z, r, 4, 16);
  return [x - 30, x + 30, z - 16, z + 16];
}
function propSkis(P, x, z, r) {
  // a pair of skis and two poles planted in the snow, crossed
  const col = ['#d62828', '#2a6fdb', '#f4b400', '#2fb35a'][Math.floor(r() * 4)];
  for (const [dx, tilt] of [
    [-2.2, 0.16],
    [2.2, -0.16],
  ]) {
    P.put(T.box, col, x + dx, 15, z, 2.2, 32, 0.7, 0, 0, tilt);
    P.put(T.box, '#23262d', x + dx + tilt * -10, 21, z + 0.6, 2.4, 1.6, 0.6, 0, 0, tilt); // binding
    P.put(T.cone, col, x + dx - tilt * 16, 31.5, z, 1.2, 2, 0.4, 0, 0, tilt); // curled tip
  }
  for (const [dx, tilt] of [
    [-7, 0.28],
    [7, -0.28],
  ]) {
    P.put(T.cyl, '#5a6170', x + dx, 12, z + 4, 0.45, 24, 0.45, 0, 0.05, tilt);
    P.put(T.cyl, '#23262d', x + dx - tilt * 4.5, 4.5, z + 4, 1.8, 0.3, 1.8, 0, 0.05, tilt); // basket
  }
  P.put(T.blob, '#f4f8ff', x, 0, z + 1, 12, 2.4, 8);
  return [x - 12, x + 12, z - 8, z + 10];
}
function propIgloo(P, x, z, r, s = IGLOO_SCALE) {
  // a dome of snow blocks, a short tunnel towards the camera, an orange glow inside (retour 36: twice
  // as big as at first, its light with it)
  const R = 17 * s;
  P.put(T.blob, '#eef4fb', x, 0, z, R, R * 0.85, R);
  for (let k = 1; k < 4; k++)
    P.put(
      T.cyl,
      '#d7e2ef',
      x,
      k * 3.6 * s,
      z,
      R * Math.cos(Math.asin((k * 3.6 * s) / (R * 0.85))) + 0.15,
      0.35 * s,
      R * Math.cos(Math.asin((k * 3.6 * s) / (R * 0.85))) + 0.15,
    ); // block rows
  P.put(T.box, '#eef4fb', x, 4.2 * s, z + R - s, 9 * s, 8.4 * s, 9 * s);
  P.put(T.box, '#8a4a1c', x, 3.4 * s, z + R + 3.6 * s, 5 * s, 6 * s, 0.4, 0, 0, 0, P.glow); // the doorway, a dim warm glow
  P.beam(x, z + R + 4.5 * s, 95 * s, 3.4 * s, 38 * s, '#ff9a3c', 1); // a cone of light out of the door, fading away
  P.pool(x, z + R + 5 * s, 6 * s, 4 * s, '#ffb866', 0.45); // and a soft glow right at the door
  return [x - R - 4 * s, x + R + 4 * s, z - R - 4 * s, z + R + 10 * s];
}
function propSnowmanDeco(P, x, z, r) {
  // a snowman built by the villagers: smaller than a player, a hat, a broom, a carrot, a scarf
  const s = 0.75 + r() * 0.2;
  const hat = ['#23262d', '#7a1f2b', '#2a4a8a'][Math.floor(r() * 3)];
  const scarf = ['#d62828', '#2fb35a', '#f4b400', '#3a6fd8'][Math.floor(r() * 4)];
  P.put(T.blob, '#f4f8ff', x, 0, z, 14 * s, 2, 12 * s);
  P.put(T.ball, '#f7fbff', x, 8 * s, z, 9 * s);
  P.put(T.ball, '#f7fbff', x, 20 * s, z, 6.5 * s);
  P.put(T.ball, '#f7fbff', x, 29 * s, z, 4.8 * s);
  P.put(T.cyl, scarf, x, 25 * s, z, 5.4 * s, 1.8 * s, 5.4 * s);
  P.put(T.box, scarf, x + 3 * s, 21 * s, z + 4.6 * s, 1.8 * s, 6 * s, 0.8 * s, 0, 0, 0.2);
  P.put(T.cone, '#ff8a1c', x, 29 * s, z + 6.2 * s, 1 * s, 4.5 * s, 1 * s, 0, Math.PI / 2);
  for (const dx of [-1.8, 1.8]) P.put(T.ball, '#23262d', x + dx * s, 30.5 * s, z + 4.2 * s, 0.6 * s);
  P.put(T.cyl, hat, x, 33.6 * s, z, 3.8 * s, 0.6 * s, 3.8 * s);
  P.put(T.cyl, hat, x, 36 * s, z, 2.8 * s, 4.6 * s, 2.8 * s);
  // the broom leaning on its side
  P.stick(T.cyl, '#8a5a2b', [x + 9 * s, 0, z + 2], [x + 6 * s, 26 * s, z + 1], 0.5 * s);
  P.put(T.cone, '#c9a46c', x + 9.2 * s, 2.5 * s, z + 2, 2.4 * s, 5 * s, 1.4 * s, 0, 0, Math.PI - 0.12);
  for (const side of [-1, 1]) P.stick(T.cyl, '#6a4a2e', [x + side * 6 * s, 20 * s, z], [x + side * 13 * s, 25 * s, z - 1], 0.35 * s);
  return [x - 16, x + 16, z - 13, z + 13];
}
function propLogs(P, x, z, r) {
  // a stack of logs under the snow, a chopping block with an axe
  const L = 18;
  // logs across the view (the camera looks down the track): their bark and cut ends both show
  for (let row = 0; row < 3; row++) {
    for (let k = 0; k < 4 - row; k++) {
      const lz = z - 6.6 + k * 4.4 + row * 2.2;
      const y = 2.1 + row * 3.8;
      P.put(T.cyl, k % 2 ? '#6e4426' : '#84542f', x, y, lz, 2, L, 2, 0, 0, Math.PI / 2);
      for (const e of [-1, 1]) P.put(T.cyl, '#e0b47a', x + e * (L / 2 + 0.05), y, lz, 1.7, 0.2, 1.7, 0, 0, Math.PI / 2);
    }
  }
  P.put(T.blob, '#f7fbff', x, 12.4, z - 0.2, L / 2 - 2, 1.2, 3.2); // a thin line of snow on top only
  const bx = x + 16;
  P.put(T.cyl, '#6a4a2e', bx, 3, z + 4, 3.6, 6, 3.6);
  P.put(T.cyl, '#d1a36b', bx, 6.05, z + 4, 3.2, 0.2, 3.2);
  P.stick(T.cyl, '#8a5a2b', [bx - 1, 6, z + 4], [bx - 6, 13, z + 5], 0.5);
  P.put(T.box, '#9aa3b2', bx - 0.6, 7.2, z + 4, 3, 2.4, 0.5, 0, 0, 0.9);
  P.put(T.blob, '#f4f8ff', x + 2, 0, z, 22, 2, 14);
  return [x - 14, x + 24, z - 12, z + 12];
}
function propBirdhouse(P, x, z, r) {
  // a small fir with a wooden birdhouse nailed to a post in front of it, snow on its roof, pine cones
  P.put(T.blob, '#f4f8ff', x, 0, z, 16, 3, 14);
  P.put(T.cyl, '#6a4a2e', x, 4, z - 6, 2, 8, 2);
  [
    [13, 16, 12],
    [10, 13, 21],
    [6.5, 10, 30],
  ].forEach(([w, h, y], i) => P.put(T.cone, i % 2 ? '#24704c' : '#1d5e40', x, y, z - 6, w, h, w, i));
  P.put(T.cone, '#f7fbff', x, 34, z - 6, 4, 4.5, 4);
  const px = x + 9;
  const pz = z + 6;
  P.put(T.cyl, '#7a4e2c', px, 9, pz, 0.9, 18, 0.9);
  P.put(T.box, '#b07a46', px, 20, pz, 6, 6.5, 5);
  P.put(T.cyl, '#2a1a10', px, 20.5, pz + 2.55, 1.2, 0.2, 1.2, 0, Math.PI / 2); // the hole
  P.put(T.box, '#7a4e2c', px - 2, 24.4, pz, 4.2, 0.6, 6, 0, 0, 0.6);
  P.put(T.box, '#7a4e2c', px + 2, 24.4, pz, 4.2, 0.6, 6, 0, 0, -0.6);
  P.put(T.box, '#f7fbff', px, 26, pz, 2.6, 1.2, 6.4);
  pineCones(P, x, z, r, 3, 12);
  return [x - 16, x + 16, z - 18, z + 14];
}
function roadPole(P, x, z) {
  P.put(T.cyl, '#f4f6fa', x, 9, z, 0.8, 18, 0.8);
  for (const y of [6, 12, 17]) P.put(T.cyl, '#d62828', x, y, z, 0.85, 2.2, 0.85);
  P.put(T.blob, '#f4f8ff', x, 0, z, 2.6, 1, 2.6);
}
function roadPoles(P, c) {
  // snow poles (red and white) along both edges of each road, outside the field: where the road is
  for (const rd of c.roads) {
    for (const [edge, dz] of [
      [rd.y, -7],
      [rd.y + ROAD_H, 7],
    ]) {
      for (const side of [-1, 1]) {
        for (let k = 0; k < 3; k++) {
          const d = 26 + k * 62;
          const x = side < 0 ? -d : W + d;
          roadPole(P, x, edge + dz);
        }
      }
    }
  }
}

// ── lot 2 (off the track) ──
function propCrates(P, x, z, r) {
  // wooden crates stacked off the track, a « Fragile » band, a toy poking out of the open one
  const wood = ['#b07a46', '#a06a3a', '#c08a52'];
  const box = (bx, by, bz, s, ry) => {
    const col = wood[Math.floor(r() * 3)];
    P.put(T.box, col, bx, by + s / 2, bz, s, s, s, ry);
    for (const dy of [0.18, 0.82]) P.put(T.box, '#7a4e2c', bx, by + s * dy, bz, s + 0.3, 0.9, s + 0.3, ry); // planks
    P.put(T.box, '#f7fbff', bx, by + s + 0.3, bz, s - 0.6, 0.7, s - 0.6, ry); // snow on top
  };
  const ry = (r() - 0.5) * 0.6;
  box(x - 6, 0, z, 11, ry);
  box(x + 6, 0, z + 1, 10, ry + 0.2);
  box(x - 4, 11, z + 0.5, 9, ry - 0.15);
  P.put(T.box, '#d62828', x - 6, 5.5, z + 5.6, 11.2, 2.2, 0.3, ry); // « Fragile » band
  // the open one at the side: a teddy bear's head and a red ball show
  const ox = x + 17;
  P.put(T.box, '#b07a46', ox, 3.5, z + 3, 9, 7, 9);
  P.put(T.box, '#2a1a10', ox, 7.05, z + 3, 7.6, 0.2, 7.6);
  P.put(T.ball, '#9a6a3a', ox - 1.5, 8.4, z + 3, 2.6);
  for (const e of [-1, 1]) P.put(T.ball, '#9a6a3a', ox - 1.5 + e * 2, 10.6, z + 3, 1);
  P.put(T.ball, '#d62828', ox + 2.2, 7.8, z + 4.5, 1.8);
  P.put(T.blob, '#f4f8ff', x + 3, 0, z + 1, 24, 1.6, 12);
  return [x - 14, x + 24, z - 10, z + 12];
}
function propPosts(P, x, z, r) {
  // an old buried fence: a row of wooden posts leaning this way and that, snow on their tops
  const n = 5 + Math.floor(r() * 3);
  for (let k = 0; k < n; k++) {
    if (r() < 0.15) continue; // a gap: a post fell
    const px = x - (n - 1) * 4.5 + k * 9;
    const h = 7 + r() * 6;
    const lean = (r() - 0.5) * 0.4;
    P.put(T.box, '#6e4a2c', px, h / 2 - 1, z + (r() - 0.5) * 2, 2, h, 2, r() * 0.4, lean * 0.4, lean);
    P.put(T.ball, '#f7fbff', px + lean * -h * 0.5, h - 0.6, z, 1.4, 0.8, 1.4);
    P.put(T.blob, '#f4f8ff', px, 0, z, 3.2, 1.4, 3);
  }
  return [x - n * 4.5 - 4, x + n * 4.5 + 4, z - 5, z + 5];
}
function propTracks(P, x0, x1, z, r) {
  // a fox's trail across the snow, from the fence out of view: one print after the other, left, right,
  // left…, along a lazy curve, each print a little off its place
  const n = Math.ceil(Math.abs(x1 - x0) / 5.2);
  const amp = 8 + r() * 14;
  const waves = 0.6 + r() * 1.2;
  const ph = r() * 6;
  for (let k = 0; k < n; k++) {
    const u = k / (n - 1);
    const px = x0 + (x1 - x0) * u;
    const pz = z + Math.sin(ph + u * waves * Math.PI * 2) * amp;
    const dz = (Math.cos(ph + u * waves * Math.PI * 2) * amp * waves * Math.PI * 2) / Math.abs(x1 - x0); // slope
    const a = Math.atan2(dz * Math.sign(x1 - x0), Math.sign(x1 - x0));
    const sideOff = (k % 2 ? 1 : -1) * (1.6 + r() * 0.5);
    const fx = px - Math.sin(a) * sideOff + (r() - 0.5) * 0.8;
    const fz = pz + Math.cos(a) * sideOff + (r() - 0.5) * 0.8;
    P.put(T.cyl, '#b4c4da', fx, 0.12, fz, 1.15, 0.2, 0.8, -a + (r() - 0.5) * 0.3);
  }
}
const MILE_K = 1.65; // size of the milestones (×, around a 13 × 22 base)
function propMilestone(P, x, z) {
  // a mountain milestone at every 100 m line: white body, red rounded top, snow cap; the distance is
  // painted on its face (milestoneText, its own little texture)
  const k = MILE_K;
  P.put(T.box, '#f2f4f7', x, 8 * k, z, 13 * k, 16 * k, 5 * k);
  P.put(T.cyl, '#d62828', x, 16 * k, z, 6.5 * k, 5.02 * k, 6.5 * k, 0, Math.PI / 2, 0);
  P.put(T.box, '#d62828', x, 15 * k, z, 13 * k, 2 * k, 5.02 * k);
  P.put(T.blob, '#f7fbff', x, 22.2 * k, z, 5.6 * k, 1.6 * k, 2.8 * k);
  P.put(T.blob, '#f4f8ff', x, 0, z, 11 * k, 2 * k, 6 * k);
}
/** The number on a milestone's face: a small canvas, one per milestone (one every 100 m). */
function milestoneText(x, z, metres) {
  const cv = document.createElement('canvas');
  cv.width = 128;
  cv.height = 96;
  const c = cv.getContext('2d');
  c.fillStyle = '#f2f4f7';
  c.fillRect(0, 0, 128, 96);
  c.fillStyle = '#1d2433';
  c.textAlign = 'center';
  c.font = '900 54px "Baloo 2", system-ui, sans-serif';
  c.fillText(String(metres), 64, 54);
  c.font = '800 32px "Baloo 2", system-ui, sans-serif';
  c.fillText('m', 64, 88);
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(12.4 * MILE_K, 9.3 * MILE_K), new THREE.MeshStandardMaterial({ map: tex, roughness: 0.7 }));
  mesh.position.set(x, 8 * MILE_K, z + 2.53 * MILE_K);
  mesh.userData.ownMat = true;
  return mesh;
}

// ── lot 3 (village and water) ──
function propSock(P, x, y, z, r) {
  // a big Christmas stocking hanging on a door (z = the door's face, towards the camera)
  const col = r() < 0.5 ? '#c1121f' : '#1f7a45';
  P.put(T.box, '#7a4e2c', x, y + 4.6, z + 0.4, 0.6, 1.6, 0.6); // nail
  P.put(T.box, '#f7fbff', x, y + 3, z + 0.9, 5.2, 2.4, 1.6); // white cuff
  P.put(T.box, col, x, y - 1.6, z + 0.9, 4.2, 7, 1.4);
  P.put(T.box, col, x + 2, y - 5.4, z + 0.9, 6.4, 3.2, 1.4); // foot
  P.put(T.box, '#f7fbff', x + 4.6, y - 5.4, z + 0.95, 1.6, 3.2, 1.45); // toe
  P.put(T.ball, '#ffd84a', x - 1, y - 0.5, z + 1.7, 0.7); // a little star on it
}
function propHolly(P, x, y, z, r) {
  // a sprig of holly above a door: dark green leaves, three red berries
  for (let k = 0; k < 5; k++) {
    const a = -0.9 + k * 0.45;
    P.put(T.box, k % 2 ? '#1d5e40' : '#164a33', x + Math.sin(a) * 3.2, y + Math.cos(a) * 1.4, z + 0.8, 3.4, 1.6, 0.5, 0, 0, a + Math.PI / 2);
  }
  for (const [dx, dy] of [
    [-0.8, 0.4],
    [0.8, 0.4],
    [0, -0.5],
  ])
    P.put(T.ball, '#d62828', x + dx, y + dy, z + 1.3, 0.85);
}
function propMailbox(P, x, z) {
  // Santa's red letterbox on a post, letters poking out of the slot, snow on the round roof
  P.put(T.cyl, '#3b3f48', x, 8, z, 0.9, 16, 0.9);
  P.put(T.box, '#c1121f', x, 18, z, 8, 7, 11);
  P.put(T.cyl, '#c1121f', x, 21.5, z, 4, 11, 4, 0, Math.PI / 2, 0);
  P.put(T.cyl, '#f7fbff', x, 23.2, z, 3.2, 10, 3, 0, Math.PI / 2, 0);
  P.put(T.box, '#ffd84a', x, 18.5, z + 5.55, 5, 2.2, 0.15); // the gold plate
  P.put(T.box, '#1d2433', x, 15.6, z + 5.55, 4.6, 0.7, 0.15); // slot
  P.put(T.box, '#f7fbff', x - 0.8, 15.9, z + 6, 3.6, 2.4, 0.3, 0, 0.3, 0.1); // letters
  P.put(T.box, '#fff2c4', x + 1, 15.8, z + 6.1, 3, 2, 0.3, 0, 0.35, -0.15);
  P.put(T.blob, '#f4f8ff', x, 0, z, 5, 1.6, 4);
}
function propElder(P, x, z, r) {
  // the elder of the village: an old snowman, frosty beard, worn hat, a walking stick, a bench beside
  P.put(T.blob, '#f4f8ff', x, 0, z, 18, 2.4, 14);
  P.put(T.ball, '#eef3fa', x, 11, z, 12);
  P.put(T.ball, '#eef3fa', x, 27, z, 8.6);
  P.put(T.ball, '#eef3fa', x, 39, z, 6.4);
  for (let k = 0; k < 7; k++) P.put(T.cone, '#dfe9f5', x - 3.6 + k * 1.2, 33.4, z + 5.4, 1.4, 6 + (k % 3), 1.2, 0, Math.PI, 0); // frosty beard
  P.put(T.cone, '#ff8a1c', x, 39, z + 8, 1.2, 5, 1.2, 0, Math.PI / 2);
  for (const dx of [-2.4, 2.4]) P.put(T.ball, '#23262d', x + dx, 41, z + 5.6, 0.8);
  P.put(T.cyl, '#4a3b30', x, 44.6, z, 7.4, 0.8, 7.4); // brim
  P.put(T.cyl, '#4a3b30', x, 48, z, 4.4, 6.4, 4.4, 0, 0.12, 0.08); // a worn, leaning top
  P.put(T.cyl, '#7a1f2b', x, 45.6, z, 4.5, 1.2, 4.5);
  P.put(T.box, '#7a1f2b', x, 33.2, z + 3.4, 11, 2.2, 6); // scarf
  P.stick(T.cyl, '#6a4a2e', [x + 13, 0, z + 4], [x + 11, 30, z + 4], 0.7); // stick
  P.stick(T.cyl, '#6a4a2e', [x + 8, 27, z + 1], [x + 11.5, 26, z + 4], 0.5); // arm on it
  P.stick(T.cyl, '#6a4a2e', [x - 8, 27, z], [x - 15, 22, z + 1], 0.5);
  P.put(T.box, '#5b6370', x - 3, 7.5, z + 12.2, 7, 2.8, 0.4); // a little plaque in front
  P.put(T.box, '#e8e2d0', x - 3, 7.5, z + 12.45, 5.6, 1.6, 0.1);
  return [x - 22, x + 18, z - 14, z + 16];
}
function propBuoy(P, x, z) {
  // a red and white life buoy hung on a post at the water's edge, its rope coiled at the foot
  P.put(T.cyl, '#f4f6fa', x, 10, z, 1.3, 20, 1.3); // a white post: the red buoy stands out on it
  P.put(T.cyl, '#d62828', x, 19.4, z, 1.35, 1.4, 1.35);
  P.put(T.ball, '#f7fbff', x, 20.6, z, 1.7, 0.8, 1.7);
  for (let k = 0; k < 8; k++) {
    const a = (k / 8) * Math.PI * 2;
    P.put(T.box, k % 2 ? '#f7fbff' : '#d62828', x + Math.cos(a) * 4.4, 13 + Math.sin(a) * 4.4, z + 1.6, 3.2, 2.2, 2.2, 0, 0, a + Math.PI / 2);
  }
}
function propFishing(P, x, z, r) {
  // an ice-fishing hole on the frozen lake: dark round water, a stool, a rod bent over it, a bucket
  P.put(T.cyl, '#dfeaf6', x, 0.3, z, 7.2, 0.6, 7.2); // a ring of crushed ice
  P.put(T.cyl, '#123049', x, 0.5, z, 5, 0.4, 5); // the dark water
  P.put(T.cyl, '#2a5d86', x - 1, 0.55, z - 1, 2.2, 0.4, 2.2);
  const sx = x + 12;
  for (const [dx, dz] of [
    [-2, -2],
    [2, -2],
    [0, 2],
  ])
    P.put(T.cyl, '#6a4a2e', sx + dx, 3, z + dz, 0.45, 6, 0.45);
  P.put(T.cyl, '#8a7158', sx, 6.4, z, 3.6, 1, 3.6); // a plain wooden seat (no bright red)
  // an elf sits on it, facing the hole (the workshop's elf, smaller), holding the rod
  for (const pt of elfParts(0, 0, 0, Math.PI / 2, r() < 0.5 ? '#2f9e44' : '#d62828')) {
    pt.geo.scale(0.5, 0.5, 0.5).translate(sx, 6.2, z);
    P.parts.push(pt);
  }
  P.stick(T.cyl, '#3b3f48', [sx - 2.6, 9, z + 1], [x + 1, 15, z], 0.4); // the rod
  P.stick(T.cyl, '#e8eef6', [x + 1, 14, z], [x + 0.5, 0.6, z], 0.1); // the line
  P.put(T.cyl, '#7d8794', x + 12, 3.5, z + 9, 3, 7, 3); // bucket
  P.put(T.cyl, '#1d2433', x + 12, 7.05, z + 9, 2.6, 0.2, 2.6);
  P.put(T.box, '#e0b47a', x + 12.5, 7.4, z + 9.6, 3, 1, 1, 0.4); // a fish's tail
  return [x - 9, x + 17, z - 9, z + 14];
}
function propIceSculpture(P, x, z, r, kind = -1) {
  // an ice sculpture on a snow base: a star, a fir or a swan, glassy blue, a soft glow at night
  const ice = '#a8d8f0';
  P.put(T.blob, '#f4f8ff', x, 0, z, 13, 5, 11); // a rounded mound of packed snow
  P.put(T.cyl, '#cfe9f8', x, 4.4, z, 6.4, 1.4, 6.4); // a small disc of ice the sculpture stands on
  if (kind < 0) kind = Math.floor(r() * 3);
  if (kind === 0) {
    P.put(T.star, ice, x, 22, z, 10, 13, 3.4);
    P.put(T.cyl, ice, x, 7.5, z, 2, 5, 2);
  } else if (kind === 1) {
    [
      [9, 11, 11],
      [7, 9, 19],
      [4.6, 7, 26],
    ].forEach(([w, h, y]) => P.put(T.cone, ice, x, y, z, w, h, w));
    P.put(T.star, '#d8f2ff', x, 31.5, z, 2.4, 3, 1);
  } else {
    P.put(T.ball, ice, x, 9, z, 6.4, 4.6, 4.4); // body
    P.stick(T.cyl, ice, [x + 4, 12, z], [x + 5.6, 22, z], 1.2); // neck
    P.put(T.ball, ice, x + 5.2, 23, z + 1, 2);
    P.put(T.cone, '#d8f2ff', x + 5.4, 23, z + 3.6, 0.7, 2.4, 0.7, 0, Math.PI / 2);
    for (const e of [-1, 1]) P.put(T.box, ice, x - 2, 14, z + e * 3.6, 7, 4.4, 0.8, 0, 0, -0.5); // wings
  }
  P.pool(x, z + 4, 14, 10, '#9fd8ff', 0.35);
  return [x - 12, x + 12, z - 10, z + 14];
}
/** Village and water props of chunk c: in the zone's side bands, outside the field (and on the doors). */
function zonePropsOf(seed, c, signs) {
  const z = c.zone;
  if (!z || c.i < 1) return [];
  const r = rngInt(hashStr(`decor-zone2|${seed}|${c.i}`));
  const out = [];
  const free = (f) =>
    !signs.some((g) => f[0] < g[1] && f[1] > g[0] && f[2] < g[3] && f[3] > g[2]) &&
    !out.some((o) => o.foot && f[0] < o.foot[1] && f[1] > o.foot[0] && f[2] < o.foot[3] && f[3] > o.foot[2]);
  // nothing on a road, a cannon or a hazard (same rule as the other props)
  const busy = (f) =>
    c.roads.some((rd) => f[3] > rd.y - 24 && f[2] < rd.y + ROAD_H + 24) ||
    c.spawners.some((sp) => sp.kind !== 'car' && sp.x > f[0] - 46 && sp.x < f[1] + 46 && sp.y > f[2] - 46 && sp.y < f[3] + 46) ||
    (c.hazards || []).some((h) => h.h && f[3] > h.y - h.h / 2 - 20 && f[2] < h.y + h.h / 2 + 20) ||
    f[2] < -c.i * CHUNK + 6 ||
    f[3] > -c.i * CHUNK + CHUNK - 6; // inside the chunk
  const add = (kind, x, zz, hw, hd, extra) => {
    const foot = [x - hw, x + hw, zz - hd, zz + hd];
    if (free(foot) && !busy(foot)) out.push({ kind, x, z: zz, foot, seed: r() * 1e9, ...extra });
  };
  const mid = (z.y0 + z.y1) / 2;
  if (z.kind === 'village') {
    // front row (facing the camera): a stocking on the wall beside the door (the door has its wreath)
    for (const o of (z.solids || []).filter((s) => s.kind === 'house' && !s.row)) {
      if (r() < 0.4) out.push({ kind: 'sock', x: o.x - o.w * 0.2 + 9.5, y: 12, z: o.y + o.h / 2 + 0.3, foot: null, seed: r() * 1e9 });
    }
    // two lanterns at the near end, the letterbox and (one village in two) the elder on the sides
    for (const x of [-22, W + 22]) add('lantern', x, z.y1 - 6, 5, 5);
    const side = r() < 0.5 ? -1 : 1;
    add('mailbox', side < 0 ? -44 : W + 44, mid + 30, 8, 8);
    if (r() < 0.5) add('elder', side < 0 ? W + 70 : -70, mid - 10, 22, 16);
    if (r() < 0.35) add('ice', side < 0 ? -110 : W + 110, mid - 50, 12, 12);
  } else if (z.kind === 'lake' || z.kind === 'river') {
    add('buoy', r() < 0.5 ? -36 : W + 36, z.y1 + 16, 8, 6);
    if (z.kind === 'lake' && r() < 0.7) add('fishing', r() < 0.5 ? -70 : W + 70, mid, 14, 12);
    if (z.kind === 'lake' && r() < 0.35) add('ice', r() < 0.5 ? -130 : W + 130, z.y0 - 24, 12, 12);
  } else if (z.kind === 'workshop') {
    // B4: Santa's sleigh parked near the workshop
    add('santasleigh', r() < 0.5 ? -84 : W + 84, z.y1 - 24, 26, 28);
  } else if (z.kind === 'sled') {
    // B4: decorative flags planted outside both walls of the sled run
    add('sledflags', -26, mid, 14, 24);
    add('sledflags', W + 26, mid, 14, 24);
  }
  return out;
}
const ZONE_BUILD = {
  sock: (P, p, r) => propSock(P, p.x, p.y, p.z, r),
  holly: (P, p, r) => propHolly(P, p.x, p.y, p.z, r),
  lantern: (P, p, r) => (lantern(P, p.x, p.z), propHolly(P, p.x, 22, p.z + 0.6, r)),
  mailbox: (P, p, r) => (propMailbox(P, p.x, p.z), propHolly(P, p.x, 12, p.z + 0.4, r)),
  elder: (P, p, r) => propElder(P, p.x, p.z, r),
  buoy: (P, p) => propBuoy(P, p.x, p.z),
  fishing: (P, p, r) => propFishing(P, p.x, p.z, r),
  ice: (P, p, r) => propIceSculpture(P, p.x, p.z, r),
  santasleigh: (P, p, r) => propSantaSleigh(P, p.x, p.z, r),
  sledflags: (P, p, r) => propSledFlags(P, p.x, p.z, r),
};
const SMALL = [
  'stumps',
  'stumps',
  'skis',
  'igloo',
  'snowman',
  'snowman',
  'logs',
  'birdhouse',
  'birdhouse',
  'crates',
  'crates',
  'posts',
  'posts',
  'tracks',
  'tracks',
  'tracks',
  'bunting',
  'bunting',
];
const SMALL_SIZE = {
  crates: [24, 12],
  posts: [34, 6],
  tracks: [100, 26],
  stumps: [30, 16],
  skis: [12, 10],
  igloo: [22 * IGLOO_SCALE, 28 * IGLOO_SCALE],
  snowman: [16, 13],
  logs: [24, 12],
  birdhouse: [16, 18],
  bunting: [36, 8],
};
/** Small props (≈ 1 chunk in 2, 1 or 2): a separate draw of numbers (the first props keep their place),
 *  away from the roads, map pieces, hazards, cannons, and from the first props and signs. */
function smallPropsOf(seed, c, taken) {
  if (c.i < 1) return [];
  const r = rngInt(hashStr(`decor-petits|${seed}|${c.i}`));
  if (r() > 0.5) return [];
  const y0 = -c.i * CHUNK;
  const bands = c.roads.map((rd) => [rd.y - 40, rd.y + ROAD_H + 40]);
  if (c.zone) bands.push([c.zone.y0 - 40, c.zone.y1 + 40]);
  for (const h of c.hazards || []) if (h.h) bands.push([h.y - h.h / 2 - 40, h.y + h.h / 2 + 40]);
  for (const s of c.spawners) if (s.kind !== 'car') bands.push([s.y - 50, s.y + 50]);
  const out = [];
  const n = r() < 0.3 ? 2 : 1;
  for (let k = 0; k < n; k++) {
    const kind = SMALL[Math.floor(r() * SMALL.length)];
    const [hw, hd] = SMALL_SIZE[kind];
    for (let t = 0; t < 6; t++) {
      const side = r() < 0.5 ? -1 : 1;
      const z = y0 + 50 + r() * (CHUNK - 100);
      const d = 30 + hw + r() * 60;
      const x = side < 0 ? -d : W + d;
      if (bands.some(([a, b]) => z > a - hd && z < b + hd)) continue;
      const f = [x - hw - 6, x + hw + 6, z - hd - 6, z + hd + 6];
      if ([...taken, ...out.map((o) => o.foot)].some((g) => f[0] < g[1] && f[1] > g[0] && f[2] < g[3] && f[3] > g[2])) continue;
      out.push({ kind, x, z, foot: f, seed: r() * 1e9 });
      break;
    }
  }
  return out;
}
const SMALL_BUILD = {
  crates: propCrates,
  posts: propPosts,
  tracks: (P, x, z, r) => (x < 0 ? propTracks(P, -28, -620, z, r) : propTracks(P, W + 28, W + 620, z, r)),
  stumps: propStumps,
  skis: propSkis,
  igloo: propIgloo,
  snowman: propSnowmanDeco,
  logs: propLogs,
  birdhouse: propBirdhouse,
  bunting: (P, x, z, r) => propBunting(P, x - 34, x + 34, z, r),
};

// ── placement (deterministic from the village seed) ─────────────────────────────────────────────
/** Garlands attached to the map piece of chunk c (houses, alleys, workshop sign, railway crossing). */
function zoneGarlands(P, seed, c) {
  const z = c.zone;
  if (!z) return;
  const r = rngInt(hashStr(`decor-zone|${seed}|${c.i}`));
  if (z.kind === 'village' && gfx('house')) {
    // under the eave seen by the camera (+z side) of some houses; across an alley, more rarely
    // (the eave height follows buildVillage2: slopes at 0.62 rad, run h/2 + 6)
    const ang = 0.62;
    const houses = z.solids.filter((o) => o.kind === 'house');
    for (const o of houses) {
      if (r() > 0.42) continue;
      const run = o.h / 2 + 6;
      const len = run / Math.cos(ang);
      const pivotY = 30 + Math.tan(ang) * (o.h / 2) + 1;
      const ey = pivotY - Math.sin(ang) * len - 2.2;
      const ez = o.y + run + 1.6;
      const xa = o.x - o.w / 2 - 3;
      const xb = o.x + o.w / 2 + 3;
      const n = Math.max(2, Math.round((xb - xa) / 24));
      const keys = [`h:${z.id}:${z.solids.indexOf(o)}`]; // rules ≥ 33: gone with the house when a roll wrecks it
      for (let k = 0; k < n; k++)
        P.garland([xa + ((xb - xa) * k) / n, ey, ez], [xa + ((xb - xa) * (k + 1)) / n, ey, ez], 2.6, 4.4, k * 3, true, false, 0, keys);
    }
    for (const row of [0, 1]) {
      const rs = houses.filter((o) => o.row === row).sort((a, b) => a.x - b.x);
      for (let k = 0; k + 1 < rs.length; k++) {
        // practice village (chunks below the start): every alley has one, to try tearing them off
        if (r() > 0.3 && c.i >= 0) continue;
        const a = rs[k];
        const b = rs[k + 1];
        const y = 27;
        const zz = a.y + a.h / 2 + 4;
        P.garland([a.x + a.w / 2 + 1, y, zz], [b.x - b.w / 2 - 1, y, zz], 8, 4.8, k, true, true, 0, [
          `h:${z.id}:${z.solids.indexOf(a)}`,
          `h:${z.id}:${z.solids.indexOf(b)}`,
        ]);
      }
    }
  } else if (z.kind === 'workshop' && r() < 0.5) {
    // along the top of the « Atelier du Père Noël » sign (biomes3d.js: centre x -112, z y1 - 30)
    const sz = z.y1 - 30 + 2;
    for (let k = 0; k < 3; k++) P.garland([-154 + k * 28, 46, sz], [-126 + k * 28, 46, sz], 3.2, 4, k * 2);
  } else if (z.kind === 'train' && gfx('rail') && r() < 0.35) {
    // from the crossing post on the near side (left, x -18) to two short posts further out
    const zz = z.y1 + 14;
    festoon(
      P,
      [
        [-68, zz],
        [-116, zz],
      ],
      [-19, 27, zz + 1.4],
    );
  }
}

/** Festoon: short wooden posts with a snow cap and a string of bulbs from one to the next (the
 *  lights of the railway crossing; feedback 31: also along some roads, on bridges, at villages).
 *  `a` starts the string at an existing anchor (the crossing post, a lantern) before the first post. */
function festoon(P, posts, a = null, h = 26, sag = 6, mound = false, hot = 1, spacing = 4.6) {
  for (const [px, pz] of posts) {
    P.put(T.cyl, '#6a4a2e', px, h / 2, pz, 1.3, h, 1.3);
    P.put(T.ball, '#f7fbff', px, h + 0.4, pz, 1.8, 1, 1.8);
    if (mound) P.put(T.blob, '#f4f8ff', px, 0, pz, 3.2, 1.2, 3.2);
    const b = [px, h - 1, pz + 1.4];
    if (a) P.garland(a, b, sag, spacing, px, true, false, hot);
    a = b;
  }
}

/** Feedback 31: the crossing's festoons, now here and there (rich levels only, like the road poles).
 *  Deterministic from the village seed; purely visual: out of the field, or on a bridge's rails.
 *  Returns [{ posts, a, h, sag, mound, foot }] (foot: the pines keep away from it; none on a bridge). */
export function festoonsOf(seed, c) {
  const out = [];
  if (c.i < 1) return out;
  const put = (posts, a, h, sag, mound, foot = null, hot = 1, spacing = 4.6) => {
    const px = posts.map((p) => p[0]);
    out.push({ posts, a, h, sag, mound, hot, spacing, foot: foot && [Math.min(...px) - 8, Math.max(...px) + 8, posts[0][1] - 8, posts[0][1] + 8] });
  };
  const z = c.zone;
  const r = rngInt(hashStr(`decor-festoon|${seed}|${c.i}`));
  const sign = signsOf(seed, c)[0];
  // which side a painted sign stands on (-1 left, 1 right, 0 none): the festoon takes the other one
  const signSide = sign ? (sign.x < 0 ? -1 : 1) : 0;
  const sideOf = () => (signSide ? -signSide : r() < 0.5 ? -1 : 1);
  const xs = (side, d) => d.map((v) => (side < 0 ? -v : W + v));
  const busy = (zz) => (c.hazards || []).some((h) => h.h && Math.abs(zz - h.y) < h.h / 2 + 24);
  if (z?.kind !== 'carrefour') {
    // roads, about one group of lanes in seven: along the near edge (camera side), outside the field
    const ys = c.roads.map((rd) => rd.y).sort((a, b) => a - b);
    for (let k = 0; k < ys.length; k++) {
      if (Math.abs(ys[k + 1] - ys[k] - ROAD_H) < 1) continue; // not the nearest lane of its group
      if (r() > 0.15) continue;
      const zz = ys[k] + ROAD_H + 20;
      if (zz > -c.i * CHUNK + CHUNK - 8 || busy(zz) || ys[k + 1] < zz + 30) continue; // in its chunk, off a hazard's path, clear of the next road
      const side = sideOf();
      if (c.spawners.some((sp) => sp.kind !== 'car' && (side < 0 ? sp.x < 60 : sp.x > W - 60) && Math.abs(sp.y - zz) < 50)) continue; // a cannon there
      put(
        xs(side, [40, 88, 136]).map((x) => [x, zz]),
        null,
        24,
        5,
        true,
        true,
      );
    }
  }
  if (z?.kind === 'river' && r() < 0.5) {
    // every bridge of this river: a post at both ends of each rail, a string along the rail's snow cap
    for (const b of z.bridges) {
      const [bz, bd, shear] = bridgeSpan(z, b);
      for (const sx of [-1, 1]) {
        const x = b.x + (sx * b.w) / 2;
        const dz = shear * (x - b.x);
        // seen end-on, the string piles up on screen: fewer, softer bulbs than at the roadside
        put(
          [
            [x, bz + dz - bd / 2 - 9],
            [x, bz + dz + bd / 2 + 9],
          ],
          null,
          20,
          3,
          false,
          null,
          0.5,
          6.5,
        );
      }
    }
  } else if (z?.kind === 'village' && r() < 0.5) {
    // from a lantern at the near end of the village (x -22 or W + 22, zonePropsOf) outward
    const side = sideOf();
    const zz = z.y1 - 6;
    const lx = side < 0 ? -22 : W + 22;
    // only where that lantern was placed (none on a road or beside a sign)
    if (zonePropsOf(seed, c, sign ? [sign.foot] : []).some((p) => p.kind === 'lantern' && p.x === lx) && !busy(zz))
      put(
        xs(side, [70, 118]).map((x) => [x, zz]),
        [lx, 31, zz + 1.4],
        24,
        5,
        true,
        true,
      );
  }
  return out;
}

/** Rare prop outside the field (≈ 1 chunk in 3), never on a road, a map piece, a hazard's path or
 *  next to a cannon; returns its footprint (pines keep away from it). */
function propsOf(seed, c) {
  if (c.i < 1) return [];
  const r = rngInt(hashStr(`decor|${seed}|${c.i}`));
  if (r() > 0.34) return [];
  const y0 = -c.i * CHUNK;
  const bands = c.roads.map((rd) => [rd.y - 45, rd.y + ROAD_H + 45]);
  if (c.zone) bands.push([c.zone.y0 - 45, c.zone.y1 + 45]);
  for (const h of c.hazards || []) if (h.h) bands.push([h.y - h.h / 2 - 45, h.y + h.h / 2 + 45]);
  for (const s of c.spawners) if (s.kind !== 'car') bands.push([s.y - 50, s.y + 50]);
  const out = [];
  const n = r() < 0.2 ? 2 : 1;
  const kinds = ['fir', 'fir', 'fir', 'bench', 'bench', 'bunting', 'bunting', 'sled', 'sled'];
  for (let k = 0; k < n; k++) {
    const kind = kinds[Math.floor(r() * kinds.length)];
    const side = (k === 0 ? r() < 0.5 : out[0]?.side > 0) ? -1 : 1;
    for (let t = 0; t < 6; t++) {
      const z = y0 + 60 + r() * (CHUNK - 120);
      const d = 34 + r() * 50; // from the field edge (the record flags stand at x -14)
      if (bands.some(([a, b]) => z > a - 24 && z < b + 24)) continue;
      out.push({ kind, side, x: side < 0 ? -d - 10 : W + d + 10, z, seed: r() * 1e9 });
      break;
    }
  }
  return out;
}

/** A milestone at each 100 m line crossing this chunk (left side, outside the fence), unless a road is there. */
function milestonesOf(c) {
  const out = [];
  const y0 = -c.i * CHUNK;
  for (let m = Math.ceil(-(y0 + CHUNK) / 1000); m * 1000 <= -y0; m++) {
    const z = -m * 1000 + 14;
    if (m < 1 || z < y0 || z > y0 + CHUNK) continue;
    if (c.roads.some((rd) => z > rd.y - 30 && z < rd.y + ROAD_H + 30)) continue;
    if (c.zone && z > c.zone.y0 - 20 && z < c.zone.y1 + 20) continue;
    out.push({ x: -34, z, metres: m * 100, foot: [-48, -18, z - 10, z + 10] });
  }
  return out;
}
/** Footprints of the first props of a chunk (as planned in Decor.update). */
const propFoot = (p) =>
  p.kind === 'bunting' ? (p.side < 0 ? [-140, -30, p.z - 8, p.z + 8] : [W + 30, W + 140, p.z - 8, p.z + 8]) : [p.x - 30, p.x + 30, p.z - 26, p.z + 26];
/** Every prop of a chunk: the first ones, the signs, the small ones (placed around the others). */
export function plansOf(seed, c, rich) {
  if (!rich) {
    // low quality: only the rocks (main blocks, plainest templates: rochers3d.js lod 0)
    return { props: [], signs: [], small: [], rocks: rochersOf(seed, c, []) };
  }
  const props = propsOf(seed, c);
  const signs = signsOf(seed, c);
  const miles = milestonesOf(c);
  const small = smallPropsOf(seed, c, [...props.map(propFoot), ...signs.map((sg) => sg.foot), ...miles.map((m) => m.foot)]);
  const zone = zonePropsOf(
    seed,
    c,
    signs.map((sg) => sg.foot),
  );
  const fest = festoonsOf(seed, c);
  // small rocks (rochers.js, Kanban #174): around everything else
  const rocks = rochersOf(seed, c, [
    ...props.map(propFoot),
    ...signs.map((sg) => sg.foot),
    ...miles.map((m) => m.foot),
    ...small.map((p) => p.foot),
    ...zone.filter((p) => p.foot).map((p) => p.foot),
    ...fest.filter((f) => f.foot).map((f) => f.foot),
  ]);
  return { props, signs, small, miles, zone, fest, rocks };
}

/** Rare painted sign out of the field (panneaux3d.js): at the entrance of a village, beside the
 *  workshop, or a signpost just past a road. At most one per chunk, about one chunk in five. */
const pick = (r, list) => list[Math.floor(r() * list.length)];
// the signpost's arrows: where (i18n sign.arrow.<key>), how far, colours
const ARROWS = {
  choc: [50, 'm', '#6b3e22', '#ffe9c4'],
  pole: [2846, 'km', '#c8262e', '#ffffff'],
  luge: [300, 'm', '#2f6fbf', '#ffffff'],
  atelier: [200, 'm', '#2a7a4a', '#ffffff'],
  patin: [150, 'm', '#4cc9f0', '#10324a'],
};
/** A sign's words (i18n sign.<id>.top, .name, .sub), in the page's language. */
const signText = (id) => {
  const w = { top: t(`sign.${id}.top`), name: t(`sign.${id}.name`) };
  if (id === 'toys' || id === 'elves' || id === 'gifts') w.sub = t(`sign.${id}.sub`);
  return w;
};
export function signsOf(seed, c) {
  if (c.i < 1) return [];
  const r = rngInt(hashStr(`decor-sign|${seed}|${c.i}`));
  const z = c.zone;
  const side = r() < 0.5 ? -1 : 1;
  const at = (d) => (side < 0 ? -d : W + d);
  const arrows = (keys) => keys.map((k, i) => [t(`sign.arrow.${k}`), `${num(ARROWS[k][0])} ${ARROWS[k][1]}`, i % 2 ? 1 : -1, ARROWS[k][2], ARROWS[k][3]]);
  let out = null;
  if (z?.kind === 'village' && r() < 0.6) {
    // at the entrance of the village (its near end: the snowman comes from below)
    const kind = pick(r, ['chalet', 'chalet', 'banderole', 'banderole', 'fer-forge', 'fleches']);
    const txt =
      kind === 'chalet'
        ? signText(pick(r, ['market', 'inn', 'cocoa']))
        : kind === 'banderole'
          ? signText(pick(r, ['fair', 'bigMarket', 'ball']))
          : kind === 'fer-forge'
            ? signText(pick(r, ['bakery', 'cocoaHere', 'hats']))
            : arrows(
                pick(r, [
                  ['choc', 'pole', 'patin'],
                  ['luge', 'pole', 'choc'],
                  ['atelier', 'choc', 'pole'],
                ]),
              );
    out = { kind, x: at(kind === 'fleches' ? 84 : 90), z: z.y1 - 28, txt };
  } else if (z?.kind === 'workshop' && r() < 0.5) {
    // right side, just beyond the wooden floor (the « Santa’s workshop » sign stands on the left)
    out = {
      kind: 'ampoules',
      x: W + 186,
      z: z.y1 - 36,
      txt: signText(pick(r, ['toys', 'elves', 'gifts'])),
    };
  } else if (!z && c.roads.length && r() < 0.18) {
    // a signpost just past the first road
    const rd = c.roads[0];
    out = {
      kind: 'fleches',
      x: at(84),
      z: rd.y + ROAD_H + 40,
      txt: arrows(
        pick(r, [
          ['atelier', 'pole'],
          ['choc', 'luge'],
          ['pole', 'choc', 'luge'],
        ]),
      ),
    };
    const busy =
      (c.hazards || []).some((h) => h.h && Math.abs(h.y - out.z) < h.h / 2 + 60) ||
      c.spawners.some((sp) => sp.kind !== 'car' && Math.abs(sp.y - out.z) < 70) ||
      c.roads.some((o) => o !== rd && out.z > o.y - 50 && out.z < o.y + ROAD_H + 50);
    if (busy) out = null;
  }
  return out ? [{ ...out, foot: [out.x - 80, out.x + 80, out.z - 34, out.z + 34] }] : [];
}

/** The crowd's placards (sim/placards.js: at most four, rival looks, never cut). */
const crowdSigns = (names) => fanSigns(names, W);

/** Key of a decor chunk. */
const keyOf = (seed, c) => `${seed}|${c.i}`;

export class Decor {
  constructor(kit, scene) {
    tpl();
    this.kit = kit;
    this.scene = scene;
    this.timeU = { value: 0 };
    this.gainU = { value: 1 };
    kit.decorMat ||= new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.6, vertexColors: true });
    kit.decorGlow ||= new THREE.MeshBasicMaterial({ color: 0xffffff, vertexColors: true });
    kit.decorBulbs ||= bulbMaterial(this.timeU, this.gainU);
    kit.decorPool ||= new THREE.MeshBasicMaterial({
      color: 0xffffff,
      vertexColors: true,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    kit.decorWire ||= new THREE.MeshStandardMaterial({ color: WIRE, roughness: 0.7 });
    this.ropes = Array.from({ length: ROPE_MAX }, () => new Rope(kit, scene));
    this.built = new Map(); // `${seed}|${i}` -> { root, foot }
    this.plans = new Map(); // `${seed}|${i}` -> footprints [x0, x1, z0, z1] (known before building)
    this.planned = new WeakMap(); // chunk -> { seed, rich, pl: its plansOf }
    this.crowd = null;
    this.quality = null;
  }

  /** The garland along the barrier of the cheering crowd at the start (and two decorated firs). */
  #buildCrowd(rich, names = []) {
    const P = new Pieces();
    const foot = [];
    for (const x of [-FENCE_X, W + FENCE_X]) {
      // between the fence posts (every 36, cap at 16.5): one swag per span
      for (let z = 180; z < 540; z += 36) P.garland(postPose(x, z).top, postPose(x, z + 36).top, 3.2, 5, z / 36); // on the leaning posts (bords3d.js)
    }
    if (rich) {
      // a decorated fir and a lantern at the near end of each side
      const r = rngInt(hashStr('decor-crowd'));
      foot.push(propFir(P, W + 68, 156, r, 2.1), propFir(P, -68, 156, r, 0.7));
      lantern(P, W + 28, 178);
      lantern(P, -28, 178);
    }
    const root = new THREE.Group();
    P.build(this.kit, root);
    const signs = [];
    if (rich) {
      // placards held up beyond the crowd: one per real player (connected, or in today's ranking),
      // each its own look, as if rival fan clubs; « ALLEZ ! » alone when nobody is known
      for (const sg of crowdSigns(names)) {
        const b = buildSignDecor(this.kit, sg.kind, sg.x, sg.z, sg.txt);
        root.add(b.root);
        signs.push(b.root);
        foot.push(b.foot);
      }
    }
    this.scene.add(root);
    return { root, foot, signs };
  }

  /** The names cheered by the crowd changed (players connected, today's ranking): new placards. */
  crowdNames(r, names) {
    const key = names.join('|');
    if (key === this.crowdKey || !this.crowd) return;
    this.crowdKey = key;
    for (const s of this.crowd.signs) (this.crowd.root.remove(s), disposeSign(s, this.kit));
    this.scene.remove(this.crowd.root);
    this.crowd.root.traverse((o) => (o.isInstancedMesh ? o.dispose() : o.geometry && o.geometry !== T.bulb && o.geometry.dispose()));
    this.crowd = this.#buildCrowd(r.quality !== 'low', names);
  }

  /** A decor chunk, in small steps (a build job, jobs.js): garlands, each sign, the props, the merge. */
  *#buildChunk(seed, c, rich) {
    const P = new Pieces();
    const foot = [];
    zoneGarlands(P, seed, c);
    const signs = [];
    if (rich) {
      for (const sg of signsOf(seed, c)) {
        yield 'guirlandes';
        const d = yield* buildSignDecorSteps(this.kit, sg.kind, sg.x, sg.z, sg.txt);
        signs.push(d.root);
        foot.push(sg.foot);
      }
    }
    yield;
    // what stands here, one prop or one group of rocks per step (a whole chunk at once took up to a frame)
    const pl = this.#plansOf(seed, c, rich);
    yield 'plan';
    if (rich) {
      const lod = this.quality === 'medium' ? 1 : 2;
      roadPoles(P, c);
      for (const m of milestonesOf(c)) propMilestone(P, m.x, m.z);
      for (const p of pl.small) (yield 'accessoires', SMALL_BUILD[p.kind](P, p.x, p.z, rngInt(p.seed >>> 0)));
      for (const p of pl.zone) (yield 'accessoires', ZONE_BUILD[p.kind](P, p, rngInt(p.seed >>> 0)));
      for (const f of pl.fest) (yield 'accessoires', festoon(P, f.posts, f.a, f.h, f.sag, f.mound, f.hot, f.spacing));
      for (const cl of pl.rocks) (yield 'rochers', buildRocks(P, cl, lod));
      for (let k = 0; k < (c.rocks?.length || 0); k += 6) (yield 'rochers', buildTrackRocks(P, c.rocks.slice(k, k + 6), lod)); // rules ≥ 45: the rocks on the field
      for (const p of propsOf(seed, c)) {
        yield 'accessoires';
        const r = rngInt(p.seed >>> 0);
        if (p.kind === 'fir') foot.push(propFir(P, p.x, p.z, r, r() * 6));
        else if (p.kind === 'bench') foot.push(propBench(P, p.x, p.z, p.side, r));
        else if (p.kind === 'sled') foot.push(propSled(P, p.x, p.z, r));
        else {
          const x0 = p.side < 0 ? -40 : W + 40;
          foot.push(propBunting(P, x0, x0 + p.side * (56 + r() * 20), p.z, r));
        }
      }
    } else {
      for (const cl of pl.rocks) (yield 'rochers', buildRocks(P, cl, 0)); // low quality: plain blocks only
      for (let k = 0; k < (c.rocks?.length || 0); k += 12) (yield 'rochers', buildTrackRocks(P, c.rocks.slice(k, k + 12), 0));
    }
    const root = new THREE.Group();
    yield 'accessoires';
    const out = yield* P.buildSteps(this.kit, root);
    for (const s of signs) root.add(s);
    if (rich) for (const m of milestonesOf(c)) root.add(milestoneText(m.x, m.z, m.metres));
    return { root, foot, signs, ...out };
  }

  #drop(key) {
    const v = this.built.get(key);
    if (!v) return;
    for (const rp of this.ropes) if (rp.key === key) rp.free();
    this.scene.remove(v.root);
    for (const s of v.signs) (v.root.remove(s), disposeSign(s, this.kit));
    v.root.traverse((o) => {
      if (o.userData.ownMat) (o.material.map?.dispose(), o.material.dispose());
      if (o.isInstancedMesh) o.dispose();
      if (o.geometry && o.geometry !== T.bulb) o.geometry.dispose();
    });
    this.built.delete(key);
  }

  /** Footprint of a prop planned around here: the pines stay away from it. */
  blocks(x, z, rad) {
    for (const f of this.crowd?.foot || []) if (x > f[0] - rad && x < f[1] + rad && z > f[2] - rad && z < f[3] + rad) return true;
    for (const foot of this.plans.values()) for (const f of foot) if (x > f[0] - rad && x < f[1] + rad && z > f[2] - rad && z < f[3] + rad) return true;
    return false;
  }

  /** One piece of each material of a chunk, for the shader warm-up (renderer.js #warmSamples). */
  sample() {
    const P = new Pieces();
    P.put(T.box, WIRE, 0, 0, 0, 1);
    P.put(T.box, WIRE, 0, 0, 0, 1, 1, 1, 0, 0, 0, P.glow);
    P.pool(0, 0, 10, 10);
    P.bulbs.push([0, 4, 0, BULB[0], 1]);
    P.twires.push([
      [0, 0, 0],
      [0, 4, 0],
    ]);
    const root = new THREE.Group();
    P.build(this.kit, root);
    root.traverse((o) => o.isMesh && !o.isInstancedMesh && (o.userData.ownGeo = true));
    return root;
  }

  /** plansOf, worked out once per chunk: by its build job, well ahead, then read for its footprints. */
  #plansOf(seed, c, rich) {
    let e = this.planned.get(c);
    if (e?.seed !== seed || e.rich !== rich) this.planned.set(c, (e = { seed, rich, pl: plansOf(seed, c, rich) }));
    return e.pl;
  }

  #job(r, seed, c, rich) {
    return r.jobs.want(`decor|${keyOf(seed, c)}|${rich}`, -c.i * CHUNK + CHUNK - 40, 'decor', () => this.#buildChunk(seed, c, rich));
  }

  /** The chunks after the ones in range: their build jobs start (jobs.js). */
  ahead(r, chunks, seed) {
    const rich = r.quality !== 'low';
    for (const c of chunks) if (!this.built.has(`${seed}|${c.i}`)) this.#job(r, seed, c, rich);
  }

  /** Builds what comes into view (from the build jobs), drops what scrolled away. */
  /** time: the device's clock (ropes torn by the snowman); worldMs: the world clock, wrapped (lights). */
  update(r, chunks, view, zTop, zBot, time, worldMs = time) {
    const sim = view.sim;
    const rich = r.quality !== 'low';
    if (r.quality !== this.quality) {
      // quality changed: everything is rebuilt with the new level of detail
      for (const k of [...this.built.keys()]) this.#drop(k);
      for (const s of this.crowd?.signs || []) (this.crowd.root.remove(s), disposeSign(s, this.kit));
      if (this.crowd)
        (this.scene.remove(this.crowd.root),
          this.crowd.root.traverse((o) => (o.isInstancedMesh ? o.dispose() : o.geometry && o.geometry !== T.bulb && o.geometry.dispose())));
      this.crowd = this.#buildCrowd(rich);
      this.crowdKey = null; // the names come back at the next line
      if (this.fans) this.fans.dispose?.();
      this.fans = rich ? new FanSigns(this.kit, this.scene) : null;
      this.fanSpecKey = null;
      this.quality = r.quality;
    }
    if (rich) {
      // Four names drawn from the pool and window the server gives the whole room (room.state.fans,
      // server.js refreshFans): the same placards on every screen, changed at the same moment for all
      // (a new 5-minute window, seen at a join, a run start or a new score). An older server without
      // it (retour 33, as before): the names this device knows, drawn again only when a new run starts
      // in a new window.
      const srv = view.fans && Array.isArray(view.fans.pool) ? view.fans : null;
      const srvKey = srv ? srv.win + '|' + srv.pool.join('|') : null;
      if (srv && srvKey !== this.fanSrvKey) ((this.fanSrvKey = srvKey), (this.fanNames = pickFans(srv.pool, srv.win)));
      const pool = (this.fanPool ||= new Set());
      for (const o of view.others || []) if (o.name && !o.echo) pool.add(o.name);
      for (const row of view.board?.rows || []) if (row.name) pool.add(row.name);
      const win = Math.floor((view.serverNow ?? Date.now()) / FAN_WINDOW); // server clock, not the device's
      const fresh = sim !== this.fanSim;
      this.fanSim = sim;
      const empty = !this.fanNames?.length && pool.size > 0 && !view.playing; // nobody known yet at load
      if (!srv && (!this.fanNames || (fresh && win !== this.fanWin) || empty)) {
        this.fanWin = win;
        this.fanNames = pickFans([...pool], win);
      }
      this.crowdNames(r, this.fanNames);
      if (rich && this.fans) {
        const fKey = srv ? `s:${srv.win}:${srv.pool.join(',')}` : `l:${this.fanWin || 0}:${(this.fanNames || []).join(',')}`;
        if (fKey !== this.fanSpecKey) {
          this.fanSpecKey = fKey;
          const specs = srv ? fansDraw(srv.win, srv.pool) : fansDraw(this.fanWin || 0, this.fanNames || []);
          this.fans.set(specs);
        }
        this.fans.update(worldMs, zTop, zBot, view.me && !sim.p.dead && sim.tick > 0 ? sim.p : null);
      }
    }
    this.timeU.value = worldMs / 1000;
    this.gainU.value = r.night ? 1.5 : 1;
    this.kit.decorPool.color.setScalar(r.night ? 0.9 : 0.35); // the igloo's glow: mostly a night thing
    this.crowd.root.visible = zTop < 620 && zBot > 120;
    const seed = sim.seed;
    const want = new Set();
    for (const c of chunks) {
      const y0 = -c.i * CHUNK;
      if (y0 > zBot + 60 || y0 + CHUNK < zTop - 60) continue;
      const key = keyOf(seed, c);
      if (!this.plans.has(key)) {
        // footprints right away (cheap): the pines of this frame already avoid them
        const pl = this.#plansOf(seed, c, rich);
        this.plans.set(key, [
          ...pl.props.map(propFoot),
          ...pl.signs.map((sg) => sg.foot),
          ...pl.small.map((p) => p.foot),
          ...(pl.miles || []).map((m) => m.foot),
          ...(pl.zone || []).filter((p) => p.foot).map((p) => p.foot),
          ...(pl.fest || []).filter((f) => f.foot).map((f) => f.foot),
          ...(pl.rocks || []).map((p) => p.foot),
        ]);
      }
      if (!this.built.has(key)) {
        // built by its job, in small steps (jobs.js): on the scene once complete, finished at once if
        // it is about to come into view
        const j = this.#job(r, seed, c, rich);
        const later = j.y < r.zVis - 60;
        if (!j.done && later) continue;
        r.jobs.finish(j);
        const v = r.jobs.take(j);
        this.scene.add(v.root);
        this.built.set(key, v);
        if (later) r.upload(v.root); // built ahead: to the GPU on a later frame
      }
      want.add(key);
    }
    for (const [k, v] of this.built) {
      if (want.has(k)) v.root.visible = true;
      else this.#drop(k);
    }
    for (const k of [...this.plans.keys()]) if (!chunks.some((c) => keyOf(seed, c) === k)) this.plans.delete(k);
    this.#syncWrecks(sim);
    this.#updateRopes(r, view, Math.min(40, r.lastDt || 16), time);
  }

  /** Rules ≥ 33 (retour 41): the garlands hung on a house that a roll wrecked go with it (eaves, and the
   *  alley strings tied to it); they come back with the house (the practice village's come back). */
  #syncWrecks(sim) {
    const wr = sim?.wrecked;
    const sig = wr?.size ? [...wr].join('|') : '';
    for (const v of this.built.values()) {
      if (v.wsig === sig || (!v.snaps?.length && !v.tears?.some((g) => g.keys))) continue;
      v.wsig = sig;
      for (const e of [...(v.snaps || []), ...(v.tears || [])]) {
        if (!e.keys) continue;
        const down = Boolean(sig) && e.keys.some((k) => wr.has(k));
        if (down === Boolean(e.down)) continue;
        e.down = down;
        if (e.torn) continue; // dragged away already: its static copy stays hidden
        if (down) {
          const keep = (im, at) => {
            const m = new THREE.Matrix4();
            im.getMatrixAt(at, m); // (writes into m, returns nothing)
            return m;
          };
          e.saved ||= { b: [...Array(e.nb)].map((_, i) => keep(v.bulbs, e.b0 + i)), w: [...Array(e.nw)].map((_, i) => keep(v.wires, e.w0 + i)) };
          for (let i = 0; i < e.nb; i++) v.bulbs.setMatrixAt(e.b0 + i, ZERO);
          for (let i = 0; i < e.nw; i++) v.wires.setMatrixAt(e.w0 + i, ZERO);
        } else if (e.saved) {
          for (let i = 0; i < e.nb; i++) v.bulbs.setMatrixAt(e.b0 + i, e.saved.b[i]);
          for (let i = 0; i < e.nw; i++) v.wires.setMatrixAt(e.w0 + i, e.saved.w[i]);
        }
        v.bulbs.instanceMatrix.needsUpdate = true;
        v.wires.instanceMatrix.needsUpdate = true;
      }
    }
  }

  // ── garlands torn off by the snowman (visual only: the simulation knows nothing about them) ──
  #updateRopes(r, view, dt, time) {
    const sim = view.sim;
    const p = sim.p;
    const R = (p.w || 30) * 0.25; // body radius, as in Renderer3D.#placeMan
    const live = view.me && p && !p.dead && sim.tick > 0;
    if (live) {
      for (const [key, v] of this.built) {
        for (const g of v.tears) {
          if (g.torn || g.down) continue; // (down: its house was wrecked, rules ≥ 33)
          // plan view: does he touch the span between the two anchors?
          const ax = g.a[0],
            az = g.a[2],
            bx = g.b[0],
            bz = g.b[2];
          const ex = bx - ax,
            ez = bz - az;
          const t = Math.max(0, Math.min(1, ((p.x - ax) * ex + (p.y - az) * ez) / (ex * ex + ez * ez)));
          if (Math.hypot(ax + ex * t - p.x, az + ez * t - p.y) > R * 0.9 + 2) continue;
          this.#tear(r, key, v, g, t, p, R, time);
        }
      }
    }
    for (const rp of this.ropes) {
      if (!rp.key) continue;
      if (rp.pinned) {
        // he lets go after a while, or when he rolls, jumps, turns back or melts
        const sp = Math.hypot(p.vx || 0, p.vy || 0);
        const back = sp > 0.05 && ((p.vx || 0) * rp.dx + (p.vy || 0) * rp.dy) / sp < -0.2;
        if (!live || time > rp.until || p.dash > 0 || p.air > 0 || back) rp.release();
        else rp.pinTo(p.x, R * 2, p.y);
      }
      rp.step(dt, time);
    }
  }

  #tear(r, key, v, g, t, p, R, time) {
    g.torn = true;
    // hide its static bulbs and wire in the chunk
    for (let i = 0; i < g.nb; i++) v.bulbs.setMatrixAt(g.b0 + i, ZERO);
    for (let i = 0; i < g.nw; i++) v.wires.setMatrixAt(g.w0 + i, ZERO);
    v.bulbs.instanceMatrix.needsUpdate = true;
    v.wires.instanceMatrix.needsUpdate = true;
    if (r.quality === 'low') return;
    // he grabs the end nearest to him and drags the garland like a tail
    // a free rope, else the one that has lain the longest
    let rp = this.ropes.find((x) => !x.key);
    if (!rp) rp = this.ropes.slice().sort((x, y) => x.born - y.born)[0];
    if (!rp) return;
    const sp = Math.hypot(p.vx || 0, p.vy || 0) || 1;
    rp.start(
      key,
      g.pts,
      g.nb,
      g.k0,
      t < 0.5 ? 0 : ROPE_N - 1,
      time,
      time + 2500 + ((g.a[0] * 37) % 1500),
      (p.vx || 0) / sp,
      (p.vy || (sp === 1 ? -1 : 0)) / sp,
    );
    // snap: sparks where it came off the houses, a little pop
    for (const e of [g.a, g.b]) r.burst?.(e[0], e[2], 5, { color: [1, 0.85, 0.45], speed: 0.07, size: 2.4, life: 450, up: 0.06, add: true });
    audio.play('pop', 0.5);
  }
}

/** A garland torn off: Verlet rope (fixed arrays, no allocation per frame), bulbs and wire instanced. */
class Rope {
  constructor(kit, scene) {
    this.pos = new Float32Array(ROPE_N * 3);
    this.old = new Float32Array(ROPE_N * 3);
    this.rest = new Float32Array(ROPE_N - 1);
    // no twinkle here: its phase comes from the position, a moving bulb would flicker
    kit.decorBulbsMoving ||= new THREE.MeshBasicMaterial({ color: 0xffffff });
    this.bulbs = new InstancedMesh(T.bulb, kit.decorBulbsMoving, ROPE_BULBS);
    this.wires = new InstancedMesh(T.wire, kit.decorWire, ROPE_N - 1);
    this.bulbs.frustumCulled = this.wires.frustumCulled = false;
    this.wires.castShadow = true;
    this.bulbs.setColorAt(0, new THREE.Color(1, 1, 1));
    this.bulbs.visible = this.wires.visible = false;
    scene.add(this.bulbs, this.wires);
    this.key = null;
    this.col = new THREE.Color();
  }
  start(key, pts, nb, k0, pin, time, until, dx, dy) {
    this.key = key;
    this.born = time;
    this.until = until;
    this.dx = dx;
    this.dy = dy;
    this.pin = pin;
    this.pinned = true;
    this.still = false;
    this.nb = Math.min(ROPE_BULBS, nb);
    for (let i = 0; i < ROPE_N; i++) for (let k = 0; k < 3; k++) this.pos[i * 3 + k] = this.old[i * 3 + k] = pts[i][k];
    for (let i = 0; i + 1 < ROPE_N; i++) this.rest[i] = Math.hypot(pts[i + 1][0] - pts[i][0], pts[i + 1][1] - pts[i][1], pts[i + 1][2] - pts[i][2]);
    this.bulbs.count = this.nb;
    for (let i = 0; i < this.nb; i++) this.bulbs.setColorAt(i, this.col.set(BULB[(i + k0) % BULB.length]).multiplyScalar(2.2));
    this.bulbs.instanceColor.needsUpdate = true;
    this.bulbs.visible = this.wires.visible = true;
    this.tx = pts[pin][0];
    this.ty = pts[pin][1];
    this.tz = pts[pin][2];
  }
  pinTo(x, y, z) {
    this.tx = x;
    this.ty = y;
    this.tz = z;
  }
  release() {
    this.pinned = false;
    this.fell = this.last;
  }
  free() {
    this.key = null;
    this.bulbs.visible = this.wires.visible = false;
  }
  step(dt, time) {
    this.last = time;
    if (this.still) return;
    const P = this.pos;
    const O = this.old;
    const G = 0.0011; // gravity, world units / ms²
    const FLOOR = 3.6; // the bulbs hang below the wire: keep them above the snow
    for (let sub = 0; sub < 2; sub++) {
      const h = dt / 2;
      for (let i = 0; i < ROPE_N; i++) {
        const j = i * 3;
        for (let k = 0; k < 3; k++) {
          const v = (P[j + k] - O[j + k]) * 0.985;
          O[j + k] = P[j + k];
          P[j + k] += v + (k === 1 ? -G * h * h : 0);
        }
      }
      if (this.pinned) {
        // the pin eases towards the snowman's scarf (no violent jerk when he grabs it)
        const j = this.pin * 3;
        P[j] += (this.tx - P[j]) * 0.5;
        P[j + 1] += (this.ty - P[j + 1]) * 0.5;
        P[j + 2] += (this.tz - P[j + 2]) * 0.5;
      }
      for (let it = 0; it < 8; it++) {
        for (let i = 0; i + 1 < ROPE_N; i++) {
          const a = i * 3;
          const b = a + 3;
          const dx = P[b] - P[a];
          const dy = P[b + 1] - P[a + 1];
          const dz = P[b + 2] - P[a + 2];
          const d = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1e-4;
          const diff = (d - this.rest[i]) / d;
          let wa = 0.5;
          let wb = 0.5;
          if (this.pinned && i === this.pin) ((wa = 0), (wb = 1));
          else if (this.pinned && i + 1 === this.pin) ((wa = 1), (wb = 0));
          P[a] += dx * diff * wa;
          P[a + 1] += dy * diff * wa;
          P[a + 2] += dz * diff * wa;
          P[b] -= dx * diff * wb;
          P[b + 1] -= dy * diff * wb;
          P[b + 2] -= dz * diff * wb;
        }
        for (let i = 0; i < ROPE_N; i++) {
          const j = i * 3;
          if (P[j + 1] < FLOOR) {
            P[j + 1] = FLOOR;
            // friction on the snow
            O[j] = P[j] - (P[j] - O[j]) * 0.6;
            O[j + 2] = P[j + 2] - (P[j + 2] - O[j + 2]) * 0.6;
            if (O[j + 1] < FLOOR) O[j + 1] = FLOOR;
          }
        }
      }
    }
    // render: wire segments, bulbs spread along the rope
    for (let i = 0; i + 1 < ROPE_N; i++) {
      const a = i * 3;
      this.wires.setMatrixAt(i, segMatrix(P[a], P[a + 1], P[a + 2], P[a + 3], P[a + 4], P[a + 5], 0.4));
    }
    for (let i = 0; i < this.nb; i++) {
      const f = ((i + 0.5) / this.nb) * (ROPE_N - 1);
      const k = Math.min(ROPE_N - 2, Math.floor(f));
      const u = f - k;
      const a = k * 3;
      v3.set(P[a] + (P[a + 3] - P[a]) * u, P[a + 1] + (P[a + 4] - P[a + 1]) * u - 1.4, P[a + 2] + (P[a + 5] - P[a + 2]) * u);
      this.bulbs.setMatrixAt(i, m4.compose(v3, q.identity(), s3.set(2.2, 2.2, 2.2)));
    }
    this.wires.instanceMatrix.needsUpdate = this.bulbs.instanceMatrix.needsUpdate = true;
    if (!this.pinned && time - this.fell > 3500) {
      // lying in the snow: it stops moving, the bulbs glow faintly
      this.still = true;
      for (let i = 0; i < this.nb; i++) {
        this.bulbs.getColorAt(i, this.col);
        this.bulbs.setColorAt(i, this.col.multiplyScalar(0.5));
      }
      this.bulbs.instanceColor.needsUpdate = true;
    }
  }
}
