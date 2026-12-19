/*
 * Bonhomme: a snowman runner. https://github.com/gre/bonhomme
 * Copyright (C) 2014-2026 @greweb
 *
 * This program is free software: you can redistribute it and/or modify it under the terms of the
 * GNU General Public License as published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version. See LICENSE.
 */

// Flocks of birds on the snow (render-only, medium+ quality): sparrows, robins or crows hop about,
// peck at the snow and leave little three-toed prints; when a snowman comes near (the player, the
// others, the echoes) they take off in a burst and fly away; once the coast is clear they come back,
// circle down and land around their spot again, one after another.
// All the birds are one instanced mesh (wings and head posed in the vertex shader), all the prints
// another (they fade in the shader): two draw calls, none when no flock is in view.
import * as THREE from '../../vendor/three/three.module.min.js';
import { InstancedMesh } from './instanced.js';
import { CHUNK, TICK_MS, rngInt } from '../sim/sim.js';
import { flockOf, FLOCK_R } from '../sim/flocks.js';
import { shopBox } from '../sim/items.js';
import { audio } from '../audio/audio.js';

const MAX_BIRDS = 128;
const MAX_PRINTS = 512;
const PER_FLOCK = { medium: 18, high: 25, ultra: 25 }; // low: none
const SCARE_R = FLOCK_R + 90; // a snowman this close to the flock's centre: they all fly away
const CLEAR_R = 200; // they come back once nobody is this close to their spot (20 m)
const AWAY_MS = 2200; // flight out before they are out of sight (then they wait, not drawn)
const PRINT_LIFE = 40000; // ms a print takes to fade away
const SIZE = 1.6; // world units per model unit (a sparrow ≈ 9.5 long: a bit bigger than life, to read at this distance)
const FOLD = -1.3; // wing angle at rest (along the flank)
const PECK_MS = 230;
// part of the model (vertex colour r = part / 8): back, belly, head, beak, left wing, right wing, tail
const PALETTE = [
  // sparrow
  ['#8a6440', '#d9c9a9', '#7b6a5a', '#3b3430', '#6e4a2c', '#6e4a2c', '#5f4430', '#000000'],
  // robin
  ['#7a6a52', '#e8692e', '#d9662f', '#2c2824', '#6c5c46', '#6c5c46', '#65563f', '#000000'],
  // crow
  ['#23262d', '#2b2e36', '#1d2026', '#33363e', '#1f222a', '#1f222a', '#1d2027', '#000000'],
];
const SCALE = [1, 1.05, 1.7];

// the pose of a vertex: wings rotate about the shoulders (aBird.y), the head about the neck (aBird.z)
const POSE_GLSL = `
attribute vec4 aBird;
#ifndef USE_COLOR
attribute vec3 color;
#endif
vec3 bRotZ(vec3 p, float a) { float c = cos(a), s = sin(a); return vec3(c * p.x - s * p.y, s * p.x + c * p.y, p.z); }
vec3 bRotX(vec3 p, float a) { float c = cos(a), s = sin(a); return vec3(p.x, c * p.y - s * p.z, s * p.y + c * p.z); }
vec3 bPose(vec3 p, float pv) {
  float part = floor(color.r * 8.0 + 0.5);
  if (part > 3.5 && part < 5.5) {
    float s = part < 4.5 ? -1.0 : 1.0;
    vec3 o = vec3(s * 1.05, 3.05, 0.0) * pv;
    p = bRotZ(p - o, aBird.y * s) + o;
  } else if (part > 1.5 && part < 3.5) {
    vec3 o = vec3(0.0, 2.9, 1.2) * pv;
    p = bRotX(p - o, aBird.z) + o;
  }
  return p;
}
`;

