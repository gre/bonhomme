/*
 * Bonhomme: a snowman runner. https://github.com/gre/bonhomme
 * Copyright (C) 2014-2026 @greweb
 *
 * This program is free software: you can redistribute it and/or modify it under the terms of the
 * GNU General Public License as published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version. See LICENSE.
 */

// 3D of the merchant and his objects (rules ≥ 31, client/items.js). Render only: reads the simulation.
//
// - The merchant's stall beside the track (striped awning, counter with his objects, a lantern, a sign)
//   and the merchant himself behind the counter: he waves as soon as the snowman comes into view, follows
//   him with his head, nods after each sale, and hangs a « sold out » board when his
//   stock is gone (all from the sim's state: same for everyone); the zone where one buys is drawn on the
//   snow (a golden light).
// - The stone: a shell of rough grey rock over the snowman (ours and the live players' with the flag).
// - A car broken on a stone: hidden from the traffic (render3d.js), replaced here by a crumpled copy that
//   skids, spins and stops, smoking; a train derailed by a stone: the crossing's train is hidden for this
//   passage and a copy of separate cars slides, jackknifes and topples off the rails.
import * as THREE from '../../vendor/three/three.module.min.js';
import { W, rng, trainAt } from '../sim/sim.js';
import { SHOP_ITEMS, itemByCode, stockLeft, SHOP_REACH } from '../sim/items.js';
import { puff, mergePivot } from './models.js';
import { t } from '../i18n/i18n.js';

const TAU = Math.PI * 2;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const ease = (k) => 1 - (1 - clamp(k, 0, 1)) ** 3;
const WRECK_MS = 11000;
const DERAIL_MS = 16000;

const std = (color, o = {}) => new THREE.MeshStandardMaterial({ color, roughness: 0.7, ...o });
function canvasTex(w, h, draw) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  draw(c.getContext('2d'), w, h);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}
const add = (parent, geo, mat, x, y, z, sx = 1, sy = sx, sz = sx) => {
  const m = new THREE.Mesh(geo, mat);
  m.position.set(x, y, z);
  m.scale.set(sx, sy, sz);
  m.castShadow = true;
  m.receiveShadow = true;
  parent.add(m);
  return m;
};

/** The same paint as the traffic (render3d.js carLook): the broken car keeps its colour. */
function carColor(look) {
  const r = rng('car' + look);
  const a = r(),
    b = r(),
    c = r(),
    d = r(),
    e = r(),
    f = r();
  const hue = a * a;
  let sat = 0.6 - 0.5 * b * hue + d * d * d;
  let lum = 0.2 * (e + f) + (1.2 + 0.5 * c) * (0.5 - Math.abs(hue - 0.3));
  if (lum < 0.3) ((lum *= 0.5), (sat *= 0.3));
  else if (lum > 0.85) sat *= 0.5;
  else if (sat > 0.5 && lum < 0.7) sat = 1;
  return new THREE.Color().setHSL(hue, clamp(sat, 0, 1) * 0.85, clamp(lum, 0.14, 0.8));
}

/** A rough rock: an icosphere with its vertices pushed in and out (flat shaded). */
function rockGeo(seed, detail = 1, amp = 0.16) {
  const g = new THREE.IcosahedronGeometry(1, detail);
  const r = rng('rock' + seed);
  const pos = g.attributes.position;
  const seen = new Map();
  for (let i = 0; i < pos.count; i++) {
    const k = `${pos.getX(i).toFixed(3)},${pos.getY(i).toFixed(3)},${pos.getZ(i).toFixed(3)}`;
    if (!seen.has(k)) seen.set(k, 1 + (r() - 0.5) * 2 * amp);
    const f = seen.get(k);
    pos.setXYZ(i, pos.getX(i) * f, pos.getY(i) * f, pos.getZ(i) * f);
  }
  g.computeVertexNormals();
  return g;
}

