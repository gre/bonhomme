/*
 * Bonhomme: a snowman runner. https://github.com/gre/bonhomme
 * Copyright (C) 2014-2026 @greweb
 *
 * This program is free software: you can redistribute it and/or modify it under the terms of the
 * GNU General Public License as published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version. See LICENSE.
 */

// Graphics proposals « v2 » (visual study, see gfxflags.js): richer models and effects for every
// object family, each behind ?gfx=family:variant. Purely cosmetic: reads the zone/hazard data the
// simulation already produced, never changes it. Math.random is fine here.
import * as THREE from '../../vendor/three/three.module.min.js';
import { InstancedMesh, withTwin } from './instanced.js';
import { W, riverEdges, rngInt, hashStr, sledCenterX, sledHalfW } from '../sim/sim.js';
import { canvasTex, noiseField, slab, std, texCopy, sledTex } from './renderer.js';
import { gfx } from './flags.js';

const TAU = Math.PI * 2;
const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const rand = (a, b) => a + Math.random() * (b - a); // particles (each device its own)
// colours shared by the particles of the emitters that run every frame (only read: Renderer3D's particles)
const STEAM = Object.freeze([0.92, 0.94, 0.97]);
const CANNON_SMOKE = Object.freeze([0.36, 0.34, 0.36]);
const CANNON_EMBERS = [Object.freeze([1, 0.75, 0.2]), Object.freeze([1, 0.4, 0.05])];
const FROST = Object.freeze([0.85, 0.95, 1]);
const POWDER = Object.freeze([1, 1, 1]);
/** Build-time details (lumps of snow, icicles…): seeded by what is built, so that every device builds
 *  the same thing. (a, b) → a number in [a, b). */
export function seededRand(key) {
  const r = rngInt(hashStr(String(key)));
  return (a = 0, b = 1) => a + r() * (b - a);
}

// ── small helpers ─────────────────────────────────────────────────────────
/** Merge geometries (non-indexed) into one, with a vertex colour per part: one draw call. A part is
 *  { geo } (used as it is) or { tpl, m }: a shared template and where it goes, left as they are. */
export const mergeColored = (parts) => drain(mergeColoredSteps(parts, Infinity));
/** mergeColored in small steps (for the build jobs, jobs.js): about `max` vertices a step, written straight
 *  into the output arrays. */
