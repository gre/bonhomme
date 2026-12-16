/*
 * Bonhomme: a snowman runner. https://github.com/gre/bonhomme
 * Copyright (C) 2014-2026 @greweb
 *
 * This program is free software: you can redistribute it and/or modify it under the terms of the
 * GNU General Public License as published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version. See LICENSE.
 */

// Perf study (study branch only, docs/PERF.md « Study branch only »): two toggles on the scene's objects,
// both put back exactly (study-ab.js).
//   qx=flat            every mesh of the scene drawn with one shared MeshBasicMaterial per kind, swapped per
//                      object (object.material, never scene.overrideMaterial: three would re-select a program
//                      at each change of kind): the same draw calls, a handful of programs, almost no
//                      material uniform. The ceiling of what sorting, merging programs or lighter materials
//                      can give on the CPU side. Kinds: plain mesh / instanced / instanced with instance
//                      colours, each opaque or see-through (transparent or not normal blending: kept
//                      transparent, so drawn in the same list), see-through and double-sided in two passes
//                      kept so. Points, lines and sprites keep their materials, as do the meshes whose
//                      material is not visible. Objects that appear while it is on are taken in at the next
//                      profiler window. `[perf-flat] {on, n, lost}` at each change.
//   qx=hide:<cat>+<cat>  the objects of profiler categories (profiler.js: cars, snowman, pines…) out of
//                      the frame: their layers mask set to 0 (and put back), not their `visible` flag, which
//                      the game writes at each frame. Lights are left alone. Three more names: `tp` (every
//                      see-through mesh or sprite), `inst` (every instanced mesh), `points`. The categories are
//                      walked once at each change, and at each profiler window for what appeared since.
//                      `[perf-hide] {v, n}` at each change (n: objects hidden; 0: no such category there).
import * as THREE from '../../vendor/three/three.module.min.js';
import { registerToggle } from './study-ab.js';
import { tagRenderer } from './profiler.js';

const COLORS = { mesh: '#8fa3b8', inst: '#b89a8f', instc: '#9ab88f' };
const seeThrough = (m) => m.transparent === true || m.blending !== THREE.NormalBlending;
const twoPass = (m) => m.transparent === true && m.side === THREE.DoubleSide && m.forceSinglePass === false;

