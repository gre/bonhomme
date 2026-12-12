/*
 * Bonhomme: a snowman runner. https://github.com/gre/bonhomme
 * Copyright (C) 2014-2026 @greweb
 *
 * This program is free software: you can redistribute it and/or modify it under the terms of the
 * GNU General Public License as published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version. See LICENSE.
 */

// the big milestones (retour #42): every 1 000 m, the cheering crowd of the start (the same
// instanced villagers and snowmen, the same placards with the players' names) on both sides of the track,
// and a ribbon stretched across it like a stage finish. The first snowman through tears it: both halves
// fly on and fall on the snow, and it stays torn for the ones after (until the next run). One more in
// the practice village, under the arch. Visual only: the simulation knows nothing about it (no new rules).
import * as THREE from '../../vendor/three/three.module.min.js';
import { W, CHUNK, ROAD_H, playerSize } from '../sim/sim.js';
import { Crowd } from './biomes.js';
import { audio } from '../audio/audio.js';

const EVERY = 10000; // 1 000 m (10 world units per metre)
const N = 25; // ribbon points
const POLE_X = [-15, W + 15];
const TIE_Y = 12;
const TAPE_H = 5;
const LEN = POLE_X[1] - POLE_X[0];
const CROWD_MID = 338; // middle of the start crowd (biomes3d.js: z 196..480)