export function* mergeColoredSteps(parts, max = 1500) {
  let nv = 0;
  for (const { geo, tpl } of parts) nv += ((geo || tpl).index || (geo || tpl).attributes.position).count;
  const pos = new Float32Array(nv * 3);
  const nor = new Float32Array(nv * 3);
  const col = new Float32Array(nv * 3);
  const c = new THREE.Color();
  let o = 0;
  let from = 0; // where this step began
  for (const { geo, tpl, m, color, shade, smooth } of parts) {
    if (o - from >= max * 3) {
      yield 'fusion';
      from = o;
    }
    const o0 = o;
    if (tpl) o = placePart(tpl, m, smooth, pos, nor, o);
    else {
      const g = geo.index ? geo.toNonIndexed() : geo;
      if (!smooth || !g.attributes.normal) g.computeVertexNormals(); // smooth: keeps the template's normals
      pos.set(g.attributes.position.array, o);
      nor.set(g.attributes.normal.array, o);
      o += g.attributes.position.array.length;
    }
    c.set(color ?? 0xffffff);
    for (let i = o0; i < o; i += 3) {
      const k = shade ? shade(pos[i], pos[i + 1], pos[i + 2], nor[i], nor[i + 1], nor[i + 2]) : 1;
      if (k && typeof k === 'object') ((col[i] = k.r), (col[i + 1] = k.g), (col[i + 2] = k.b));
      else ((col[i] = c.r * k), (col[i + 1] = c.g * k), (col[i + 2] = c.b * k));
    }
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  out.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return out;
}
const partN = new THREE.Matrix3();
/** Writes the triangles of template `tpl` placed by `m` at offset `o` of pos and nor (its own normals when
 *  `smooth`, else flat ones); returns the next offset. The same numbers, bit for bit, as
 *  tpl.clone().applyMatrix4(m).toNonIndexed() and computeVertexNormals(), without the copies. */
function placePart(tpl, m, smooth, pos, nor, o) {
  const P = tpl.attributes.position.array;
  const idx = tpl.index?.array;
  const n = idx ? idx.length : P.length / 3;
  const e = m.elements;
  for (let k = 0; k < n; k++) {
    const i = (idx ? idx[k] : k) * 3;
    const j = o + k * 3;
    const x = P[i];
    const y = P[i + 1];
    const z = P[i + 2];
    const w = 1 / (e[3] * x + e[7] * y + e[11] * z + e[15]);
    pos[j] = (e[0] * x + e[4] * y + e[8] * z + e[12]) * w;
    pos[j + 1] = (e[1] * x + e[5] * y + e[9] * z + e[13]) * w;
    pos[j + 2] = (e[2] * x + e[6] * y + e[10] * z + e[14]) * w;
  }
  const end = o + n * 3;
  if (smooth) {
    const N = tpl.attributes.normal.array;
    const f = partN.getNormalMatrix(m).elements;
    for (let k = 0; k < n; k++) {
      const i = (idx ? idx[k] : k) * 3;
      const j = o + k * 3;
      const x = N[i];
      const y = N[i + 1];
      const z = N[i + 2];
      unit(nor, j, f[0] * x + f[3] * y + f[6] * z, f[1] * x + f[4] * y + f[7] * z, f[2] * x + f[5] * y + f[8] * z);
    }
    return end;
  }
  for (let j = o; j < end; j += 9) {
    const bx = pos[j + 3];
    const by = pos[j + 4];
    const bz = pos[j + 5];
    const cx = pos[j + 6] - bx;
    const cy = pos[j + 7] - by;
    const cz = pos[j + 8] - bz;
    const ax = pos[j] - bx;
    const ay = pos[j + 1] - by;
    const az = pos[j + 2] - bz;
    // (through single precision before the length is taken, as three does)
    nor[j] = cy * az - cz * ay;
    nor[j + 1] = cz * ax - cx * az;
    nor[j + 2] = cx * ay - cy * ax;
    unit(nor, j, nor[j], nor[j + 1], nor[j + 2]);
    nor.copyWithin(j + 3, j, j + 3);
    nor.copyWithin(j + 6, j, j + 3);
  }
  return end;
}
function unit(a, j, x, y, z) {
  const k = 1 / (Math.sqrt(x * x + y * y + z * z) || 1);
  a[j] = x * k;
  a[j + 1] = y * k;
  a[j + 2] = z * k;
}
/** Merge the static meshes under `root` (recursively, except `skip`) into one mesh per material:
 *  a whole crossing, village or car body becomes a dozen draw calls. Sprites, instanced meshes and
 *  skipped objects stay as they are. */
export const mergeStatic = (root, skip) => drain(mergeStaticSteps(root, skip));
/** Runs an incremental builder (a generator: each `yield` ends a small step) to its end, at once. */
export function drain(it) {
  let r;
  do r = it.next();
  while (!r.done);
  return r.value;
}
/** mergeStatic in small steps (for the build jobs, render3d.js): one material group, or ~48 parts of a
 *  big one, per step. The pieces are not on the scene while they are built. */
export function* mergeStaticSteps(root, skip = new Set()) {
  root.updateMatrixWorld(true);
  const inv = new THREE.Matrix4().copy(root.matrixWorld).invert();
  const groups = new Map();
  const victims = [];
  // a part (or a group) tagged userData.brk (a house a roll can wreck, rules ≥ 33): the merged mesh
  // remembers its vertices, to fold them away later (setWrecked) without a new build or draw call
  function* visit(o, tag) {
    for (const c of [...o.children]) {
      if (skip.has(c)) continue;
      if (victims.length % 96 === 95) yield;
      const t = c.userData.brk ?? tag;
      if (c.isMesh && !c.isInstancedMesh && !Array.isArray(c.material) && c.visible) {
        const key = c.material.uuid;
        if (!groups.has(key)) groups.set(key, { mat: c.material, parts: [], cast: false, recv: false });
        const gr = groups.get(key);
        gr.parts.push([c.geometry, new THREE.Matrix4().multiplyMatrices(inv, c.matrixWorld), t]);
        gr.cast ||= c.castShadow;
        gr.recv ||= c.receiveShadow;
        victims.push(c);
      } else if (!c.isMesh && !c.isSprite && !c.isInstancedMesh && c.children.length) yield* visit(c, t);
    }
  }
  yield* visit(root);
  yield;
  for (const c of victims) c.parent.remove(c);
  const out = [];
  for (const { mat, parts, cast, recv } of groups.values()) {
    yield 'fusion';
    const geo = yield* mergeGeosSteps(parts);
    const m = new THREE.Mesh(geo, mat);
    m.castShadow = cast;
    m.receiveShadow = recv;
    m.userData.ownGeo = true; // disposed with its zone / barrier
    let at = 0;
    for (const [g, , t] of parts) {
      const n = g.attributes.position.count;
      if (t != null) ((m.userData.brk ||= {})[t] ||= []).push([at, n]);
      at += n;
    }
    root.add(m);
    out.push(m);
  }
  return out;
}
/** Inside a part that moves as one (a pivot: an arm, a head, a leg…), its direct child meshes that draw
 *  alike (same material, shadow flags, render order and layers) become one mesh in the pivot's space: one
 *  draw call (and one shadow caster) instead of several, and the pivot still moves them together. Meshes
 *  with children of their own, hidden, instanced or mirrored ones (their triangles would turn inside out)
 *  stay as they are. The new meshes get userData[tag] (their geometry is theirs to dispose), or, given a
 *  `cache` (a Map kept with the shared geometries), share the geometry merged from the very same parts
 *  (same geometries, same matrices) by an earlier build: no merge, nothing to dispose. */
export function mergePivot(pivot, tag = 'ownGeo', cache = null) {
  const groups = new Map();
  for (const o of pivot.children) {
    if (!o.isMesh || o.isInstancedMesh || o.isSkinnedMesh || Array.isArray(o.material) || !o.visible || o.children.length) continue;
    if (o.customDepthMaterial || o.customDistanceMaterial || o.geometry.morphAttributes.position) continue;
    if (o.geometry.drawRange.start !== 0 || o.geometry.drawRange.count !== Infinity) continue;
    o.updateMatrix();
    if (o.matrix.determinant() <= 0) continue;
    const k = `${o.material.uuid}|${o.castShadow}|${o.receiveShadow}|${o.renderOrder}|${o.layers.mask}|${o.frustumCulled}`;
    groups.set(k, [...(groups.get(k) || []), o]);
  }
  const out = [];
  for (const list of groups.values()) {
    if (list.length < 2) continue;
    const o = list[0];
    const key = cache && list.map((p) => p.geometry.uuid + ':' + p.matrix.elements.join(',')).join(';');
    let geo = cache?.get(key);
    if (!geo) {
      geo = mergeGeos(list.map((p) => [p.geometry, p.matrix.clone()]));
      cache?.set(key, geo);
    }
    const m = new THREE.Mesh(geo, o.material);
    m.castShadow = o.castShadow;
    m.receiveShadow = o.receiveShadow;
    m.renderOrder = o.renderOrder;
    m.layers.mask = o.layers.mask;
    m.frustumCulled = o.frustumCulled;
    if (!cache) m.userData[tag] = true;
    for (const p of list) pivot.remove(p);
    pivot.add(m);
    out.push(m);
  }
  return out;
}
/** Rules ≥ 28 (retour 41): fold away (on = true) or bring back the parts tagged `tag` under root (merged
 *  meshes: their vertices collapse to one point, no triangle left; instanced: scaled to nothing). */
export function setWrecked(root, tag, on) {
  root.traverse((m) => {
    if (m.userData.brk === tag) m.visible = !on; // what stayed out of the merge (sprites, instanced…)
    const ranges = typeof m.userData.brk === 'object' && m.userData.brk[tag];
    if (ranges) {
      const P = m.geometry.attributes.position;
      const saved = (m.userData.brkSaved ||= {});
      if (on && !saved[tag]) {
        saved[tag] = ranges.map(([a, n]) => P.array.slice(a * 3, (a + n) * 3));
        for (const [a, n] of ranges) P.array.fill(0, a * 3, (a + n) * 3);
      } else if (!on && saved[tag]) {
        ranges.forEach(([a], k) => P.array.set(saved[tag][k], a * 3));
        delete saved[tag];
      } else return;
      P.needsUpdate = true;
    }
    const inst = m.userData.brkInst?.[tag];
    if (inst) {
      const saved = (m.userData.brkSaved ||= {});
      const m4 = new THREE.Matrix4();
      if (on && !saved[tag]) {
        saved[tag] = inst.map((i) => (m.getMatrixAt(i, m4), m4.clone()));
        for (const i of inst) m.setMatrixAt(i, m4.makeScale(0, 0, 0));
      } else if (!on && saved[tag]) {
        inst.forEach((i, k) => m.setMatrixAt(i, saved[tag][k]));
        delete saved[tag];
      } else return;
      m.instanceMatrix.needsUpdate = true;
    }
  });
}
/** Merge of [geometry, matrix] pairs (position, normal, uv), indexed: the same triangles as the parts,
 *  written straight into the output arrays (no per-part copy: a lava field merges ~300 meshes). */
const mv = new THREE.Vector3();
const mn = new THREE.Matrix3();
export const mergeGeos = (parts) => drain(mergeGeosSteps(parts));
export function* mergeGeosSteps(parts) {
  let nv = 0;
  let ni = 0;
  for (const [g] of parts) {
    const c = g.attributes.position.count;
    nv += c;
    ni += g.index ? g.index.count : c;
  }
  const pos = new Float32Array(nv * 3);
  const nor = new Float32Array(nv * 3);
  const uv = new Float32Array(nv * 2);
  const idx = nv > 65535 ? new Uint32Array(ni) : new Uint16Array(ni);
  let o = 0;
  let oi = 0;
  let k = 0;
  for (const [g, m] of parts) {
    if (++k % 48 === 0) yield 'fusion'; // a slice of a big merge (the scratch mn is set again below)
    const P = g.attributes.position;
    const N = g.attributes.normal;
    const U = g.attributes.uv;
    const c = P.count;
    mn.getNormalMatrix(m);
    const e = m.elements;
    const f = mn.elements;
    const plain = (a) => a && !a.isInterleavedBufferAttribute && !a.normalized && a.array instanceof Float32Array;
    if (plain(P) && (!N || plain(N)) && (!U || plain(U))) {
      // fast path (plain float arrays): the same arithmetic as Vector3.applyMatrix4 / applyNormalMatrix
      const pa = P.array;
      const na = N?.array;
      const ua = U?.array;
      for (let i = 0; i < c; i++) {
        const j = (o + i) * 3;
        let x = pa[i * 3];
        let y = pa[i * 3 + 1];
        let z = pa[i * 3 + 2];
        const w = 1 / (e[3] * x + e[7] * y + e[11] * z + e[15]);
        pos[j] = (e[0] * x + e[4] * y + e[8] * z + e[12]) * w;
        pos[j + 1] = (e[1] * x + e[5] * y + e[9] * z + e[13]) * w;
        pos[j + 2] = (e[2] * x + e[6] * y + e[10] * z + e[14]) * w;
        if (na) {
          x = na[i * 3];
          y = na[i * 3 + 1];
          z = na[i * 3 + 2];
          const nx = f[0] * x + f[3] * y + f[6] * z;
          const ny = f[1] * x + f[4] * y + f[7] * z;
          const nz = f[2] * x + f[5] * y + f[8] * z;
          const k = 1 / (Math.sqrt(nx * nx + ny * ny + nz * nz) || 1);
          nor[j] = nx * k;
          nor[j + 1] = ny * k;
          nor[j + 2] = nz * k;
        }
        if (ua) {
          uv[(o + i) * 2] = ua[i * 2];
          uv[(o + i) * 2 + 1] = ua[i * 2 + 1];
        }
      }
    } else {
      for (let i = 0; i < c; i++) {
        const j = (o + i) * 3;
        mv.fromBufferAttribute(P, i).applyMatrix4(m);
        pos[j] = mv.x;
        pos[j + 1] = mv.y;
        pos[j + 2] = mv.z;
        if (N) {
          mv.fromBufferAttribute(N, i).applyNormalMatrix(mn);
          nor[j] = mv.x;
          nor[j + 1] = mv.y;
          nor[j + 2] = mv.z;
        }
        if (U) {
          uv[(o + i) * 2] = U.getX(i);
          uv[(o + i) * 2 + 1] = U.getY(i);
        }
      }
    }
    const I = g.index;
    if (I && !I.isInterleavedBufferAttribute) for (let k = 0, ia = I.array; k < I.count; k++) idx[oi++] = o + ia[k];
    else if (I) for (let k = 0; k < I.count; k++) idx[oi++] = o + I.getX(k);
    else for (let k = 0; k < c; k++) idx[oi++] = o + k;
    o += c;
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  out.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  out.setIndex(new THREE.BufferAttribute(idx, 1));
  out.computeBoundingSphere();
  return out;
}
/** Cone whose base ring is star-shaped and drooping (a pine tier). */
function tierGeo(r, h, n, inner, droop, seed = 0) {
  const g = new THREE.ConeGeometry(r, h, n * 2, 1, true);
  const p = g.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const y = p.getY(i);
    if (y > -h / 2 + 1e-4) continue; // apex
    const x = p.getX(i);
    const z = p.getZ(i);
    const a = Math.atan2(z, x);
    const k = Math.round(((a + Math.PI) / TAU) * n * 2 + seed) % 2 ? inner : 1;
    p.setXYZ(i, x * k, y - (k === 1 ? droop : 0), z * k);
  }
  g.computeVertexNormals();
  return g;
}
const tex = {};
function woodTex() {
  return (tex.wood ||= canvasTex(128, (c, n) => {
    c.fillStyle = '#7a5434';
    c.fillRect(0, 0, n, n);
    for (let i = 0; i < 70; i++) {
      c.strokeStyle = `rgba(${Math.random() < 0.5 ? '40,24,12' : '160,118,78'},${rand(0.15, 0.4)})`;
      c.lineWidth = rand(0.6, 2.2);
      const y = Math.random() * n;
      c.beginPath();
      c.moveTo(0, y);
      for (let x = 0; x <= n; x += 16) c.lineTo(x, y + Math.sin(x * 0.05 + i) * 2);
      c.stroke();
    }
  }));
}
function ballastTex() {
  return (tex.ballast ||= canvasTex(256, (c, n) => {
    c.fillStyle = '#7d7f86';
    c.fillRect(0, 0, n, n);
    for (let i = 0; i < 1400; i++) {
      const x = Math.random() * n;
      const y = Math.random() * n;
      const r = rand(2, 6);
      const v = Math.floor(rand(80, 175));
      const warm = Math.random() < 0.3 ? 14 : 0;
      c.fillStyle = `rgb(${v + warm},${v + warm * 0.5},${v - warm * 0.3 + 4})`;
      c.beginPath();
      c.ellipse(x, y, r, r * rand(0.6, 0.95), Math.random() * 3, 0, TAU);
      c.fill();
      c.fillStyle = 'rgba(255,255,255,0.22)';
      c.beginPath();
      c.ellipse(x - r * 0.25, y - r * 0.3, r * 0.45, r * 0.3, 0, 0, TAU);
      c.fill();
    }
    // powdery snow caught between the stones
    const h = noiseField(64, 3, 'ballast-snow');
    for (let i = 0; i < 64 * 64; i++) {
      const v = h[i];
      if (v < 0.55) continue;
      c.fillStyle = `rgba(246,249,255,${Math.min(0.9, (v - 0.55) * 4)})`;
      c.fillRect((i % 64) * 4, Math.floor(i / 64) * 4, 4, 4);
    }
  }));
}
function stripes(colors, n = 8, size = 128) {
  const key = 'st' + colors.join() + n;
  return (tex[key] ||= canvasTex(size, (c, s) => {
    const w = s / n;
    for (let i = 0; i < n; i++) ((c.fillStyle = colors[i % colors.length]), c.fillRect(i * w, 0, w + 1, s));
  }));
}
function gradTex(stops, horizontal = false) {
  const key = 'gr' + JSON.stringify(stops) + horizontal;
  return (tex[key] ||= canvasTex(
    64,
    (c, n) => {
      const g = horizontal ? c.createLinearGradient(0, 0, n, 0) : c.createLinearGradient(0, n, 0, 0);
      for (const [o, col] of stops) g.addColorStop(o, col);
      c.fillStyle = g;
      c.fillRect(0, 0, n, n);
    },
    { repeat: false },
  ));
}
/** Half cylinder lying along x, round side up (coach roofs). */
let halfCylGeo = null;
const halfCyl = () => (halfCylGeo ||= new THREE.CylinderGeometry(1, 1, 1, 18, 1, false, 0, Math.PI).rotateZ(Math.PI / 2));
const glowSprite = (kit, color, size, opacity = 0.9) => {
  const s = new THREE.Sprite(
    new THREE.SpriteMaterial({ map: kit.glowTex, color, transparent: true, opacity, depthWrite: false, blending: THREE.AdditiveBlending }),
  );
  s.scale.set(size, size, 1);
  return s;
};
const add = (parent, geo, mat, x, y, z, sx, sy = sx, sz = sx, shadow = true) => {
  const m = new THREE.Mesh(geo, mat);
  m.position.set(x, y, z);
  m.scale.set(sx, sy, sz);
  m.castShadow = shadow;
  m.receiveShadow = shadow;
  parent.add(m);
  return m;
};
/** Puff of smoke / steam / powder (pushed into the renderer's particles). */
export function puff(r, x, y, z, o = {}) {
  if (r.fx.length > 1300) return;
  r.fx.push({
    x,
    y,
    z,
    vx: o.vx ?? (Math.random() - 0.5) * 0.02,
    vz: o.vz ?? (Math.random() - 0.5) * 0.02,
    vy: o.vy ?? 0.03,
    age: 0,
    life: o.life ?? 1200,
    size: o.size ?? 6,
    color: o.color ?? STEAM,
    add: Boolean(o.add),
    drag: o.drag ?? 0.985,
    grow: o.grow ?? 1.6,
    alpha: o.alpha ?? 0.6,
  });
}

// ── RAILWAY: ballast, sleepers, shiny rails, crossing gates, signals, a real train ─────────
export const buildRail2 = (...a) => drain(buildRail2Steps(...a));
export function* buildRail2Steps(kit, z, v, root) {
  const sr = seededRand('rail|' + z.id + '|' + z.y0);
  const g = kit.geo;
  const h = z.y1 - z.y0;
  const cy = (z.y0 + z.y1) / 2;
  const LEN = 2200;
  // ballast bed: a low mound of stones with snow between them
  const bt = texCopy(ballastTex());
  bt.repeat.set(LEN / 90, 1);
  const bed = add(root, slab(LEN, h + 6, 4, 3, 1.6), std('#ffffff', { map: bt, roughness: 0.95 }), W / 2, -1.2, cy, 1, 1, 1);
  bed.castShadow = false;
  yield;
  // sleepers with wood grain and a dusting of snow on top (instanced)
  const N = 110;
  const woodM = std('#ffffff', { map: woodTex(), roughness: 0.9 });
  const sl = new InstancedMesh(g.box, woodM, N);
  const sn = new InstancedMesh(g.box, kit.snowSmooth, N);
  const plates = new InstancedMesh(g.box, kit.gunmetal, N * 2);
  const m4 = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  for (let k = 0; k < N; k++) {
    const x = -900 + k * 20 + sr(-0.75, 0.75);
    q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), sr(-0.025, 0.025));
    sl.setMatrixAt(k, m4.compose(new THREE.Vector3(x, 2.4, cy), q, new THREE.Vector3(7.5, 2.4, h - 6)));
    const cover = sr(0.3, 0.95);
    sn.setMatrixAt(k, m4.compose(new THREE.Vector3(x + sr(-0.6, 0.6), 3.75, cy + sr(-4, 4)), q, new THREE.Vector3(6.4, 0.5, (h - 10) * cover)));
    for (const dz of [-9, 9]) plates.setMatrixAt(k * 2 + (dz > 0), m4.compose(new THREE.Vector3(x, 3.9, cy + dz), q, new THREE.Vector3(8, 0.7, 5)));
  }
  sl.castShadow = sl.receiveShadow = sn.receiveShadow = true;
  root.add(sl, sn, plates);
  yield;
  // rails: steel profile, with a polished top that catches the light
  kit.railSteel ||= std('#5b6270', { roughness: 0.55, metalness: 0.75 });
  kit.railTop ||= std('#eef3fb', { roughness: 0.12, metalness: 1, emissive: 0x8899aa, emissiveIntensity: 0.25 });
  for (const dz of [-9, 9]) {
    add(root, g.box, kit.railSteel, W / 2, 5.2, cy + dz, LEN, 2.6, 1.2);
    add(root, g.box, kit.railTop, W / 2, 6.8, cy + dz, LEN, 0.8, 2.2, false);
  }
  // snow drifts along both sides of the bed
  for (const s of [-1, 1]) {
    const d = add(root, g.sphere, kit.snowSmooth, W / 2, -2, cy + s * (h / 2 + 5), LEN / 2, 4, 6, false);
    d.receiveShadow = true;
  }
  yield;
  // crossing: crossbuck + red lamps + half barrier on each approach (near side left, far side right)
  v.lamps = [0, 1].map(() => new THREE.MeshStandardMaterial({ color: 0x400000, emissive: 0xff2a1a, emissiveIntensity: 0.1 })).map((mat) => ({ material: mat }));
  v.glows = [];
  v.arms = [];
  const cross = (tex.cross ||= canvasTex(128, (c, n) => {
    c.fillStyle = '#ffffff';
    c.fillRect(0, 0, n, n);
    c.fillStyle = '#e02b2b';
    c.fillRect(0, 0, n, 14);
    c.fillRect(0, n - 14, n, 14);
  })); // one canvas for every crossing
  const crossM = std('#ffffff', { map: cross, roughness: 0.5 });
  const armM = std('#ffffff', { map: stripes(['#e63946', '#ffffff'], 10), roughness: 0.45, emissive: 0x200000, emissiveIntensity: 0.2 });
  const postM = std('#ffffff', { map: stripes(['#22262e', '#f4f6fa'], 6), roughness: 0.5 });
  postM.map = texCopy(postM.map);
  postM.map.rotation = Math.PI / 2;
  for (const [sx, sz, dirX] of [
    [-18, z.y1 + 14, 1],
    [W + 18, z.y0 - 14, -1],
  ]) {
    const post = add(root, g.cyl, postM, sx, 24, sz, 2.2, 48, 2.2);
    for (const a of [0.7, -0.7]) {
      const bar = add(root, g.box, crossM, sx, 44, sz + 1.5, 30, 5, 1.2);
      bar.rotation.z = a;
    }
    // lamp head: black backplate, two lamps with hoods, glows
    add(root, g.box, kit.coal, sx, 33, sz + 1.6, 18, 7, 1.2);
    v.lamps.forEach((l, k) => {
      const lx = sx + (k ? 5.5 : -5.5);
      add(root, g.sphereLo, l.material, lx, 33, sz + 2.6, 2.6);
      const hood = add(root, new THREE.CylinderGeometry(1, 1, 1, 12, 1, true, -Math.PI / 2, Math.PI), kit.coal, lx, 34.4, sz + 3.2, 3.2, 3, 3.2);
      hood.rotation.x = Math.PI / 2;
      const gl = glowSprite(kit, '#ff3b22', 26, 0);
      gl.position.set(lx, 33, sz + 5);
      root.add(gl);
      v.glows.push({ s: gl, k });
    });
    void post;
    // half barrier: a cabinet and a striped arm that lowers when a train is announced (solid in rules ≥ 18:
    // sim.js crossingArms() uses this exact geometry, keep them in sync)
    add(root, g.box, (kit.gateBox ||= std('#e9ecf2', { roughness: 0.5 })), sx + dirX * 9, 9, sz, 8, 18, 8);
    const pivot = new THREE.Group();
    pivot.position.set(sx + dirX * 9, 15, sz + 5);
    root.add(pivot);
    const arm = add(pivot, g.box, armM, (dirX * 150) / 2, 0, 0, 150, 2.6, 3.6);
    const tip = add(pivot, g.sphereLo, v.lamps[0].material, dirX * 146, 2.4, 0, 1.6);
    void arm;
    void tip;
    add(pivot, g.box, kit.gunmetal, -dirX * 8, 0, 0, 12, 4, 3); // counterweight
    v.arms.push({ pivot, dirX, a: Math.PI / 2 });
  }
  yield;
  // the train
  const train = new THREE.Group();
  // the train itself (~150 meshes merged into one per material) is the same in every crossing: built
  // once, then each crossing gets a copy sharing its geometries (no merge on the frame it comes in view)
  const variant = gfx('rail') === 'b' ? 'b' : 's';
  kit.trainCache ||= new Map();
  let tpl = kit.trainCache.get(variant + h);
  if (!tpl) {
    const t = new THREE.Group();
    const tv = {};
    if (variant === 'b') buildRegional(kit, t, h, tv);
    else buildSteam(kit, t, h, tv);
    yield;
    yield* mergeStaticSteps(t);
    t.traverse((o) => (o.userData.ownGeo = false)); // shared by every crossing: never disposed with one
    tpl = { t, chimney: tv.chimney, steam: tv.steam };
    kit.trainCache.set(variant + h, tpl);
  }
  const inner = tpl.t.clone();
  train.add(inner);
  v.chimney = tpl.chimney;
  v.steam = tpl.steam;
  if (z.train.dir < 0) {
    inner.scale.x = -1;
    inner.position.x = 720;
  }
  train.position.set(0, 0, cy);
  train.visible = false;
  root.add(train);
  yield;
  yield* mergeStaticSteps(root, new Set([train, ...v.arms.map((a) => a.pivot)]));
  v.train = train;
  v.dir = z.train.dir;
  v.cy = cy;
  // arms: phase = trainArmsPhase (world clock: the same angle on every device, whenever the crossing
  // was built), else (study, forced train) eased towards the warning state
  v.trainTick = (r, tr, time, dt, phase) => {
    const lowered = tr.warn;
    for (const a of v.arms) {
      const target = lowered ? 0 : Math.PI / 2;
      if (phase) a.a = (Math.PI / 2) * (phase.down ? Math.exp(-0.004 * phase.since) : 1 - Math.exp(-0.004 * phase.since));
      else a.a += (target - a.a) * Math.min(1, dt * 0.004);
      a.pivot.rotation.z = a.dirX * a.a;
    }
    for (const gl of v.glows) gl.s.material.opacity = v.lamps[gl.k].material.emissiveIntensity > 1 ? 0.95 : 0;
    if (!tr.on) return;
    // smoke / steam from the engine, powder thrown up at the front
    const front = tr.front;
    const d = v.dir;
    if (v.chimney != null && Math.random() < 0.75) {
      const cx = front - d * (720 - v.chimney);
      puff(r, cx + rand(-2, 2), 52, cy + rand(-2, 2), {
        vx: -d * 0.05 + rand(-0.01, 0.01),
        vy: rand(0.05, 0.09),
        size: rand(5, 8),
        grow: 2.2,
        life: 1500,
        alpha: 0.45,
        color: [0.9, 0.91, 0.94],
      });
    }
    if (v.steam && Math.random() < 0.3)
      puff(r, front - d * rand(20, 70), 4, cy + (Math.random() < 0.5 ? -1 : 1) * 20, {
        vx: rand(-0.02, 0.02),
        vy: 0.02,
        vz: (Math.random() - 0.5) * 0.06,
        size: rand(4, 7),
        grow: 1.8,
        life: 700,
        alpha: 0.5,
      });
    for (let i = 0; i < 2; i++)
      puff(r, front + d * rand(0, 8), rand(2, 8), cy + rand(-h / 2, h / 2), {
        vx: d * rand(0.12, 0.22),
        vy: rand(0.04, 0.1),
        vz: (Math.random() - 0.5) * 0.2,
        size: rand(3, 6),
        grow: 1.2,
        life: 650,
        alpha: 0.85,
        color: [1, 1, 1],
        drag: 0.95,
      });
  };
  return v;
}

