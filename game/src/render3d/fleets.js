/*
 * Bonhomme: a snowman runner. https://github.com/gre/bonhomme
 * Copyright (C) 2014-2026 @greweb
 *
 * This program is free software: you can redistribute it and/or modify it under the terms of the
 * GNU General Public License as published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version. See LICENSE.
 */

// things drawn many times, instanced (one draw call per part whatever their number).
//
// CarFleet: every car drawn instanced: one InstancedMesh per part (body per material, cabin and roof
// of a car or of a van, stripe, roof snow, headlight halos, ground blob), whatever the number of cars.
// Same look as one buildCar2 (gfx2.js) per car, which cost ~15 draw calls per car (25 cars in view:
// ~380 calls with the shadow pass); here ~16 in all. The paint is the instance colour (white material
// × instance colour = the car's paint), the halos face the camera like the sprites they replace.
// Rendering only: reads the cars of the simulation's view, never changes them.
import * as THREE from '../../vendor/three/three.module.min.js';
import { InstancedMesh } from './instanced.js';
import { SF } from './study.js';
import { car2Parts } from './models.js';
import { crossCars } from '../sim/crossroads.js';

// ── a car's life (rules ≥ 23 crossings): read from the simulation's own timetable, the same for all ──
// The crossing cars brake to their line, wait, pull away (carS). From their speed a little before and
// after now (crossCars at t ± D, read only), each gets: `pitch` (−1 braking hard … +1 pulling away: the
// nose dips, the tail squats) and `brake` (its brake lights: slowing to its line or held at it, off just
// before it goes). Lit brake lights say « this car is about to wait »: the moment it is safe to pass.
const D = 160; // ms: speed difference window (the braking lasts ~570 ms, the pulling away 900 ms)
const LOOK = 700; // ms: the brake lights come on this long before it slows (the driver sees the line)
const speeds = (z, t) => {
  const m = new Map();
  for (const c of crossCars(z, t, [], false)) m.set(c.key, Math.hypot(c.vx, c.vy));
  return m;
};
/** Sets pitch and brake on the crossing cars list[from…] (all of zone z, at time t). */
export function carMotion(z, t, list, from = 0) {
  if (list.length <= from) return;
  const before = speeds(z, t - D);
  const after = speeds(z, t + D);
  const later = speeds(z, t + LOOK);
  const full = z.v;
  for (let i = from; i < list.length; i++) {
    const c = list[i];
    const v = Math.hypot(c.vx, c.vy);
    const v0 = before.get(c.key) ?? v;
    const v1 = after.get(c.key) ?? v;
    const v2 = later.get(c.key) ?? v;
    // full speed lost in ~570 ms braking, gained in 900 ms: both near ±1
    c.pitch = Math.max(-1, Math.min(1, ((v1 - v0) / (2 * D)) * (600 / full)));
    const still = v < 0.05 * full;
    c.brake = still ? (v1 < 0.05 * full ? 1 : 0) : v2 < v * 0.8 || v1 < v0 * 0.97 ? 1 : 0;
  }
}

/** Marks the first `n` items of a dynamic attribute for upload, not the whole array (three sends the
 *  update ranges only). Weak devices pay for every byte sent to the GPU process each frame. */
export function sendFirst(attr, n) {
  if (SF.send !== null) return SF.send(attr, n); // perf study hook (qx=upMerge): one test when off
  attr.clearUpdateRanges();
  if (n > 0) attr.addUpdateRange(0, Math.min(n, attr.count) * attr.itemSize);
  attr.needsUpdate = n > 0;
}

const m4 = new THREE.Matrix4();
const local = new THREE.Matrix4();
const ROOT = new THREE.Matrix4(); // CarFleet.update's, reused
const BODY = new THREE.Matrix4();
const LAMP_Z = [-13, 13]; // a pair of lamps, left and right (local z)
const q = new THREE.Quaternion();
const v3 = new THREE.Vector3();
const s3 = new THREE.Vector3();
const sphere = new THREE.Sphere();
const frustum = new THREE.Frustum();
const UP = new THREE.Vector3(0, 1, 0);
const ROT = [new THREE.Quaternion(), new THREE.Quaternion().setFromAxisAngle(UP, Math.PI)];
const turn = new THREE.Quaternion(); // a car of a road crossing (any heading)
// a car (86 long), its light cones (to 154 ahead) and its shadow (~65 towards +x +z): this sphere
// around (x + 30 ahead, 15, y + 20)
const REACH = 135;
// rad at pitch ±1. Braking: the body tips over its front bumper's foot (the tail lifts ~6, the nose
// stays above the road); pulling away: over the rear one (the nose lifts).
const PITCH = 0.08;
const pitchQ = new THREE.Quaternion();
const AXIS_Z = new THREE.Vector3(0, 0, 1);
const pivot = new THREE.Matrix4();
const unpivot = new THREE.Matrix4();