function posed(mat, palette) {
  mat.onBeforeCompile = (shader) => {
    if (palette) shader.uniforms.uPal = { value: palette };
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${POSE_GLSL}${palette ? 'uniform vec3 uPal[24];\n' : ''}`)
      .replace('#include <begin_vertex>', '#include <begin_vertex>\ntransformed = bPose(transformed, 1.0);');
    if (palette)
      shader.vertexShader = shader.vertexShader
        .replace('#include <beginnormal_vertex>', '#include <beginnormal_vertex>\nobjectNormal = bPose(objectNormal, 0.0);')
        .replace('#include <color_vertex>', 'vColor = vec4(uPal[int(aBird.x + 0.5) * 8 + int(floor(color.r * 8.0 + 0.5))], 1.0);');
  };
  mat.customProgramCacheKey = () => 'bonhomme-birds-' + (palette ? 'c' : 'd');
  return mat;
}

/** One low-poly bird (facing +z, feet at y 0), its parts in the vertex colour. */
function birdGeometry() {
  const parts = [];
  const add = (geo, part, [x, y, z], [sx, sy, sz] = [1, 1, 1], rx = 0) => {
    const g = geo.index ? geo.toNonIndexed() : geo;
    g.scale(sx, sy, sz);
    if (rx) g.rotateX(rx);
    g.translate(x, y, z);
    const n = g.attributes.position.count;
    g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(n * 3).fill(part / 8), 3));
    parts.push(g);
  };
  add(new THREE.SphereGeometry(1, 7, 5), 0, [0, 2.35, -0.1], [1.55, 1.35, 2.3]);
  add(new THREE.SphereGeometry(1, 7, 5), 1, [0, 1.95, 0.45], [1.35, 1.2, 1.85]);
  add(new THREE.SphereGeometry(1.2, 7, 5), 2, [0, 3.65, 1.75]);
  add(new THREE.ConeGeometry(0.36, 1.1, 4).rotateX(Math.PI / 2), 3, [0, 3.55, 3.2]);
  add(new THREE.BoxGeometry(2.5, 0.22, 2.1), 4, [-1.05 - 1.25, 3.05, -0.3]);
  add(new THREE.BoxGeometry(2.5, 0.22, 2.1), 5, [1.05 + 1.25, 3.05, -0.3]);
  add(new THREE.BoxGeometry(1.1, 0.22, 2.2), 6, [0, 2.75, -2.6], [1, 1, 1], -0.35);
  const geo = new THREE.BufferGeometry();
  for (const name of ['position', 'normal', 'color']) {
    const arrs = parts.map((g) => g.attributes[name].array);
    const out = new Float32Array(arrs.reduce((s, a) => s + a.length, 0));
    let o = 0;
    for (const a of arrs) out.set(a, (o += a.length) - a.length);
    geo.setAttribute(name, new THREE.BufferAttribute(out, 3));
  }
  for (const g of parts) g.dispose();
  return geo;
}

/** A bird's foot: three toes forward, one back (white on transparent, tinted by the material). */
function printTexture() {
  const cv = document.createElement('canvas');
  cv.width = cv.height = 64;
  const g = cv.getContext('2d');
  g.strokeStyle = '#fff';
  g.lineCap = 'round';
  g.lineWidth = 8;
  const toe = (x, y) => {
    g.beginPath();
    g.moveTo(32, 40);
    g.lineTo(x, y);
    g.stroke();
  };
  toe(32, 6);
  toe(12, 16);
  toe(52, 16);
  toe(32, 58);
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

const M = new THREE.Matrix4();
const Q = new THREE.Quaternion();
const E = new THREE.Euler(0, 0, 0, 'YXZ');
const P = new THREE.Vector3();
const S = new THREE.Vector3();

export class Flocks {
  constructor(scene) {
    this.scene = scene;
    this.specs = new Map(); // chunk key -> flock spec or null
    this.live = new Map(); // flock id -> { spec, birds, fled }
    this.sim = null; // the run (a new Sim: the flocks come back, the prints go)
    this.w = 0;
    this.now = 0; // ms of world time: the birds and the prints' fade stop with the game (pause, countdown)
    this.nPrint = 0;
    this.printZ = new Float32Array(MAX_PRINTS);

    const pal = PALETTE.flat().map((c) => new THREE.Color(c));
    const geo = birdGeometry();
    this.aBird = new THREE.InstancedBufferAttribute(new Float32Array(MAX_BIRDS * 4), 4).setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('aBird', this.aBird);
    const mat = posed(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.8, flatShading: true }), pal);
    this.birds = new InstancedMesh(geo, mat, MAX_BIRDS);
    this.birds.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.birds.customDepthMaterial = posed(new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking }), null);
    this.birds.customDistanceMaterial = posed(new THREE.MeshDistanceMaterial(), null);
    this.birds.frustumCulled = false; // (their bounds change every frame: hidden instead when no flock is near)
    this.birds.count = 0;
    this.birds.visible = false;
    scene.add(this.birds);

    const pgeo = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
    this.aBorn = new THREE.InstancedBufferAttribute(new Float32Array(MAX_PRINTS).fill(-1e9), 1);
    pgeo.setAttribute('aBorn', this.aBorn);
    const pmat = new THREE.MeshBasicMaterial({
      map: printTexture(),
      color: 0x5d7598,
      transparent: true,
      opacity: 0.75,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });
    this.printNow = { value: 0 };
    pmat.onBeforeCompile = (shader) => {
      shader.uniforms.uNow = this.printNow;
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nattribute float aBorn;\nuniform float uNow;\nvarying float vFade;')
        .replace('#include <begin_vertex>', `#include <begin_vertex>\nvFade = 1.0 - smoothstep(${PRINT_LIFE * 0.35}.0, ${PRINT_LIFE}.0, uNow - aBorn);`);
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\nvarying float vFade;')
        .replace('#include <map_fragment>', '#include <map_fragment>\ndiffuseColor.a *= vFade;');
    };
    pmat.customProgramCacheKey = () => 'bonhomme-bird-prints';
    this.prints = new InstancedMesh(pgeo, pmat, MAX_PRINTS);
    this.prints.frustumCulled = false;
    this.prints.count = 0;
    this.prints.visible = false;
    this.prints.renderOrder = -1;
    scene.add(this.prints);
  }

  #reset() {
    this.live.clear();
    this.nPrint = 0;
    this.prints.count = 0;
    this.prints.visible = false;
  }

  #print(x, z, h, s) {
    const i = this.nPrint++ % MAX_PRINTS;
    E.set(0, h + Math.PI, 0);
    Q.setFromEuler(E);
    M.compose(P.set(x, 0.3, z), Q, S.set(s, 1, s));
    this.prints.setMatrixAt(i, M);
    this.aBorn.array[i] = this.now;
    this.printZ[i] = z;
    this.prints.instanceMatrix.needsUpdate = true;
    this.aBorn.needsUpdate = true;
    this.prints.count = Math.min(this.nPrint, MAX_PRINTS);
  }

  #spawn(spec, cap) {
    const r = rngInt(spec.seed);
    const birds = [];
    for (let k = 0; k < Math.min(spec.n, cap); k++) {
      // sparrows with a few robins among them, robins with sparrows, crows alone
      const sp = spec.species === 2 ? 2 : r() < (spec.species === 1 ? 0.6 : 0.15) ? 1 : 0;
      const a = r() * Math.PI * 2;
      const d = Math.sqrt(r()) * FLOCK_R * 0.85;
      birds.push({
        sp,
        s: SIZE * SCALE[sp] * (0.9 + r() * 0.2),
        x: spec.x + Math.cos(a) * d,
        z: spec.z + Math.sin(a) * d,
        y: 0,
        h: r() * Math.PI * 2,
        mode: 'idle',
        t: r() * 900,
        n: 0,
        peck: 0,
        wing: FOLD,
        pitch: 0,
        side: 1,
        r,
      });
    }
    return { spec, birds, fled: false, t: 0 };
  }

  update(renderer, sim, chunks, view, zTop, zBot) {
    const cap = PER_FLOCK[renderer.quality] || 0;
    if (sim !== this.sim) {
      this.sim = sim;
      this.w = sim.w;
      this.#reset();
    }
    if (!cap) {
      this.birds.visible = false;
      this.prints.visible = false;
      this.live.clear();
      return;
    }
    const step = Math.max(0, Math.min(50, (sim.w - this.w) * TICK_MS));
    this.w = sim.w;
    this.now += step;
    this.printNow.value = this.now;

    // the flocks of the chunks in view (one that went out of view comes back on the ground, as if it landed meanwhile)
    const want = new Set();
    for (const c of chunks) {
      const y0 = -c.i * CHUNK;
      if (c.i < 3 || y0 > zBot + 100 || y0 + CHUNK < zTop - 100) continue;
      const key = `${sim.seed}|${sim.rules}|${c.i}`;
      if (!this.specs.has(key)) {
        const boxes = sim.shops
          ? sim.shops
              .upTo(y0)
              .filter((sh) => Math.abs(sh.y - (y0 + CHUNK / 2)) < CHUNK + 400)
              .map((sh) => shopBox(sh))
          : [];
        this.specs.set(
          key,
          flockOf(sim.seed, c, (k) => sim.chunk(k), boxes),
        );
        if (this.specs.size > 96) this.specs.delete(this.specs.keys().next().value);
      }
      const spec = this.specs.get(key);
      if (!spec) continue;
      want.add(spec.id);
      if (!this.live.has(spec.id)) this.live.set(spec.id, this.#spawn(spec, cap));
    }
    // out of view: forgotten (back on the ground next time), unless some birds are still flying in sight
    for (const [id, f] of this.live) if (!want.has(id) && !f.birds.some((b) => b.mode === 'fly' || b.mode === 'back')) this.live.delete(id);

    const actors = [];
    const p = sim.p;
    if (p && !p.dead) actors.push({ x: p.x, y: p.y, local: true });
    for (const o of view.others || []) if (!o.dead && !o.hidden) actors.push({ x: o.x, y: o.y, local: false });
    // a snowball or a fireball flying through the flock scares it too (only if a flock is still on the ground)
    // (the balls read in place: sim.balls would build a new array every frame)
    const ballNear = (sp) => {
      const R2 = (FLOCK_R + 15) ** 2; // a ball: only through the flock itself
      const hit = (bl) => (bl.x - sp.x) ** 2 + (bl.y - sp.z) ** 2 < R2;
      for (const bl of sim.own || []) if (hit(bl)) return bl;
      for (const cw of sim.active?.values() || []) for (const bl of cw.balls) if (hit(bl)) return bl;
      return null;
    };
    const nearest = (sp, R) => {
      let near = null;
      let best = R * R;
      for (const a of actors) {
        const d2 = (a.x - sp.x) ** 2 + (a.y - sp.z) ** 2;
        if (d2 < best) ((best = d2), (near = a));
      }
      return near || ballNear(sp);
    };

    let n = 0;
    const A = this.aBird.array;
    for (const [id, f] of this.live) {
      const sp = f.spec;
      if (!f.fled) {
        const near = nearest(sp, SCARE_R);
        if (near) this.#scare(f, near, p);
      } else if (f.birds.every((b) => b.mode === 'away') && (f.t -= step) <= 0 && !nearest(sp, CLEAR_R)) this.#back(f, p);
      for (const b of f.birds) {
        if (b.mode === 'away') continue;
        if (b.mode === 'fly') this.#fly(b, step);
        else if (b.mode === 'back') this.#land(b, f, step, p);
        else this.#ground(b, f, step);
        if (n >= MAX_BIRDS || b.mode === 'away' || (b.mode === 'back' && b.back.t <= 0)) continue; // (not yet on its way back: unseen)
        E.set(b.pitch, b.h, 0);
        Q.setFromEuler(E);
        M.compose(P.set(b.x, b.y, b.z), Q, S.setScalar(b.s));
        this.birds.setMatrixAt(n, M);
        A[n * 4] = b.sp;
        A[n * 4 + 1] = b.wing;
        A[n * 4 + 2] = b.peck;
        n++;
      }
    }
    this.birds.count = n;
    const warm = !renderer.warm?.done; // the shader warm-up: drawn empty, so that its programs compile then
    this.birds.visible = n > 0 || warm;
    if (warm) this.birds.castShadow = Boolean(renderer.q.shadows);
    if (n) {
      this.birds.instanceMatrix.needsUpdate = true;
      this.aBird.needsUpdate = true;
      this.birds.castShadow = Boolean(renderer.q.shadows);
    }
    // the prints are drawn only while some of them, not yet faded, lie in view
    let shown = false;
    const B = this.aBorn.array;
    for (let i = 0; i < this.prints.count && !shown; i++) shown = this.now - B[i] < PRINT_LIFE && this.printZ[i] > zTop - 20 && this.printZ[i] < zBot + 20;
    this.prints.visible = shown || warm;
  }

  #scare(f, a, p) {
    f.fled = true;
    f.t = 600 + f.birds[0].r() * 1600; // at least this long away (after their flight out)
    let dmin = Infinity;
    for (const b of f.birds) dmin = Math.min(dmin, Math.hypot(b.x - a.x, b.z - a.y));
    for (const b of f.birds) {
      if (b.mode === 'away' || b.mode === 'fly') continue;
      const r = b.r;
      const dx = b.x - a.x;
      const dz = b.z - a.y;
      const d = Math.hypot(dx, dz) || 1;
      // away from him (and a little up the screen or down, at random), the nearest first
      const ang = Math.atan2(dx, dz) + (r() - 0.5) * 1.3;
      b.fly = {
        delay: (d - dmin) * 4 + r() * 280,
        dx: Math.sin(ang),
        dz: Math.cos(ang),
        v: 0.05,
        vmax: 0.38 + r() * 0.16, // faster than a snowman (0.25)
        vy: 0.05 + r() * 0.04,
        ph: r() * 6.28,
        t: 0,
      };
      // coming down: off again at once
      if (b.mode === 'back' && b.back.t <= 0) b.mode = 'away'; // not on its way yet: it stays away
      else if (b.mode === 'back') ((b.mode = 'fly'), (b.fly.delay = 0), (b.fly.v = 0.2), (b.fly.vy = 0.08));
    }
    // a soft flutter: loud for him, softer for one scared by somebody else near him
    const dp = p && !p.dead ? Math.hypot(f.spec.x - p.x, f.spec.z - p.y) : Infinity;
    if (a.local) audio.play?.('flock', Math.min(1, f.birds.length / 14));
    else if (dp < 450) audio.play?.('flock', 0.35);
  }

  #ground(b, f, step) {
    const r = b.r;
    if (b.fly) {
      b.fly.delay -= step;
      if (b.fly.delay <= 0) {
        b.mode = 'fly';
        b.y = Math.max(b.y, 0.5);
        b.peck = 0;
        return;
      }
      if (b.mode === 'peck') ((b.mode = 'idle'), (b.pitch = 0)); // heads up
    }
    b.t -= step;
    if (b.mode === 'idle') {
      b.peck *= 0.8;
      b.wing = FOLD;
      if (b.t > 0) return;
      const u = r();
      if (b.fly) b.t = 100;
      else if (u < 0.5) ((b.mode = 'peck'), (b.n = 1 + Math.floor(r() * 4)), (b.t = PECK_MS));
      else if (u < 0.88) this.#hop(b, f, b.sp === 2 ? 2 + Math.floor(r() * 4) : 1 + Math.floor(r() * 3));
      else ((b.mode = 'turn'), (b.h0 = b.h), (b.h1 = b.h + (r() - 0.5) * 2.6), (b.t = 220));
    } else if (b.mode === 'peck') {
      b.peck = Math.sin(Math.PI * (1 - Math.max(0, b.t) / PECK_MS)) * 1.05;
      b.pitch = b.peck * 0.22;
      if (b.t > 0) return;
      b.peck = 0;
      b.pitch = 0;
      if (--b.n > 0) b.t = PECK_MS + r() * 60;
      else ((b.mode = 'idle'), (b.t = 250 + r() * 900));
    } else if (b.mode === 'turn') {
      const u = 1 - Math.max(0, b.t) / 220;
      b.h = b.h0 + (b.h1 - b.h0) * u;
      b.y = Math.sin(Math.PI * u) * 0.5 * b.s;
      if (b.t <= 0) ((b.y = 0), (b.mode = 'idle'), (b.t = 200 + r() * 700));
    } else if (b.mode === 'hop') {
      const H = b.hop;
      const u = Math.min(1, 1 - b.t / H.ms);
      b.x = H.x0 + (H.x1 - H.x0) * u;
      b.z = H.z0 + (H.z1 - H.z0) * u;
      b.y = Math.sin(Math.PI * u) * H.lift;
      b.wing = FOLD + Math.sin(Math.PI * u) * (b.sp === 2 ? 0.1 : 0.35);
      if (b.t > 0) return;
      b.y = 0;
      this.#feet(b);
      if (--b.n > 0) this.#hop(b, f, b.n, true);
      else ((b.mode = 'idle'), (b.t = 300 + r() * 1100));
    }
  }

  /** The next hop (a step, for a crow), toward somewhere in the flock. */
  #hop(b, f, n, chain = false) {
    const r = b.r;
    const sp = f.spec;
    let h = (chain ? b.h : b.h + (r() - 0.5) * 1.6) + (r() - 0.5) * 0.4;
    const walk = b.sp === 2;
    const len = (walk ? 1.6 : 2.4 + r() * 1.8) * b.s;
    if (Math.hypot(b.x + Math.sin(h) * len - sp.x, b.z + Math.cos(h) * len - sp.z) > FLOCK_R) h = Math.atan2(sp.x - b.x, sp.z - b.z) + (r() - 0.5) * 0.9;
    b.h = h;
    b.n = n;
    b.mode = 'hop';
    const ms = walk ? 230 : 150 + r() * 40;
    b.t = ms;
    b.hop = { x0: b.x, z0: b.z, x1: b.x + Math.sin(h) * len, z1: b.z + Math.cos(h) * len, ms, lift: (walk ? 0.25 : 0.9) * b.s };
  }

  /** Prints where it landed: both feet side by side (a hop), one foot (a crow's step). */
  #feet(b) {
    const cx = Math.cos(b.h);
    const sx = -Math.sin(b.h);
    const w = 0.55 * b.s;
    const ps = 2.8 * b.s;
    if (b.sp === 2) {
      b.side = -b.side;
      this.#print(b.x + cx * w * b.side, b.z + sx * w * b.side, b.h + b.side * 0.15, ps);
    } else {
      for (const sd of [-1, 1]) this.#print(b.x + cx * w * sd, b.z + sx * w * sd, b.h + sd * 0.2, ps);
    }
  }

  #fly(b, step) {
    const F = b.fly;
    F.t += step;
    F.v = Math.min(F.vmax, F.v + step * 0.0012);
    F.vy = Math.min(0.22, F.vy + step * 0.0001);
    b.x += F.dx * F.v * step;
    b.z += F.dz * F.v * step;
    b.y += F.vy * step;
    b.h = Math.atan2(F.dx, F.dz);
    b.pitch = -0.45;
    b.peck = -0.15;
    b.wing = 0.15 + Math.sin(F.ph + F.t * 0.055) * 1.0;
    if (F.t > AWAY_MS || b.y > 400) b.mode = 'away';
  }

  /** The coast is clear: the birds come back one after another, each to a new spot around the flock's. */
  #back(f, p) {
    f.fled = false;
    const sp = f.spec;
    for (const b of f.birds) {
      const r = b.r;
      const a = r() * Math.PI * 2;
      const d = Math.sqrt(r()) * FLOCK_R * 0.85;
      // from where it went (high, out of sight), down a spiral: about one turn around its landing spot
      const tx = sp.x + Math.cos(a) * d;
      const tz = sp.z + Math.sin(a) * d;
      const r0 = Math.min(260, Math.hypot(b.x - tx, b.z - tz));
      const a0 = Math.atan2(b.z - tz, b.x - tx);
      b.back = {
        tx,
        tz,
        r0,
        a0,
        y0: Math.min(b.y, 200),
        turn: (r() < 0.5 ? -1 : 1) * (1.2 + r() * 1.2) * Math.PI,
        ms: 2200 + r() * 1200,
        t: -r() * 1800,
        ph: r() * 6.28,
      };
      b.mode = 'back';
      b.fly = null;
    }
    f.landed = false;
  }

  #land(b, f, step, p) {
    const B = b.back;
    B.t += step;
    const u = Math.max(0, Math.min(1, B.t / B.ms));
    const k = (1 - u) ** 1.4;
    const a = B.a0 + B.turn * u;
    const x = B.tx + Math.cos(a) * B.r0 * k;
    const z = B.tz + Math.sin(a) * B.r0 * k;
    if (u > 0 && (x !== b.x || z !== b.z)) b.h = Math.atan2(x - b.x, z - b.z);
    b.x = x;
    b.z = z;
    b.y = B.y0 * (1 - u) ** 1.8;
    b.pitch = u > 0.85 ? -0.6 : 0.1; // the last metres: nose up, braking
    b.peck = -0.1;
    b.wing = u > 0.85 ? 0.1 + Math.sin(B.ph + B.t * 0.08) * 1.1 : 0.2 + Math.sin(B.ph + B.t * 0.04) * 0.6;
    if (u < 1) return;
    ((b.y = 0), (b.pitch = 0), (b.peck = 0), (b.wing = FOLD), (b.mode = 'idle'), (b.t = 300 + b.r() * 900), (b.back = null));
    this.#feet(b);
    if (!f.landed) {
      // a softer flutter as the first one lands, if he is around
      f.landed = true;
      if (p && !p.dead && Math.hypot(f.spec.x - p.x, f.spec.z - p.y) < 450) audio.play?.('flock', 0.2);
    }
  }
}