/** Steam train facing +x, nose at x = 720: locomotive, tender, four coaches with lit windows. */
function buildSteam(kit, t, h, v) {
  const sr = seededRand('steam');
  const g = kit.geo;
  const red = std('#c1121f', { roughness: 0.35, metalness: 0.25 });
  const black = std('#1b1e26', { roughness: 0.45, metalness: 0.4 });
  const brass = std('#ffc24a', { roughness: 0.25, metalness: 0.85, emissive: 0x3a2400, emissiveIntensity: 0.3 });
  const wheelM = std('#d62828', { roughness: 0.4, metalness: 0.3 });
  const warm = new THREE.MeshStandardMaterial({ color: 0xffe2a0, emissive: 0xffb347, emissiveIntensity: 1.6 });
  const zW = h / 2 - 4;
  // locomotive
  add(t, g.box, black, 664, 9, 0, 112, 4, h - 8); // running board
  const boiler = add(t, g.cyl, red, 676, 26, 0, 14, 70, 14);
  boiler.rotation.z = Math.PI / 2;
  for (const x of [650, 676, 702]) {
    const band = add(t, new THREE.TorusGeometry(1, 0.08, 6, 24), brass, x, 26, 0, 14.4);
    band.rotation.y = Math.PI / 2;
  }
  const smokebox = add(t, g.cyl, black, 712, 26, 0, 14.6, 12, 14.6);
  smokebox.rotation.z = Math.PI / 2;
  const door = add(t, g.cyl, black, 718.5, 26, 0, 11, 1.2, 11);
  door.rotation.z = Math.PI / 2;
  const ring = add(t, new THREE.TorusGeometry(1, 0.1, 6, 24), brass, 719, 26, 0, 11);
  ring.rotation.y = Math.PI / 2;
  add(t, g.cyl, black, 708, 44, 0, 4.4, 14, 4.4); // chimney
  add(t, new THREE.CylinderGeometry(1, 0.6, 1, 14), black, 708, 52, 0, 6.5, 4, 6.5);
  add(t, g.sphere, brass, 680, 40, 0, 6, 5, 6); // steam dome
  add(t, g.sphere, brass, 660, 39, 0, 4, 3.5, 4);
  // cab
  add(t, g.box, red, 628, 30, 0, 30, 40, h - 6);
  add(t, slab(38, h + 2, 3, 4, 1), black, 628, 49, 0, 1, 1, 1);
  add(t, slab(30, h - 4, 1.5, 3, 0.6), kit.snowSmooth, 628, 52, 0, 1, 1, 1, false);
  for (const s of [-1, 1]) {
    add(t, g.box, warm, 630, 37, s * (h / 2 - 2.6), 14, 10, 0.8, false);
    add(t, g.box, black, 630, 37, s * (h / 2 - 2.4), 16, 1.2, 1, false);
  }
  // wheels and rods
  for (const x of [648, 672, 696]) {
    for (const s of [-1, 1]) {
      const wh = add(t, g.cyl, wheelM, x, 10, s * zW, 9.5, 2.6, 9.5);
      wh.rotation.x = Math.PI / 2;
      const hub = add(t, g.cyl, brass, x, 10, s * (zW + 1.4), 2.4, 0.8, 2.4, false);
      hub.rotation.x = Math.PI / 2;
    }
  }
  const rod = std('#c9ced8', { metalness: 0.9, roughness: 0.3 });
  for (const s of [-1, 1]) add(t, g.box, rod, 672, 10, s * (zW + 2.2), 52, 1.6, 1, false);
  for (const x of [614, 712])
    for (const s of [-1, 1]) {
      const wh = add(t, g.cyl, black, x, 6, s * zW, 5.5, 2.4, 5.5);
      wh.rotation.x = Math.PI / 2;
    }
  // cowcatcher, buffers, lamp
  const cc = add(t, new THREE.ConeGeometry(1, 1, 4), red, 723, 6, 0, 10, 10, h / 2 - 2);
  cc.rotation.z = -Math.PI / 2;
  cc.rotation.x = Math.PI / 4;
  for (const s of [-1, 1]) add(t, g.cyl, black, 721, 12, s * 12, 2, 6, 2).rotation.z = Math.PI / 2;
  add(t, g.sphereLo, kit.headlight, 719, 40, 0, 3.2);
  const lampGlow = glowSprite(kit, '#fff1cf', 28, 0.9);
  lampGlow.position.set(722, 40, 0);
  t.add(lampGlow);
  v.chimney = 708;
  v.steam = true;
  // tender: coal heap with snow
  add(t, g.box, black, 584, 22, 0, 52, 28, h - 6);
  add(t, g.box, red, 584, 22, 0, 53, 6, h - 5.4, false);
  const coal = add(t, g.sphere, std('#1a1a1e', { roughness: 0.8, flatShading: true }), 584, 36, 0, 24, 6, h / 2 - 5);
  void coal;
  for (let i = 0; i < 5; i++) add(t, g.sphereLo, kit.snowSmooth, 584 + sr(-18, 18), 40, sr(-8, 8), sr(3, 6), 1.6, sr(3, 5), false);
  for (const x of [566, 602]) for (const s of [-1, 1]) add(t, g.cyl, black, x, 6, s * zW, 5.5, 2.4, 5.5).rotation.x = Math.PI / 2;
  // coaches
  const colors = ['#2a9d8f', '#3d5a80', '#e9c46a', '#e76f51'];
  const cream = std('#fdf0d5', { roughness: 0.5 });
  for (let k = 0; k < 4; k++) {
    const x0 = 6 + k * 136;
    const L = 128;
    const body = std(colors[k], { roughness: 0.4, metalness: 0.15 });
    add(t, slab(L, h - 6, 26, 4, 2), body, x0 + L / 2, 6, 0, 1, 1, 1);
    add(t, g.box, cream, x0 + L / 2, 26, 0, L - 4, 9, h - 5.2, false);
    for (let w = 0; w < 6; w++) for (const s of [-1, 1]) add(t, g.box, warm, x0 + 14 + w * 20, 26, s * (h / 2 - 2.5), 12, 6.5, 0.6, false);
    add(t, halfCyl(), (kit.coachRoof ||= std('#4a4f5c', { roughness: 0.6 })), x0 + L / 2, 32, 0, L, 6, (h - 4) / 2);
    add(t, halfCyl(), kit.snowSmooth, x0 + L / 2, 33.4, 0, L - 8, 5.6, (h - 10) / 2, false).receiveShadow = true;
    for (const bx of [x0 + 22, x0 + L - 22]) {
      add(t, g.box, black, bx, 5, 0, 26, 5, h - 10, false);
      for (const s of [-1, 1]) for (const wx of [-8, 8]) add(t, g.cyl, black, bx + wx, 5, s * zW, 4.5, 2, 4.5, false).rotation.x = Math.PI / 2;
    }
    add(t, g.box, black, x0 + L + 4, 10, 0, 8, 3, 4, false); // coupling
  }
}

/** Regional train facing +x, nose at x = 720: three coaches, white and red, rounded nose. */
function buildRegional(kit, t, h, v) {
  const g = kit.geo;
  const white = std('#f4f6fa', { roughness: 0.3, metalness: 0.2 });
  const red = std('#d62839', { roughness: 0.32, metalness: 0.25 });
  const grey = std('#5d6470', { roughness: 0.5, metalness: 0.4 });
  const glass = new THREE.MeshStandardMaterial({ color: 0x1b2a3c, roughness: 0.1, metalness: 0.6, emissive: 0xffc070, emissiveIntensity: 0.35 });
  const yellow = std('#ffd60a', { roughness: 0.4 });
  const D = h - 6;
  for (let k = 0; k < 3; k++) {
    const x0 = 4 + k * 236;
    const L = 230;
    const nose = k === 2;
    const tail = k === 0;
    const len = L - (nose ? 26 : 0) - (tail ? 26 : 0);
    const cx = x0 + (tail ? 26 : 0) + len / 2;
    add(t, g.box, white, cx, 24, 0, len, 26, D);
    add(t, g.box, red, cx, 9, 0, len, 10, D + 0.4);
    add(t, g.box, glass, cx, 26, 0, len - 10, 8, D + 0.6, false);
    add(t, g.box, std('#1d4ed8', { roughness: 0.4 }), cx, 15, 0, len, 1.6, D + 0.8, false);
    for (const dx of [-len / 3, len / 3]) add(t, g.box, yellow, cx + dx, 21, 0, 10, 20, D + 1, false);
    add(t, halfCyl(), grey, cx, 37, 0, len, 5, D / 2);
    add(t, halfCyl(), kit.snowSmooth, cx, 38.2, 0, len - 14, 4, D / 2 - 3, false).receiveShadow = true;
    for (const end of [nose && 1, tail && -1].filter(Boolean)) {
      // rounded nose: a squashed half-sphere, red skirt, black windscreen, lights
      const nx = end > 0 ? x0 + L - 26 : x0 + 26;
      const n = add(t, g.sphere, white, nx, 24, 0, 26, 16, D / 2);
      n.scale.set(26, 16, D / 2);
      add(t, g.sphere, red, nx + end * 2, 11, 0, 25, 8, D / 2 + 0.4);
      const ws = add(t, g.sphere, glass, nx + end * 8, 28, 0, 16, 9, D / 2 - 3, false);
      void ws;
      for (const s of [-1, 1]) {
        add(t, g.sphereLo, end > 0 ? kit.headlight : kit.taillight, nx + end * 23, 14, s * 10, 2.2, 2.2, 2.2, false);
        if (end > 0) {
          const gl = glowSprite(kit, '#fff1cf', 22, 0.85);
          gl.position.set(nx + end * 26, 14, s * 10);
          t.add(gl);
        }
      }
    }
    for (const bx of [x0 + 30, x0 + L - 30]) {
      add(t, g.box, grey, bx, 4, 0, 34, 5, D - 6, false);
      for (const s of [-1, 1])
        for (const wx of [-10, 10]) add(t, g.cyl, std('#2a2d34'), bx + wx, 5, s * (D / 2 - 1), 4.5, 2, 4.5, false).rotation.x = Math.PI / 2;
    }
    if (k === 1) {
      // pantograph
      for (const s of [-1, 1]) {
        const a = add(t, g.box, grey, cx + s * 6, 46, 0, 18, 0.8, 0.8, false);
        a.rotation.z = s * 0.7;
      }
      add(t, g.box, grey, cx, 52, 0, 2, 0.8, 22, false);
    }
  }
  v.chimney = null;
  v.steam = false;
}