export function flatToggle(r, warm = false) {
  const mats = new Map(); // kind → material
  const flats = new Set();
  const saved = new Map(); // object → [its material, what flat put in its place]
  // what the game may reach through object.material: any uniform, and dispose() (never ours to drop)
  const uniforms = () => new Proxy({}, { get: (t, k) => (t[k] ||= { value: 0 }) });
  function material(kind) {
    let m = mats.get(kind);
    if (m) return m;
    const [shape, look] = kind.split('.');
    m = new THREE.MeshBasicMaterial({ color: COLORS[shape], fog: false, toneMapped: false, side: THREE.DoubleSide });
    if (look !== 'o') Object.assign(m, { transparent: true, opacity: 0.4, depthWrite: false, forceSinglePass: look !== 't2' });
    m.name = `flat.${kind}`;
    m.uniforms = uniforms();
    m.dispose = () => {};
    mats.set(kind, m);
    flats.add(m);
    return m;
  }
  const kindOf = (o, m) => `${o.isInstancedMesh ? (o.instanceColor ? 'instc' : 'inst') : 'mesh'}.${seeThrough(m) ? (twoPass(m) ? 't2' : 't') : 'o'}`;
  const flatOf = (o, m) => (!m || !m.isMaterial || m.visible === false || flats.has(m) ? m : material(kindOf(o, m)));

  /** Every mesh of the scene not yet flat: swapped. Returns how many. */
  function apply() {
    let n = 0;
    r.scene.traverse((o) => {
      if (!o.isMesh || !o.material || saved.has(o)) return;
      const own = o.material;
      const flat = Array.isArray(own) ? own.map((m) => flatOf(o, m)) : flatOf(o, own);
      if (flat === own) return;
      saved.set(o, [own, flat]);
      o.material = flat;
      n++;
    });
    return n;
  }
  /** Every swapped object gets its material back (unless the game gave it another one meanwhile). */
  function restore() {
    let n = 0;
    for (const [o, [own, flat]] of saved) if (o.material === flat) ((o.material = own), n++);
    saved.clear();
    let lost = 0; // objects that hold a flat material we did not give (cloned while flat): nothing to put back
    r.scene.traverse((o) => o.isMesh && (Array.isArray(o.material) ? o.material.some((m) => flats.has(m)) : flats.has(o.material)) && lost++);
    return [n, lost];
  }
  /** The programs of every kind compiled now (a sample of each, as if in the scene), not in the first window. */
  function warmUp() {
    const g = new THREE.Group();
    const geo = new THREE.PlaneGeometry(1, 1);
    for (const look of ['o', 't', 't2']) {
      g.add(new THREE.Mesh(geo, material(`mesh.${look}`)));
      g.add(new THREE.InstancedMesh(geo, material(`inst.${look}`), 1));
      const c = new THREE.InstancedMesh(geo, material(`instc.${look}`), 1);
      c.setColorAt(0, new THREE.Color('#fff'));
      g.add(c);
    }
    try {
      r.gl.compile(g, r.camera, r.scene);
    } catch (e) {
      console.warn('[perf-flat] warm-up', e);
    }
    geo.dispose();
  }
  if (warm) warmUp();
  let on = false;
  return {
    name: 'flat',
    materials: mats,
    set(v) {
      if (v === false) {
        if (!on) return;
        on = false;
        const [n, lost] = restore();
        console.log(`[perf-flat] ${JSON.stringify({ on: 0, n, lost })}`);
      } else {
        on = true;
        console.log(`[perf-flat] ${JSON.stringify({ on: 1, n: apply(), kinds: mats.size })}`);
      }
    },
    refresh() {
      if (on) apply();
    },
  };
}

export function hideToggle(r) {
  const saved = new Map(); // object → its layers mask
  let hidden = null; // Set of categories, while on
  let label = '';
  const pseudo = (o) => {
    if (hidden.has('points') && o.isPoints) return true;
    if (hidden.has('inst') && o.isInstancedMesh) return true;
    if (hidden.has('tp') && (o.isMesh || o.isSprite) && o.material && (Array.isArray(o.material) ? o.material : [o.material]).some((m) => m && seeThrough(m)))
      return true;
    return false;
  };
  /** Every object of the hidden categories not yet out: its mask kept, then 0. Returns how many. */
  function apply() {
    const tags = tagRenderer(r);
    let n = 0;
    const walk = (o, cat) => {
      const c = tags.get(o) || cat;
      if (!o.isLight && !saved.has(o) && (hidden.has(c) || pseudo(o))) (saved.set(o, o.layers.mask), (o.layers.mask = 0), n++);
      const kids = o.children;
      for (let i = 0; i < kids.length; i++) walk(kids[i], c);
    };
    for (const o of r.scene.children) walk(o, o === r.warm?.group ? 'warmup' : 'other');
    return n;
  }
  function restore() {
    for (const [o, mask] of saved) o.layers.mask = mask;
    saved.clear();
  }
  return {
    name: 'hide',
    set(v) {
      restore();
      hidden = null;
      if (v === false) return;
      label = String(v);
      hidden = new Set(label.split(/[+\s]+/).filter(Boolean)); // (a `+` in the address reads as a space)
      console.log(`[perf-hide] ${JSON.stringify({ v: label, n: apply() })}`);
    },
    refresh() {
      if (hidden) apply();
    },
  };
}

export const installFlat = (r, qx, ab = false) => registerToggle(flatToggle(r, ab || Boolean(qx?.flat)), qx);
export const installHide = (r, qx) => registerToggle(hideToggle(r), qx);
