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
// and a ribbon stretched across it like a stage finish. The first snowman through takes it away like a
// rope: it comes off the poles, winds around him for a few seconds, then falls and lies on the snow for
// the ones after (until the next run). One more in the practice village, under the arch. Visual only:
// the simulation knows nothing about it (no new rules).
import * as THREE from '../../vendor/three/three.module.min.js';
import { W, CHUNK, ROAD_H, playerSize } from '../sim/sim.js';
import { Crowd } from './biomes.js';
import { audio } from '../audio/audio.js';
import { num } from '../i18n/i18n.js';

const EVERY = 10000; // 1 000 m (10 world units per metre)
const N = 49; // ribbon points
const SNAG_MS = 300; // still tied to the poles a moment after it caught him (it stretches), then off
const HOLD_MS = 3200; // wound around him this long, then it falls
const LIE_MS = 3500; // after that, still on the snow
const TURNS = 0.6; // wound this far round him, each way from where it caught him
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
const fmt = (m) => `${num(m)} m`;

/** The ribbon: a Verlet rope (fixed arrays), drawn as a strip that keeps its width whatever its direction.
 *  whole: stretched across the track, fluttering. caught: the first snowman through takes it on his belly,
 *  it stretches between the poles, comes off them and winds around him as he runs on. loose: he lets go,
 *  it falls. lying: on the snow, still, for the rest of the run. */