// ── TREES: layered snowy pines (one draw call, wind sway), mixed wood (pines, round firs, birches) ──
let pineGeoCache = null;
export function pineGeo2() {
  if (pineGeoCache) return pineGeoCache;
  const parts = [];
  const trunk = new THREE.CylinderGeometry(0.1, 0.17, 0.9, 7).translate(0, 0.45, 0);
  parts.push({ geo: trunk, color: '#6a4a2e' });
  const tiers = [
    [1.3, 1.0, 0.55],
    [1.06, 0.92, 1.12],
    [0.82, 0.84, 1.66],
    [0.58, 0.74, 2.16],
    [0.36, 0.62, 2.6],
  ];
  tiers.forEach(([r, hh, y], i) => {
    const greens = ['#1d5e40', '#226b48', '#277a50', '#2c8657', '#33925f'];
    parts.push({ geo: tierGeo(r, hh, 7, 0.72, 0.14, i).translate(0, y + hh / 2, 0), color: greens[i] });
    // snow lying on the tier: same star, smaller, a bit higher; bluish underside
    parts.push({
      geo: tierGeo(r * 0.86, hh * 0.62, 7, 0.7, 0.1, i).translate(0, y + hh * 0.5 + hh * 0.31 + 0.03, 0),
      color: '#f6faff',
      shade: (x, yy, z, nx, ny) => (ny > 0.2 ? 1 : 0.86),
    });
  });
  parts.push({ geo: new THREE.ConeGeometry(0.16, 0.34, 6).translate(0, 3.38, 0), color: '#f6faff' });
  pineGeoCache = mergeColored(parts);
  return pineGeoCache;
}
let firGeoCache = null;
function firGeo() {
  // round, snow-laden fir: stacked icospheres, white where the faces look up
  if (firGeoCache) return firGeoCache;
  const parts = [{ geo: new THREE.CylinderGeometry(0.1, 0.16, 0.7, 6).translate(0, 0.35, 0), color: '#5a3d24' }];
  [
    [0.95, 0.9],
    [0.78, 1.6],
    [0.55, 2.2],
    [0.32, 2.65],
  ].forEach(([r, y], i) => {
    const s = new THREE.IcosahedronGeometry(r, 1).scale(1, 0.8, 1).translate(0, y, 0);
    const c1 = new THREE.Color(['#1f6b47', '#25774e', '#2a8255', '#2f8c5b'][i]);
    const snow = new THREE.Color('#f5f9ff');
    parts.push({ geo: s, color: '#ffffff', shade: (x, yy, z, nx, ny) => (ny > 0.42 + 0.2 * Math.sin(x * 9 + z * 7) ? snow : c1) });
  });
  firGeoCache = mergeColored(parts);
  return firGeoCache;
}
let birchGeoCache = null;
function birchGeo() {
  if (birchGeoCache) return birchGeoCache;
  const parts = [];
  const trunk = new THREE.CylinderGeometry(0.07, 0.13, 3.0, 7, 10).translate(0, 1.5, 0);
  const white = new THREE.Color('#eceae4');
  const dark = new THREE.Color('#2b2b2e');
  parts.push({ geo: trunk, color: '#ffffff', shade: (x, y, z) => (Math.sin(y * 13 + Math.sin(x * 40) * 2) > 0.82 ? dark : white) });
  for (let i = 0; i < 7; i++) {
    const a = i * 2.4;
    const y = 1.3 + i * 0.25;
    const len = 0.9 - i * 0.08;
    const b = new THREE.CylinderGeometry(0.015, 0.035, len, 4)
      .translate(0, len / 2, 0)
      .rotateZ(0.9 - i * 0.05)
      .rotateY(a)
      .translate(0, y, 0);
    parts.push({ geo: b, color: '#5b4a3e' });
    const sn = new THREE.CylinderGeometry(0.03, 0.04, len * 0.7, 4)
      .translate(0, len * 0.4, 0.02)
      .rotateZ(0.9 - i * 0.05)
      .rotateY(a)
      .translate(0, y + 0.03, 0);
    parts.push({ geo: sn, color: '#f6faff' });
  }
  birchGeoCache = mergeColored(parts);
  return birchGeoCache;
}
/** Vertex-coloured, flat-shaded material whose top sways in the wind. */
export function swayMaterial(timeU, amp = 0.05) {
  const m = new THREE.MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: 0.85 });
  m.onBeforeCompile = (s) => {
    s.uniforms.uWind = timeU;
    s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nuniform float uWind;').replace(
      '#include <begin_vertex>',
      `#include <begin_vertex>
      {
        vec2 wp = vec2(0.0);
        #ifdef USE_INSTANCING
          wp = instanceMatrix[3].xz;
        #endif
        float k = max(0.0, position.y - 0.6);
        float ph = uWind * 1.4 + wp.x * 0.031 + wp.y * 0.047;
        transformed.x += (sin(ph) * 0.7 + sin(ph * 2.3) * 0.3) * ${amp.toFixed(3)} * k * k;
        transformed.z += cos(ph * 0.8) * ${(amp * 0.5).toFixed(3)} * k * k;
      }`,
    );
  };
  m.customProgramCacheKey = () => 'sway' + amp;
  return m;
}
export class Trees2 {
  constructor(kit, scene, timeU) {
    const N = 240;
    this.mix = gfx('tree') === 'b';
    const mat = swayMaterial(timeU);
    this.meshes = [new InstancedMesh(pineGeo2(), mat, N)];
    if (this.mix) this.meshes.push(new InstancedMesh(firGeo(), mat, N), new InstancedMesh(birchGeo(), mat, N));
    this.mound = new InstancedMesh(kit.geo.sphereLo, kit.snowMat, N);
    for (const m of [...this.meshes, this.mound]) {
      m.castShadow = m.receiveShadow = true;
      m.frustumCulled = false;
      m.count = 0;
      scene.add(m);
    }
    this.m4 = new THREE.Matrix4();
    this.q = new THREE.Quaternion();
    this.up = new THREE.Vector3(0, 1, 0);
  }
  begin() {
    this.n = this.meshes.map(() => 0);
    this.nm = 0;
  }
  /** One tree at (x, z), size r (same unit as the v1 pines), hash h in 0..1. */
  put(x, z, r, h) {
    const kind = !this.mix ? 0 : h < 0.58 ? 0 : h < 0.82 ? 1 : 2;
    const mesh = this.meshes[kind];
    const i = this.n[kind];
    if (i >= mesh.instanceMatrix.count) return;
    const s = kind === 2 ? r * 1.05 : r * (kind === 1 ? 1.15 : 1.1);
    const tall = 0.9 + ((h * 7.3) % 1) * 0.3;
    mesh.setMatrixAt(i, this.m4.compose(new THREE.Vector3(x, 0, z), this.q.setFromAxisAngle(this.up, h * 40), new THREE.Vector3(s, s * tall, s)));
    this.n[kind]++;
    if (this.nm < this.mound.instanceMatrix.count)
      this.mound.setMatrixAt(this.nm++, this.m4.compose(new THREE.Vector3(x + 5, 0, z + 4), this.q.identity(), new THREE.Vector3(r * 1.4, r * 0.32, r * 1.2)));
  }
  end() {
    this.meshes.forEach((m, k) => {
      m.count = this.n[k];
      m.instanceMatrix.needsUpdate = true;
    });
    this.mound.count = this.nm;
    this.mound.instanceMatrix.needsUpdate = true;
  }
}
/** A single forest tree (solid, in the field): same pine; the top snow falls off when shaken. */
export function pineMesh2(kit, r, timeU) {
  kit.swayMat ||= swayMaterial(timeU);
  const g = new THREE.Group();
  const m = new THREE.Mesh(pineGeo2(), kit.swayMat);
  m.scale.setScalar(r * 0.95);
  m.castShadow = m.receiveShadow = true;
  g.add(m);
  const cap = new THREE.Mesh(kit.geo.sphere, kit.snowSmooth);
  cap.scale.set(r * 0.5, r * 0.32, r * 0.5);
  cap.position.y = r * 0.95 * 2.35;
  g.add(cap);
  return { g, cap };
}

// ── VILLAGE: snowy roofs with icicles, timbered walls, lit windows, wreaths, chimney smoke, market lights ──
const HOUSE_COLORS = ['#f3e3c3', '#f2c6c2', '#c9dcf0', '#f6e08a'];
const ROOF_COLORS = ['#b23a48', '#3d5a80', '#6a4c93', '#7f5539'];
function plankTex() {
  return (tex.plank ||= canvasTex(128, (c, n) => {
    c.fillStyle = '#ffffff';
    c.fillRect(0, 0, n, n);
    for (let y = 0; y < n; y += 11) {
      c.fillStyle = 'rgba(70,50,40,0.16)';
      c.fillRect(0, y, n, 1.6);
      c.fillStyle = 'rgba(255,255,255,0.6)';
      c.fillRect(0, y + 1.6, n, 1);
    }
    for (let i = 0; i < 300; i++) {
      c.fillStyle = `rgba(90,70,50,${rand(0.02, 0.07)})`;
      c.fillRect(Math.random() * n, Math.random() * n, rand(4, 18), 1);
    }
  }));
}
function brickTex() {
  return (tex.brick ||= canvasTex(64, (c, n) => {
    c.fillStyle = '#d9d2c8';
    c.fillRect(0, 0, n, n);
    for (let y = 0; y < n; y += 8)
      for (let x = (y / 8) % 2 ? -8 : 0; x < n; x += 16) {
        c.fillStyle = `hsl(${rand(5, 18)},${rand(45, 60)}%,${rand(34, 44)}%)`;
        c.fillRect(x + 1, y + 1, 14, 6);
      }
  }));
}
export const buildVillage2 = (...a) => drain(buildVillage2Steps(...a));
export function* buildVillage2Steps(kit, z, root, v) {
  const sr = seededRand('village|' + z.id + '|' + z.y0);
  const g = kit.geo;
  kit.vmat ||= {};
  const M = (k, f) => (kit.vmat[k] ||= f()); // shared materials: the merge then gives ~20 draw calls
  kit.windowMat2 ||= new THREE.MeshStandardMaterial({ color: 0xffe9a8, emissive: 0xffb84a, emissiveIntensity: 1.5 });
  kit.frameMat ||= std('#fffaf0', { roughness: 0.5 });
  kit.iceMat2 ||= new THREE.MeshStandardMaterial({
    color: 0xdff4ff,
    roughness: 0.08,
    metalness: 0.1,
    emissive: 0x6fc4ff,
    emissiveIntensity: 0.35,
    transparent: true,
    opacity: 0.9,
  });
  kit.wreath ||= std('#1f7a3a', { roughness: 0.8, flatShading: true });
  kit.bow ||= std('#e63946', { roughness: 0.5 });
  const icicles = [];
  const top = root;
  for (const [hi, o] of z.solids.entries()) {
    if (o.kind !== 'house') continue;
    // rules ≥ 33 (retour 41): each house in its own tagged group (a roll can wreck it: setWrecked)
    root = new THREE.Group();
    root.userData.brk = 'h:' + hi;
    top.add(root);
    const side = o.row ? -1 : 1; // the side facing the square
    const wallM = M('wall' + (o.color % 4), () => std(HOUSE_COLORS[o.color % 4], { roughness: 0.85, map: plankTex() }));
    add(root, g.box, wallM, o.x, 15, o.y, o.w, 30, o.h);
    add(
      root,
      g.box,
      M('stone', () => std('#8d8f99', { roughness: 0.95, flatShading: true })),
      o.x,
      2.5,
      o.y,
      o.w + 2,
      5,
      o.h + 2,
    );
    // gables (wall colour) + two thick roof slopes with a snow blanket overhanging the eaves
    kit.prism ||= new THREE.CylinderGeometry(1, 1, 1, 3).rotateZ(Math.PI / 2);
    const gable = add(root, kit.prism, wallM, o.x, 30 + o.h * 0.16, o.y, o.w, o.h * 0.5, o.h * 0.5);
    gable.rotation.x = -Math.PI / 2;
    const roofM = M('roof' + (o.color % 4), () => std(ROOF_COLORS[o.color % 4], { roughness: 0.7 }));
    const ang = 0.62;
    const run = o.h / 2 + 6;
    const len = run / Math.cos(ang);
    for (const s of [-1, 1]) {
      const pivotY = 30 + Math.tan(ang) * (o.h / 2) + 1;
      const slope = new THREE.Group();
      slope.position.set(o.x, pivotY, o.y);
      slope.rotation.x = s * ang;
      root.add(slope);
      add(slope, g.box, roofM, 0, 0, (s * len) / 2, o.w + 10, 3, len);
      // snow on the upper part of the slope: the coloured eaves still show below it
      add(slope, slab(o.w + 8, len * 0.72, 4.5, 4, 2), kit.snowSmooth, 0, 1.2, s * len * 0.36, 1, 1, 1);
      add(slope, g.box, kit.snowSmooth, 0, 1.8, s * len * 0.73, o.w + 10, 1.4, 2.4, false); // drip line
      // icicles hanging from this eave
      const eaveZ = o.y + s * (Math.cos(ang) * len);
      const eaveY = pivotY - Math.sin(ang) * len;
      for (let x = -o.w / 2; x < o.w / 2; x += sr(4, 7)) icicles.push([o.x + x, eaveY - 1, eaveZ, sr(3, 9), 'h:' + hi]);
      yield; // a roof slope (its snow) per step
    }
    // front: door with a wreath, two framed windows (lit from inside: no fake pool of light outside)
    const fz = o.y + side * (o.h / 2 + 0.3);
    add(root, g.box, kit.doorMat || (kit.doorMat = std('#6b3f22', { roughness: 0.8 })), o.x - o.w * 0.2, 9, fz, 10, 18, 1.2);
    const wr = add(root, new THREE.TorusGeometry(1, 0.38, 6, 12), kit.wreath, o.x - o.w * 0.2, 13, fz + side * 1, 2.6);
    void wr;
    add(root, g.sphereLo, kit.bow, o.x - o.w * 0.2, 10.4, fz + side * 1.6, 0.9);
    add(
      root,
      g.box,
      M('step', () => std('#a3a9b3', { roughness: 0.9 })),
      o.x - o.w * 0.2,
      0.8,
      fz + side * 4,
      14,
      1.6,
      6,
    ); // step
    for (const wx of [0.1, 0.32]) {
      const x = o.x + o.w * wx;
      add(root, g.box, kit.frameMat, x, 17, fz, 11, 11, 1.2, false);
      add(root, g.box, kit.windowMat2, x, 17, fz + side * 0.5, 8.5, 8.5, 1, false);
      add(root, g.box, kit.frameMat, x, 17, fz + side * 0.8, 1, 8.5, 0.8, false);
      add(root, g.box, kit.frameMat, x, 17, fz + side * 0.8, 8.5, 1, 0.8, false);
      add(root, g.box, kit.snowSmooth, x, 11.4, fz + side * 1.6, 12, 1.4, 3, false); // snow on the sill
    }
    yield; // one house per step
  }
  root = top;
  /** Instance indexes per tag (setWrecked). */
  const tagged = (list) => list.reduce((o, it, i) => (it.at(-1) != null && (o[it.at(-1)] ||= []).push(i), o), {});
  if (icicles.length) {
    const im = new InstancedMesh(new THREE.ConeGeometry(1, 1, 5).rotateX(Math.PI), kit.iceMat2, icicles.length);
    const m4 = new THREE.Matrix4();
    icicles.forEach(([x, y, zz, l], i) =>
      im.setMatrixAt(i, m4.compose(new THREE.Vector3(x, y - l / 2, zz), new THREE.Quaternion(), new THREE.Vector3(0.9, l, 0.9))),
    );
    im.userData.brkInst = tagged(icicles);
    root.add(im);
  }
  yield;
  // chimneys: brick, snow cap, ember glow (they throw sparks) and a column of smoke
  v.smoke = [];
  v.off = new Set(); // tags of what a roll wrecked (render3d.js): no more smoke from there
  for (const [ci, c] of (z.chimneys || []).entries()) {
    const cg = new THREE.Group();
    cg.userData.brk = 'c:' + ci;
    root.add(cg);
    add(
      cg,
      g.box,
      M('brick', () => std('#ffffff', { map: brickTex(), roughness: 0.9 })),
      c.x,
      48,
      c.y + 2,
      8,
      18,
      8,
    );
    add(cg, g.box, kit.snowSmooth, c.x, 57.6, c.y + 2, 9.5, 1.6, 9.5, false);
    const glow = new THREE.Mesh(
      g.plane,
      new THREE.MeshBasicMaterial({ map: kit.glowTex, color: '#ff8a2a', transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }),
    );
    glow.scale.set(22, 1, 22);
    glow.position.set(c.x, 58.6, c.y + 2);
    cg.add(glow);
    v.smoke.push([c.x, c.y + 2, 'c:' + ci]);
  }
  yield;
  // market: wooden chalets with snowy roofs and strings of coloured lights
  kit.awning ||= new THREE.MeshStandardMaterial({ map: stripes(['#e63946', '#ffffff'], 6, 64), roughness: 0.7 });
  const bulbs = [];
  const BULB = ['#ff4d4d', '#ffd23f', '#3ddc97', '#4cc9f0', '#ff9f1c'];
  for (const [mi, m] of (z.market || []).entries()) {
    const mg = new THREE.Group();
    mg.userData.brk = 'm:' + mi;
    root.add(mg);
    add(
      mg,
      g.box,
      M('chalet', () => std('#ffffff', { map: woodTex(), roughness: 0.9 })),
      m.x,
      8,
      m.y,
      30,
      16,
      14,
    );
    add(mg, g.box, kit.awning, m.x, 17, m.y + 7.5, 32, 2, 4, false);
    const roof = add(
      mg,
      kit.prism,
      M('chaletRoof', () => std('#7f5539', { roughness: 0.8 })),
      m.x,
      25,
      m.y,
      36,
      9,
      10,
    );
    roof.rotation.x = -Math.PI / 2;
    const sr = add(mg, kit.prism, kit.snowSmooth, m.x, 27, m.y, 37, 7, 8, false);
    sr.rotation.x = -Math.PI / 2;
    add(
      mg,
      g.box,
      M('goods' + (m.color % 3), () => std(['#ffb703', '#e63946', '#8ac926'][m.color % 3], { roughness: 0.6 })),
      m.x,
      16.6,
      m.y + 6,
      24,
      1.2,
      3,
      false,
    ); // goods
    for (let i = 0; i <= 8; i++) bulbs.push([m.x - 16 + i * 4, 18.5 - Math.sin((i / 8) * Math.PI) * 2.2, m.y + 9.5, BULB[i % 5], 'm:' + mi]);
  }
  if (bulbs.length) {
    const bm = new InstancedMesh(g.sphereLo, new THREE.MeshBasicMaterial({ color: 0xffffff }), bulbs.length);
    const m4 = new THREE.Matrix4();
    bulbs.forEach(([x, y, zz, c], i) => {
      bm.setMatrixAt(i, m4.compose(new THREE.Vector3(x, y, zz), new THREE.Quaternion(), new THREE.Vector3(1, 1, 1)));
      bm.setColorAt(i, new THREE.Color(c).multiplyScalar(2.2));
    });
    bm.userData.brkInst = tagged(bulbs);
    root.add(bm);
  }
  yield;
  // street lamps at the edges of the square
  const ly = (z.y0 + z.y1) / 2;
  for (const lx of [-22, W + 22]) {
    add(root, g.cyl, kit.gunmetal, lx, 22, ly, 1.4, 44, 1.4);
    add(root, g.box, kit.windowMat2, lx, 46, ly, 5, 6, 5, false);
    add(root, g.box, kit.snowSmooth, lx, 50, ly, 7, 1.4, 7, false);
    const gl = glowSprite(kit, '#ffcf7a', 22, 0.8); // glare on the lamp only, not a pool on the snow
    gl.position.set(lx, 46, ly);
    root.add(gl);
  }
  yield;
  yield* mergeStaticSteps(root);
  v.tick = (r) => {
    for (const [x, zz, tag] of v.smoke)
      if (!v.off.has(tag) && Math.random() < 0.22)
        puff(r, x + rand(-1.5, 1.5), 60, zz + rand(-1.5, 1.5), {
          vx: 0.012 + rand(0, 0.012),
          vz: -0.006,
          vy: rand(0.02, 0.035),
          size: rand(4, 7),
          grow: 2.6,
          life: 2600,
          alpha: 0.45,
          color: [0.86, 0.88, 0.92],
        });
  };
}

