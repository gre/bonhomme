/*
 * Bonhomme: a snowman runner. https://github.com/gre/bonhomme
 * Copyright (C) 2014-2026 @greweb
 *
 * This program is free software: you can redistribute it and/or modify it under the terms of the
 * GNU General Public License as published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version. See LICENSE.
 */

// Warning chevrons: they blink at the edge of the view, on a road, a railway or a plough's lane, for the
// second before a car, a train or a snowplough (salt truck) comes into the visible part of the field.
// The vehicles are a function of the world clock, so where they will be in LEAD ms is a read of the same
// pure functions (carsAt's formula, trainAt, laneAt) at t + LEAD. The edge is where the screen ends at
// the lane's depth (a phone in portrait sees less of the field), or the fence when the view is wider.
// Rendering only: reads the simulation, never changes it. A small pool of sprites, nothing built per frame.
import * as THREE from '../../vendor/three/three.module.min.js';
import { W, FENCE_X, spawnerFires, trainAt, laneAt } from '../sim/sim.js';

export const LEAD = 1000; // ms of warning
const CAR_HALF = 43; // half the length of a drawn car (86)
const POOL = 8;
const ROW_GAP = 1200; // ms: a car that comes in sooner than that after the one before is part of its row
const LIFT = 12; // height of the chevrons over the ground
const KINDS = {
  car: { color: '#ffc21a', w: 34, h: 20 },
  plow: { color: '#ff8a1a', w: 38, h: 22 },
  train: { color: '#ff2b2b', w: 54, h: 32 },
};

/** ▶▶ (or ◀◀) drawn once on a canvas: two filled chevrons, dark outline (read on snow and asphalt). */
function chevronTexture(color, dir) {
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 76;
  const g = c.getContext('2d');
  if (dir < 0) (g.translate(128, 0), g.scale(-1, 1));
  g.lineJoin = 'round';
  for (const x0 of [10, 62]) {
    g.beginPath();
    g.moveTo(x0, 8);
    g.lineTo(x0 + 26, 8);
    g.lineTo(x0 + 56, 38);
    g.lineTo(x0 + 26, 68);
    g.lineTo(x0, 68);
    g.lineTo(x0 + 30, 38);
    g.closePath();
    g.lineWidth = 9;
    g.strokeStyle = 'rgba(20,16,28,0.85)';
    g.stroke();
    g.fillStyle = color;
    g.fill();
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

export class Chevrons {
  constructor(scene) {
    this.tex = {};
    for (const [k, s] of Object.entries(KINDS)) this.tex[k] = [chevronTexture(s.color, -1), chevronTexture(s.color, 1)];
    this.pool = [];
    for (let i = 0; i < POOL; i++) {
      const m = new THREE.SpriteMaterial({ map: this.tex.car[1], transparent: true, depthWrite: false, fog: false, toneMapped: false });
      const s = new THREE.Sprite(m);
      s.renderOrder = 990;
      s.visible = false;
      scene.add(s);
      this.pool.push(s);
    }
    this.n = 0;
    this.fwd = new THREE.Vector3();
  }

  /** Half the visible width (world x) at depth z, height LIFT: the camera is centred on the field (no yaw). */
  #half(camera, z) {
    const p = camera.position;
    const f = this.fwd;
    const d = (W / 2 - p.x) * f.x + (LIFT - p.y) * f.y + (z - p.z) * f.z;
    return d * this.tanH * camera.aspect;
  }

  /** The visible part of the field (up to its fence) on a lane at depth z, for a vehicle going dir: the x it enters at. */
  #edge(camera, z, dir) {
    const h = this.#half(camera, z);
    return dir > 0 ? Math.max(-FENCE_X, W / 2 - h) : Math.min(W + FENCE_X, W / 2 + h); // the fence along the track at most
  }

  #show(kind, dir, edge, z, time) {
    if (this.n >= POOL) return;
    const s = this.pool[this.n++];
    const k = KINDS[kind];
    const tex = this.tex[kind][dir > 0 ? 1 : 0];
    if (s.material.map !== tex) s.material.map = tex;
    const on = Math.floor(time / 125) % 2 === 0; // 4 blinks a second
    s.material.opacity = on ? 1 : 0.18;
    const nudge = ((time % 250) / 250) * 5; // a small push in the direction of travel
    s.position.set(edge + dir * (k.w / 2 + 6 + nudge), Math.max(LIFT, k.h / 2 + 2), z); // over the ground
    s.scale.set(k.w, k.h, 1);
    s.visible = true;
  }

  /** zTop / zBot: the ground seen at the top and bottom edges of the screen. t: world clock (sim.t). */
  update(on, camera, chunks, sim, zTop, zBot, time) {
    this.n = 0;
    if (on) {
      camera.updateMatrixWorld();
      camera.getWorldDirection(this.fwd);
      this.tanH = Math.tan(((camera.fov / 2) * Math.PI) / 180);
      const t = sim.t;
      const t1 = t + LEAD;
      let last = null;
      for (const c of chunks) {
        // car rows: the front of a car, x(t) = s.x + vx (t - born) + dir·CAR_HALF, reaches the edge in
        // ]t, t + LEAD], and no car of the road came in during the ROW_GAP before it (the head of a row only:
        // the cars that follow one in view are seen coming)
        for (const s of c.spawners) {
          if (s.kind !== 'car' || s.y < zTop || s.y > zBot) continue;
          const dir = s.ang === 0 ? 1 : -1;
          const e = this.#edge(camera, s.y, dir);
          const D = (e - dir * CAR_HALF - s.x) / (dir * s.vel); // born + D: when it reaches the edge
          if (D < 0 || D >= s.life) continue;
          // the first car to come in within LEAD, if no car came in during the ROW_GAP before it
          const back = Math.ceil(ROW_GAP / s.speed);
          for (let k = Math.floor((t - D) / s.speed) + 1; k * s.speed + D <= t1; k++) {
            if (!spawnerFires(s, k)) continue;
            let head = true;
            for (let j = k - 1; j >= k - back && head; j--) if ((k - j) * s.speed <= ROW_GAP && spawnerFires(s, j)) head = false;
            if (head) this.#show('car', dir, e, s.y, time);
            break;
          }
        }
        // a snowplough or a salt spreader on its lane
        for (const h of c.hazards || []) {
          if ((h.kind !== 'plow' && h.kind !== 'salt') || h.y < zTop || h.y > zBot) continue;
          const e = this.#edge(camera, h.y, h.dir);
          const b = laneAt(h, t1);
          if (!b.on || (b.front - e) * h.dir < 0) continue;
          const a = laneAt(h, t);
          if (a.on && a.k === b.k && (a.front - e) * h.dir >= 0) continue; // already in
          this.#show('plow', h.dir, e, h.y, time);
        }
        // a train on its railway (not one that left the rails)
        const z = c.zone;
        if (z?.kind === 'train' && z !== last && !sim.derailedZones?.has(z.id)) {
          last = z; // a zone may span two chunks
          const y = (z.y0 + z.y1) / 2;
          const dir = z.train.dir;
          if (y < zTop || y > zBot) continue;
          const e = this.#edge(camera, y, dir);
          const b = trainAt(z, t1);
          if (!b.on || (b.front - e) * dir < 0) continue;
          const a = trainAt(z, t);
          if (a.on && a.k === b.k && (a.front - e) * dir >= 0) continue;
          this.#show('train', dir, e, y, time);
        }
      }
    }
    for (let i = this.n; i < POOL; i++) this.pool[i].visible = false;
  }
}