export class ShopLayer {
  constructor(r) {
    this.r = r;
    this.stalls = new Map(); // shop n → view
    this.shells = new Map(); // snowman view → stone shell
    this.wrecks = new Map(); // car key → view
    this.derails = new Map(); // key → view
    this.seen = new Set(); // wrecks / derails already announced (burst, text)
    this.merged = new Map(); // the stall's merged geometries, shared by every stall (mergePivot)
    const box = new THREE.BoxGeometry(1, 1, 1);
    const cyl = new THREE.CylinderGeometry(1, 1, 1, 14);
    const sph = new THREE.SphereGeometry(1, 16, 12);
    this.g = {
      box,
      cyl,
      sph,
      cone: new THREE.ConeGeometry(1, 1, 16),
      rock: rockGeo(1),
      rock2: rockGeo(2),
      torus: new THREE.TorusGeometry(1, 0.32, 8, 18, Math.PI),
      ring: new THREE.TorusGeometry(1, 0.22, 8, 20),
    };
    this.m = {
      wood: std('#8a5a32', { roughness: 0.85 }),
      woodL: std('#c08a52', { roughness: 0.8 }),
      snow: std('#ffffff', { roughness: 0.9 }),
      stone: new THREE.MeshStandardMaterial({ color: '#8f939b', roughness: 0.95, flatShading: true }),
      stoneD: new THREE.MeshStandardMaterial({ color: '#6c7079', roughness: 1, flatShading: true }),
      coal: std('#1c1f26', { roughness: 0.5 }),
      skin: std('#f2c9a4', { roughness: 0.75 }),
      coat: std('#2e7d4f', { roughness: 0.8 }),
      red: std('#d62839', { roughness: 0.6 }),
      gold: std('#f2b705', { roughness: 0.3, metalness: 0.6, emissive: 0x3a2600, emissiveIntensity: 0.4 }),
      lamp: new THREE.MeshStandardMaterial({ color: '#fff2c0', emissive: '#ffb347', emissiveIntensity: 2.2 }),
      tyre: std('#16181d', { roughness: 0.9 }),
      glass: std('#2a3c55', { roughness: 0.15, metalness: 0.4 }),
      wreckGrey: std('#3a3d44', { roughness: 0.9 }),
    };
    const stripes = canvasTex(128, 16, (c, w, h) => {
      for (let i = 0; i < 8; i++) {
        c.fillStyle = i % 2 ? '#ffffff' : '#d62839';
        c.fillRect((i * w) / 8, 0, w / 8 + 1, h);
      }
    });
    stripes.wrapS = THREE.RepeatWrapping;
    stripes.repeat.set(3, 1);
    this.m.awning = std('#ffffff', { map: stripes, roughness: 0.6, side: THREE.DoubleSide });
    this.signTex = canvasTex(256, 72, (c, w, h) => {
      c.fillStyle = '#7a3f00';
      c.beginPath();
      c.roundRect(4, 4, w - 8, h - 8, 16);
      c.fill();
      c.strokeStyle = '#f2c14e';
      c.lineWidth = 5;
      c.stroke();
      c.fillStyle = '#fff3cf';
      c.font = '800 40px "Luckiest Guy", "Nunito", system-ui, sans-serif';
      c.textAlign = 'center';
      c.textBaseline = 'middle';
      c.fillText(t('sign.merchant'), w / 2, h / 2 + 3);
    });
    // « sold out »: a small board hung on a nail by two strings, when his stock is gone (drawn like his sign)
    this.soldTex = canvasTex(256, 120, (c, w, h) => {
      const top = 44;
      c.strokeStyle = '#3b2412';
      c.lineWidth = 3;
      c.beginPath();
      c.moveTo(40, top + 8);
      c.lineTo(w / 2, 8);
      c.lineTo(w - 40, top + 8);
      c.stroke();
      c.fillStyle = '#3b2412';
      c.beginPath();
      c.arc(w / 2, 8, 5, 0, TAU);
      c.fill();
      c.fillStyle = '#b81f2f';
      c.beginPath();
      c.roundRect(6, top, w - 12, h - top - 4, 14);
      c.fill();
      c.strokeStyle = '#f2c14e';
      c.lineWidth = 5;
      c.stroke();
      c.fillStyle = '#fff3cf';
      c.font = '800 38px "Luckiest Guy", "Nunito", system-ui, sans-serif';
      c.textAlign = 'center';
      c.textBaseline = 'middle';
      c.fillText(t('sign.soldOut'), w / 2, top + (h - top - 4) / 2 + 3, w - 32);
    });
    // a golden light on the snow, soft edges, no border (only its blurred shadow is drawn: one shape off the
    // canvas, its shadow on it)
    this.carpetTex = canvasTex(256, 256, (c, w, h) => {
      c.shadowColor = 'rgba(255, 190, 40, 0.3)';
      c.shadowBlur = 26;
      c.shadowOffsetX = w;
      c.fillStyle = '#000';
      c.beginPath();
      c.roundRect(22 - w, 22, w - 44, h - 44, 52);
      c.fill();
    });
  }

