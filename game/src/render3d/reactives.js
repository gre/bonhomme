/*
 * Bonhomme: a snowman runner. https://github.com/gre/bonhomme
 * Copyright (C) 2014-2026 @greweb
 *
 * This program is free software: you can redistribute it and/or modify it under the terms of the
 * GNU General Public License as published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version. See LICENSE.
 */

// B3 passing-reaction decor objects (3D rendering & animations, render-only, medium+ quality).
// Cones, falling icicles, powder pines, wind chimes, pushable gifts, balloons, laundry, record confetti.
import * as THREE from '../../vendor/three/three.module.min.js';
import { W, CHUNK, rngInt } from '../sim/sim.js';
import { reactifsOf } from '../sim/reactives.js';
import { audio } from '../audio/audio.js';

const CONFETTI_COLORS = [
  [0.95, 0.24, 0.32],
  [1.0, 0.82, 0.22],
  [0.24, 0.65, 0.98],
  [0.26, 0.84, 0.45],
  [0.92, 0.45, 0.95],
];

function std(color, opts = {}) {
  return new THREE.MeshStandardMaterial({ color, roughness: 0.65, ...opts });
}

export class Reactifs {
  constructor(kit, scene) {
    this.kit = kit;
    this.scene = scene;
    this.chunks = new Map(); // key → { root, items: [...] }
    this.state = new Map(); // id → persistent reaction state for the current run
    this.seed = null;
    this.confettiDone = new Set(); // record lines already celebrated this run
    this.#initAssets();
  }

