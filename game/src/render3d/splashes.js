/*
 * Bonhomme: a snowman runner. https://github.com/gre/bonhomme
 * Copyright (C) 2014-2026 @greweb
 *
 * This program is free software: you can redistribute it and/or modify it under the terms of the
 * GNU General Public License as published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version. See LICENSE.
 */

// Shots that die burst on the ground (purely visual, never touches the simulation): on a car, a hay
// bale, at the end of their life or out of the field (not on the snowman: he takes them). The renderer
// only sees a ball gone from one frame to the next (Renderer3D #updateBalls) and calls add() with its
// last state:
//   - the ball squashes flat in a few frames (drawn by the renderer with the live balls, see squash());
//   - a few drops fly out, along the way it was going;
//   - a snowball on snow leaves a little heap of snow (and a few lumps) that sinks into the snow;
//   - elsewhere a stain spreads on the ground and fades: packed snow (white core, blue shadowed rim) on
//     a road or ice, or a scorch for a fireball (glowing orange at first, then dark, then gone).
import * as THREE from '../../vendor/three/three.module.min.js';
import { InstancedMesh } from './instanced.js';
import { sendFirst } from './fleets.js';

const MAX = 128; // stains at once (the oldest is reused)
const SQUASH = 130; // ms: the ball flattens
const SPREAD = 240; // ms: the stain spreads out
// [hold, fade] in ms: the stain stays, then fades out
const LIFE = { snow: [700, 1500], fire: [1100, 1900], heap: [900, 1700] };
const lifeOf = (s) => (s.heap ? LIFE.heap : s.fire ? LIFE.fire : LIFE.snow);
const rand = (a, b) => a + Math.random() * (b - a); // particles (each device its own)
// colours of the drops (shared by the particles, only read): embers, embers, snow
const DROPS = [Object.freeze([1, 0.75, 0.2]), Object.freeze([1, 0.36, 0.04]), Object.freeze([1, 1, 1])];

