/*
 * Bonhomme: a snowman runner. https://github.com/gre/bonhomme
 * Copyright (C) 2014-2026 @greweb
 *
 * This program is free software: you can redistribute it and/or modify it under the terms of the
 * GNU General Public License as published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version. See LICENSE.
 */

// Perf study (study branch only, docs/STUDY.md): the experiments that can flip while the page runs. Each is a
// toggle of study-ab.js: qx=<name>:<value> for the whole page, qx=ab:<name> (with ?profil=1) to alternate it
// at each profiler window. Loaded by study-tools.js, so only with ?qx=; each is off unless its key is given.
//   progSort      the opaque draw list sorted by shader program, then by material (three: by material id alone,
//                 so materials sharing a program are not next to each other). Opaque draws write depth: the
//                 picture is the same. progSort:2 the same order (kept as a second state for a cycle).
//   blobFirst     the blob and contact shadows (flat on the snow, no depth write) drawn before every other
//                 see-through thing: one run of their program instead of several between other draws
//   tpBands       the see-through list in three bands: 0 what lies flat on the ground without writing depth
//                 (markings, blobs, lines: nothing see-through is ever under them), by program and material;
//                 1 the rest, back to front as three does; 2 additive without depth write (halos, glints,
//                 sparks: additions commute), by program and material. Where two ground decals overlap their
//                 order is now fixed, and a halo is added over a flake in front of it. Wins over blobFirst.
//   mwDirty       Object3D.updateMatrixWorld composes the local matrix only when position, quaternion or
//                 scale changed since it last did (three: at every frame, for every object)
//   fogStep:<s>   scene.fog near / far kept on a geometric grid of step s (0.02: 2 %): a camera breath that
//                 moves them by less uploads nothing (the two fog uniforms of every program, every frame)
//   leanFx        the particle and snowflake loops written straight into the typed arrays (no iterator, no
//                 destructuring, no 9-argument call per point): the same values, the same picture
//   jobSlice      build jobs in smaller steps (study.js SF.jobSlice: decor.js rocks at low, fall-markers.js);
//                 what is built is the same. Jobs already started keep the steps they were made with.
//   upMerge       an instance / point attribute whose first n items did not change since they were last sent
//                 is not sent again (fleets.js sendFirst, study.js SF.send): no bufferSubData for cars, balls,
//                 flakes fleets, splashes that stand still (a frozen frame: almost none left)
import * as THREE from '../../vendor/three/three.module.min.js';
import { registerToggle } from './study-ab.js';
import { twinOf } from './instanced.js';
import { SF } from './study.js';
import { W } from '../sim/sim.js';

/** (material) → its program's id + 1 (0 before its first draw), read once per render call (a material may
 *  change program between two frames: other lights, another quality). */
function programKeyOf(gl) {
  const props = gl.properties;
  const info = gl.info.render;
  return (m) => {
    if (m._spf === info.frame) return m._spk;
    m._spf = info.frame;
    const p = props.get(m).currentProgram;
    return (m._spk = p ? p.id + 1 : 0);
  };
}

function opaqueByProgram(pk) {
  return (a, b) => {
    if (a.groupOrder !== b.groupOrder) return a.groupOrder - b.groupOrder;
    if (a.renderOrder !== b.renderOrder) return a.renderOrder - b.renderOrder;
    const ma = a.material;
    const mb = b.material;
    if (ma !== mb) {
      const pa = pk(ma);
      const pb = pk(mb);
      if (pa !== pb) return pa - pb;
      if (ma.id !== mb.id) return ma.id - mb.id;
    }
    if (a.materialVariant !== b.materialVariant) return a.materialVariant - b.materialVariant;
    if (a.z !== b.z) return a.z - b.z;
    return a.id - b.id;
  };
}

function blobsFirst(r) {
  // (marked once, the materials and their instanced twins; the mark stays, it costs nothing off)
  for (const k of ['blob', 'contact']) {
    const m = r.kit[k];
    if (m) m._blob = twinOf(m)._blob = true;
  }
  return (a, b) => {
    if (a.groupOrder !== b.groupOrder) return a.groupOrder - b.groupOrder;
    const ra = a.material._blob === true ? a.renderOrder - 1000 : a.renderOrder;
    const rb = b.material._blob === true ? b.renderOrder - 1000 : b.renderOrder;
    if (ra !== rb) return ra - rb;
    if (a.z !== b.z) return b.z - a.z;
    return a.id - b.id;
  };
}