  #initAssets() {
    const k = this.kit;
    if (k.reactGeo) return;
    k.reactGeo = {
      cone: new THREE.ConeGeometry(4.2, 11, 8),
      coneBase: new THREE.BoxGeometry(9.5, 1.4, 9.5),
      coneRing: new THREE.CylinderGeometry(2.3, 3.1, 2.2, 8),
      icicle: new THREE.ConeGeometry(1.1, 7.5, 5).rotateX(Math.PI),
      pine: new THREE.ConeGeometry(9, 18, 7),
      pineCap: new THREE.ConeGeometry(9.4, 8, 7),
      trunk: new THREE.CylinderGeometry(1.8, 2.3, 7, 6),
      post: new THREE.CylinderGeometry(1.2, 1.4, 24, 6),
      tube: new THREE.CylinderGeometry(0.45, 0.45, 6.5, 6),
      gift: new THREE.BoxGeometry(8, 7, 8),
      ribbon: new THREE.BoxGeometry(8.4, 7.3, 1.6),
      balloon: new THREE.SphereGeometry(3.4, 8, 6),
      string: new THREE.CylinderGeometry(0.18, 0.18, 12, 4),
      cloth: new THREE.BoxGeometry(6, 8, 0.7),
    };
    k.reactMat = {
      orange: std('#f06418', { roughness: 0.5 }),
      white: std('#f5f8fc', { roughness: 0.6 }),
      ice: std('#c8ebff', { roughness: 0.25, metalness: 0.1, transparent: true, opacity: 0.88 }),
      pine: std('#215d43', { roughness: 0.85, flatShading: true }),
      wood: std('#6e482b', { roughness: 0.85 }),
      metal: std('#d6dce6', { roughness: 0.3, metalness: 0.7 }),
      gifts: ['#b84444', '#3b6fa0', '#2e7d52', '#8c4a8e'].map((c) => std(c, { roughness: 0.75 })), // matte, no halo
      gold: std('#d4a838', { roughness: 0.55 }),
      balloons: ['#e63946', '#2f80ed', '#f2c94c', '#27ae60', '#9b51e0'].map((c) => std(c, { roughness: 0.35 })),
      clothes: ['#d94e4e', '#3b7dd8', '#e6b83a', '#4aa865'].map((c) => std(c, { roughness: 0.85 })),
    };
  }

  #buildItem(spec) {
    const g = this.kit.reactGeo;
    const m = this.kit.reactMat;
    const r = rngInt(spec.seed);
    const grp = new THREE.Group();
    grp.position.set(spec.x, 0, spec.z);
    const rec = { spec, grp, parts: {} };

    if (spec.kind === 'cone') {
      const body = new THREE.Group();
      const base = new THREE.Mesh(g.coneBase, m.orange);
      base.position.y = 0.7;
      const cone = new THREE.Mesh(g.cone, m.orange);
      cone.position.y = 6.2;
      const ring = new THREE.Mesh(g.coneRing, m.white);
      ring.position.y = 6.4;
      body.add(base, cone, ring);
      grp.add(body);
      rec.parts.body = body;
    } else if (spec.kind === 'icicle') {
      const ice = new THREE.Mesh(g.icicle, m.ice);
      ice.position.y = (spec.extra?.roofY || 28) - 3;
      grp.add(ice);
      rec.parts.ice = ice;
    } else if (spec.kind === 'powderpine') {
      const trunk = new THREE.Mesh(g.trunk, m.wood);
      trunk.position.y = 3.5;
      const pine = new THREE.Mesh(g.pine, m.pine);
      pine.position.y = 14;
      const cap = new THREE.Mesh(g.pineCap, m.white);
      cap.position.y = 19.2;
      grp.add(trunk, pine, cap);
      rec.parts.cap = cap;
      rec.parts.pine = pine;
    } else if (spec.kind === 'chime') {
      const post = new THREE.Mesh(g.post, m.wood);
      post.position.y = 12;
      const arm = new THREE.Mesh(g.coneBase, m.wood);
      arm.scale.set(0.9, 0.7, 0.2);
      arm.position.set(spec.side < 0 ? 4 : -4, 23, 0);
      const hang = new THREE.Group();
      hang.position.set(spec.side < 0 ? 7.5 : -7.5, 22, 0);
      for (let i = 0; i < 3; i++) {
        const t = new THREE.Mesh(g.tube, m.metal);
        t.position.set((i - 1) * 1.6, -3.5 - i * 0.7, 0);
        hang.add(t);
      }
      grp.add(post, arm, hang);
      rec.parts.hang = hang;
    } else if (spec.kind === 'pushgift') {
      const col = spec.extra?.color ?? (r() < 0.5 ? 0 : 1);
      const box = new THREE.Mesh(g.gift, m.gifts[col % m.gifts.length]);
      box.position.y = 3.5;
      const r1 = new THREE.Mesh(g.ribbon, m.gold);
      r1.position.y = 3.5;
      const r2 = new THREE.Mesh(g.ribbon, m.gold);
      r2.rotation.y = Math.PI / 2;
      r2.position.y = 3.5;
      grp.add(box, r1, r2);
      const sc = spec.extra?.scale || 1;
      grp.scale.setScalar(sc);
      grp.rotation.y = spec.extra?.rot || 0;
    } else if (spec.kind === 'balloons') {
      const post = new THREE.Mesh(g.post, m.wood);
      post.scale.set(0.9, 0.65, 0.9);
      post.position.y = 7.8;
      const bunch = new THREE.Group();
      bunch.position.y = 15;
      const list = [];
      for (let i = 0; i < 3; i++) {
        const b = new THREE.Group();
        const st = new THREE.Mesh(g.string, m.white);
        st.position.y = 6;
        const sp = new THREE.Mesh(g.balloon, m.balloons[(spec.seed + i) % m.balloons.length]);
        sp.scale.set(0.9, 1.15, 0.9);
        sp.position.set((i - 1) * 3.5, 13 + (i % 2) * 2.5, i === 1 ? -2 : 1.5);
        b.add(st, sp);
        bunch.add(b);
        list.push(b);
      }
      grp.add(post, bunch);
      rec.parts.bunch = bunch;
      rec.parts.list = list;
    } else if (spec.kind === 'laundry') {
      const span = Math.max(24, Math.min(90, spec.extra?.span || 44));
      const items = [];
      const n = Math.max(3, Math.min(5, Math.floor(span / 14)));
      for (let i = 0; i < n; i++) {
        const c = new THREE.Mesh(g.cloth, m.clothes[(spec.seed + i) % m.clothes.length]);
        c.position.set(-span / 2 + ((i + 0.5) * span) / n, 18, 0);
        c.scale.set(0.75 + (i % 2) * 0.3, 0.7 + ((i + 1) % 2) * 0.4, 1);
        grp.add(c);
        items.push(c);
      }
      rec.parts.clothes = items;
    }

    return rec;
  }

  #emitRecordConfetti(renderer, x, y) {
    if (!renderer?.fx) return;
    for (let i = 0; i < 42 && renderer.fx.length < 1300; i++) {
      const a = Math.random() * Math.PI * 2;
      const sp = 0.04 + Math.random() * 0.14;
      const col = CONFETTI_COLORS[i % CONFETTI_COLORS.length];
      renderer.fx.push({
        x: x + (Math.random() - 0.5) * 90,
        y: 26 + Math.random() * 24,
        z: y + (Math.random() - 0.5) * 20,
        vx: Math.cos(a) * sp,
        vy: 0.06 + Math.random() * 0.11,
        vz: Math.sin(a) * sp,
        age: 0,
        life: 900 + Math.random() * 650,
        size: 2.2 + Math.random() * 1.8,
        color: col,
        add: false,
        drag: 0.985,
        grow: 0,
        alpha: 1,
      });
    }
  }

  #burstSnow(renderer, x, y, z, color = [0.95, 0.98, 1], count = 16) {
    if (!renderer?.fx) return;
    for (let i = 0; i < count && renderer.fx.length < 1300; i++) {
      const a = Math.random() * Math.PI * 2;
      const sp = 0.03 + Math.random() * 0.08;
      renderer.fx.push({
        x: x + (Math.random() - 0.5) * 8,
        y: y + Math.random() * 6,
        z: z + (Math.random() - 0.5) * 8,
        vx: Math.cos(a) * sp,
        vy: 0.03 + Math.random() * 0.07,
        vz: Math.sin(a) * sp,
        age: 0,
        life: 480 + Math.random() * 340,
        size: 2 + Math.random() * 1.8,
        color,
        add: false,
        drag: 0.97,
        grow: 0.4,
        alpha: 0.95,
      });
    }
  }

  update(renderer, chunks, view, zTop, zBot, time, dt) {
    const sim = view.sim;
    const rich = renderer.quality !== 'low';
    if (sim.seed !== this.seed || (sim.tick <= 2 && this.state.size)) {
      this.seed = sim.seed;
      this.state.clear();
      this.confettiDone.clear();
    }
    if (!rich) {
      for (const [, ch] of this.chunks) ch.root.visible = false;
      return;
    }

    // 8) Record confetti (local player only)
    const p = sim.p;
    if (view.me && p && !p.dead && sim.tick > 10) {
      const dist = Math.max(0, -p.y);
      const records = [['month', view.monthBest]]; // (upstream also had the day's ranking: not here)
      for (const [tag, best] of records) {
        if (best > 40 && dist >= best * 10 && !this.confettiDone.has(tag)) {
          this.confettiDone.add(tag);
          this.#emitRecordConfetti(renderer, p.x, p.y);
        }
      }
    }

    // Build / cull chunks
    const want = new Set();
    for (const c of chunks) {
      const y0 = -c.i * CHUNK;
      if (c.i < 1 || y0 > zBot + 80 || y0 + CHUNK < zTop - 80) continue;
      const key = `${sim.seed}|${c.i}`;
      want.add(key);
      if (!this.chunks.has(key)) {
        const specs = reactifsOf(sim.seed, c);
        const root = new THREE.Group();
        const items = specs.map((sp) => {
          const rec = this.#buildItem(sp);
          root.add(rec.grp);
          return rec;
        });
        this.scene.add(root);
        this.chunks.set(key, { root, items });
      }
    }
    for (const [k, ch] of this.chunks) {
      if (!want.has(k)) {
        this.scene.remove(ch.root);
        this.chunks.delete(k);
      } else {
        ch.root.visible = true;
      }
    }

    // Actors that can trigger passing reactions (local player + visible others)
    const actors = [];
    if (p && !p.dead) actors.push({ x: p.x, y: p.y, vx: p.vx || 0, vy: p.vy || -0.15, local: true });
    for (const o of view.others || []) {
      if (!o.dead && !o.echo) actors.push({ x: o.x, y: o.y, vx: 0, vy: -0.1, local: false });
    }

    const step = Math.min(50, dt || 16);
    for (const ch of this.chunks.values()) {
      for (const rec of ch.items) {
        const sp = rec.spec;
        let st = this.state.get(sp.id);
        if (!st) {
          st = { hit: false, t: 0, x: sp.x, z: sp.z, vx: 0, vz: 0, sway: 0, loose: -1, looseY: 0 };
          this.state.set(sp.id, st);
        }

        // Check actor proximity
        let trigger = null;
        const rad = sp.kind === 'icicle' || sp.kind === 'chime' || sp.kind === 'balloons' ? 38 : sp.kind === 'powderpine' ? 34 : 20;
        for (const a of actors) {
          const dx = st.x - a.x;
          const dz = st.z - a.y;
          if (dx * dx + dz * dz < rad * rad) {
            trigger = a;
            break;
          }
        }

        if (sp.kind === 'cone') {
          if (trigger && !st.hit) {
            st.hit = true;
            st.vx = (st.x - trigger.x) * 0.012 + (trigger.vx || 0) * 0.4;
            st.vz = (st.z - trigger.y) * 0.012 + (trigger.vy || 0) * 0.4;
          }
          if (st.hit) {
            st.t = Math.min(1, st.t + step * 0.004);
            st.x += st.vx * step;
            st.z += st.vz * step;
            st.vx *= 0.92;
            st.vz *= 0.92;
            rec.grp.position.set(st.x, 0, st.z);
            rec.parts.body.rotation.z = st.t * 1.45;
            rec.parts.body.position.y = st.t * 2.5;
          }
        } else if (sp.kind === 'icicle') {
          if (trigger && !st.hit) st.hit = true;
          if (st.hit && rec.parts.ice.visible) {
            st.t += step * 0.001;
            const y = (sp.extra?.roofY || 28) - 3 - 95 * st.t * st.t;
            if (y <= 1) {
              rec.parts.ice.visible = false;
              this.#burstSnow(renderer, sp.x, 2, sp.z, [0.78, 0.93, 1.0], 10);
            } else {
              rec.parts.ice.position.y = y;
            }
          }
        } else if (sp.kind === 'powderpine') {
          if (trigger && !st.hit) {
            st.hit = true;
            rec.parts.cap.visible = false;
            this.#burstSnow(renderer, sp.x, 18, sp.z, [0.96, 0.98, 1.0], 18);
          }
          if (st.hit && st.t < 1) {
            st.t = Math.min(1, st.t + step * 0.003);
            rec.parts.pine.rotation.z = Math.sin(st.t * Math.PI * 4) * 0.14 * (1 - st.t);
          }
        } else if (sp.kind === 'chime') {
          if (trigger && st.sway < 0.4) {
            st.sway = 1;
            if (trigger.local) audio.play?.('gate');
          }
          st.sway = Math.max(0, st.sway - step * 0.0008);
          const wind = Math.sin(time * 0.002 + sp.seed) * 0.08;
          rec.parts.hang.rotation.z = wind + Math.sin(time * 0.015 + sp.seed) * 0.35 * st.sway;
        } else if (sp.kind === 'pushgift') {
          if (trigger) {
            const dx = st.x - trigger.x;
            const dz = st.z - trigger.y;
            const d = Math.hypot(dx, dz) || 1;
            st.vx = (dx / d) * 0.18 + (trigger.vx || 0) * 0.5;
            st.vz = (dz / d) * 0.18 + (trigger.vy || 0) * 0.5;
          }
          if (Math.abs(st.vx) > 0.002 || Math.abs(st.vz) > 0.002) {
            st.x = Math.max(12, Math.min(W - 12, st.x + st.vx * step));
            st.z += st.vz * step;
            st.vx *= 0.94;
            st.vz *= 0.94;
            rec.grp.position.set(st.x, 0, st.z);
            rec.grp.rotation.y += (st.vx + st.vz) * 0.06;
          }
        } else if (sp.kind === 'balloons') {
          if (trigger && st.sway < 0.3) {
            st.sway = 1;
            if (st.loose < 0 && sp.seed % 4 === 0) st.loose = 0; // rare detachment
          }
          st.sway = Math.max(0, st.sway - step * 0.0007);
          rec.parts.bunch.rotation.z = Math.sin(time * 0.003 + sp.seed) * 0.08 + Math.sin(time * 0.012) * 0.32 * st.sway;
          if (st.loose >= 0 && rec.parts.list?.[st.loose]) {
            st.looseY += step * 0.04;
            rec.parts.list[st.loose].position.y = st.looseY;
            if (st.looseY > 180) rec.parts.list[st.loose].visible = false;
          }
        } else if (sp.kind === 'laundry') {
          for (let i = 0; i < rec.parts.clothes.length; i++) {
            rec.parts.clothes[i].rotation.x = Math.sin(time * 0.004 + sp.seed + i * 1.1) * 0.24;
          }
        }
      }
    }
  }
}