class Ribbon {
  constructor(scene) {
    this.pos = new Float32Array(N * 3);
    this.old = new Float32Array(N * 3);
    this.tgt = new Float32Array(N * 3);
    this.pin = new Uint8Array(N);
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
    const idx = [];
    for (let i = 0; i + 1 < N; i++) idx.push(i * 2, i * 2 + 1, i * 2 + 2, i * 2 + 1, i * 2 + 3, i * 2 + 2);
    g.setIndex(idx);
    this.mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.55, side: THREE.DoubleSide });
    this.mesh = new THREE.Mesh(g, this.mat);
    this.mesh.castShadow = true;
    this.mesh.frustumCulled = false;
    scene.add(this.mesh);
    this.tex = new Map();
    this.key = null;
    this.state = 'whole';
  }
  /** Stretched across the track at z (label on the tape); taken already if `torn` ({ x, dir, pts }). */
  reset(key, z, label, torn) {
    this.key = key;
    this.z = z;
    if (!this.tex.has(label)) {
      if (this.tex.size > 4) (this.tex.forEach((t) => t.dispose()), this.tex.clear());
      this.tex.set(label, tapeTex(label));
    }
    this.mat.map = this.tex.get(label);
    this.mat.needsUpdate = true;
    this.state = 'whole';
    this.pin.fill(0);
    for (let i = 0; i < N; i++) {
      const u = i / (N - 1);
      this.pos.set([POLE_X[0] + LEN * u, TIE_Y - 2.4 * 4 * u * (1 - u), z], i * 3);
    }
    this.old.set(this.pos);
    if (torn?.pts) {
      // where it fell (we saw it), lying on the snow
      this.pos.set(torn.pts);
      this.old.set(torn.pts);
      this.state = 'lying';
    } else if (torn) {
      // taken by someone far ahead: a snowman of the usual size runs through at full speed, out of sight
      const ghost = { id: null, x: torn.x, y: z - torn.dir * 8, R: 14 };
      this.take(ghost, torn.dir);
      for (let k = 0; k < 600 && this.state !== 'lying'; k++) ((ghost.y += torn.dir * 4), this.update(16, 0, [ghost]));
      this.state = 'lying';
      torn.pts = Float32Array.from(this.pos);
      this.snap = false;
    }
    this.#draw();
  }
  /** Caught on the belly of `who` ({ id, x, y, R }) going `dir` (-1: up the track, +1: down). */
  take(who, dir) {
    this.state = 'caught';
    this.holder = who.id;
    this.dir = dir;
    this.age = 0;
    this.snap = false;
    this.k = Math.max(4, Math.min(N - 5, Math.round(((who.x - POLE_X[0]) / LEN) * (N - 1))));
    this.pin.fill(0);
    this.pin[0] = this.pin[N - 1] = 1;
    this.tgt.set([POLE_X[0], TIE_Y, this.z], 0);
    this.tgt.set([POLE_X[1], TIE_Y, this.z], (N - 1) * 3);
  }
  release() {
    this.state = 'loose';
    this.pin.fill(0);
    this.looseAt = this.age;
  }
  update(dt, time, runners) {
    if (this.state === 'lying') return;
    if (this.state === 'whole') {
      // it flutters a little in the wind
      for (let i = 1; i < N - 1; i++) {
        const u = i / (N - 1);
        const s = Math.sin(Math.PI * u);
        this.pos[i * 3 + 1] = TIE_Y - 2.4 * 4 * u * (1 - u) + Math.sin(time * 0.004 + u * 9) * 0.35 * s;
        this.pos[i * 3 + 2] = this.z + Math.sin(time * 0.0027 + u * 6) * 1.1 * s;
      }
      this.#draw();
      return;
    }
    let h = null;
    if (this.state === 'caught') {
      h = runners.find((p) => p.id === this.holder) || null;
      // he lets go after a while, or when he rolls, jumps or melts
      if (!h || h.air || h.roll || this.age > HOLD_MS) ((h = null), this.release());
    }
    const n = Math.min(4, Math.ceil(dt / 12));
    for (let s = 0; s < n; s++) this.#step(dt / n, h);
    if (this.state === 'loose' && this.age - this.looseAt > LIE_MS) this.state = 'lying';
    this.#draw();
  }
  #step(ms, h) {
    const P = this.pos;
    const O = this.old;
    const T = this.tgt;
    const pin = this.pin;
    this.age += ms;
    const G = 0.0011 * ms * ms;
    for (let i = 0; i < N; i++) {
      const j = i * 3;
      for (let c = 0; c < 3; c++) {
        const v = (P[j + c] - O[j + c]) * 0.98;
        O[j + c] = P[j + c];
        P[j + c] += v - (c === 1 ? G : 0);
      }
    }
    const snag = this.age < SNAG_MS;
    if (h) {
      if (!snag && pin[0]) ((pin[0] = pin[N - 1] = 0), (this.snap = true)); // off the poles
      // the tape winds around his body from where it caught him, both ways, one point after the other:
      // on the snowball (centre 0.95 R, as built in renderer.js), up to his shoulders one way, down the other
      const R = h.R;
      this.cx = h.x;
      this.cz = h.y;
      this.cy = R * 0.95;
      const nmax = Math.round((TURNS * Math.PI * 2 * R) / this.rest);
      const nw = Math.min(nmax, Math.floor(this.age / 40));
      for (const sd of [-1, 1]) {
        let a = this.dir < 0 ? -Math.PI / 2 : Math.PI / 2; // his front
        for (let j = 0; j <= nw; j++) {
          const i = this.k + sd * j;
          if (i <= 0 || i >= N - 1) break;
          const f = j / nmax;
          const y = R * (sd < 0 ? 1.15 + 0.45 * f : 1.15 - 0.45 * f);
          const e = (y / R - 0.95) / 0.95;
          const rw = R * (Math.sqrt(Math.max(0, 1 - e * e)) + 0.1);
          pin[i] = 1;
          T[i * 3] = h.x + Math.cos(a) * rw;
          T[i * 3 + 1] = y;
          T[i * 3 + 2] = h.y + Math.sin(a) * rw;
          a += (sd * this.dir * this.rest) / rw;
        }
      }
    }
    // the pins ease to their places (no jerk when the tape catches him)
    for (let i = 0; i < N; i++) {
      if (!pin[i]) continue;
      const j = i * 3;
      for (let c = 0; c < 3; c++) P[j + c] += (T[j + c] - P[j + c]) * 0.45;
    }
    // stretchy while it still holds on the poles
    const stiff = snag && pin[0] ? 0.3 : 1;
    for (let it = 0; it < 8; it++) {
      for (let i = 0; i + 1 < N; i++) {
        const a = i * 3;
        const b = a + 3;
        const wa0 = pin[i] ? 0 : 1;
        const wb0 = pin[i + 1] ? 0 : 1;
        if (!wa0 && !wb0) continue;
        const dx = P[b] - P[a];
        const dy = P[b + 1] - P[a + 1];
        const dz = P[b + 2] - P[a + 2];
        const d = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1e-4;
        const diff = ((d - this.rest) / d) * stiff;
        const wa = wa0 / (wa0 + wb0);
        const wb = wb0 / (wa0 + wb0);
        P[a] += dx * diff * wa;
        P[a + 1] += dy * diff * wa;
        P[a + 2] += dz * diff * wa;
        P[b] -= dx * diff * wb;
        P[b + 1] -= dy * diff * wb;
        P[b + 2] -= dz * diff * wb;
      }
      for (let i = 0; i < N; i++) {
        if (pin[i]) continue;
        const j = i * 3;
        if (h && P[j + 1] < h.R * 2.2) {
          // not through his body
          const dx = P[j] - h.x;
          const dz = P[j + 2] - h.y;
          const d = Math.sqrt(dx * dx + dz * dz) || 1e-4;
          if (d < h.R) ((P[j] = h.x + (dx / d) * h.R), (P[j + 2] = h.y + (dz / d) * h.R));
        }
        if (P[j + 1] < 0.3) {
          P[j + 1] = 0.3;
          // the snow holds it
          O[j] = P[j] - (P[j] - O[j]) * 0.6;
          O[j + 2] = P[j + 2] - (P[j + 2] - O[j + 2]) * 0.6;
          if (O[j + 1] < 0.3) O[j + 1] = 0.3;
        }
      }
    }
  }
  /** Seen between zTop and zBot (the tape, wherever it went)? */
  seen(zTop, zBot) {
    return this.key != null && this.zMin < zBot + 30 && this.zMax > zTop - 30;
  }
  #draw() {
    const P = this.pos;
    const V = this.vtx;
    let px = 0;
    let py = 1;
    let pz = 0;
    this.zMin = Infinity;
    this.zMax = -Infinity;
    const wound = this.state === 'caught';
    for (let i = 0; i < N; i++) {
      const j = i * 3;
      const a = Math.max(0, i - 1) * 3;
      const b = Math.min(N - 1, i + 1) * 3;
      let tx = P[b] - P[a];
      let ty = P[b + 1] - P[a + 1];
      let tz = P[b + 2] - P[a + 2];
      const tl = Math.sqrt(tx * tx + ty * ty + tz * tz) || 1;
      ((tx /= tl), (ty /= tl), (tz /= tl));
      // width: upright when stretched across the track; once taken, it twists between upright and flat as
      // it goes (seen from above, not a thin bar); flat on the snow
      const ux = -ty * tx; // up, minus its part along the tape
      const uy = 1 - ty * ty;
      const uz = -ty * tz;
      const fx = -tz; // t × up: across, level
      const fz = tx;
      const ul = Math.sqrt(ux * ux + uy * uy + uz * uz);
      const fl = Math.sqrt(fx * fx + fz * fz);
      let k = Math.max(0, Math.min(1, (P[j + 1] - 1.2) / 5));
      if (this.state !== 'whole') k *= 0.3 + 0.3 * Math.sin(i * 0.45 + this.age * 0.004);
      let wx = (ul > 0.2 ? ux / ul : px) * k + (fl > 0.2 ? fx / fl : px) * (1 - k);
      let wy = (ul > 0.2 ? uy / ul : py) * k + (fl > 0.2 ? 0 : py) * (1 - k);
      let wz = (ul > 0.2 ? uz / ul : pz) * k + (fl > 0.2 ? fz / fl : pz) * (1 - k);
      if (wound && this.pin[i] && i > 0 && i < N - 1) {
        // wound around him: flat on his snowball (t × its normal), seen from above on his shoulders
        const nx = P[j] - this.cx;
        const ny = P[j + 1] - this.cy;
        const nz = P[j + 2] - this.cz;
        ((wx = ty * nz - tz * ny), (wy = tz * nx - tx * nz), (wz = tx * ny - ty * nx));
      }
      let l = Math.sqrt(wx * wx + wy * wy + wz * wz);
      if (l < 0.2) ((wx = px), (wy = py), (wz = pz), (l = 1));
      if (wx * px + wy * py + wz * pz < 0) l = -l; // no twist
      wx /= l;
      wy /= l;
      wz /= l;
      px = wx;
      py = wy;
      pz = wz;
      const hw = TAPE_H / 2;
      const y = Math.max(P[j + 1], hw * Math.abs(wy) + 0.2);
      V.set([P[j] + wx * hw, y + wy * hw, P[j + 2] + wz * hw, P[j] - wx * hw, y - wy * hw, P[j + 2] - wz * hw], i * 6);
      this.zMin = Math.min(this.zMin, P[j + 2]);
      this.zMax = Math.max(this.zMax, P[j + 2]);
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
      this.ribbon.key = null;
      this.reach = Infinity;
      this.deep = -Infinity;
    }
    this.tick = sim.tick;
    // the snowmen of this run: us, the live players (not the echoes: another moment of the world)
    const runners = [];
    const p0 = sim.p;
    if (p0 && !p0.dead && sim.tick > 0) {
      const w = p0.w || 30;
      runners.push({ id: 'me', x: p0.x, y: p0.y, me: Boolean(view.me), w, R: w * 0.25, air: p0.air > 0, roll: p0.dash > 0 });
    }
    for (const o of view.others || []) {
      if (o.echo || o.hidden) continue;
      const w = playerSize(Math.max(o.life || 1, 1)).w;
      runners.push({ id: o.id, x: o.x, y: o.y, w, R: w * 0.25, air: (o.air || 0) > 0, roll: o.roll >= 0 });
    }
    for (const p of runners) ((this.reach = Math.min(this.reach, p.y)), (this.deep = Math.max(this.deep, p.y)));

    // the tape goes on with the snowman who took it, wherever the milestone is
    if (this.ribbon.key != null) this.ribbon.update(Math.min(48, r.lastDt || 16), time, runners);
    // fallen: kept where it lies, for when this milestone comes back in view
    const tn = this.torn.get(this.ribbon.key);
    if (tn && !tn.pts && this.ribbon.state === 'lying') tn.pts = Float32Array.from(this.ribbon.pos);
    if (this.ribbon.snap) {
      // off the poles: a little pop at both
      this.ribbon.snap = false;
      for (const x of POLE_X) r.burst?.(x, this.ribbon.z, 5, { color: [1, 0.85, 0.45], speed: 0.07, size: 2.4, life: 450, up: 0.06, add: true });
    }
    const s = this.#spot(sim, zTop, zBot);
    this.root.visible = this.signs.visible = Boolean(s);
    this.ribbon.mesh.visible = this.ribbon.seen(zTop, zBot);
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
      if (this.ribbon.key !== s.key) {
        this.ribbon.reset(s.key, s.z, s.label, this.torn.get(s.key) || null);
        this.ribbon.mesh.visible = this.ribbon.seen(zTop, zBot);
      }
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
    // taken by the first one through
    let cheer = null;
    if (this.ribbon.state === 'whole') {
      for (const p of runners) {
        const front = p.y + s.dir * p.R;
        if (s.dir < 0 ? front > s.z : front < s.z) continue;
        this.torn.set(s.key, { x: p.x, dir: s.dir });
        this.ribbon.take(p, s.dir);
        this.tornAt = time;
        r.burst?.(p.x, s.z, 14, { color: [1, 0.25, 0.25], speed: 0.12, size: 2.4, life: 650, up: 0.12 });
        r.burst?.(p.x, s.z, 10, { color: [1, 0.85, 0.3], speed: 0.1, size: 2, life: 600, up: 0.14, add: true });
        if (p.me) audio.play('pop', 0.6);
        break;
      }
    }
    // everybody cheers, arms up, for a few seconds after it is taken (then as the snowmen run past)
    if (this.tornAt && time - this.tornAt < 3500) cheer = { y: s.z };
    else cheer = runners.find((p) => p.me) || null;
    this.crowd.update(time, zTop, zBot, cheer, r.q?.crowdDensity ?? 1, r.fires);
  }
}