/** The tape: red, with the distance in white, repeated. */
function tapeTex(label) {
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 64;
  const g = c.getContext('2d');
  g.fillStyle = '#d8232a';
  g.fillRect(0, 0, 512, 64);
  g.fillStyle = '#ffffff';
  g.fillRect(0, 4, 512, 4);
  g.fillRect(0, 56, 512, 4);
  g.font = '900 34px "Luckiest Guy", system-ui, sans-serif';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText(label, 128, 34);
  g.fillText(label, 384, 34);
  g.fillStyle = '#ffd34d';
  for (const x of [0, 256, 512]) (g.beginPath(), g.arc(x, 32, 7, 0, Math.PI * 2), g.fill());
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = THREE.RepeatWrapping;
  t.anisotropy = 4;
  return t;
}
function poleTex() {
  const c = document.createElement('canvas');
  c.width = 8;
  c.height = 64;
  const g = c.getContext('2d');
  for (let i = 0; i < 8; i++) ((g.fillStyle = i % 2 ? '#ffffff' : '#d8232a'), g.fillRect(0, i * 8, 8, 8));
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
const fmt = (m) => `${String(m).replace(/\B(?=(\d{3})+(?!\d))/g, ',')} m`;

/** The ribbon: Verlet points (fixed arrays), drawn as a strip that keeps its width whatever its direction. */
class Ribbon {
  constructor(scene) {
    this.pos = new Float32Array(N * 3);
    this.old = new Float32Array(N * 3);
    this.rest = LEN / (N - 1);
    const g = new THREE.BufferGeometry();
    this.vtx = new Float32Array(N * 2 * 3);
    const uv = new Float32Array(N * 2 * 2);
    for (let i = 0; i < N; i++) {
      const u = (i / (N - 1)) * 8; // two labels per repeat, about 4:1
      uv.set([u, 1, u, 0], i * 4);
    }
    g.setAttribute('position', new THREE.BufferAttribute(this.vtx, 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    this.whole = [];
    for (let i = 0; i + 1 < N; i++) this.whole.push(i * 2, i * 2 + 1, i * 2 + 2, i * 2 + 1, i * 2 + 3, i * 2 + 2);
    g.setIndex(this.whole);
    this.mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.55, side: THREE.DoubleSide });
    this.mesh = new THREE.Mesh(g, this.mat);
    this.mesh.castShadow = true;
    this.mesh.frustumCulled = false;
    scene.add(this.mesh);
    this.tex = new Map();
    this.key = null;
  }
  /** Stretched across the track at z (label on the tape); torn already if `torn` ({ x, dir }). */
  reset(key, z, label, torn) {
    this.key = key;
    this.z = z;
    if (!this.tex.has(label)) {
      if (this.tex.size > 4) (this.tex.forEach((t) => t.dispose()), this.tex.clear());
      this.tex.set(label, tapeTex(label));
    }
    this.mat.map = this.tex.get(label);
    this.mat.needsUpdate = true;
    this.torn = false;
    this.still = false;
    this.mesh.geometry.setIndex(this.whole);
    for (let i = 0; i < N; i++) {
      const u = i / (N - 1);
      this.pos.set([POLE_X[0] + LEN * u, TIE_Y - 2.4 * 4 * u * (1 - u), z], i * 3);
    }
    this.old.set(this.pos);
    if (torn) {
      this.tear(torn.x, torn.dir);
      for (let k = 0; k < 240; k++) this.step(16); // already lying on the snow
      this.still = true;
    }
    this.#draw(0);
  }
  /** Torn at x by a snowman going `dir` (-1: up the track, +1: down, practice village). */
  tear(x, dir) {
    this.torn = true;
    this.still = false;
    this.born = performance.now();
    const k = Math.max(2, Math.min(N - 4, Math.round(((x - POLE_X[0]) / LEN) * (N - 1)) - 1));
    this.cut = k; // no link between k and k + 1
    const idx = this.whole.filter((_, j) => Math.floor(j / 6) !== k);
    this.mesh.geometry.setIndex(idx);
    // the ends near the cut are flung on (and up), less and less towards the poles
    for (let i = 0; i < N; i++) {
      const d = i <= k ? (k - i) / (k + 1) : (i - k - 1) / (N - k - 1);
      const f = Math.max(0, 1 - d) ** 1.5;
      const j = i * 3;
      this.old[j] = this.pos[j] - (i <= k ? -1 : 1) * 1.6 * f;
      this.old[j + 1] = this.pos[j + 1] - 2.2 * f;
      this.old[j + 2] = this.pos[j + 2] - dir * 7 * f;
    }
  }
  step(dt) {
    const P = this.pos;
    const O = this.old;
    const G = 0.0009 * dt * dt;
    for (let i = 1; i < N - 1; i++) {
      const j = i * 3;
      const ground = P[j + 1] <= 0.4;
      for (let c = 0; c < 3; c++) {
        let v = (P[j + c] - O[j + c]) * 0.975;
        if (ground && c !== 1) v *= 0.7; // the snow holds it
        O[j + c] = P[j + c];
        P[j + c] += v - (c === 1 ? G : 0);
      }
    }
    for (let it = 0; it < 6; it++) {
      for (let i = 0; i + 1 < N; i++) {
        if (this.torn && i === this.cut) continue;
        const a = i * 3;
        const b = a + 3;
        const dx = P[b] - P[a];
        const dy = P[b + 1] - P[a + 1];
        const dz = P[b + 2] - P[a + 2];
        const d = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1e-4;
        const diff = (d - this.rest) / d;
        const wa = i === 0 ? 0 : i + 1 === N - 1 ? 1 : 0.5;
        const wb = 1 - wa;
        P[a] += dx * diff * wa;
        P[a + 1] += dy * diff * wa;
        P[a + 2] += dz * diff * wa;
        P[b] -= dx * diff * wb;
        P[b + 1] -= dy * diff * wb;
        P[b + 2] -= dz * diff * wb;
      }
      for (let i = 1; i < N - 1; i++) if (P[i * 3 + 1] < 0.3) P[i * 3 + 1] = 0.3;
    }
  }
  update(dt, time) {
    if (this.torn) {
      if (this.still) return;
      const n = Math.min(3, Math.ceil(dt / 16));
      for (let s = 0; s < n; s++) this.step(Math.min(dt, 48) / n);
      if (performance.now() - this.born > 4500) this.still = true;
      this.#draw(time);
      return;
    }
    // intact: it flutters a little in the wind
    for (let i = 1; i < N - 1; i++) {
      const u = i / (N - 1);
      const s = Math.sin(Math.PI * u);
      this.pos[i * 3 + 1] = TIE_Y - 2.4 * 4 * u * (1 - u) + Math.sin(time * 0.004 + u * 9) * 0.35 * s;
      this.pos[i * 3 + 2] = this.z + Math.sin(time * 0.0027 + u * 6) * 1.1 * s;
    }
    this.#draw(time);
  }
  #draw() {
    const P = this.pos;
    const V = this.vtx;
    let px = 0;
    let py = 1;
    let pz = 0;
    for (let i = 0; i < N; i++) {
      // width: across the tape's direction, upright when it is stretched, flat when it hangs
      const a = Math.max(0, i - 1) * 3;
      const b = Math.min(N - 1, i + 1) * 3;
      const tx = P[b] - P[a];
      const ty = P[b + 1] - P[a + 1];
      const tz = P[b + 2] - P[a + 2];
      let wx = ty; // t × (0, 0, 1)
      let wy = -tx;
      let wz = 0;
      if (wx * wx + wy * wy < 0.3 * (tx * tx + ty * ty + tz * tz)) ((wx = 0), (wy = tz), (wz = -ty)); // t × (1, 0, 0)
      let l = Math.hypot(wx, wy, wz) || 1;
      if (wx * px + wy * py + wz * pz < 0) l = -l; // no twist
      wx /= l;
      wy /= l;
      wz /= l;
      px = wx;
      py = wy;
      pz = wz;
      const h = TAPE_H / 2;
      const y = Math.max(P[i * 3 + 1], h * Math.abs(wy) + 0.2);
      V.set([P[i * 3] + wx * h, y + wy * h, P[i * 3 + 2] + wz * h, P[i * 3] - wx * h, y - wy * h, P[i * 3 + 2] - wz * h], i * 6);
    }
    const g = this.mesh.geometry;
    g.attributes.position.needsUpdate = true;
    g.computeVertexNormals();
  }
}