/** Local matrix of a part (position, uniform rotation none, scale). */
const at = (x, y, z, sx, sy, sz) => new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion(), new THREE.Vector3(sx, sy, sz));

export class CarFleet {
  constructor(kit, scene) {
    this.kit = kit;
    this.scene = scene;
    const G = car2Parts(kit);
    const g = kit.geo;
    this.paint = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.28, metalness: 0.4 });
    if (!kit.lampGlow.map) kit.lampGlow.map = kit.glowTex;
    this.haloMat = new THREE.MeshBasicMaterial({
      map: kit.glowTex,
      color: kit.lampGlow.color,
      transparent: true,
      opacity: kit.lampGlow.opacity,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.haloGeo = new THREE.PlaneGeometry(1, 1);
    // brake lights: a red glow behind the car (instanced like the halos, no material per car)
    this.brakeMat = new THREE.MeshBasicMaterial({
      map: kit.glowTex,
      color: '#ff1a0a',
      transparent: true,
      opacity: 1,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.cargoMat = new THREE.MeshStandardMaterial({ color: '#eef2f7', roughness: 0.55, metalness: 0.1 });
    // parts: geometry, material, colour by paint?, shadow (cast, receive), which vehicles
    // Feedback #68: 4 vehicle styles (sedan, compact, van, truck) + optional roof snow (~30% of vehicles)
    const parts = kit.car2Body.map((b) => ({
      geo: b.geo,
      mat: b.mat || this.paint,
      paint: !b.mat,
      cast: b.cast,
      recv: !b.mat,
      who: 'all',
      cone: b.mat === kit.coneMat,
      wheel: b.mat === kit.rubber || b.mat === kit.hubcap, // the body pitches over its wheels
    }));
    parts.push(
      { geo: G.cabin, mat: kit.glass, cast: true, recv: true, who: 'car' },
      { geo: G.cabin, mat: kit.glass, cast: true, recv: true, who: 'compact', local: at(-3, -1, 0, 0.84, 0.88, 0.96) },
      { geo: G.vanCabin, mat: kit.glass, cast: true, recv: true, who: 'van' },
      { geo: G.roof, mat: this.paint, paint: true, cast: true, recv: true, who: 'car' },
      { geo: G.roof, mat: this.paint, paint: true, cast: true, recv: true, who: 'compact', local: at(-3, -1.6, 0, 0.84, 0.88, 0.96) },
      { geo: G.vanRoof, mat: this.paint, paint: true, cast: true, recv: true, who: 'van' },
      // Truck: forward cab + tall light cargo box behind (gently rounded edges, Kanban #123)
      { geo: G.truckCab, mat: this.paint, paint: true, cast: true, recv: true, who: 'truck' },
      { geo: g.box, mat: kit.glass, cast: false, recv: false, who: 'truck', local: at(30, 20, 0, 9, 8, 30) },
      { geo: G.truckCargo, mat: this.cargoMat, cast: true, recv: true, who: 'truck' },
      { geo: g.box, mat: kit.paint, who: 'stripe', local: at(0, 16.7, 0, 80, 0.4, 6) },
      { geo: kit.car2Snow, mat: kit.snowSmooth, recv: true, who: 'carSnow', local: at(0, 0, 0, 1, 1, 1.1) },
      { geo: kit.car2Snow, mat: kit.snowSmooth, recv: true, who: 'vanSnow', local: at(-4, 4, 0, 1.7, 1, 1.1) },
      { geo: g.plane, mat: kit.blob, who: 'blob', local: at(4, 0.3, 5, 110, 1, 70) },
      { geo: this.haloGeo, mat: this.brakeMat, who: 'brake' },
      { geo: this.haloGeo, mat: this.haloMat, who: 'halo' },
    );
    this.parts = parts;
    this.cap = 0;
    this.meshes = [];
    this.#grow(48);
    this.blobs = true;
  }

  #grow(cap) {
    for (const m of this.meshes) (this.scene.remove(m), m.dispose());
    this.cap = cap;
    this.meshes = this.parts.map((p) => {
      const n = p.who === 'halo' || p.who === 'brake' ? cap * 2 : cap;
      const m = new InstancedMesh(p.geo, p.mat, n);
      m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      if (p.paint) {
        m.setColorAt(0, new THREE.Color());
        m.instanceColor.setUsage(THREE.DynamicDrawUsage);
      }
      m.castShadow = Boolean(p.cast);
      m.receiveShadow = Boolean(p.recv);
      m.frustumCulled = false; // culled per car below
      m.count = 0;
      p.mesh = m;
      this.scene.add(m);
      return m;
    });
  }

  /** Draw these cars ({ x, y, vx, look: { color, van, stripe } }). `warm`: shader warm-up still going,
   *  a part with no car in view draws one copy far behind the camera, so its program is compiled now.
   *  `(shDx, shDz)`: unit XZ direction away from the sun for world-space ground shadow offset. */
  update(cars, camera, blobs, warm, shDx = 0.6, shDz = 0.8, opt = {}) {
    const halos = opt.halos ?? true;
    const cones = opt.cones ?? true;
    if (cars.length > this.cap) this.#grow(Math.ceil(cars.length * 1.5));
    camera.updateMatrixWorld();
    frustum.setFromProjectionMatrix(m4.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
    this.haloMat.opacity = this.kit.lampGlow.opacity;
    this.haloMat.color.copy(this.kit.lampGlow.color);
    for (const p of this.parts) p.n = 0;
    const root = ROOT;
    const body = BODY;
    const brakeP = this.parts[this.parts.length - 2];
    for (const c of cars) {
      const back = c.vx > 0 ? 0 : 1;
      // a car of a road crossing has its own heading (c.ca, c.sa: carrefour.js); else along its road
      const fx = c.cross ? c.ca : back ? -1 : 1;
      const fy = c.cross ? c.sa : 0;
      sphere.center.set(c.x + fx * 30, 15, c.y + fy * 30 + 20);
      sphere.radius = REACH;
      if (!frustum.intersectsSphere(sphere)) continue;
      // Deterministic visual style & optional roof snow from car key (pure rendering, feedback #68); the
      // hash kept on the car's look (the renderer keeps one look per car key while the car is around)
      let hv = c.look.hv;
      if (hv === undefined) {
        hv = 0;
        const ks = String(c.key || '');
        for (let i = 0; i < ks.length; i++) hv = (hv * 31 + ks.charCodeAt(i)) | 0;
        c.look.hv = hv = Math.abs(hv);
      }
      const style = c.look.van ? (hv % 2 === 0 ? 'truck' : 'van') : hv % 5 === 0 ? 'compact' : 'car';
      const hasSnow = hv % 3 === 0; // only ~1/3 of vehicles carry roof snow
      const rotQ = c.cross ? turn.setFromAxisAngle(UP, -Math.atan2(fy, fx)) : ROT[back];
      root.compose(v3.set(c.x, 0, c.y), rotQ, s3.set(1, 1, 1));
      // the body pitches (the wheels stay on the road)
      const pitch = c.pitch || 0;
      if (pitch) {
        pitchQ.setFromAxisAngle(AXIS_Z, pitch * PITCH);
        body
          .multiplyMatrices(root, pivot.makeTranslation(pitch < 0 ? 44 : -44, 0.5, 0))
          .multiply(unpivot.makeRotationFromQuaternion(pitchQ))
          .multiply(pivot.makeTranslation(pitch < 0 ? -44 : 44, -0.5, 0));
      } else body.copy(root);
      for (const p of this.parts) {
        const w = p.who;
        if (w === 'halo' || w === 'brake') continue;
        if (p.cone && !cones) continue;
        if (w === 'car' && style !== 'car') continue;
        if (w === 'compact' && style !== 'compact') continue;
        if (w === 'van' && style !== 'van') continue;
        if (w === 'truck' && style !== 'truck') continue;
        if (w === 'carSnow' && !(hasSnow && style === 'car')) continue;
        if (w === 'vanSnow' && !(hasSnow && style === 'van')) continue;
        if (w === 'stripe' && !(c.look.stripe && style !== 'truck')) continue;
        if (w === 'blob') {
          if (!blobs) continue;
          // Offset in world space away from the sun regardless of the car's travel direction
          p.mesh.setMatrixAt(p.n, m4.compose(v3.set(c.x + shDx * 14, 0.3, c.y + shDz * 14), rotQ, s3.set(122, 1, 78)));
          p.n++;
          continue;
        }
        const r = p.wheel ? root : body;
        p.mesh.setMatrixAt(p.n, p.local ? m4.multiplyMatrices(r, p.local) : r);
        if (p.paint) p.mesh.setColorAt(p.n, c.look.color);
        p.n++;
      }
      // headlight halos (were sprites): 16 wide, facing the camera
      if (halos) {
        const h = this.parts[this.parts.length - 1];
        for (const z of LAMP_Z) h.mesh.setMatrixAt(h.n++, m4.compose(v3.set(45, 10, z).applyMatrix4(body), camera.quaternion, s3.set(16, 16, 1)));
      }
      // brake lights: two red glows on the tail lamps, a broad one, as long as it brakes or waits
      if (c.brake && halos)
        for (const z of LAMP_Z) brakeP.mesh.setMatrixAt(brakeP.n++, m4.compose(v3.set(-50, 11, z).applyMatrix4(body), camera.quaternion, s3.set(36, 36, 1)));
    }
    for (const p of this.parts) {
      if (warm && p.n === 0 && (!p.cone || cones) && ((p.who !== 'halo' && p.who !== 'brake') || halos)) {
        p.mesh.setMatrixAt(0, local.makeTranslation(0, 0, 1e5)); // behind the camera, clipped
        if (p.paint) p.mesh.setColorAt(0, p.mat.color);
        p.n = 1;
      }
      p.mesh.count = p.n;
      p.mesh.visible = p.n > 0;
      sendFirst(p.mesh.instanceMatrix, p.n); // only the cars in view go to the GPU, not the whole fleet
      if (p.paint) sendFirst(p.mesh.instanceColor, p.n);
    }
  }
}

// FlakeFleet: the gold flakes (they come in lines of 3–6): 3 golden arms (box, goldMat) and a pulsing
// ring each, as buildPickup + upgradePickup made them (4 draw calls per flake), in 2 draw calls. The
// ring's opacity is per instance (an attribute multiplied into the alpha: exact, tone mapping included).
const FLAKE_ARM = new THREE.Vector3(18, 2, 3);
export class FlakeFleet {
  constructor(kit, scene, color) {
    this.cap = 0;
    this.kit = kit;
    this.scene = scene;
    this.color = new THREE.Color(color);
    this.ringGeo = new THREE.RingGeometry(0.8, 1, 32).rotateX(-Math.PI / 2);
    this.ringMat = new THREE.MeshBasicMaterial({ color: this.color, transparent: true, opacity: 1, depthWrite: false, blending: THREE.AdditiveBlending });
    this.ringMat.onBeforeCompile = (s) => {
      s.vertexShader = s.vertexShader
        .replace('#include <common>', '#include <common>\nattribute float aAlpha;\nvarying float vAlpha;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvAlpha = aAlpha;');
      s.fragmentShader = s.fragmentShader
        .replace('#include <common>', '#include <common>\nvarying float vAlpha;')
        .replace('#include <color_fragment>', '#include <color_fragment>\ndiffuseColor.a *= vAlpha;');
    };
    this.ringMat.customProgramCacheKey = () => 'flake-ring';
    this.meshes = [];
    this.#grow(48);
  }

  #grow(cap) {
    for (const m of this.meshes) (this.scene.remove(m), m.dispose());
    this.cap = cap;
    this.arms = new InstancedMesh(this.kit.geo.box, this.kit.goldMat, cap * 3);
    const geo = this.ringGeo.clone(); // own copy: the per-instance alpha lives on it
    this.alpha = new THREE.InstancedBufferAttribute(new Float32Array(cap), 1).setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('aAlpha', this.alpha);
    this.rings = new InstancedMesh(geo, this.ringMat, cap);
    this.meshes = [this.arms, this.rings];
    for (const m of this.meshes) {
      m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      m.frustumCulled = false; // only the flakes near the view are given (render3d.js)
      m.castShadow = false;
      m.count = 0;
      this.scene.add(m);
    }
  }

  /** flakes: [{ x, y, ph }] at time `time`; `warm`: shader warm-up still going (draw one far away). */
  update(flakes, time, warm) {
    if (flakes.length > this.cap) {
      this.rings.geometry.dispose();
      this.#grow(Math.ceil(flakes.length * 1.5));
    }
    let na = 0;
    let nr = 0;
    for (const f of flakes) {
      // buildPickup: spin group at y = h (9) + bob, turning; 3 arms 18×2×3 at k·60°
      const y = 9 + Math.sin(time * 0.004 + f.ph) * 2.2;
      const a0 = time * 0.0025 + f.ph;
      for (let k = 0; k < 3; k++) {
        q.setFromAxisAngle(UP, a0 + (k * Math.PI) / 3);
        this.arms.setMatrixAt(na++, m4.compose(v3.set(f.x, y, f.y), q, FLAKE_ARM));
      }
      // upgradePickup: ring at y 0.9, growing 8 → 24 and fading out
      const k = (time * 0.0012 + f.ph) % 1;
      const s = 8 + k * 16;
      this.rings.setMatrixAt(nr, m4.compose(v3.set(f.x, 0.9, f.y), ROT[0], s3.set(s, s, s)));
      this.alpha.array[nr++] = 0.7 * (1 - k);
    }
    if (warm && !nr) {
      this.arms.setMatrixAt(na++, local.makeTranslation(0, 0, 1e5));
      this.rings.setMatrixAt(nr, local.makeTranslation(0, 0, 1e5));
      this.alpha.array[nr++] = 0;
    }
    this.arms.count = na;
    this.rings.count = nr;
    this.arms.visible = na > 0;
    this.rings.visible = nr > 0;
    sendFirst(this.arms.instanceMatrix, na);
    sendFirst(this.rings.instanceMatrix, nr);
    sendFirst(this.alpha, nr);
  }
}