  /** Every frame, after the snowmen (render3d.js draw). */
  update(r, view, chunks, zTop, zBot, time) {
    const sim = view.sim;
    for (const s of this.shells.values()) s.visible = false;
    if (!sim?.shops) {
      for (const v of this.stalls.values()) v.root.visible = false;
      return;
    }
    this.#stalls(r, sim, zTop, zBot, time);
    // stone shells: ours, and the live players turned to stone
    const p = sim.p;
    if (p.stone > 0 && !p.dead) this.#shell(r.men.get('me'), time);
    for (const o of view.others || []) {
      if (o.stone && !o.hidden && !o.echo) this.#shell(r.men.get(o.id), time);
      for (const e of o.events || []) if (e.k === 'wreck' || e.k === 'derail') this.#crash(r, e.x, e.y, e.k === 'derail');
    }
    this.#wrecks(r, sim, zTop, zBot, time);
    this.#derails(r, sim, chunks, time);
  }

  // ── the stall ──
  #stalls(r, sim, zTop, zBot, time) {
    const used = new Set();
    for (const shop of sim.shops.shown(zTop - 400)) {
      if (shop.y < zTop - 250 || shop.y > zBot + 250) continue;
      used.add(shop.n);
      let v = this.stalls.get(shop.n);
      if (!v) {
        v = this.#buildStall(shop);
        r.scene.add(v.root);
        this.stalls.set(shop.n, v);
      }
      v.root.visible = true;
      // sold out objects leave the counter; all gone: the « sold out » board
      let left = 0;
      v.goods.forEach((g, j) => {
        g.visible = stockLeft(sim, shop, j) > 0;
        if (g.visible) left++;
      });
      const sales = shop.offer.reduce((a, c, j) => a + (sim.bought?.get(`${shop.n}:${j}`) || 0), 0);
      if (sales > v.sales && v.sales >= 0) v.nodAt = time; // a sale: he nods
      if (v.sold.visible !== !left) ((v.sold.visible = !left), (v.soldAt = v.sales < 0 ? -1e9 : time)); // already empty when built: no fresh swing
      v.sales = sales;
      if (!left) v.sold.material.rotation = Math.sin(time * 0.004 + shop.n) * (0.05 + 0.3 * Math.exp(-Math.max(0, time - v.soldAt) / 700));
      // he waves as soon as the snowman comes into view below his stall (big, then calmer as he comes
      // near), follows him with his head while in range, and stops once he has gone by
      const p = sim.p;
      const dy = p.y - shop.y; // > 0: still coming
      const seen = !p.dead && dy > -shop.half - 140 && dy < 1400 && shop.y > (r.viewTop ?? -Infinity) + 20; // on screen
      const far = clamp((dy - shop.half - 60) / 320, 0, 1);
      // all on the world clock (time): rates given per 60 fps frame; nothing moves while it stands still
      const dt = clamp(time - (v.lastT ?? time), 0, 100);
      v.lastT = time;
      const k = dt / 16.7;
      const ease1 = (rate) => 1 - Math.pow(1 - rate, k);
      v.wave += ((seen ? 1 : 0) - v.wave) * ease1(0.08);
      // under the awning the camera can't see him: he steps out beside his stall to greet (and back in)
      const go = seen ? 1 : 0;
      v.out += clamp(go - v.out, -0.025 * k, 0.025 * k);
      const walking = v.out > 0 && v.out < 1;
      const front = Math.min(50, shop.half - 10); // a stall squeezed between two roads: not onto the road
      v.man.position.set(2 + 6 * ease(v.out), walking ? Math.abs(Math.sin(time * 0.018)) * 1.6 : 0, front * ease(v.out));
      v.big += ((seen ? far : 0) - v.big) * ease1(0.05);
      // a nod: the head only, a little down and back up (0.4 s, eased)
      const nk = (time - v.nodAt) / 400;
      const nod = nk >= 0 && nk < 1 ? Math.sin(Math.PI * nk * nk * (3 - 2 * nk)) : 0;
      const w = v.wave;
      const b = v.big;
      v.phase += dt * (0.012 + 0.008 * b); // wags faster from afar (a phase: no jump when the speed changes)
      const sw = Math.sin(v.phase);
      // the arm up and out on the camera's side, wagging (seen from above): wide from afar, small up close
      v.arm.rotation.z = -0.4 - w * (0.35 + 0.15 * sw);
      v.arm.rotation.x = w * (1.05 + (0.3 + 0.4 * b) * sw);
      v.man.rotation.x = w * b * 0.08 * sw; // the whole body in it, from afar
      // facing the track (+x), a negative yaw turns him towards +z (down the map) on both sides (the stall is
      // mirrored in x only)
      const look = seen ? -clamp(Math.atan2(dy - front * ease(v.out), Math.abs(p.x - shop.x)) * 0.6, -0.8, 0.8) : 0;
      v.look += (look - v.look) * ease1(0.15);
      v.head.rotation.y = v.look;
      v.head.rotation.z = -0.2 * nod;
      v.glow += ((!p.dead && Math.abs(dy) < shop.half + 140 ? 1 : 0) - v.glow) * ease1(0.08);
      v.carpet.material.opacity = 0.65 + 0.35 * v.glow + 0.12 * Math.sin(time * 0.004);
      v.sign.visible = !left || sim.shops.at(p.x, p.y) !== shop; // the panel (pockets.js) already says « Marchand » (sold out: the board hangs from it)
      v.lampLight.material.emissiveIntensity = 1.8 + 0.4 * Math.sin(time * 0.007 + shop.n);
    }
    for (const [n, v] of this.stalls) {
      if (used.has(n)) continue;
      r.scene.remove(v.root);
      v.root.traverse((o) => o.geometry && o.userData.own && o.geometry.dispose());
      for (const mat of [v.sold.material, v.sign.material, v.lampLight.material, v.carpet.material]) mat.dispose();
      this.stalls.delete(n);
    }
  }

  /** A stall with every object, for the shader warm-up (renderer.js #warmSamples). */
  sample() {
    return this.#buildStall({ x: 0, y: 0, side: -1, half: 50, n: 0, offer: SHOP_ITEMS.map((it) => it.code) }).root;
  }

  #buildStall(shop) {
    const { g, m } = this;
    const root = new THREE.Group();
    root.position.set(shop.x, 0, shop.y);
    // the zone where one buys, on the snow of the track (world coordinates, not mirrored)
    const carpet = new THREE.Mesh(
      new THREE.PlaneGeometry(1, 1),
      new THREE.MeshBasicMaterial({ map: this.carpetTex, transparent: true, depthWrite: false, opacity: 0.8 }),
    );
    carpet.geometry.userData = {};
    carpet.userData.own = true;
    carpet.rotation.x = -Math.PI / 2;
    carpet.scale.set(SHOP_REACH, shop.half * 2, 1);
    carpet.position.set((shop.side < 0 ? SHOP_REACH / 2 : W - SHOP_REACH / 2) - shop.x, 0.7, 0);
    carpet.renderOrder = 2;
    root.add(carpet);
    // the stall faces the track: built facing +x, mirrored on the right side
    const st = new THREE.Group();
    st.scale.x = shop.side < 0 ? 1 : -1;
    root.add(st);
    for (const [x, z] of [
      [-20, -34],
      [-20, 34],
      [22, -34],
      [22, 34],
    ])
      add(st, g.cyl, m.wood, x, 26, z, 2.2, 52, 2.2);
    add(st, g.box, m.wood, -21, 22, 0, 4, 42, 68); // back wall
    add(st, g.box, m.wood, 16, 11, 0, 10, 22, 66); // counter
    add(st, g.box, m.woodL, 17, 22.5, 0, 14, 2, 70); // its top
    add(st, g.box, m.snow, -21, 44, 0, 6, 2.5, 70);
    // striped awning, sloping down towards the track, snow on top, scalloped front
    const aw = add(st, g.box, m.awning, 4, 52, 0, 56, 1.6, 82);
    aw.rotation.z = -0.22;
    const sn = add(st, g.box, m.snow, 2, 54.8, 0, 50, 2.2, 78);
    sn.rotation.z = -0.22;
    for (let k = 0; k < 7; k++) {
      const c = add(st, g.sph, k % 2 ? m.snow : m.red, 31, 45.5, -36 + k * 12, 1.2, 4.2, 6.4);
      c.castShadow = false;
    }
    // lantern on the front post
    add(st, g.box, m.coal, 22, 50, 36, 3, 2, 3);
    const lampLight = add(st, g.sph, m.lamp.clone(), 22, 46, 38, 2.8);
    lampLight.castShadow = false;
    // sign above the awning (always facing the camera)
    const sign = new THREE.Sprite(new THREE.SpriteMaterial({ map: this.signTex, depthWrite: false }));
    sign.scale.set(64, 18, 1);
    sign.position.set(0, 78, -10);
    root.add(sign);
    // the merchant behind his counter: green coat, white beard, red hat with a pompom
    const man = new THREE.Group();
    man.position.set(2, 0, 0);
    st.add(man);
    add(man, g.cyl, m.coat, 0, 18, 0, 9, 34, 10);
    add(man, g.sph, m.coat, 0, 35, 0, 9.5, 7, 10.5);
    const head = new THREE.Group();
    head.position.set(0, 45, 0);
    man.add(head);
    add(head, g.sph, m.skin, 0, 0, 0, 7.5);
    add(head, g.sph, m.snow, 3.2, -4.5, 0, 5, 6, 6.2); // beard
    add(head, g.sph, m.skin, 7.2, 0.6, 0, 1.8); // nose
    add(head, g.sph, m.coal, 6.3, 2.6, -2.6, 1);
    add(head, g.sph, m.coal, 6.3, 2.6, 2.6, 1);
    add(head, g.cone, m.red, 0, 8.5, 0, 7.6, 10, 7.6);
    add(head, g.cyl, m.snow, 0, 4.2, 0, 8, 2.4, 8);
    add(head, g.sph, m.snow, -1.5, 14, 0, 2.6);
    const armR = new THREE.Group();
    armR.position.set(1, 33, 9.5); // the waving arm, on the camera's side
    man.add(armR);
    add(armR, g.cyl, m.coat, 0, 7, 0, 2.6, 14, 2.6);
    add(armR, g.sph, m.skin, 0, 14.5, 0, 2.8);
    const armL = add(man, g.cyl, m.coat, 6, 26, -9.5, 2.6, 13, 2.6);
    armL.rotation.z = -1.1;
    // his objects on the counter, one per offer
    const goods = shop.offer.map((code, j) => {
      const it = itemByCode(code);
      const gr = new THREE.Group();
      gr.position.set(17, 24, (j - (shop.offer.length - 1) / 2) * 22);
      st.add(gr);
      this.#good(gr, it.id);
      return gr;
    });
    // « sold out », hung under his sign (swings from its nail)
    const sold = new THREE.Sprite(new THREE.SpriteMaterial({ map: this.soldTex, depthWrite: false, depthTest: false })); // over the awning's snow
    sold.renderOrder = 3;
    sold.center.set(0.5, 1);
    sold.scale.set(40, 19, 1);
    sold.position.set(0, 71, -10);
    sold.visible = false;
    root.add(sold);
    // one mesh per material inside each part that moves (or hides) as one: the stall, the merchant, his
    // head, each object on the counter (~42 draw calls to ~24, the same picture; the lamp keeps its own)
    for (const p of [st, man, head, ...goods]) mergePivot(p, 'own', this.merged);
    return {
      root,
      man,
      goods,
      arm: armR,
      head,
      wave: 0,
      glow: 0,
      out: 0,
      big: 0,
      look: 0,
      sold,
      soldAt: 0,
      sales: -1,
      nodAt: -1e9,
      phase: 0,
      carpet,
      lampLight,
      sign,
    };
  }

  /** Small models of the objects (on the counter). */
  #good(gr, id) {
    const { g, m } = this;
    if (id === 'seau') {
      add(gr, g.cyl, std('#2f80ed'), 0, 4, 0, 4.5, 8, 4.5);
      add(gr, g.sph, m.snow, 0, 8.5, 0, 4.6, 2.6, 4.6);
    } else if (id === 'fusee') {
      add(gr, g.cyl, m.red, 0, 6, 0, 2.6, 10, 2.6);
      add(gr, g.cone, m.snow, 0, 13, 0, 2.7, 5, 2.7);
      for (const a of [0, 2.1, 4.2]) add(gr, g.box, m.red, Math.cos(a) * 3, 2, Math.sin(a) * 3, 1, 4, 3).rotation.y = -a;
    } else if (id === 'aimant') {
      const t = add(gr, g.torus, m.gold, 0, 7, 0, 4.2);
      t.rotation.z = Math.PI;
      add(gr, g.box, m.snow, -4.2, 3.3, 0, 2.6, 2, 2.6);
      add(gr, g.box, m.snow, 4.2, 3.3, 0, 2.6, 2, 2.6);
    } else if (id === 'ressort') {
      for (let k = 0; k < 4; k++)
        add(gr, g.ring, std('#2e9e4f', { metalness: 0.5, roughness: 0.3 }), 0, 1.5 + k * 2.6, 0, 3.6).rotation.x = Math.PI / 2 + (k % 2 ? 0.18 : -0.18);
    } else if (id === 'roulade') {
      add(gr, g.sph, m.snow, 0, 5, 0, 5);
      add(gr, g.ring, std('#2f6fdf'), 0, 5, 0, 5.1).rotation.x = Math.PI / 2;
    } else if (id === 'pierre') {
      add(gr, g.rock, m.stone, 0, 5, 0, 6, 5, 5.5);
    }
  }

  // ── the stone ──
  #shell(v, time) {
    if (!v) return;
    let s = this.shells.get(v);
    if (!s) {
      const { g, m } = this;
      s = new THREE.Group();
      add(s, g.rock, m.stone, 0, 0.95, 0, 1.1, 1.02, 1.1);
      add(s, g.rock2, m.stone, 0, 1.79, -0.04, 0.72);
      for (const sx of [-0.24, 0.24]) add(s, g.sph, m.coal, sx, 1.93, -0.66, 0.09);
      // a few cracks of darker rock
      for (const [x, y, z, k] of [
        [0.55, 1.1, -0.85, 0.22],
        [-0.7, 0.7, -0.6, 0.18],
        [0.2, 1.55, -0.95, 0.12],
      ])
        add(s, g.rock, m.stoneD, x, y, z, k);
      v.body.add(s);
      this.shells.set(v, s);
    }
    s.visible = true;
  }

  // ── cars broken on a stone ──
  #buildCar(look) {
    const { g, m } = this;
    const root = new THREE.Group();
    const body = new THREE.Group();
    root.add(body);
    const paint = std(carColor(look), { roughness: 0.35, metalness: 0.25 });
    add(body, g.box, paint, 0, 9, 0, 64, 12, 34);
    add(body, g.box, paint, -4, 19, 0, 34, 10, 30);
    add(body, g.box, m.glass, 13, 19, 0, 1.5, 8, 26);
    add(body, g.box, m.snow, -4, 24.5, 0, 30, 2, 26);
    const hood = add(body, g.box, paint, 24, 16, 0, 18, 1.6, 30); // popped open
    hood.rotation.z = 0.5;
    for (const [x, z] of [
      [-20, -16],
      [-20, 16],
      [20, -16],
      [20, 16],
    ])
      add(body, g.cyl, m.tyre, x, 5, z, 6, 4, 6).rotation.x = Math.PI / 2;
    // one wheel came off
    const wheel = add(root, g.cyl, m.tyre, 0, 5, 0, 6, 4, 6);
    wheel.rotation.x = Math.PI / 2;
    return { root, body, wheel };
  }

  #wrecks(r, sim, zTop, zBot, time) {
    const used = new Set();
    const persist = sim.rules >= 36;
    for (const [key, w] of sim.wrecks || []) {
      const age = sim.t - w.t;
      if ((!persist && age > WRECK_MS) || age < 0 || w.y < zTop - 300 || w.y > zBot + 300) continue;
      used.add(key);
      let v = this.wrecks.get(key);
      if (!v) {
        v = this.#buildCar(w.look);
        r.scene.add(v.root);
        this.wrecks.set(key, v);
        if (!this.seen.has('w' + key)) {
          this.seen.add('w' + key);
          this.#crash(r, w.hx, w.hy, false);
        }
      }
      // skids on (it was going fast), spins around the stone, hops, stops; in rules ≥ 36 stays on the road at (w.x, w.y) as pushed
      const sp = Math.hypot(w.vx, w.vy) || 0.15;
      const ux = w.vx / sp;
      const uy = w.vy / sp;
      const T = 900;
      const k = clamp(age / T, 0, 1);
      const dist = persist ? 0 : sp * T * 0.5 * (1 - (1 - k) * (1 - k)) * 0.6;
      const side = (w.hy > w.y ? -1 : 1) * (Math.abs(uy) > 0.5 ? 0 : 1) || 1;
      const off = persist ? 0 : ease(k) * 26 * side;
      const sink = persist ? 0 : clamp((age - WRECK_MS + 1200) / 1200, 0, 1);
      v.root.position.set(w.x + ux * dist - uy * off, -sink * 22, w.y + uy * dist + ux * off);
      v.root.rotation.y = -Math.atan2(uy, ux) + side * ease(k) * (persist ? 0.35 : 2.4);
      v.body.rotation.z = ease(k) * 0.18 * side;
      v.body.rotation.x = 0.12 * Math.sin(Math.min(1, age / 500) * Math.PI) * side;
      v.body.position.y = Math.max(0, Math.sin(clamp(age / 420, 0, 1) * Math.PI) * 10);
      v.body.scale.set(1 - 0.16 * ease(age / 150), 1, 1);
      // the wheel rolls away
      const wk = clamp(age / 1400, 0, 1);
      v.wheel.position.set(30 + wk * 90, 5 + Math.sin(wk * Math.PI * 3) * (1 - wk) * 8, 22 * side);
      v.wheel.rotation.y = wk * 9;
      // it smokes for a while
      if (age < 7000 && Math.random() < 0.35)
        puff(r, v.root.position.x + (Math.random() - 0.5) * 10, 22, v.root.position.z + (Math.random() - 0.5) * 10, {
          vy: 0.03 + Math.random() * 0.02,
          size: 6 + Math.random() * 4,
          grow: 2.4,
          life: 1600,
          alpha: 0.4,
          color: [0.42, 0.44, 0.48],
        });
    }
    for (const [key, v] of this.wrecks) {
      if (used.has(key)) continue;
      r.scene.remove(v.root);
      this.wrecks.delete(key);
    }
  }

  /** Impact: debris, snow, a big word. */
  #crash(r, x, y, train) {
    r.burst(x, y, train ? 40 : 26, { speed: 0.22, life: 800, size: 4, color: [1, 1, 1], up: 0.12, drag: 0.94 });
    r.burst(x, y, train ? 18 : 10, { speed: 0.3, life: 700, size: 2.4, color: [0.3, 0.32, 0.36], up: 0.16, drag: 0.95 });
    r.burst(x, y, 8, { speed: 0.25, life: 380, size: 3, color: [1, 0.7, 0.25], add: true, up: 0.1 });
    r.text(x, y - 30, t(train ? 'fx.boom' : 'fx.bam'), '#5a6272', train ? 1.6 : 1.3);
    if (r.shake != null) r.shake = Math.max(r.shake || 0, train ? 14 : 9);
  }

  // ── trains derailed by a stone ──
  #buildTrain(dir, h) {
    const { g, m } = this;
    const root = new THREE.Group();
    const cars = [];
    const cw = 120;
    const colors = ['#2a9d8f', '#3d5a80', '#e9c46a', '#2a9d8f', '#3d5a80'];
    for (let i = 0; i < 6; i++) {
      const car = new THREE.Group();
      root.add(car);
      const loco = i === 0;
      const paint = std(loco ? '#c1121f' : colors[i - 1], { roughness: 0.45, metalness: 0.2 });
      add(car, g.box, m.coal, 0, 6, 0, cw - 14, 6, h - 10);
      add(car, g.box, paint, 0, loco ? 19 : 22, 0, cw - 8, loco ? 24 : 30, h - 6);
      add(car, g.box, m.snow, 0, loco ? 32 : 38, 0, cw - 10, 2, h - 8);
      if (loco) {
        const boiler = add(car, g.cyl, paint, dir * 18, 24, 0, 13, 66, 13);
        boiler.rotation.z = Math.PI / 2;
        add(car, g.cyl, m.coal, dir * 40, 42, 0, 4.4, 14, 4.4);
        add(car, g.box, std('#1d3557'), -dir * 34, 40, 0, 30, 18, h - 8);
        add(car, g.sph, m.lamp, dir * 58, 16, 0, 3.5);
      } else for (let k = -1; k <= 1; k++) add(car, g.box, m.glass, k * 30, 26, (h - 6) / 2 + 0.3, 16, 9, 0.6);
      for (const x of [-cw / 2 + 18, cw / 2 - 18])
        for (const z of [-(h / 2) + 4, h / 2 - 4]) add(car, g.cyl, m.tyre, x, 5, z, 6, 3, 6).rotation.x = Math.PI / 2;
      cars.push(car);
    }
    return { root, cars, cw };
  }

  #derails(r, sim, chunks, time) {
    const used = new Set();
    const persist = sim.rules >= 36;
    // B15 (rules ≥ 36): hide trains on any derailed track for the rest of the run
    if (persist && sim.derailedZones?.size) {
      for (const zid of sim.derailedZones) {
        const zv = r.zones?.get(zid);
        if (zv?.train) zv.train.visible = false;
      }
    }
    for (const [key, d] of sim.derails || []) {
      const age = sim.t - d.t;
      if ((!persist && age > DERAIL_MS) || age < 0) continue;
      const z = chunks.find((c) => c.zone?.id === d.zid)?.zone;
      if (!z) continue;
      used.add(key);
      // the crossing's own train: hidden for the rest of this passage (or whole run in rules ≥ 36)
      const zv = r.zones?.get(z.id);
      if (zv?.train && (persist || trainAt(z, sim.t).k === d.k)) zv.train.visible = false;
      const h = z.y1 - z.y0;
      const cy = (z.y0 + z.y1) / 2;
      let v = this.derails.get(key);
      if (!v) {
        v = this.#buildTrain(d.dir, h);
        r.scene.add(v.root);
        this.derails.set(key, v);
        if (!this.seen.has('d' + key)) {
          this.seen.add('d' + key);
          this.#crash(r, d.x, cy, true);
        }
      }
      const dir = d.dir;
      // it brakes hard (0.9 px/ms → 0 in ~0.6 s): the engine leaves the rails and topples towards
      // the viewer, the cars behind fold in a zigzag and lean, sliding off the ballast into the snow
      const T = 620;
      const tt = Math.min(age, T);
      const s = 0.9 * tt - (0.9 / (2 * T)) * tt * tt;
      const k = ease(age / T);
      const front = d.front + dir * s;
      const brokenSet = persist && sim.trainWrecks?.length ? new Set(sim.trainWrecks.filter((w) => w.key === key && w.broken).map((w) => w.i)) : null;
      v.cars.forEach((car, i) => {
        if (brokenSet?.has(i)) {
          car.visible = false;
          return;
        }
        car.visible = true;
        const sgn = i % 2 ? -1 : 1;
        const fold = i === 0 ? 0 : k * (0.16 + 0.05 * i);
        const x = front - dir * (v.cw / 2 + i * v.cw * (1 - fold));
        const off = i === 0 ? k * 46 : sgn * k * (14 + 4 * i);
        car.position.set(x, 0, cy + off);
        car.rotation.set(i === 0 ? k * 1.25 : sgn * k * 0.22, i === 0 ? -dir * k * 0.55 : sgn * k * (0.32 + 0.04 * i), i === 0 ? 0 : sgn * k * 0.08);
        if (age < T && Math.random() < 0.5)
          puff(r, x + (Math.random() - 0.5) * 60, 4, cy + off + (Math.random() < 0.5 ? -1 : 1) * h * 0.6, {
            vy: 0.05 + Math.random() * 0.05,
            vx: dir * 0.1,
            size: 5 + Math.random() * 5,
            grow: 1.6,
            life: 900,
            alpha: 0.85,
            color: [1, 1, 1],
          });
      });
      const loco = v.cars[0].position;
      if (age < 9000 && Math.random() < 0.5)
        puff(r, loco.x + (Math.random() - 0.5) * 30, 24, loco.z + (Math.random() - 0.5) * 16, {
          vy: 0.04 + Math.random() * 0.03,
          size: 7 + Math.random() * 5,
          grow: 2.4,
          life: 1800,
          alpha: age < 1500 ? 0.75 : 0.45,
          color: age < 1500 ? [0.95, 0.96, 0.98] : [0.45, 0.47, 0.5],
        });
      const sink = persist ? 0 : clamp((age - DERAIL_MS + 1500) / 1500, 0, 1);
      v.root.position.y = -sink * 40;
    }
    for (const [key, v] of this.derails) {
      if (used.has(key)) continue;
      r.scene.remove(v.root);
      this.derails.delete(key);
    }
  }
}