export class Jalons {
  constructor(kit, scene) {
    this.kit = kit;
    this.scene = scene;
    this.crowd = new Crowd(kit, scene);
    this.crowd.place(-1e7);
    this.ribbon = new Ribbon(scene);
    const poleGeo = new THREE.CylinderGeometry(1.3, 1.5, 24, 10).translate(0, 12, 0);
    const poleMat = new THREE.MeshStandardMaterial({ map: poleTex(), roughness: 0.5 });
    const ballMat = new THREE.MeshStandardMaterial({ color: 0xffc83a, roughness: 0.3, metalness: 0.4 });
    this.root = new THREE.Group();
    for (const x of POLE_X) {
      const pole = new THREE.Mesh(poleGeo, poleMat);
      pole.position.x = x;
      pole.castShadow = true;
      const ball = new THREE.Mesh(kit.geo.sphereLo, ballMat);
      ball.scale.setScalar(2.4);
      ball.position.set(x, 25, 0);
      this.root.add(pole, ball);
    }
    this.signs = new THREE.Group();
    this.scene.add(this.root, this.signs);
    this.torn = new Map(); // key -> { x, dir }: torn this run
    this.key = null;
    this.sim = null;
  }

  /** The milestone near this part of the track, if any: { key, z, dir, label }. */
  #spot(sim, zTop, zBot) {
    const m = Math.round(-(zTop + zBot) / 2 / EVERY);
    const t = -m * EVERY;
    if (m < 1 || zBot < t - 700 || zTop > t + 700) return null;
    // off the roads and the map pieces (as close to the 1 000 m line as possible)
    const bands = this.#bands(sim, t);
    const clear = (z) => !bands.some(([a, b]) => z > a && z < b);
    let z = t;
    for (let d = 0; d <= 240; d += 12) {
      if (clear(t - d)) {
        z = t - d;
        break;
      }
      if (clear(t + d)) {
        z = t + d;
        break;
      }
    }
    return { key: m, z, dir: -1, label: fmt(m * 1000), bands };
  }
  #bands(sim, z) {
    const out = [];
    for (let i = Math.ceil(-z / CHUNK) - 2; i <= Math.ceil(-z / CHUNK) + 2; i++) {
      const c = sim.chunk(i);
      for (const rd of c.roads || []) out.push([rd.y - 30, rd.y + ROAD_H + 30]);
      if (c.zone) out.push([c.zone.y0 - 20, c.zone.y1 + 20]);
    }
    return out;
  }

  /** Nobody of the crowd nor a placard stands here: the pines go elsewhere. */
  blocks(x, z, r) {
    if (this.key == null) return false;
    const oz = this.crowd.oz;
    if (z < oz + 180 - r || z > oz + 520 + r) return false;
    return x < 0 ? x > -240 - r : x > W && x < W + 240 + r;
  }

  update(r, view, decor, zTop, zBot, time) {
    const sim = view.sim;
    if (sim !== this.sim || sim.tick < (this.tick || 0)) {
      // a new run: every ribbon whole again
      this.sim = sim;
      this.torn.clear();
      this.key = null;
      this.reach = Infinity;
      this.deep = -Infinity;
    }
    this.tick = sim.tick;
    // the snowmen of this run: us, the live players (not the echoes: another moment of the world)
    const runners = [];
    if (sim.p && !sim.p.dead && sim.tick > 0) runners.push({ x: sim.p.x, y: sim.p.y, me: Boolean(view.me), w: sim.p.w || 30 });
    for (const o of view.others || []) if (!o.echo && !o.hidden) runners.push({ x: o.x, y: o.y, w: playerSize(Math.max(o.life || 1, 1)).w });
    for (const p of runners) ((this.reach = Math.min(this.reach, p.y)), (this.deep = Math.max(this.deep, p.y)));

    const s = this.#spot(sim, zTop, zBot);
    const vis = Boolean(s);
    this.root.visible = this.signs.visible = this.ribbon.mesh.visible = vis;
    if (!s) {
      if (this.key != null) (this.crowd.place(-1e7), (this.key = null));
      this.crowd.update(time, zTop, zBot, null, r.q?.crowdDensity ?? 1);
      return;
    }
    if (s.key !== this.key) {
      this.key = s.key;
      const bands = s.bands || [];
      const skip = (x, z) => bands.some(([a, b]) => z > a - 8 && z < b + 8) || decor.blocks(x, z, 7) || Math.abs(z - s.z) < 9;
      this.skip = skip;
      this.plansN = -1;
      this.tornAt = null;
      this.root.position.z = s.z;
      // already passed by someone this run (a live player far ahead): lying on the snow
      const past = s.dir < 0 ? this.reach < s.z : this.deep > s.z;
      if (past && !this.torn.has(s.key)) this.torn.set(s.key, { x: W / 2, dir: s.dir });
      this.ribbon.reset(s.key, s.z, s.label, this.torn.get(s.key) || null);
      this.signKey = null;
    }
    if (decor.plans.size !== this.plansN) {
      // the props of the pieces around are planned as they come in range: nobody stands on them
      this.plansN = decor.plans.size;
      this.crowd.place(s.z - CROWD_MID, this.skip, 0);
      this.signKey = null;
    }
    // the placards of the start crowd (the names of the players), copied
    const src = decor.crowd?.signs || [];
    if (this.signKey !== src) {
      this.signKey = src;
      this.signs.clear();
      for (const sg of src) {
        const c = sg.clone();
        c.visible = !this.skip(c.position.x, c.position.z + s.z - CROWD_MID);
        this.signs.add(c);
      }
      this.signs.position.z = s.z - CROWD_MID;
    }
    // torn by the first one through
    let cheer = null;
    if (!this.ribbon.torn) {
      for (const p of runners) {
        const front = p.y + s.dir * (p.w * 0.25);
        if (s.dir < 0 ? front > s.z : front < s.z) continue;
        this.torn.set(s.key, { x: p.x, dir: s.dir });
        this.ribbon.tear(p.x, s.dir);
        this.tornAt = time;
        r.burst?.(p.x, s.z, 14, { color: [1, 0.25, 0.25], speed: 0.12, size: 2.4, life: 650, up: 0.12 });
        r.burst?.(p.x, s.z, 10, { color: [1, 0.85, 0.3], speed: 0.1, size: 2, life: 600, up: 0.14, add: true });
        if (p.me) audio.play('pop', 0.6);
        break;
      }
    }
    // everybody cheers, arms up, for a few seconds after the tear (then as the snowmen run past)
    if (this.tornAt && time - this.tornAt < 3500) cheer = { y: s.z };
    else cheer = runners.find((p) => p.me) || null;
    this.crowd.update(time, zTop, zBot, cheer, r.q?.crowdDensity ?? 1);
    this.ribbon.update(Math.min(48, r.lastDt || 16), time);
  }
}