// ── CARS: rounder bodies, bumpers, hubcaps, snow on the roof, light cones in the snowy air ──
function coneTex() {
  return (tex.cone ||= canvasTex(
    64,
    (c, n) => {
      // along v: bright at the lamp (top of the cone geometry), fading out; across u: soft sides
      const img = c.createImageData(n, n);
      for (let y = 0; y < n; y++)
        for (let x = 0; x < n; x++) {
          const v = y / (n - 1);
          const u = x / (n - 1);
          const a = Math.pow(1 - v, 1.6) * Math.pow(Math.sin(u * Math.PI), 0.6);
          const i = (y * n + x) * 4;
          img.data[i] = 255;
          img.data[i + 1] = 240;
          img.data[i + 2] = 205;
          img.data[i + 3] = Math.round(255 * a);
        }
      c.putImageData(img, 0, 0);
    },
    { repeat: false },
  ));
}
/** The car's shared parts (built once per kit): cabins and roofs (car, van), the static body merged per
 *  material (kit.car2Body: { geo, mat (null = the car's paint), cast }) and the snow on the roof. Used by
 *  buildCar2 (one car = a group of meshes) and by CarFleet (fleets.js: every car drawn instanced). */
export function car2Parts(kit) {
  const g = kit.geo;
  kit.car2 ||= {
    cabin: slab(46, 35, 10, 12, 3.5).translate(-4, 15.5, 0),
    roof: slab(32, 32, 2.5, 10, 1.2).translate(-5, 25.5, 0),
    vanCabin: slab(66, 37, 14, 10, 3).translate(-7, 15.5, 0),
    vanRoof: slab(56, 35, 2.5, 9, 1.2).translate(-9, 29.5, 0),
    // Truck cab & cargo box (fb #88 / Kanban #123): gently chamfered edges (less rounded than cars)
    truckCab: slab(24, 34, 18, 5, 2.2).translate(22, 9, 0),
    truckCargo: slab(52, 36, 26, 4.5, 2.2).translate(-16, 9, 0),
  };
  // the static body (lower shell, bumpers, wheels, hubcaps, lamps, plate, light cones) is built
  // once and merged per material: 9 draw calls per car whatever its details
  if (!kit.car2Body) {
    const marker = new THREE.MeshStandardMaterial();
    const t = new THREE.Group();
    add(t, slab(86, 40, 14, 13, 5).translate(0, 2.5, 0), marker, 0, 0, 0, 1);
    kit.bumper ||= withTwin(std('#c9ced8', { roughness: 0.3, metalness: 0.7 }));
    kit.hubcap ||= withTwin(std('#e9edf3', { roughness: 0.25, metalness: 0.8 }));
    kit.plate ||= withTwin(std('#ffd60a', { roughness: 0.5 }));
    for (const x of [-44, 44]) add(t, slab(4, 38, 5, 2, 1), kit.bumper, x, 3, 0, 1, 1, 1, false);
    for (const x of [-27, 27])
      for (const z of [-20, 20]) {
        add(t, g.cyl, kit.rubber, x, 7, z, 8, 6, 8, false).rotation.x = Math.PI / 2;
        add(t, g.cyl, kit.hubcap, x, 7, z + Math.sign(z) * 3.2, 4.2, 0.6, 4.2, false).rotation.x = Math.PI / 2;
      }
    for (const z of [-13, 13]) {
      add(t, g.sphereLo, kit.headlight, 42.5, 10, z, 1.8, 2.4, 3.6, false);
      add(t, g.box, kit.taillight, -43.5, 10, z, 1.4, 2.6, 6, false);
    }
    add(t, g.box, kit.plate, 45.6, 5.5, 0, 0.6, 3.2, 9, false);
    // faint light cones in the snowy air (no pool on the ground: unshadowed patches looked fake)
    kit.coneMat ||= withTwin(
      new THREE.MeshBasicMaterial({
        map: coneTex(),
        transparent: true,
        opacity: 0.1,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
        forceSinglePass: true,
      }),
    );
    const coneGeo = new THREE.ConeGeometry(1, 1, 18, 1, true).translate(0, -0.5, 0).rotateZ(Math.PI / 2);
    for (const z of [-13, 13]) {
      const cone = add(t, coneGeo, kit.coneMat, 44, 10, z, 110, 15, 15, false);
      cone.rotation.z = -0.08;
    }
    kit.car2Body = mergeStatic(t).map((m) => ({ geo: m.geometry, mat: m.material === marker ? null : m.material, cast: m.castShadow }));
    // snow on the roof: a soft blanket and a few lumps
    const sn = new THREE.Group();
    add(sn, slab(30, 30, 3, 10, 1.4), kit.snowSmooth, -5, 27.2, 0, 1, 1, 1, false);
    const sr = seededRand('car-roof');
    for (let i = 0; i < 3; i++) add(sn, g.sphereLo, kit.snowSmooth, -5 + sr(-9, 9), 29.6, sr(-8, 8), sr(3, 6), sr(1.2, 2.2), sr(3, 6), false);
    kit.car2Snow = mergeStatic(sn)[0].geometry;
  }
  return kit.car2;
}

export function buildCar2(kit) {
  const g = kit.geo;
  const paint = new THREE.MeshStandardMaterial({ color: 0xcc2222, roughness: 0.28, metalness: 0.4 });
  const root = new THREE.Group();
  const G = car2Parts(kit);
  for (const b of kit.car2Body) {
    const m = new THREE.Mesh(b.geo, b.mat || paint);
    m.castShadow = b.cast;
    m.receiveShadow = !b.mat;
    root.add(m);
  }
  const cabin = new THREE.Mesh(G.cabin, kit.glass);
  const roof = new THREE.Mesh(G.roof, paint);
  for (const m of [cabin, roof]) ((m.castShadow = true), (m.receiveShadow = true));
  root.add(cabin, roof);
  const stripe = add(root, g.box, kit.paint, 0, 16.7, 0, 80, 0.4, 6, false);
  const snow = new THREE.Mesh(kit.car2Snow, kit.snowSmooth);
  snow.receiveShadow = true;
  root.add(snow);
  if (!kit.lampGlow.map) kit.lampGlow.map = kit.glowTex;
  for (const z of [-13, 13]) {
    const halo = new THREE.Sprite(kit.lampGlow);
    halo.scale.set(16, 16, 1);
    halo.position.set(45, 10, z);
    root.add(halo);
  }
  const blob = new THREE.Mesh(g.plane, kit.blob);
  blob.scale.set(110, 1, 70);
  blob.position.set(4, 0.3, 5);
  root.add(blob);
  const v = { root, paint, cabin, roof, stripe, blob };
  v.setVan = (van) => {
    cabin.geometry = van ? G.vanCabin : G.cabin;
    roof.geometry = van ? G.vanRoof : G.roof;
    snow.position.set(van ? -4 : 0, van ? 4 : 0, 0);
    snow.scale.set(van ? 1.7 : 1, 1, 1.1);
  };
  return v;
}

// ── CANNONS: frosty crystals and cold breath (snow), brass rivets, heat glow and smoke (fire) ──
export function upgradeCannon(kit, v, fire) {
  const g = kit.geo;
  if (fire) {
    kit.rivet ||= std('#ffc24a', { metalness: 0.9, roughness: 0.25, emissive: 0x3a2000, emissiveIntensity: 0.3 });
    const rv = new InstancedMesh(g.sphereLo, kit.rivet, 14);
    const m4 = new THREE.Matrix4();
    for (let i = 0; i < 14; i++)
      rv.setMatrixAt(
        i,
        m4.compose(
          new THREE.Vector3(Math.cos((i / 14) * TAU) * 17.6, 3, Math.sin((i / 14) * TAU) * 17.6),
          new THREE.Quaternion(),
          new THREE.Vector3(1.3, 1.3, 1.3),
        ),
      );
    v.root.add(rv);
    const heat = glowSprite(kit, '#ff7a1a', 34, 0.5);
    heat.position.y = 16;
    v.root.add(heat);
    v.tick = (r, t) => {
      heat.material.opacity = 0.42 + Math.sin(t * 0.011 + v.root.position.x) * 0.12 + Math.random() * 0.06;
      const p = v.root.position;
      const k = v.root.scale.x; // bigger cannon for bigger shots (cannonScale, render3d.js)
      if (Math.random() < 0.12)
        puff(r, p.x + rand(-4, 4) * k, 22 * k, p.z + rand(-4, 4) * k, {
          vy: rand(0.03, 0.05),
          size: rand(4, 7) * k,
          grow: 2.2,
          life: 1400,
          alpha: 0.35,
          color: CANNON_SMOKE,
        });
      if (Math.random() < 0.18)
        puff(r, p.x + rand(-6, 6) * k, 18 * k, p.z + rand(-6, 6) * k, {
          vy: rand(0.03, 0.06),
          size: rand(1.2, 2.2),
          grow: 0,
          life: 700,
          alpha: 1,
          add: true,
          color: CANNON_EMBERS[Math.random() < 0.5 ? 0 : 1],
        });
    };
  } else {
    // ice crystals around the dome and a frosty ring (merged: 1 draw call)
    if (!kit.crystalGeo) {
      const cr = new THREE.Group();
      for (let i = 0; i < 6; i++) {
        const a = (i / 6) * TAU + 0.3;
        const c = add(cr, g.cone7, kit.ice, Math.cos(a) * 13, 12, Math.sin(a) * 13, 2.2, 7 + (i % 3) * 2, 2.2);
        c.rotation.z = -Math.cos(a) * 0.5;
        c.rotation.x = Math.sin(a) * 0.5;
      }
      const ring = add(cr, new THREE.TorusGeometry(1, 0.12, 6, 32), kit.ice, 0, 8.6, 0, 17.4, 17.4, 17.4, false); // frosty ring
      ring.rotation.x = Math.PI / 2;
      kit.crystalGeo = mergeStatic(cr)[0].geometry;
    }
    const crystals = new THREE.Mesh(kit.crystalGeo, kit.ice);
    crystals.castShadow = true;
    v.root.add(crystals);
    const cold = glowSprite(kit, '#9fdcff', 26, 0.35);
    cold.position.y = 15;
    v.root.add(cold);
    v.tick = (r) => {
      const p = v.root.position;
      const k = v.root.scale.x;
      if (Math.random() < 0.1)
        puff(r, p.x + rand(-8, 8) * k, 14 * k, p.z + rand(-8, 8) * k, {
          vx: rand(-0.02, 0.02),
          vz: rand(-0.02, 0.02),
          vy: 0.012,
          size: rand(3, 5),
          grow: 1.5,
          life: 1200,
          alpha: 0.22,
          color: FROST,
        });
    };
  }
}