/** 4 irregular splats (2 × 2 atlas): white core, greyer rim (tinted per instance), drops around. */
function splatTex() {
  const S = 256;
  const c = document.createElement('canvas');
  c.width = c.height = S;
  const g = c.getContext('2d');
  const h = S / 4;
  for (let v = 0; v < 4; v++) {
    const cx = (v % 2) * (S / 2) + h;
    const cy = Math.floor(v / 2) * (S / 2) + h;
    const R = h * 0.5;
    const a1 = rand(0, 6.3);
    const a2 = rand(0, 6.3);
    const lobes = [];
    for (let i = 0; i < 5; i++) lobes.push([rand(0, 6.3), rand(0.12, 0.3)]);
    const rim = (t) => {
      let r = 1 + 0.12 * Math.sin(3 * t + a1) + 0.08 * Math.sin(5 * t + a2);
      for (const [a, k] of lobes) r += k * Math.max(0, Math.cos(t - a)) ** 8;
      return R * r;
    };
    const grad = g.createRadialGradient(cx, cy, 0, cx, cy, R * 1.3);
    grad.addColorStop(0, '#ffffff');
    grad.addColorStop(0.55, '#f4f4f4');
    grad.addColorStop(1, '#9a9a9a');
    g.fillStyle = grad;
    g.filter = 'blur(1px)';
    g.beginPath();
    for (let i = 0; i <= 64; i++) {
      const t = (i / 64) * Math.PI * 2;
      const r = rim(t);
      g[i ? 'lineTo' : 'moveTo'](cx + Math.cos(t) * r, cy + Math.sin(t) * r);
    }
    g.fill();
    // drops thrown around
    g.fillStyle = '#b4b4b4';
    for (let i = 0; i < 9; i++) {
      const t = rand(0, 6.3);
      const d = rim(t) + rand(R * 0.12, R * 0.6);
      g.beginPath();
      g.arc(cx + Math.cos(t) * d, cy + Math.sin(t) * d, rand(R * 0.05, R * 0.14), 0, Math.PI * 2);
      g.fill();
    }
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.NoColorSpace; // shades of grey taken as they are (r: how much of the core)
  return t;
}

/** A flat stain, lit like the ground: the map times the colour of its instance, then per instance
 *  (aSplat) its opacity (x), its core (y: -1 white snow, else the glow of a fresh scorch) and its cell
 *  of the atlas (zw). */
function splatMaterial() {
  const m = new THREE.MeshLambertMaterial({
    map: splatTex(),
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
  });
  m.onBeforeCompile = (sh) => {
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec4 aSplat;\nvarying vec2 vSplat;')
      .replace('#include <uv_vertex>', '#include <uv_vertex>\nvMapUv = vMapUv * 0.5 + aSplat.zw;\nvSplat = aSplat.xy;');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec2 vSplat;')
      .replace(
        '#include <map_fragment>',
        [
          '#include <map_fragment>',
          'float core = sampledDiffuseColor.r * sampledDiffuseColor.r;',
          // snow (y < 0): a white core in a shaded rim; fire: a fresh scorch glows
          'if (vSplat.y < 0.0) diffuseColor.rgb = mix(diffuseColor.rgb, vec3(1.0), core * core);',
          'diffuseColor.a *= vSplat.x;',
        ].join('\n'),
      )
      .replace(
        '#include <emissivemap_fragment>',
        '#include <emissivemap_fragment>\ntotalEmissiveRadiance += vec3(1.0, 0.42, 0.07) * 1.6 * max(vSplat.y, 0.0) * core;',
      );
  };
  return m;
}

const SNOW_TINT = new THREE.Color(0.62, 0.74, 0.98); // packed snow: its rim in the shade (linear)
const FIRE_TINT = new THREE.Color(0.075, 0.05, 0.04); // scorch

export class Splashes {
  constructor(kit, scene) {
    const geo = kit.geo.plane.clone();
    this.aSplat = new THREE.InstancedBufferAttribute(new Float32Array(MAX * 4), 4).setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('aSplat', this.aSplat);
    this.mesh = new InstancedMesh(geo, splatMaterial(), MAX);
    this.mesh.setColorAt(0, SNOW_TINT); // creates instanceColor
    this.mesh.frustumCulled = false;
    this.mesh.receiveShadow = true; // darker in the shade, like the snow under it
    this.mesh.count = 0;
    scene.add(this.mesh);
    this.list = []; // { x, z, r, fire, heap, age, rot, cell, ux, uz, lumps }
    this._m = new THREE.Matrix4();
    this._q = new THREE.Quaternion();
    this._v = new THREE.Vector3();
    this._s = new THREE.Vector3();
    this._up = new THREE.Vector3(0, 1, 0);
  }

  clear() {
    this.list.length = 0;
    this.mesh.count = 0;
  }

  /** Shot b (sim ball, last state) is gone: r its drawn radius, heap: a snowball on snow. fx: the
   *  renderer's particles. */
  add(fx, b, r, fire, heap = false) {
    if (this.list.length >= MAX) this.list.shift();
    const sp = Math.hypot(b.vx, b.vy) || 1;
    const ux = b.vx / sp;
    const uz = b.vy / sp;
    // the lumps of a heap: thrown mostly forward, [dx, dz, size] in units of r
    const lumps = [];
    if (heap)
      for (let i = 0; i < 4; i++) {
        const a = Math.atan2(uz, ux) + rand(-1.3, 1.3);
        const d = rand(1.6, 2.6);
        lumps.push([Math.cos(a) * d, Math.sin(a) * d, rand(0.22, 0.38)]);
      }
    this.list.push({ x: b.x, z: b.y, r, fire, heap, age: 0, rot: rand(0, Math.PI * 2), cell: (Math.random() * 4) | 0, ux, uz, lumps });
    // drops: thrown forward (where it was going) and up, they fall back on the snow
    const n = Math.round((fire ? 5 : 6) + r * 0.35);
    for (let i = 0; i < n && fx.length < 1300; i++) {
      const a = rand(0, Math.PI * 2);
      const v = rand(0.03, 0.1);
      fx.push({
        x: b.x,
        y: fire ? 6 : r * 0.6,
        z: b.y,
        vx: Math.cos(a) * v + (b.vx / sp) * 0.05,
        vz: Math.sin(a) * v + (b.vy / sp) * 0.05,
        vy: fire ? rand(0.03, 0.06) : rand(0.08, 0.16), // (embers are light: they barely fall)
        age: 0,
        life: rand(380, 620),
        size: rand(1.6, 3) * (0.7 + r * 0.04),
        color: fire ? DROPS[Math.random() < 0.5 ? 0 : 1] : DROPS[2],
        add: fire,
        drag: 0.95,
        grow: 0,
        alpha: 1,
      });
    }
  }

  /** Each frame (device clock): ages the stains and lays them out. */
  update(dt) {
    let w = 0;
    const L = this.list;
    for (let i = 0; i < L.length; i++) {
      const s = L[i];
      s.age += dt;
      const [hold, fade] = lifeOf(s);
      if (s.age < hold + fade) L[w++] = s;
    }
    L.length = w;
    const { mesh, aSplat, _m: m, _q: q, _v: v, _s: sc } = this;
    let n = 0;
    for (let j = 0; j < w; j++) {
      const s = L[j];
      if (s.heap) continue; // drawn as snow (squash())
      const i = n++;
      const [hold, fade] = lifeOf(s);
      const k = Math.min(1, s.age / SPREAD);
      const grow = 0.35 + 0.65 * (1 - (1 - k) ** 3);
      const R = s.r * (s.fire ? 7.5 : 7) * grow; // (the splat fills half of its quad)
      // the stain slides a little the way the ball was going while it spreads
      const push = s.r * 0.5 * grow;
      q.setFromAxisAngle(this._up, s.rot);
      mesh.setMatrixAt(i, m.compose(v.set(s.x + s.ux * push, 0.4, s.z + s.uz * push), q, sc.set(R, 1, R)));
      mesh.setColorAt(i, s.fire ? FIRE_TINT : SNOW_TINT);
      const alpha = (s.fire ? 0.85 : 0.95) * (1 - Math.max(0, Math.min(1, (s.age - hold) / fade)) ** 1.5);
      const heat = s.fire ? Math.max(0, 1 - s.age / 700) : -1;
      aSplat.setXYZW(i, alpha, heat, (s.cell % 2) * 0.5, s.cell < 2 ? 0 : 0.5);
    }
    mesh.count = n;
    // only the stains in use go to the GPU
    sendFirst(mesh.instanceMatrix, n);
    sendFirst(mesh.instanceColor, n);
    sendFirst(aSplat, n);
  }

  /** The balls flattening on the ground (the first frames), and the heaps of snow: calls
   *  draw(x, y, z, sxz, sy, fire) for each ball shape (centre y, radii). */
  squash(draw) {
    for (const s of this.list) {
      if (s.heap) {
        this.#heap(s, draw);
        continue;
      }
      if (s.age >= SQUASH) continue;
      const k = s.age / SQUASH;
      const e = k * (2 - k);
      const sy = s.r * (1 - 0.85 * e);
      draw(s.x + s.ux * s.r * 0.4 * e, s.fire ? 8 * (1 - e) + sy : sy, s.z + s.uz * s.r * 0.4 * e, s.r * (1 + 0.7 * e), sy, s.fire);
    }
  }

  /** A snowball on snow: it slumps into a low heap (a flattened ball, mostly under the surface), its
   *  lumps land around, then all of it sinks into the snow and is gone. */
  #heap(s, draw) {
    const r = s.r;
    const [hold, fade] = LIFE.heap;
    const k = Math.min(1, s.age / SQUASH);
    const e = k * (2 - k);
    const t = Math.max(0, Math.min(1, (s.age - hold) / fade));
    const sink = t * t * (3 - 2 * t);
    const sy = r * (1 - 0.5 * e); // down to half its height
    const sxz = r * (1 + 0.6 * e);
    // its centre goes from r (a ball on the ground) to a dome showing 70% of its height, then under
    const cy = r * (1 - e) + sy * (-0.3 * e - 1.1 * sink);
    const x = s.x + s.ux * r * 0.4 * e;
    const z = s.z + s.uz * r * 0.4 * e;
    draw(x, cy, z, sxz, sy, false);
    if (s.age < SQUASH * 2) return; // the drops have not landed yet
    for (const [dx, dz, k2] of s.lumps) {
      const lr = r * k2;
      draw(x + dx * r, lr * (0.1 - 1.2 * sink), z + dz * r, lr * 1.3, lr * 0.8, false);
    }
  }
}