const _box = new THREE.Box3();
const _m4 = new THREE.Matrix4();
/** The band of a see-through draw (see the top of this file); -1: cannot tell yet. */
function bandOf(o, m) {
  if (m.depthWrite) return 1;
  if (m.blending === THREE.AdditiveBlending) return 2;
  if (m.blending !== THREE.NormalBlending || !o.isMesh) return 1;
  const g = o.geometry;
  if (!g.boundingBox) g.computeBoundingBox();
  _m4.copy(o.matrixWorld);
  if (o.isInstancedMesh) {
    if (!o.count) return -1;
    o.getMatrixAt(0, _m4);
    _m4.premultiply(o.matrixWorld);
  }
  _box.copy(g.boundingBox).applyMatrix4(_m4);
  return _box.max.y - _box.min.y < 2.5 && _box.min.y < 6 ? 0 : 1; // flat, on the ground
}
function transparentByBand(pk) {
  const band = (it) => {
    const o = it.object;
    let b = o._stb;
    if (b === undefined || o._stbm !== it.material) {
      b = bandOf(o, it.material);
      if (b < 0) return 1;
      o._stb = b;
      o._stbm = it.material;
    }
    return b;
  };
  return (a, b) => {
    if (a.groupOrder !== b.groupOrder) return a.groupOrder - b.groupOrder;
    if (a.renderOrder !== b.renderOrder) return a.renderOrder - b.renderOrder;
    const ba = band(a);
    const bb = band(b);
    if (ba !== bb) return ba - bb;
    if (ba !== 1) {
      const ma = a.material;
      const mb = b.material;
      if (ma !== mb) {
        if (ba === 0 && ma.isMeshBasicMaterial !== mb.isMeshBasicMaterial) return ma.isMeshBasicMaterial ? 1 : -1; // the lit markings first
        const pa = pk(ma);
        const pb = pk(mb);
        if (pa !== pb) return pa - pb;
        if (ma.id !== mb.id) return ma.id - mb.id;
      }
    }
    if (a.z !== b.z) return b.z - a.z;
    return a.id - b.id;
  };
}

/** mwDirty: three's Object3D.updateMatrixWorld, the local matrix composed only when it moved. `gen`: the
 *  caches of an earlier "on" are not trusted (the object moved while off). */
function dirtyUpdate(gen) {
  return function updateMatrixWorld(force) {
    if (this.matrixAutoUpdate) {
      const p = this.position;
      const q = this.quaternion;
      const s = this.scale;
      let c = this._mwc;
      if (c === undefined) c = this._mwc = new Float64Array(11).fill(NaN);
      if (
        c[10] !== gen ||
        this.pivot != null ||
        c[0] !== p.x ||
        c[1] !== p.y ||
        c[2] !== p.z ||
        c[3] !== q._x ||
        c[4] !== q._y ||
        c[5] !== q._z ||
        c[6] !== q._w ||
        c[7] !== s.x ||
        c[8] !== s.y ||
        c[9] !== s.z
      ) {
        c[0] = p.x;
        c[1] = p.y;
        c[2] = p.z;
        c[3] = q._x;
        c[4] = q._y;
        c[5] = q._z;
        c[6] = q._w;
        c[7] = s.x;
        c[8] = s.y;
        c[9] = s.z;
        c[10] = gen;
        this.updateMatrix();
      }
    }
    if (this.matrixWorldNeedsUpdate || force) {
      if (this.matrixWorldAutoUpdate === true) {
        if (this.parent === null) this.matrixWorld.copy(this.matrix);
        else this.matrixWorld.multiplyMatrices(this.parent.matrixWorld, this.matrix);
      }
      this.matrixWorldNeedsUpdate = false;
      force = true;
    }
    const children = this.children;
    for (let i = 0, l = children.length; i < l; i++) children[i].updateMatrixWorld(force);
  };
}

/** fogStep: near / far of the scene's fog behind accessors that snap what is written to a geometric grid. */
function fogStepToggle(r) {
  const fog = r.scene.fog;
  const raw = { near: fog.near, far: fog.far }; // what the renderer wrote last
  return {
    name: 'fogStep',
    set(v) {
      for (const k of ['near', 'far']) {
        if (Object.getOwnPropertyDescriptor(fog, k)?.get) {
          delete fog[k];
          fog[k] = raw[k];
        }
      }
      if (v === false) return;
      const step = Math.log(1 + (typeof v === 'number' && v > 0 ? v : 0.02));
      const snap = (x) => (x > 0 ? Math.exp(Math.round(Math.log(x) / step) * step) : x);
      for (const k of ['near', 'far']) {
        raw[k] = fog[k];
        let cur = snap(raw[k]);
        Object.defineProperty(fog, k, { get: () => cur, set: (x) => void ((raw[k] = x), (cur = snap(x))), enumerable: true, configurable: true });
      }
    },
  };
}