// ── BALLS: powder behind snowballs; fireballs fly clean (no smoke trail: the steam comes when they
// touch the snow or the snowman, see Renderer3D) ─────────────
export function ballFx(r, b, fire) {
  if (!fire && Math.random() < 0.08) puff(r, b.x, 3, b.y, { vy: 0.01, size: rand(2, 3.5), grow: 1.2, life: 420, alpha: 0.6, color: POWDER });
}
/** A fireball dies on the snow: a hiss of steam and a few embers. */
export function fireFizzle(r, x, z, s) {
  for (let i = 0; i < 5; i++)
    puff(r, x + rand(-4, 4) * s, 3 + rand(0, 3), z + rand(-4, 4) * s, {
      vx: rand(-0.015, 0.015),
      vz: rand(-0.015, 0.015),
      vy: rand(0.025, 0.05),
      size: rand(4, 7) * (0.6 + s),
      grow: 2.2,
      life: rand(900, 1400),
      alpha: 0.5,
      color: [0.9, 0.93, 0.97],
    });
  for (let i = 0; i < 4; i++)
    r.fx.length < 1300 &&
      r.fx.push({
        x,
        y: 4,
        z,
        vx: rand(-0.06, 0.06),
        vz: rand(-0.06, 0.06),
        vy: rand(0.03, 0.07),
        age: 0,
        life: rand(250, 450),
        size: rand(1, 2),
        color: [1, 0.55, 0.1],
        add: true,
        drag: 0.93,
        grow: 0,
        alpha: 1,
      });
}
export function snowballMaterial(kit) {
  if (kit.snowballMat) return kit.snowballMat;
  kit.snowballMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.55,
    normalMap: kit.snowTex.normal,
    normalScale: new THREE.Vector2(0.9, 0.9),
    emissive: 0x4b6a99,
    emissiveIntensity: 0.08,
  });
  if (kit.contrast) snowGradient(kit.snowballMat, { cy: 0, from: -1, to: 0.9 });
  return kit.snowballMat;
}

/** #83 (contrast white on white): a soft vertical gradient on a snow shape, ice blue at its bottom
 *  (#cfe2f7) to white at its top, so a snowball or the snowman's body reads apart from the snow it
 *  sits on. Computed in the vertex shader from the world height relative to the shape's centre
 *  (local point (0, cy, 0)), in units of its scale: it keeps « down » down while it rolls, and
 *  survives the merges of the snowman (no vertex colours, which mergeGeos drops). One varying, one
 *  mix per pixel. Chains with the material's own onBeforeCompile. */
const GRAD_LO = new THREE.Color('#cfe2f7'); // linear values (colour management on)
export function snowGradient(mat, { cy = 0, from = -1, to = 0.5 }) {
  const prev = mat.onBeforeCompile;
  const prevKey = mat.customProgramCacheKey();
  const f = (v) => v.toFixed(4);
  mat.onBeforeCompile = (s, r) => {
    prev.call(mat, s, r);
    s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nvarying float vSnowH;').replace(
      '#include <project_vertex>',
      `#include <project_vertex>
      {
        mat4 gm = modelMatrix;
        #ifdef USE_INSTANCING
          gm = modelMatrix * instanceMatrix;
        #endif
        float gy = (gm * vec4(transformed, 1.0)).y - (gm * vec4(0.0, ${f(cy)}, 0.0, 1.0)).y;
        vSnowH = gy / max(length(gm[1].xyz), 1e-5);
      }`,
    );
    s.fragmentShader = s.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying float vSnowH;')
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>\ndiffuseColor.rgb *= mix(vec3(${f(GRAD_LO.r)}, ${f(GRAD_LO.g)}, ${f(GRAD_LO.b)}), vec3(1.0), smoothstep(${f(from)}, ${f(to)}, vSnowH));`,
      );
  };
  mat.customProgramCacheKey = () => `${prevKey}|grad${cy},${from},${to}`;
  mat.needsUpdate = true;
  return mat;
}

// ── WATER & ICE: flowing river with foam and ice floes; lake ice with depth, cracks, drifts, sheen ──
function crackTex() {
  return (tex.crack ||= canvasTex(512, (c, n) => {
    const g = c.createRadialGradient(n * 0.4, n * 0.5, 10, n / 2, n / 2, n * 0.8);
    g.addColorStop(0, '#9fdcf7');
    g.addColorStop(1, '#5fb4e4');
    c.fillStyle = g;
    c.fillRect(0, 0, n, n);
    c.drawImage(
      noiseCanvas(128, 'ice-depth', (v) => (v > 0.5 ? [255, 255, 255, (v - 0.5) * 0.6] : [20, 70, 130, (0.5 - v) * 0.35])),
      0,
      0,
      n,
      n,
    );
    // cracks: white lines with a dark twin (depth)
    for (let k = 0; k < 18; k++) {
      let x = Math.random() * n;
      let y = Math.random() * n;
      const pts = [[x, y]];
      for (let j = 0; j < 7; j++) pts.push([(x += rand(-50, 50)), (y += rand(-50, 50))]);
      for (const [col, w, o] of [
        ['rgba(30,80,140,0.35)', 2.5, 1.5],
        ['rgba(255,255,255,0.85)', 1.2, 0],
      ]) {
        c.strokeStyle = col;
        c.lineWidth = w;
        c.beginPath();
        pts.forEach(([a, b], i) => (i ? c.lineTo(a + o, b + o) : c.moveTo(a + o, b + o)));
        c.stroke();
      }
    }
    // trapped bubbles
    for (let i = 0; i < 160; i++) {
      c.fillStyle = `rgba(255,255,255,${rand(0.3, 0.8)})`;
      c.beginPath();
      c.arc(Math.random() * n, Math.random() * n, rand(0.8, 2.4), 0, TAU);
      c.fill();
    }
  }));
}
function driftTex() {
  return (tex.drift ||= canvasTex(256, (c, n) => {
    c.drawImage(
      noiseCanvas(64, 'drift', (v) => [246, 250, 255, Math.max(0, Math.min(1, (v - 0.62) * 6)) * 0.9]),
      0,
      0,
      n,
      n,
    );
  }));
}
/** Small canvas of tileable noise mapped to colours (drawn scaled up, smoothed: no blocks). */
function noiseCanvas(N, seed, f) {
  const h = noiseField(N, 4, seed);
  const c = document.createElement('canvas');
  c.width = c.height = N;
  const ctx = c.getContext('2d');
  const img = ctx.createImageData(N, N);
  for (let i = 0; i < N * N; i++) {
    const [r, g, b, a] = f(h[i]);
    img.data[i * 4] = r;
    img.data[i * 4 + 1] = g;
    img.data[i * 4 + 2] = b;
    img.data[i * 4 + 3] = Math.round(a * 255);
  }
  ctx.putImageData(img, 0, 0);
  return c;
}
/** Fresnel-like sky sheen added to a standard material (cheap fake reflection). */
function sheen(mat, col, k, extra = '') {
  mat.onBeforeCompile = (s) => {
    s.fragmentShader = s.fragmentShader.replace(
      '#include <opaque_fragment>',
      `{ float fr = pow(1.0 - clamp(dot(normalize(vViewPosition), normal), 0.0, 1.0), 2.5);
         outgoingLight += vec3(${col}) * (fr * ${k.toFixed(2)} + 0.04); }
       ${extra}
       #include <opaque_fragment>`,
    );
  };
  mat.customProgramCacheKey = () => 'sheen' + col + k;
  return mat;
}
export function buildLake2(kit, z, root) {
  const g = kit.geo;
  const h = z.y1 - z.y0;
  const cy = (z.y0 + z.y1) / 2;
  const LEN = 2200;
  const iceMap = texCopy(crackTex());
  iceMap.repeat.set(LEN / 420, h / 420);
  const ice = add(
    root,
    g.plane,
    sheen(new THREE.MeshStandardMaterial({ map: iceMap, roughness: 0.12, metalness: 0.05 }), '0.75, 0.9, 1.0', 0.5),
    W / 2,
    0.3,
    cy,
    LEN,
    1,
    h,
    false,
  );
  ice.receiveShadow = true;
  const dm = texCopy(driftTex());
  dm.repeat.set(LEN / 380, h / 380);
  dm.offset.set(0.37, 0.11);
  const drift = add(
    root,
    g.plane,
    new THREE.MeshStandardMaterial({ map: dm, transparent: true, depthWrite: false, roughness: 0.8 }),
    W / 2,
    0.5,
    cy,
    LEN,
    1,
    h,
    false,
  );
  drift.receiveShadow = true;
  // snowy banks: soft berms along both shores
  for (const s of [-1, 1]) add(root, g.sphere, kit.snowSmooth, W / 2, -2.5, cy + s * (h / 2 + 2), LEN / 2, 5, 9, false).receiveShadow = true;
}
// ── RIVER COURSE (rules ≥ 22): ribbons that follow the winding banks ──
/** Rows of a ribbon across a river: bank (-1 top, 1 bottom), off (outwards from that bank), y, v. */
export const RIVER_WATER = [
  { bank: -1, off: 0, y: 0, v: 0 },
  { bank: 1, off: 0, y: 0, v: 1 },
];
const BANK_ROWS = (bank) => {
  const rows = [
    { off: 10, y: 0.2 },
    { off: 3, y: 1.7 },
    { off: -4, y: 0.5 },
  ].map((r) => ({ bank, ...r, v: 0 }));
  return bank < 0 ? rows : rows.reverse(); // always from the far (top) side to the near side
};

/** A ribbon geometry along a river from x0 to x1 (absolute coordinates; uv.x along, uv.y from rows). */
/** The same, in small steps (for the build jobs, jobs.js). */
export function* riverStripSteps(z, x0, x1, rows, step = 10) {
  const n = Math.ceil((x1 - x0) / step);
  const pos = new Float32Array((n + 1) * rows.length * 3);
  const uv = new Float32Array((n + 1) * rows.length * 2);
  const idx = [];
  const R = rows.length;
  for (let i = 0; i <= n; i++) {
    if (i % 56 === 55) yield;
    const x = x0 + ((x1 - x0) * i) / n;
    const e = riverEdges(z, x);
    rows.forEach((r, k) => {
      const q = i * R + k;
      pos.set([x, r.y, e[r.bank < 0 ? 0 : 1] + r.bank * r.off], q * 3);
      uv.set([i / n, r.v], q * 2);
    });
    if (i)
      for (let k = 0; k < R - 1; k++) {
        const a = (i - 1) * R + k;
        const b = i * R + k;
        idx.push(a, a + 1, b, a + 1, b + 1, b);
      }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  return geo;
}

/** Where a bridge's deck sits across a winding river: [centre z, depth, shear]. Retour 47: the deck stays
 *  square to the track (shear always 0, its ends level across), long enough to cover the water over its
 *  whole width (the farthest bank under it), a little longer than the water on each side (the sim only
 *  checks the x range). */
export function bridgeSpan(z, b) {
  if (!z.shape) return [(z.y0 + z.y1) / 2, z.y1 - z.y0, 0];
  let lo = Infinity,
    hi = -Infinity;
  for (let x = b.x - b.w / 2 - 6; x <= b.x + b.w / 2 + 6; x += 2) {
    const [a, c] = riverEdges(z, x);
    lo = Math.min(lo, a);
    hi = Math.max(hi, c);
  }
  return [(lo + hi) / 2, hi - lo + 8, 0];
}
/** Retour 47: a soft shadow on the water under a bridge (darker in the middle, fading out on both sides,
 *  a little offset away from the sun), for contrast between the deck and the water. */
export function bridgeShade(kit, root, b, bz, bd) {
  kit.bridgeShade ||= new THREE.MeshBasicMaterial({
    map: canvasTex(
      64,
      (c, n) => {
        const gx = c.createLinearGradient(0, 0, n, 0);
        gx.addColorStop(0, 'rgba(8,22,40,0)');
        gx.addColorStop(0.2, 'rgba(6,18,34,0.72)');
        gx.addColorStop(0.8, 'rgba(6,18,34,0.72)');
        gx.addColorStop(1, 'rgba(8,22,40,0)');
        c.fillStyle = gx;
        c.fillRect(0, 0, n, n);
      },
      { repeat: false },
    ),
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
  });
  const m = new THREE.Mesh(kit.geo.plane, kit.bridgeShade);
  m.scale.set(b.w + 36, 1, Math.max(8, bd - 8)); // over the water only (bd: the water + 4 on each side)
  m.position.set(b.x + 3, 0.7, bz);
  m.renderOrder = 1;
  root.add(m);
  return m;
}

/** A group whose children (placed in world coordinates) are sheared like the bridge deck. */
export function bridgeGroup(b, bz, shear) {
  const grp = new THREE.Group();
  if (shear) {
    grp.matrixAutoUpdate = false;
    const sh = new THREE.Matrix4().makeShear(0, shear, 0, 0, 0, 0); // z += shear · x (three: xy, xz, yx, yz, zx, zy)
    grp.matrix = new THREE.Matrix4()
      .makeTranslation(b.x, 0, bz)
      .multiply(sh)
      .multiply(new THREE.Matrix4().makeTranslation(-b.x, 0, -bz));
  }
  return grp;
}

/** The snowy banks along a winding river, and its island (a snowy mound with a little pine). */
export function* riverBanksSteps(kit, z, root, len, pine) {
  for (const bank of [-1, 1]) {
    yield;
    const m = new THREE.Mesh(yield* riverStripSteps(z, W / 2 - len / 2, W / 2 + len / 2, BANK_ROWS(bank)), kit.snowSmooth);
    m.receiveShadow = true;
    root.add(m);
  }
  const il = z.island;
  if (!il) return;
  yield;
  const mound = add(root, kit.geo.sphere, kit.snowSmooth, il.x, -1.5, il.y, il.rx + 3, 7, il.ry + 3);
  mound.receiveShadow = true;
  const rock = std('#6f7782', { roughness: 0.9 });
  add(root, kit.geo.sphere, rock, il.x - il.rx * 0.45, 2, il.y + il.ry * 0.5, 5, 3.5, 4);
  add(root, kit.geo.sphere, rock, il.x + il.rx * 0.6, 1.5, il.y - il.ry * 0.3, 3.5, 2.5, 3);
  const { g: tree } = pine(9);
  tree.position.set(il.x + il.rx * 0.1, 4, il.y - il.ry * 0.15);
  root.add(tree);
}

/** A river (its water mesh), in small steps. */
export function* buildRiver2Steps(kit, z, root, v, timeU) {
  const g = kit.geo;
  const h = z.y1 - z.y0;
  const cy = (z.y0 + z.y1) / 2;
  const LEN = 2200;
  const n1 = texCopy(kit.snowTex.normal);
  n1.repeat.set(LEN / 60, h / 60);
  const mat = new THREE.MeshStandardMaterial({ color: 0x2f7fb8, roughness: 0.06, metalness: 0.15, normalMap: n1, normalScale: new THREE.Vector2(0.55, 0.55) });
  mat.onBeforeCompile = (s) => {
    s.uniforms.uFlow = timeU;
    s.vertexShader = s.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec2 vRUv;')
      .replace('#include <uv_vertex>', '#include <uv_vertex>\nvRUv = uv;');
    s.fragmentShader = s.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform float uFlow; varying vec2 vRUv;')
      // two normal layers flowing at different speeds
      .replace(
        '#include <normal_fragment_maps>',
        `vec3 mapN = texture2D(normalMap, vNormalMapUv + vec2(uFlow * ${0.05 * (z.flow || 1)}, 0.0)).xyz * 2.0 - 1.0;
         vec3 mapN2 = texture2D(normalMap, vNormalMapUv * 0.63 + vec2(uFlow * ${0.031 * (z.flow || 1)}, 0.37)).xyz * 2.0 - 1.0;
         mapN = normalize(vec3((mapN.xy + mapN2.xy) * normalScale, 1.0));
         normal = normalize(tbn * mapN);`,
      )
      .replace(
        '#include <map_fragment>',
        `#include <map_fragment>
         float across = abs(vRUv.y - 0.5) * 2.0;                   // 0 centre, 1 banks
         diffuseColor.rgb = mix(vec3(0.03, 0.2, 0.38), vec3(0.2, 0.55, 0.74), smoothstep(0.15, 0.95, across));
         float fn = sin(vRUv.x * 900.0 + uFlow * ${3 * (z.flow || 1)}.0 + sin(vRUv.y * 40.0) * 2.0) * 0.5 + 0.5;
         float foam = smoothstep(0.72, 0.98, across + fn * 0.12);
         diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.95, 0.98, 1.0), foam);`,
      )
      .replace(
        '#include <opaque_fragment>',
        `{ float fr = pow(1.0 - clamp(dot(normalize(vViewPosition), normal), 0.0, 1.0), 2.5);
           outgoingLight += vec3(0.6, 0.8, 1.0) * fr * 0.35; }
         #include <opaque_fragment>`,
      );
  };
  mat.customProgramCacheKey = () => 'river2' + (z.flow || 1);
  let water;
  if (z.shape) {
    water = add(root, yield* riverStripSteps(z, W / 2 - LEN / 2, W / 2 + LEN / 2, RIVER_WATER), mat, 0, 0.2, 0, 1, 1, 1, false);
    yield* riverBanksSteps(kit, z, root, LEN, (r) => pineMesh2(kit, r, timeU));
  } else {
    water = add(root, g.plane, mat, W / 2, 0.2, cy, LEN, 1, h, false);
    // overhanging snowy banks
    for (const s of [-1, 1]) add(root, slab(LEN, 10, 4, 4, 2), kit.snowSmooth, W / 2, -0.6, cy + s * (h / 2 + 1), 1, 1, 1, false).receiveShadow = true;
  }
  water.receiveShadow = true;
  yield;
  // drifting ice floes
  // (seeded by the river and drifting with the world clock: the same floes at the same place on every device)
  const fr = rngInt(hashStr('floes|' + z.id + '|' + z.y0));
  const frand = (a, b) => a + fr() * (b - a);
  const floeGeo = new THREE.CircleGeometry(1, 7).rotateX(-Math.PI / 2);
  const pa = floeGeo.attributes.position;
  for (let i = 1; i < pa.count; i++) pa.setXYZ(i, pa.getX(i) * frand(0.7, 1.15), 0, pa.getZ(i) * frand(0.7, 1.15));
  const floeM = std('#f2f9ff', { roughness: 0.3, emissive: 0x6fb0e0, emissiveIntensity: 0.12 });
  v.floes = Array.from({ length: 9 }, (_, i) => {
    const dz = frand(-0.28, 0.28);
    const m = add(root, floeGeo, floeM, 0, 0.9, cy + dz * h, frand(4, 9), 1, frand(3, 6), false);
    return { m, x0: -400 + i * 130 + frand(0, 60), sp: frand(0.018, 0.03) * (z.flow || 1), dz, a0: fr() * TAU };
  });
  v.tick = (r, _tr, time) => {
    for (const f of v.floes) {
      f.m.position.x = ((((f.x0 + time * f.sp) % 1200) + 1200) % 1200) - 440;
      if (z.shape) {
        const [a, c] = riverEdges(z, f.m.position.x);
        f.m.position.z = (a + c) / 2 + f.dz * (c - a);
      }
      f.m.rotation.y = f.a0 + ((time * 0.000024) % TAU); // (was +0.0004 a frame)
    }
  };
  return water;
}

// ── SLED RUN: visually curved concave half-pipe trough (straight sides, no lateral oscillation) ──
const TROUGH_HW = (W - 22) / 2; // 149: half-width of the concave snow trough
const TROUGH_RISE = 22; // height rise from flat-ish center to curved outer banks
const smooth01 = (t) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));

/** Visual Y height of the concave sled trough at world (x, y). Pure, 0 outside or on legacy curved runs. */
export function sledTroughY(z, x, y) {
  if (!z || z.kind !== 'sled' || z.curve) return 0;
  const span = Math.max(1, z.y1 - z.y0);
  const v = clamp01((z.y1 - y) / span);
  const ramp = smooth01(v / 0.11) * smooth01((1 - v) / 0.11);
  if (ramp <= 0) return 0;
  const u = Math.max(-1, Math.min(1, (x - W / 2) / TROUGH_HW));
  const u2 = u * u;
  return ramp * TROUGH_RISE * (0.48 * u2 + 0.52 * u2 * u2);
}

/** Visual roll angle (rad) matching the concave sled trough slope at world (x, y). */
export function sledTroughBank(z, x, y) {
  if (!z || z.kind !== 'sled' || z.curve) return 0;
  const span = Math.max(1, z.y1 - z.y0);
  const v = clamp01((z.y1 - y) / span);
  const ramp = smooth01(v / 0.11) * smooth01((1 - v) / 0.11);
  if (ramp <= 0) return 0;
  const u = Math.max(-1, Math.min(1, (x - W / 2) / TROUGH_HW));
  const slope = ((ramp * TROUGH_RISE) / TROUGH_HW) * (0.96 * u + 2.08 * u * u * u);
  return -Math.max(-0.28, Math.min(0.28, Math.atan(slope)));
}

export function buildSled2(kit, z, root, v) {
  const g = kit.geo;
  const h = z.y1 - z.y0;
  const cy = (z.y0 + z.y1) / 2;
  // retour 28: the same snow as everywhere, with the grooves of sleds that went down before
  kit.sledMat ||= new THREE.MeshStandardMaterial({
    map: sledTex(),
    roughness: 0.8,
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
  });
  if (z.curve) {
    // Legacy rules 36..38 replay only
    const hw = sledHalfW(z);
    const segs = Math.max(16, Math.round(h / 24));
    const tg = new THREE.PlaneGeometry(hw * 2 + 8, h, 2, segs);
    tg.rotateX(-Math.PI / 2);
    const tp = tg.attributes.position;
    for (let i = 0; i < tp.count; i++) tp.setX(i, tp.getX(i) + sledCenterX(z, cy + tp.getZ(i)));
    tg.computeVertexNormals();
    const track = new THREE.Mesh(tg, kit.sledMat);
    track.position.set(0, 0.3, cy);
    track.receiveShadow = true;
    track.userData.ownGeo = true;
    root.add(track);
  } else {
    // Concave U-shaped / half-pipe snow-ice trough: straight parallel sides, gently curved cross-section
    const segZ = Math.max(10, Math.round(h / 36));
    const segX = 18;
    const tg = new THREE.PlaneGeometry(TROUGH_HW * 2, h, segX, segZ);
    tg.rotateX(-Math.PI / 2);
    const tp = tg.attributes.position;
    const cols = new Float32Array(tp.count * 3);
    for (let i = 0; i < tp.count; i++) {
      const vx = tp.getX(i);
      const vz = tp.getZ(i);
      const xw = W / 2 + vx;
      const yw = cy + vz;
      const ty = sledTroughY(z, xw, yw);
      tp.setY(i, 0.25 + ty);
      const a = Math.min(1, Math.abs(vx) / TROUGH_HW);
      const v = clamp01((z.y1 - yw) / Math.max(1, h));
      const ramp = smooth01(v / 0.11) * smooth01((1 - v) / 0.11);
      // Richer icy glacial-blue trough center fading smoothly to crisp snow on the raised curved banks
      const t = a * a;
      const ice = (1 - t) * ramp;
      const shade = Math.sin(a * Math.PI) * 0.05 * ramp; // subtle concave curve shading along the mid-slopes
      cols[i * 3] = 0.99 - 0.25 * ice - shade;
      cols[i * 3 + 1] = 1.0 - 0.13 * ice - shade * 0.6;
      cols[i * 3 + 2] = 1.0 - 0.01 * ice;
    }
    tg.setAttribute('color', new THREE.BufferAttribute(cols, 3));
    tg.computeVertexNormals();
    kit.sledTroughMat ||= new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.42, metalness: 0.08 });
    const trough = new THREE.Mesh(tg, kit.sledTroughMat);
    trough.position.set(W / 2, 0, cy);
    trough.receiveShadow = true;
    trough.userData.ownGeo = true;
    root.add(trough);

    // Runner grooves hugging the concave surface
    const gg = new THREE.PlaneGeometry(TROUGH_HW * 2 - 14, h, 12, segZ);
    gg.rotateX(-Math.PI / 2);
    const gp = gg.attributes.position;
    for (let i = 0; i < gp.count; i++) {
      const xw = W / 2 + gp.getX(i);
      const yw = cy + gp.getZ(i);
      gp.setY(i, 0.48 + sledTroughY(z, xw, yw));
    }
    gg.computeVertexNormals();
    const grooves = new THREE.Mesh(gg, kit.sledMat);
    grooves.position.set(W / 2, 0, cy);
    grooves.receiveShadow = true;
    grooves.userData.ownGeo = true;
    root.add(grooves);
  }
  sledWalls(kit, z, root);
  v.gates = [];
  (z.gates || []).forEach((gt, k) => {
    const col = k % 2 ? '#2f6fdf' : '#e63946';
    const flagMat = new THREE.MeshStandardMaterial({ color: col, emissive: col, emissiveIntensity: 0.35, side: THREE.DoubleSide, roughness: 0.6 });
    const poleM = std('#ffffff', { map: stripes([col, '#ffffff'], 8), roughness: 0.4 });
    for (const sx of [-1, 1]) {
      const px = gt.x + (sx * gt.gap) / 2;
      const by = sledTroughY(z, px, gt.y);
      add(root, g.cyl, poleM, px, by + 20, gt.y, 2.4, 40, 2.4);
      const flag = add(root, new THREE.PlaneGeometry(18, 13, 6, 1), flagMat, px + sx * 9, by + 33, gt.y, 1, 1, 1);
      const p = flag.geometry.attributes.position;
      for (let i = 0; i < p.count; i++) p.setZ(i, Math.sin(p.getX(i) * 0.4) * 1.5);
      flag.geometry.computeVertexNormals();
      add(root, g.sphereLo, kit.snowSmooth, px, by + 0.5, gt.y + 3, 6, 2.2, 5, false);
    }
    v.gates.push({ id: gt.id, flagMat });
  });
}

// retour #28: wall height (x the 9 of a plain berm) at the entrance of the run and at its far end
const WALL_TOP = 3.4;
const WALL_LOW = 0.9;

/** Bobsleigh channel walls of the sled run:
 *  - Current rules (no z.curve): straight parallel snow banks continuing the concave U-trough smoothly
 *    into a rounded snowy crest on each side, with red (left) / blue (right) padding strips hugging the
 *    inner curve. Zero lateral oscillation.
 *  - Legacy rules 36..38 (z.curve): oscillating S-curve walls kept for historical replay fidelity. */