/** leanFx: the renderer's #updateParticles (renderer.js), same values, written without per-point calls. */
function leanParticles(r) {
  return function (focusZ) {
    const fx = r.fx;
    const sp = r.sparks;
    const pu = r.puffs;
    let a = 0;
    let s = 0;
    for (let i = 0; i < fx.length; i++) {
      const p = fx[i];
      const add = p.add;
      if (add ? s >= 600 : a >= 900) continue;
      const k = p.age / p.life;
      const col = p.color;
      const pb = add ? sp : pu;
      const j = add ? s++ : a++;
      pb.pos[j * 3] = p.x;
      pb.pos[j * 3 + 1] = p.y;
      pb.pos[j * 3 + 2] = p.z;
      pb.size[j] = p.size * (1 + p.grow * k) * 2.2;
      pb.rgba[j * 4] = col[0];
      pb.rgba[j * 4 + 1] = col[1];
      pb.rgba[j * 4 + 2] = col[2];
      pb.rgba[j * 4 + 3] = (1 - k) * p.alpha;
    }
    const warm = !r.warm?.done;
    pu.commit(a, warm);
    sp.commit(s, warm);
    const g = r.gust || 0;
    const n = Math.min(r.flakeData.length, Math.round(r.q.flakes * (1 + 0.6 * g)));
    const t = r.time;
    r.windX = ((r.windX || 0) + r.lastDt * g * 0.00028) % 1;
    r.fallT = (r.fallT || 0) + r.lastDt * (1 + 2.2 * g);
    const fl = r.flakes;
    const data = r.flakeData;
    const fallT = r.fallT;
    const windX = r.windX;
    const camY = r.camera.position.y;
    const size = 1 + 0.25 * g;
    for (let i = 0; i < n; i++) {
      const f = data[i];
      const fy = (((f.y - fallT * 0.00004 * (0.6 + f.s * 0.2)) % 1) + 1) % 1;
      const wx = (((f.x + windX * (0.7 + f.s * 0.15) + fy * g * 0.12) % 1) + 1) % 1;
      fl.pos[i * 3] = W / 2 + (wx - 0.5) * 1300 + Math.sin(t * 0.0006 + f.p) * 18;
      fl.pos[i * 3 + 1] = fy * camY * 0.95; // (in this order: the same rounding as the renderer's)
      fl.pos[i * 3 + 2] = focusZ + (f.z - 0.55) * 1500;
      fl.size[i] = f.s * size;
      fl.rgba[i * 4] = 1;
      fl.rgba[i * 4 + 1] = 1;
      fl.rgba[i * 4 + 2] = 1;
      fl.rgba[i * 4 + 3] = 0.85;
    }
    fl.commit(n, warm);
  };
}

/** upMerge: sendFirst (fleets.js) that sends the first n items of an attribute only when they changed since
 *  they were last sent. A copy of what the GPU holds is kept on the attribute (`_sent`, its first `_sentN`
 *  items known); `gen`: the copies of an earlier "on" are not trusted (things were sent while off). */
function sendChanged(gen) {
  return function (attr, n) {
    attr.clearUpdateRanges();
    if (!(n > 0)) return void (attr.needsUpdate = false);
    const len = Math.min(n, attr.count) * attr.itemSize;
    const a = attr.array;
    let sent = attr._sent;
    if (sent === undefined || attr._sentGen !== gen || sent.length !== a.length) {
      sent = attr._sent = new a.constructor(a.length);
      attr._sentGen = gen;
      attr._sentN = 0;
    }
    let same = len <= attr._sentN;
    if (same) {
      for (let i = 0; i < len; i++)
        if (a[i] !== sent[i]) {
          same = false;
          break;
        }
    }
    if (same) return void (attr.needsUpdate = false);
    sent.set(len === a.length ? a : a.subarray(0, len));
    if (len > attr._sentN) attr._sentN = len;
    attr.addUpdateRange(0, len);
    attr.needsUpdate = true;
  };
}

/** Registers the runtime experiments on renderer `r` (`qx`: STUDY.qx). */
export function installStudyThree(r, qx) {
  const gl = r.gl;
  const pk = programKeyOf(gl);
  registerToggle({ name: 'progSort', set: (v) => gl.setOpaqueSort(v === false ? null : opaqueByProgram(pk)) }, qx);
  // the two orders of the see-through list share three's one slot: tpBands wins
  const tp = { bands: false, blobs: false };
  const applyTp = () => gl.setTransparentSort(tp.bands ? transparentByBand(pk) : tp.blobs ? blobsFirst(r) : null);
  registerToggle({ name: 'tpBands', set: (v) => ((tp.bands = v !== false), applyTp()) }, qx);
  registerToggle({ name: 'blobFirst', set: (v) => ((tp.blobs = v !== false), applyTp()) }, qx);
  const P = THREE.Object3D.prototype;
  const update = P.updateMatrixWorld;
  let gen = 0;
  registerToggle({ name: 'mwDirty', set: (v) => void (P.updateMatrixWorld = v === false ? update : dirtyUpdate(++gen)) }, qx);
  registerToggle(fogStepToggle(r), qx);
  const lean = leanParticles(r);
  registerToggle({ name: 'leanFx', set: (v) => void (r.studyFx = v === false ? null : lean) }, qx);
  // (jobSlice is already on since the page's start when its key is given: study.js)
  registerToggle({ name: 'jobSlice', set: (v) => void (SF.jobSlice = v !== false) }, qx);
  let sendGen = 0;
  registerToggle({ name: 'upMerge', set: (v) => void (SF.send = v === false ? null : sendChanged(++sendGen)) }, qx);
}