export function sledWalls(kit, z, root) {
  const h = z.y1 - z.y0;
  const cy = (z.y0 + z.y1) / 2;
  const L = h + 20;
  if (z.curve) {
    // Legacy rules 36..38 replay only
    const hw = sledHalfW(z);
    const segs = Math.max(20, Math.round(L / 18));
    const curveGeo = (geo, s) => {
      const p = geo.attributes.position;
      for (let i = 0; i < p.count; i++) {
        const yw = cy + p.getZ(i);
        p.setX(i, p.getX(i) + sledCenterX(z, yw) + s * (hw + 8));
      }
      geo.computeVertexNormals();
      return geo;
    };
    for (const s of [-1, 1]) {
      const inn = -s;
      const wg = curveGeo(new THREE.BoxGeometry(16, 15, L, 2, 1, segs).translate(0, 6.5, 0), s);
      const wall = new THREE.Mesh(wg, kit.snowSmooth);
      wall.position.set(0, 0, cy);
      wall.castShadow = true;
      wall.receiveShadow = true;
      wall.userData.ownGeo = true;
      root.add(wall);
      const sg = curveGeo(new THREE.BoxGeometry(1.4, 5, h, 1, 1, segs).translate(8.4 * inn, 7, 0), s);
      const strip = new THREE.Mesh(sg, std(s < 0 ? '#e63946' : '#2f6fdf', { roughness: 0.6 }));
      strip.position.set(0, 0, cy);
      strip.userData.ownGeo = true;
      root.add(strip);
    }
    return;
  }
  // Smooth straight-sided concave snow banks continuing the trough lip upward and outward
  const segZ = Math.max(12, Math.round(L / 28));
  // Cross-section profile from inner trough edge (dx=0) to outer snow (dx=26): [dx, yFrac]
  const prof = [
    [0, 0.52],
    [4, 0.72],
    [9, 0.94],
    [13, 1.0],
    [18, 0.76],
    [23, 0.34],
    [27, -0.04],
  ];
  for (const s of [-1, 1]) {
    const pos = [];
    const idx = [];
    const np = prof.length;
    for (let iz = 0; iz <= segZ; iz++) {
      const fz = iz / segZ; // 0 at far end (y0 - 10), 1 at entrance (y1 + 10)
      const zl = (fz - 0.5) * L;
      const yw = cy + zl;
      const v = clamp01((z.y1 - yw) / Math.max(1, h));
      const ramp = smooth01(v / 0.11) * smooth01((1 - v) / 0.11);
      // Gentle downhill perspective taper (taller at entrance, lower at far end)
      const crestH = (20 + 13 * fz) * (0.28 + 0.72 * ramp);
      for (let ip = 0; ip < np; ip++) {
        const [dx, yf] = prof[ip];
        const x = W / 2 + s * (TROUGH_HW - 2 + dx);
        const y = yf < 0 ? -1 : Math.max(0, yf * crestH);
        pos.push(x, y, zl);
      }
      if (iz > 0) {
        const a0 = (iz - 1) * np;
        const b0 = iz * np;
        for (let ip = 0; ip < np - 1; ip++) {
          if (s > 0) idx.push(a0 + ip, b0 + ip, a0 + ip + 1, a0 + ip + 1, b0 + ip, b0 + ip + 1);
          else idx.push(a0 + ip, a0 + ip + 1, b0 + ip, a0 + ip + 1, b0 + ip + 1, b0 + ip);
        }
      }
    }
    const wg = new THREE.BufferGeometry();
    wg.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    wg.setIndex(idx);
    wg.computeVertexNormals();
    const wall = new THREE.Mesh(wg, kit.snowSmooth);
    wall.position.set(0, 0, cy);
    wall.castShadow = true;
    wall.receiveShadow = true;
    wall.userData.ownGeo = true;
    root.add(wall);

    // Sleek red/blue safety padding ribbon hugging the inner concave face of the bank (inset from ends so it never pokes out)
    const sPos = [];
    const sIdx = [];
    const sLen = Math.max(40, h - 24);
    const sSegZ = Math.max(10, Math.round(sLen / 28));
    for (let iz = 0; iz <= sSegZ; iz++) {
      const fz = iz / sSegZ;
      const zl = (fz - 0.5) * sLen;
      const yw = cy + zl;
      const v = clamp01((z.y1 - yw) / Math.max(1, h));
      const ramp = smooth01(v / 0.11) * smooth01((1 - v) / 0.11);
      const crestH = (20 + 13 * fz) * (0.28 + 0.72 * ramp);
      const xLo = W / 2 + s * (TROUGH_HW - 2.2);
      const xHi = W / 2 + s * (TROUGH_HW + 2.2);
      const yLo = 0.55 * crestH;
      const yHi = 0.8 * crestH;
      sPos.push(xLo, yLo, zl, xHi, yHi, zl);
      if (iz > 0) {
        const a0 = (iz - 1) * 2;
        const b0 = iz * 2;
        if (s > 0) sIdx.push(a0, b0, a0 + 1, a0 + 1, b0, b0 + 1);
        else sIdx.push(a0, a0 + 1, b0, a0 + 1, b0 + 1, b0);
      }
    }
    const sg = new THREE.BufferGeometry();
    sg.setAttribute('position', new THREE.Float32BufferAttribute(sPos, 3));
    sg.setIndex(sIdx);
    sg.computeVertexNormals();
    const strip = new THREE.Mesh(sg, std(s < 0 ? '#e63946' : '#2f6fdf', { roughness: 0.55, side: THREE.DoubleSide }));
    strip.position.set(0, 0, cy);
    strip.userData.ownGeo = true;
    root.add(strip);
  }
}

function netTex() {
  return (tex.net ||= canvasTex(64, (c, n) => {
    c.clearRect(0, 0, n, n);
    c.strokeStyle = '#ff7a1a';
    c.lineWidth = 5;
    for (let k = -n; k < n * 2; k += 16) {
      c.beginPath();
      c.moveTo(k, 0);
      c.lineTo(k + n, n);
      c.moveTo(k + n, 0);
      c.lineTo(k, n);
      c.stroke();
    }
  }));
}
/** The hay bale's cylinder: the cylinder's own vertices and triangles, its two ends in one group (they
 *  share a material, and come one after the other in the index): one draw call for both ends, the same
 *  triangles drawn in the same order. */
function baleGeo(kit) {
  if (kit.baleGeo) return kit.baleGeo;
  const geo = kit.geo.cyl.clone();
  const [side, ...ends] = geo.groups;
  geo.clearGroups();
  geo.addGroup(side.start, side.count, 0);
  geo.addGroup(
    ends[0].start,
    ends.reduce((n, e) => n + e.count, 0),
    1,
  );
  return (kit.baleGeo = geo);
}
export function buildBarrier2(kit, b) {
  const g = kit.geo;
  const root = new THREE.Group();
  const rollers = [];
  root.position.set(b.x, 0, b.y);
  root.rotation.y = -(b.a || 0); // rules 22: a fence may stand at an angle
  if (b.kind === 'fence') {
    const t = texCopy(netTex());
    t.repeat.set(b.w / 22, 1.2);
    const geo = new THREE.PlaneGeometry(b.w, 20, 24, 2);
    const p = geo.attributes.position;
    const posts = Math.max(2, Math.round(b.w / 38) + 1);
    const span = b.w / (posts - 1);
    for (let i = 0; i < p.count; i++) {
      const x = p.getX(i) + b.w / 2;
      const f = (x % span) / span;
      const sag = Math.sin(f * Math.PI) * 3 * ((p.getY(i) + 10) / 20);
      p.setY(i, p.getY(i) - sag);
      p.setZ(i, Math.sin(f * Math.PI) * 1.2);
    }
    geo.computeVertexNormals();
    const net = add(
      root,
      geo,
      new THREE.MeshStandardMaterial({ map: t, alphaTest: 0.4, side: THREE.DoubleSide, roughness: 0.6, emissive: 0x501800, emissiveIntensity: 0.3 }),
      0,
      14,
      0,
      1,
      1,
      1,
    );
    void net;
    // one material for every post (they were one each, all alike): the posts of a fence merge into one draw call
    kit.fencePost ||= std('#ffffff', { map: woodTex(), roughness: 0.9 });
    for (let i = 0; i < posts; i++) {
      const x = -b.w / 2 + i * span;
      add(root, g.cyl, kit.fencePost, x, 14, 0, 2.2, 28, 2.2);
      add(root, g.sphereLo, kit.snowSmooth, x, 28.6, 0, 3, 2.2, 3, false);
    }
    // snow piled against the bottom and lying on the top edge
    add(root, g.sphere, kit.snowSmooth, 0, -1, 3, b.w / 2 + 6, 6, 9, false).receiveShadow = true;
    add(root, g.box, kit.snowSmooth, 0, 23.6, 0, b.w - 6, 1.2, 2.2, false);
  } else {
    kit.straw ||= std('#ffffff', {
      map: canvasTex(64, (c, n) => {
        c.fillStyle = '#e4b54c';
        c.fillRect(0, 0, n, n);
        for (let i = 0; i < 260; i++) {
          c.strokeStyle = `rgba(${Math.random() < 0.5 ? '255,226,140' : '160,110,30'},0.7)`;
          c.beginPath();
          const x = Math.random() * n;
          const y = Math.random() * n;
          c.moveTo(x, y);
          c.lineTo(x + rand(-6, 6), y + rand(-2, 2));
          c.stroke();
        }
      }),
      roughness: 0.95,
    });
    kit.strawEnd ||= std('#ffffff', {
      map: canvasTex(
        64,
        (c, n) => {
          c.fillStyle = '#d9a640';
          c.fillRect(0, 0, n, n);
          c.strokeStyle = 'rgba(140,95,25,0.8)';
          c.lineWidth = 1.5;
          c.beginPath();
          for (let a = 0; a < 40; a += 0.15) c.lineTo(n / 2 + Math.cos(a) * a * 0.8, n / 2 + Math.sin(a) * a * 0.8);
          c.stroke();
        },
        { repeat: false },
      ),
      roughness: 0.95,
    });
    const n = Math.max(1, Math.round(b.w / 30));
    const bw = b.w / n;
    for (let i = 0; i < n; i++) {
      const x = -b.w / 2 + bw * (i + 0.5);
      const r = Math.min(b.h, 30) / 2;
      const bale = new THREE.Mesh(baleGeo(kit), [kit.straw, kit.strawEnd]);
      bale.rotation.x = Math.PI / 2;
      bale.scale.set(r * 1.15, b.h, r * 1.15);
      bale.position.set(x, r * 1.15, 0);
      bale.castShadow = bale.receiveShadow = true;
      root.add(bale);
      rollers.push(bale); // rules ≥ 33 (retour 39): it rolls when pushed (render3d.js), kept out of the merge
      add(root, g.sphere, kit.snowSmooth, x, r * 2.1, 0, bw * 0.42, r * 0.4, b.h * 0.42);
    }
  }
  const blob = new THREE.Mesh(g.plane, kit.blob);
  blob.scale.set(b.w + 30, 1, b.h + 34);
  blob.position.set(4, 0.25, 6);
  root.add(blob);
  mergeStatic(root, new Set([blob, ...rollers]));
  return { root, blob, rollers };
}

// ── PICKUPS: a column of light, orbiting sparkles, a pulsing ring on the snow ──
export function upgradePickup(kit, v, color, kind) {
  const g = kit.geo;
  kit.pillarGeo ||= new THREE.CylinderGeometry(1, 1, 1, 20, 1, true).translate(0, 0.5, 0);
  const pillar = new THREE.Mesh(
    kit.pillarGeo,
    new THREE.MeshBasicMaterial({
      map: gradTex([
        [0, 'rgba(255,255,255,0.9)'],
        [0.35, 'rgba(255,255,255,0.25)'],
        [1, 'rgba(255,255,255,0)'],
      ]),
      color,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      forceSinglePass: true,
    }),
  );
  pillar.scale.set(7, 70, 7);
  pillar.visible = kind !== 'flake'; // flakes come in lines: the ring alone (same draw calls as before)
  v.root.add(pillar);
  v.halo.visible = false; // the pulsing ring and the pillar replace the flat glow disc on the snow
  v.halo = { material: {} };
  const ring = new THREE.Mesh(
    new THREE.RingGeometry(0.8, 1, 32).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.6, depthWrite: false, blending: THREE.AdditiveBlending }),
  );
  ring.position.y = 0.9;
  v.root.add(ring);
  const sparks = (kind === 'flake' ? [] : [0, 1, 2]).map(() => {
    // flakes come in lines: no sparkles (draw calls)
    const s = glowSprite(kit, color, 6, 1);
    v.root.add(s);
    return s;
  });
  v.tick = (time, ph) => {
    const k = (time * 0.0012 + ph) % 1;
    ring.scale.setScalar(8 + k * 16);
    ring.material.opacity = 0.7 * (1 - k);
    sparks.forEach((s, i) => {
      const a = time * 0.003 + (i * TAU) / 3 + ph;
      s.position.set(Math.cos(a) * 12, v.h + Math.sin(time * 0.004 + i) * 5, Math.sin(a) * 12);
    });
    pillar.material.opacity = 0.55 + Math.sin(time * 0.005 + ph) * 0.2;
  };
  void g;
}

// ── SNOWMAN: sparkling snow, knitted scarf ──
export function manSnowMaterial(kit) {
  if (kit.manSnow) return kit.manSnow;
  const n = kit.snowTex.normal.clone();
  n.repeat.set(3, 3);
  n.needsUpdate = true;
  kit.manSnow = new THREE.MeshStandardMaterial({ color: 0xfafcff, roughness: 0.5, normalMap: n, normalScale: new THREE.Vector2(0.6, 0.6) });
  // a soft blue « subsurface » in the shadows and a few glints
  kit.manSnow.onBeforeCompile = (s) => {
    s.fragmentShader = s.fragmentShader.replace(
      '#include <opaque_fragment>',
      `{ float fr = pow(1.0 - clamp(dot(normalize(vViewPosition), normal), 0.0, 1.0), 2.0);
         outgoingLight += vec3(0.35, 0.55, 0.9) * fr * 0.22;
         float gl = fract(sin(dot(floor(vNormalMapUv * 180.0), vec2(12.9898, 78.233))) * 43758.5453);
         outgoingLight += vec3(1.0) * step(0.985, gl) * 0.6; }
       #include <opaque_fragment>`,
    );
  };
  kit.manSnow.customProgramCacheKey = () => 'man-snow';
  if (kit.contrast) snowGradient(kit.manSnow, { cy: 0.95, from: -0.95, to: 0.85 }); // body centre: bottom blue, head white
  return kit.manSnow;
}
export function knitTex() {
  return (tex.knit ||= canvasTex(64, (c, n) => {
    c.fillStyle = '#ffffff';
    c.fillRect(0, 0, n, n);
    for (let x = 0; x < n; x += 8)
      for (let y = 0; y < n; y += 6) {
        c.fillStyle = 'rgba(0,0,0,0.18)';
        c.beginPath();
        c.ellipse(x + 2, y + 3, 1.6, 3, 0.5, 0, TAU);
        c.ellipse(x + 6, y + 3, 1.6, 3, -0.5, 0, TAU);
        c.fill();
      }
    c.fillStyle = 'rgba(255,255,255,0.35)';
    for (let y = 0; y < n; y += 16) c.fillRect(0, y, n, 4);
  }));
}

// ── SKY & LIGHT: time of day ─────────────────────────────────────────────
export const SKIES = {
  a: { name: 'golden', bg: '#f6e4c8', sun: '#ffc078', sunI: 3.0, sunDir: [-0.74, 0.3, -0.6], sky: '#c8d6f4', ground: '#c9c6d2', hemiI: 1.1, exposure: 1.3 },
  b: {
    name: 'blue',
    bg: '#3f5688',
    sun: '#9dbcff',
    sunI: 1.1,
    sunDir: [-0.5, 0.5, -0.7],
    sky: '#7d97d8',
    ground: '#3a4a7c',
    hemiI: 1.05,
    exposure: 1.45,
    night: true,
  },
  c: { name: 'crisp', bg: '#cfe5ff', sun: '#fff4e2', sunI: 2.7, sunDir: [-0.42, 0.62, -0.66], sky: '#8fb8ff', ground: '#6c88c8', hemiI: 1.0, exposure: 1.16 },
};

// ── POST: vignette + split-tone grade (after bloom, before the output transform) ──
export const GradeShader = {
  uniforms: { tDiffuse: { value: null }, uVig: { value: 0.32 }, uSat: { value: 1.1 } },
  vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
  fragmentShader: `
    uniform sampler2D tDiffuse; uniform float uVig; uniform float uSat; varying vec2 vUv;
    void main(){
      vec4 c = texture2D(tDiffuse, vUv);
      float l = dot(c.rgb, vec3(0.2126, 0.7152, 0.0722));
      c.rgb = mix(vec3(l), c.rgb, uSat);
      // cool shadows, warm highlights
      vec3 sh = vec3(0.9, 0.96, 1.12);
      vec3 hi = vec3(1.05, 1.0, 0.94);
      c.rgb *= mix(sh, hi, smoothstep(0.05, 0.9, l));
      vec2 d = vUv - 0.5;
      c.rgb *= 1.0 - uVig * smoothstep(0.25, 0.85, dot(d, d) * 2.2);
      gl_FragColor = c;
    }`,
};
