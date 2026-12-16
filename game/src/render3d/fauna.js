/*
 * Bonhomme: a snowman runner. https://github.com/gre/bonhomme
 * Copyright (C) 2014-2026 @greweb
 *
 * This program is free software: you can redistribute it and/or modify it under the terms of the
 * GNU General Public License as published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version. See LICENSE.
 */

// B2 living fauna & outside elves (3D rendering & proximity reactions, render-only, medium+ quality).
// Blue tits (mésanges), rare forest fox (renard), village cat (chat), river/lake ducks (canards),
// and outside elves (lutins hors de l'atelier reusing elfParts from biomes3d.js). No real lights.
import * as THREE from '../../vendor/three/three.module.min.js';
import { CHUNK, riverEdges } from '../sim/sim.js';
import { fauneOf } from '../sim/fauna.js';
import { elfParts } from './biomes.js';
import { mergePivot } from './models.js';
import { audio } from '../audio/audio.js';

function std(color, opts = {}) {
  return new THREE.MeshStandardMaterial({ color, roughness: 0.75, ...opts });
}

/** An elf (its parts are new geometries, its own: userData.ownGeo, disposed with its chunk). One material
 *  per colour, shared by every elf (all alike: the same colour and roughness), so that parts of one colour
 *  merge into one draw call (mergePivot, by whoever places the elf). */
function buildElfGroup(kit, suit, scale = 0.72) {
  const g = new THREE.Group();
  const mats = (kit.elfStd ||= new Map());
  for (const pt of elfParts(0, 0, 0, 0, suit)) {
    let mat = mats.get(pt.color);
    if (!mat) {
      mat = std(pt.color, { roughness: 0.7 });
      mats.set(pt.color, mat);
    }
    const mesh = new THREE.Mesh(pt.geo, mat);
    mesh.userData.ownGeo = true;
    g.add(mesh);
  }
  g.scale.setScalar(scale);
  return g;
}
/** The meshes of `group` (a child of `pivot`, static in it) moved up into `pivot`, their transforms
 *  composed with the group's: mergePivot(pivot) then merges them with the pivot's other parts. */
function liftInto(pivot, group) {
  group.updateMatrix();
  for (const m of [...group.children]) {
    m.updateMatrix();
    m.matrix.premultiply(group.matrix);
    m.matrix.decompose(m.position, m.quaternion, m.scale);
    pivot.add(m);
  }
  pivot.remove(group);
}

// Ducks are drawn 1.5x bigger than the original model (#187); the lake's open-water
// patch grows with them so they keep floating on it.
const DUCK_SCALE = 1.5;
const DUCK_Y = 0.45;
// Lake ducks stay on the open-water patch (radius 16 * DUCK_SCALE = 24). They face +-x,
// so they need half a body plus the swim sway (~12) along x, half a width (~5) along z.
const PATCH_R = 16 * DUCK_SCALE;
const LAKE_MAX_Z = PATCH_R - 6;
const lakeMaxX = (z) => Math.max(0, Math.sqrt(Math.max(0, PATCH_R * PATCH_R - z * z)) - 12);
// Min gap between two ducks of a group (long along x, narrow along z).
const DUCK_GAP_X = 17;
const DUCK_GAP_Z = 10;

function clampLake(d) {
  d.z = Math.max(-LAKE_MAX_Z, Math.min(LAKE_MAX_Z, d.z));
  const mx = lakeMaxX(d.z);
  d.x = Math.max(-mx, Math.min(mx, d.x));
}

// A river duck that landed on the river's island (or too close to it for the bigger model)
// moves across the flow into the water beside it, on the nearer side, inside the banks.
function offIsland(d, at) {
  const il = at?.zone?.island;
  if (!il) return;
  const wx = at.x + d.x;
  const wz = at.z + d.z;
  const nx = (wx - il.x) / (il.rx + 10);
  const nz = (wz - il.y) / (il.ry + 7);
  if (nx * nx + nz * nz >= 1) return;
  const [ya, yb] = at.zone.shape ? riverEdges(at.zone, wx) : [at.zone.y0, at.zone.y1];
  const up = (il.y - il.ry - ya) / 2; // free water above the island
  const down = (yb - il.y - il.ry) / 2;
  const tz = wz < il.y && up >= 6 ? il.y - il.ry - up : down >= 6 ? il.y + il.ry + down : il.y - il.ry - up;
  d.z = tz - at.z;
}

// Render-only layout: spreads a group's ducks so the bigger models don't overlap,
// keeps lake ducks inside the open-water patch and river ducks off the island.
// Input offsets come from faune.js; `river` = { zone, x, z } of the group (rivers only).
function duckLayout(list, lake, river = null) {
  const out = list.map((d) => ({ male: d.male, x: lake ? d.dx * DUCK_SCALE : d.dx, z: lake ? d.dz * DUCK_SCALE : d.dz }));
  for (let pass = 0; pass < 8; pass++) {
    if (lake) out.forEach(clampLake);
    else out.forEach((d) => offIsland(d, river));
    for (let i = 0; i < out.length; i++) {
      for (let j = i + 1; j < out.length; j++) {
        const a = out[i];
        const b = out[j];
        const ox = DUCK_GAP_X - Math.abs(a.x - b.x);
        const oz = DUCK_GAP_Z - Math.abs(a.z - b.z);
        if (ox <= 0 || oz <= 0) continue;
        // Rivers are narrow: separate along the flow (x). Lakes: across (z) first, where
        // there is room, then along the smaller overlap once the patch edge blocks z.
        if (!lake || (pass >= 4 && ox < oz)) {
          const s = (a.x <= b.x ? -1 : 1) * (ox / 2);
          a.x += s;
          b.x -= s;
        } else {
          const s = (a.z <= b.z ? -1 : 1) * (oz / 2);
          a.z += s;
          b.z -= s;
        }
      }
    }
  }
  if (lake) out.forEach(clampLake);
  else out.forEach((d) => offIsland(d, river));
  return out;
}

export class Faune {
  constructor(kit, scene) {
    this.kit = kit;
    this.scene = scene;
    this.chunks = new Map(); // key -> { root, items }
    this.state = new Map(); // id -> persistent per-run reaction state
    this.seed = null;
    this.#initAssets();
  }

  #initAssets() {
    const k = this.kit;
    if (k.fauneGeo) return;
    k.fauneGeo = {
      // Mésange
      birdBody: new THREE.SphereGeometry(2.1, 7, 5),
      birdHead: new THREE.SphereGeometry(1.5, 7, 5),
      birdWing: new THREE.BoxGeometry(3.2, 0.35, 1.8),
      birdBeak: new THREE.ConeGeometry(0.45, 1.4, 4).rotateX(Math.PI / 2),
      // Renard
      foxBody: new THREE.BoxGeometry(6.2, 4.4, 11.5),
      foxHead: new THREE.BoxGeometry(4.4, 3.8, 5.2),
      foxSnout: new THREE.ConeGeometry(1.5, 3.6, 5).rotateX(Math.PI / 2),
      foxEar: new THREE.ConeGeometry(1.0, 2.5, 4),
      foxTail: new THREE.ConeGeometry(2.0, 8.5, 6).rotateX(-Math.PI / 2),
      foxLeg: new THREE.CylinderGeometry(0.65, 0.55, 4.8, 5),
      paw: new THREE.CircleGeometry(1.0, 6).rotateX(-Math.PI / 2),
      // Chat
      catBody: new THREE.CylinderGeometry(2.4, 3.0, 6.2, 7),
      catHead: new THREE.SphereGeometry(2.4, 7, 5),
      catEar: new THREE.ConeGeometry(0.75, 1.8, 4),
      catTail: new THREE.CylinderGeometry(0.45, 0.55, 6.5, 5),
      wall: new THREE.BoxGeometry(20, 7.5, 5.5),
      // Canard
      duckBody: new THREE.SphereGeometry(3.2, 8, 6),
      duckHead: new THREE.SphereGeometry(1.8, 7, 5),
      duckBeak: new THREE.BoxGeometry(1.2, 0.7, 2.2),
      waterPatch: new THREE.CircleGeometry(16, 12).rotateX(-Math.PI / 2),
      // Lutins props
      gift: new THREE.BoxGeometry(9, 7.5, 9),
      ribbon: new THREE.BoxGeometry(9.4, 7.8, 1.8),
      trunk: new THREE.CylinderGeometry(2.4, 3.2, 10, 6),
      pine: new THREE.ConeGeometry(13, 28, 7),
    };
    k.fauneMerged = new Map(); // merged parts of the animals (mergePivot), shared by all of them
    k.fauneMat = {
      birdBack: std('#3c6e91', { roughness: 0.7 }),
      birdBelly: std('#f4d35e', { roughness: 0.7 }),
      birdCap: std('#1f242c', { roughness: 0.65 }),
      foxFur: std('#d45b24', { roughness: 0.85 }),
      white: std('#f5f7fa', { roughness: 0.8 }),
      dark: std('#22262e', { roughness: 0.8 }),
      paw: new THREE.MeshBasicMaterial({ color: 0x7b93b0, transparent: true, opacity: 0.55, depthWrite: false }),
      cats: [std('#d97a36'), std('#6d7480'), std('#252932')],
      stone: std('#8d96a3', { roughness: 0.9 }),
      duckMaleHead: std('#1d6f42', { roughness: 0.5 }),
      duckMaleBody: std('#7d5a3b', { roughness: 0.75 }),
      duckFemale: std('#8c6d4f', { roughness: 0.8 }),
      beak: std('#f4b942', { roughness: 0.5 }),
      openWater: new THREE.MeshBasicMaterial({ color: 0x1e5c8a, transparent: true, opacity: 0.82 }),
      giftBox: std('#c83e3e', { roughness: 0.7 }),
      gold: std('#eab838', { roughness: 0.45 }),
      wood: std('#684226', { roughness: 0.9 }),
      pine: std('#1f5a3f', { roughness: 0.85, flatShading: true }),
    };
  }

  #buildBird() {
    const g = this.kit.fauneGeo;
    const m = this.kit.fauneMat;
    const root = new THREE.Group();
    const body = new THREE.Mesh(g.birdBody, m.birdBelly);
    body.scale.set(0.95, 0.85, 1.25);
    body.position.y = 2.0;
    const back = new THREE.Mesh(g.birdBody, m.birdBack);
    back.scale.set(0.92, 0.7, 1.15);
    back.position.set(0, 2.45, -0.2);
    const head = new THREE.Mesh(g.birdHead, m.birdCap);
    head.position.set(0, 3.6, 1.6);
    const beak = new THREE.Mesh(g.birdBeak, m.beak);
    beak.position.set(0, 3.5, 3.1);
    const wingL = new THREE.Mesh(g.birdWing, m.birdBack);
    wingL.position.set(-2.1, 2.3, 0);
    const wingR = new THREE.Mesh(g.birdWing, m.birdBack);
    wingR.position.set(2.1, 2.3, 0);
    root.add(body, back, head, beak, wingL, wingR);
    return { root, wingL, wingR };
  }

  #buildFox() {
    const k = this.kit;
    const g = this.kit.fauneGeo;
    const m = this.kit.fauneMat;
    const root = new THREE.Group();
    const body = new THREE.Mesh(g.foxBody, m.foxFur);
    body.position.y = 6.0;
    const chest = new THREE.Mesh(g.foxHead, m.white);
    chest.scale.set(0.85, 0.75, 0.6);
    chest.position.set(0, 5.2, 5.2);
    const headGrp = new THREE.Group();
    headGrp.position.set(0, 8.2, 6.2);
    const head = new THREE.Mesh(g.foxHead, m.foxFur);
    const snout = new THREE.Mesh(g.foxSnout, m.white);
    snout.position.set(0, -0.4, 3.8);
    const earL = new THREE.Mesh(g.foxEar, m.foxFur);
    earL.position.set(-1.5, 2.8, 0.2);
    const earR = new THREE.Mesh(g.foxEar, m.foxFur);
    earR.position.set(1.5, 2.8, 0.2);
    headGrp.add(head, snout, earL, earR);
    mergePivot(headGrp, 'own', k.fauneMerged); // head and ears: one draw call
    const tailGrp = new THREE.Group();
    tailGrp.position.set(0, 6.4, -5.6);
    const tail = new THREE.Mesh(g.foxTail, m.foxFur);
    tail.position.set(0, 0.6, -4.0);
    const tip = new THREE.Mesh(g.foxEar, m.white);
    tip.rotation.x = -Math.PI / 2;
    tip.scale.set(1.4, 1.4, 1.4);
    tip.position.set(0, 0.8, -8.5);
    tailGrp.add(tail, tip);
    const legs = [];
    for (const [lx, lz] of [
      [-2.1, 3.8],
      [2.1, 3.8],
      [-2.1, -3.8],
      [2.1, -3.8],
    ]) {
      const leg = new THREE.Mesh(g.foxLeg, m.dark);
      leg.position.set(lx, 2.4, lz);
      root.add(leg);
      legs.push(leg);
    }
    root.add(body, chest, headGrp, tailGrp);
    return { root, headGrp, tailGrp, legs };
  }

  #buildCat(coat) {
    const k = this.kit;
    const g = this.kit.fauneGeo;
    const m = this.kit.fauneMat;
    const mat = m.cats[coat % m.cats.length];
    const root = new THREE.Group();
    const body = new THREE.Mesh(g.catBody, mat);
    body.position.y = 3.1;
    const headGrp = new THREE.Group();
    headGrp.position.set(0, 7.2, 0.6);
    const head = new THREE.Mesh(g.catHead, mat);
    const earL = new THREE.Mesh(g.catEar, mat);
    earL.position.set(-1.3, 2.2, 0);
    const earR = new THREE.Mesh(g.catEar, mat);
    earR.position.set(1.3, 2.2, 0);
    headGrp.add(head, earL, earR);
    mergePivot(headGrp, 'own', k.fauneMerged); // one draw call
    const tail = new THREE.Mesh(g.catTail, mat);
    tail.position.set(0, 3.2, -3.0);
    tail.rotation.x = -0.65;
    root.add(body, headGrp, tail);
    return { root, headGrp, tail };
  }

  #buildDuck(male) {
    const k = this.kit;
    const g = this.kit.fauneGeo;
    const m = this.kit.fauneMat;
    const root = new THREE.Group();
    const body = new THREE.Mesh(g.duckBody, male ? m.duckMaleBody : m.duckFemale);
    body.scale.set(0.9, 0.65, 1.35);
    body.position.y = 1.6;
    const head = new THREE.Mesh(g.duckHead, male ? m.duckMaleHead : m.duckFemale);
    head.position.set(0, 3.6, 2.8);
    const beak = new THREE.Mesh(g.duckBeak, m.beak);
    beak.position.set(0, 3.3, 4.6);
    root.add(body, head, beak);
    mergePivot(root, 'own', k.fauneMerged); // a female's body and head: one draw call
    root.scale.setScalar(DUCK_SCALE);
    return { root };
  }

  #buildItem(spec, zone) {
    const g = this.kit.fauneGeo;
    const m = this.kit.fauneMat;
    const grp = new THREE.Group();
    grp.position.set(spec.x, 0, spec.z);
    const rec = { spec, grp, parts: {} };

    if (spec.kind === 'mesange') {
      const birds = (spec.extra?.birds || []).map((b) => {
        const bm = this.#buildBird();
        bm.root.position.set(b.dx, b.onFence ? 12.2 : 0, b.dz);
        grp.add(bm.root);
        return { ...bm, baseX: b.dx, baseZ: b.dz, baseY: b.onFence ? 12.2 : 0 };
      });
      rec.parts.birds = birds;
    } else if (spec.kind === 'renard') {
      const fox = this.#buildFox();
      grp.add(fox.root);
      const prints = [];
      for (let i = 0; i < 6; i++) {
        const p = new THREE.Mesh(g.paw, m.paw);
        p.position.y = 0.35;
        p.visible = false;
        grp.add(p);
        prints.push(p);
      }
      rec.parts.fox = fox;
      rec.parts.prints = prints;
    } else if (spec.kind === 'chat') {
      const ledgeY = spec.extra?.ledgeY || 10;
      if (spec.extra?.perch === 'wall') {
        const wall = new THREE.Mesh(g.wall, m.stone);
        wall.position.y = ledgeY / 2;
        grp.add(wall);
      }
      const cat = this.#buildCat(spec.extra?.coat || 0);
      cat.root.position.y = ledgeY;
      grp.add(cat.root);
      rec.parts.cat = cat;
      rec.parts.ledgeY = ledgeY;
    } else if (spec.kind === 'canard') {
      const lake = spec.extra?.water === 'lake';
      if (lake) {
        const patch = new THREE.Mesh(g.waterPatch, m.openWater);
        patch.position.y = 0.2;
        patch.scale.setScalar(DUCK_SCALE);
        grp.add(patch);
      }
      const ducks = duckLayout(spec.extra?.ducks || [], lake, lake ? null : { zone, x: spec.x, z: spec.z }).map((d) => {
        const dm = this.#buildDuck(d.male);
        dm.root.position.set(d.x, DUCK_Y, d.z);
        grp.add(dm.root);
        return { ...dm, baseX: d.x, baseZ: d.z };
      });
      rec.parts.lake = lake;
      rec.parts.ducks = ducks;
    } else if (spec.kind === 'lutins_cadeau') {
      const pair = new THREE.Group();
      const elfA = buildElfGroup(this.kit, spec.extra?.suitA || '#2f9e44', 0.68);
      elfA.position.set(-8, 0, 0);
      elfA.rotation.y = Math.PI / 2;
      const elfB = buildElfGroup(this.kit, spec.extra?.suitB || '#d62828', 0.68);
      elfB.position.set(8, 0, 0);
      elfB.rotation.y = -Math.PI / 2;
      const gift = new THREE.Mesh(g.gift, m.giftBox);
      gift.position.set(0, 7.5, 0);
      const r1 = new THREE.Mesh(g.ribbon, m.gold);
      r1.position.set(0, 7.5, 0);
      const r2 = new THREE.Mesh(g.ribbon, m.gold);
      r2.rotation.y = Math.PI / 2;
      r2.position.set(0, 7.5, 0);
      pair.add(elfA, elfB, gift, r1, r2);
      // the pair walks as one: both elves, the gift and its ribbons merged per material (27 draw calls to 10)
      liftInto(pair, elfA);
      liftInto(pair, elfB);
      mergePivot(pair);
      grp.add(pair);
      rec.parts.pair = pair;
    } else if (spec.kind === 'lutin_sapin') {
      const trunk = new THREE.Mesh(g.trunk, m.wood);
      trunk.position.y = 5;
      const pine = new THREE.Mesh(g.pine, m.pine);
      pine.position.y = 20;
      const elf = buildElfGroup(this.kit, spec.extra?.suit || '#2f9e44', 0.68);
      mergePivot(elf); // 12 draw calls to 8
      elf.position.set(0, 0, -6);
      elf.rotation.y = spec.side < 0 ? -Math.PI / 2 : Math.PI / 2;
      grp.add(trunk, pine, elf);
      rec.parts.elf = elf;
    }

    return rec;
  }

  update(renderer, chunks, view, zTop, zBot, time, dt) {
    const sim = view.sim;
    const rich = renderer.quality !== 'low';
    if (sim.seed !== this.seed || (sim.tick <= 2 && this.state.size)) {
      this.seed = sim.seed;
      this.state.clear();
    }
    if (!rich) {
      for (const [, ch] of this.chunks) ch.root.visible = false;
      return;
    }

    const want = new Set();
    for (const c of chunks) {
      const y0 = -c.i * CHUNK;
      if (c.i < 1 || y0 > zBot + 100 || y0 + CHUNK < zTop - 100) continue;
      const key = `${sim.seed}|${c.i}`;
      want.add(key);
      if (!this.chunks.has(key)) {
        const specs = fauneOf(sim.seed, c);
        const root = new THREE.Group();
        const items = specs.map((sp) => {
          const rec = this.#buildItem(sp, c.zone);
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
        ch.root.traverse((o) => o.userData.ownGeo && o.geometry.dispose()); // the elves' own and merged geometries
        this.chunks.delete(k);
      } else {
        ch.root.visible = true;
      }
    }

    const p = sim.p;
    const actors = [];
    if (p && !p.dead) actors.push({ x: p.x, y: p.y, local: true });
    for (const o of view.others || []) {
      if (!o.dead && !o.echo) actors.push({ x: o.x, y: o.y, local: false });
    }

    const step = Math.min(50, dt || 16);
    for (const ch of this.chunks.values()) {
      for (const rec of ch.items) {
        const sp = rec.spec;
        let st = this.state.get(sp.id);
        if (!st) {
          st = {
            fled: false,
            t: 0,
            phase: (sp.seed % 1000) * 0.001,
            foxZ: 0,
            foxDir: 1,
            printIdx: 0,
            printDist: 0,
            quacked: false,
            duckOff: [0, 0, 0],
            peek: 0,
          };
          this.state.set(sp.id, st);
        }

        // Nearest actor
        let nearest = null;
        let bestD2 = Infinity;
        for (const a of actors) {
          const dx = sp.x - a.x;
          const dz = sp.z - a.y;
          const d2 = dx * dx + dz * dz;
          if (d2 < bestD2) {
            bestD2 = d2;
            nearest = a;
          }
        }
        const dist = Math.sqrt(bestD2);

        if (sp.kind === 'mesange') {
          if (!st.fled && nearest && dist < 62) {
            st.fled = true;
            st.t = 0;
            if (nearest.local) audio.play?.('wings', 0.85);
          }
          const birds = rec.parts.birds;
          if (st.fled) {
            st.t = Math.min(1, st.t + step * 0.00075);
            const arc = Math.sin(st.t * Math.PI);
            const dirX = sp.side < 0 ? -1 : 1;
            for (let i = 0; i < birds.length; i++) {
              const b = birds[i];
              const pT = Math.min(1, st.t * (1 + i * 0.1));
              const pArc = Math.sin(pT * Math.PI);
              b.root.position.set(
                b.baseX + dirX * (45 + i * 12) * pT,
                b.baseY + pArc * (36 + i * 5) + (1 - pArc) * (pT > 0.5 ? 14 : 0),
                b.baseZ - (24 + i * 8) * pT,
              );
              b.root.rotation.y = dirX < 0 ? -Math.PI * 0.7 : Math.PI * 0.7;
              const flap = pT < 0.96 ? Math.sin(time * 0.045 + i * 1.4) * 0.85 : 0;
              b.wingL.rotation.z = flap;
              b.wingR.rotation.z = -flap;
            }
          } else {
            for (let i = 0; i < birds.length; i++) {
              const b = birds[i];
              const hop = Math.max(0, Math.sin(time * 0.006 + sp.seed + i * 2.1));
              b.root.position.y = b.baseY + hop * 1.4;
              b.root.rotation.x = Math.sin(time * 0.008 + i * 1.7) > 0.7 ? 0.35 : 0;
              b.wingL.rotation.z = 0;
              b.wingR.rotation.z = 0;
            }
          }
        } else if (sp.kind === 'renard') {
          const fox = rec.parts.fox;
          const span = Math.max(20, ((sp.extra?.z1 || sp.z + 40) - (sp.extra?.z0 || sp.z - 40)) * 0.5);
          const watching = nearest && dist < 135 && st.t < 2400;
          if (watching) {
            st.t += step;
            const ang = Math.atan2(nearest.x - sp.x, nearest.y - (sp.z + st.foxZ));
            fox.headGrp.rotation.y = Math.max(-0.9, Math.min(0.9, ang - fox.root.rotation.y));
            for (const leg of fox.legs) leg.rotation.x *= 0.85;
          } else {
            const v = (nearest && dist < 135 ? 0.045 : 0.022) * step;
            st.foxZ += st.foxDir * v;
            st.printDist += v;
            if (st.foxZ > span) st.foxDir = -1;
            else if (st.foxZ < -span) st.foxDir = 1;
            fox.root.position.set(0, 0, st.foxZ);
            fox.root.rotation.y = st.foxDir > 0 ? 0 : Math.PI;
            fox.headGrp.rotation.y *= 0.9;
            const stride = Math.sin(time * 0.015 + sp.seed) * 0.55;
            fox.legs[0].rotation.x = stride;
            fox.legs[3].rotation.x = stride;
            fox.legs[1].rotation.x = -stride;
            fox.legs[2].rotation.x = -stride;
            if (st.printDist > 11 && rec.parts.prints?.length) {
              st.printDist = 0;
              const pr = rec.parts.prints[st.printIdx % rec.parts.prints.length];
              pr.position.set(st.printIdx % 2 ? 1.8 : -1.8, 0.35, st.foxZ);
              pr.visible = true;
              st.printIdx++;
            }
          }
          fox.tailGrp.rotation.y = Math.sin(time * 0.006 + sp.seed) * 0.28;
        } else if (sp.kind === 'chat') {
          const cat = rec.parts.cat;
          if (!st.fled && nearest && dist < 36) {
            st.fled = true;
            st.t = 0;
          }
          if (st.fled) {
            st.t = Math.min(1, st.t + step * 0.0022);
            const jump = Math.sin(st.t * Math.PI) * 10;
            const dir = sp.side < 0 ? -1 : 1;
            cat.root.position.set(dir * st.t * 16, Math.max(0, rec.parts.ledgeY * (1 - st.t) + jump), -st.t * 14);
            cat.root.visible = st.t < 0.95;
          } else {
            cat.tail.rotation.z = Math.sin(time * 0.004 + sp.seed) * 0.35;
            if (nearest && dist < 140) {
              const ang = Math.atan2(nearest.x - sp.x, nearest.y - sp.z);
              cat.headGrp.rotation.y = Math.max(-1.1, Math.min(1.1, ang));
            } else {
              cat.headGrp.rotation.y *= 0.95;
            }
          }
        } else if (sp.kind === 'canard') {
          const ducks = rec.parts.ducks;
          const near = nearest && dist < 68;
          if (near && !st.quacked && nearest.local) {
            st.quacked = true;
            audio.play?.('quack', 0.7);
          }
          for (let i = 0; i < ducks.length; i++) {
            const d = ducks[i];
            if (near) {
              const dir = sp.x + d.baseX + (st.duckOff[i] || 0) >= nearest.x ? 1 : -1;
              // On a lake, ducks stay inside the open-water patch.
              const lo = rec.parts.lake ? Math.min(0, -lakeMaxX(d.baseZ) - d.baseX) : -34;
              const hi = rec.parts.lake ? Math.max(0, lakeMaxX(d.baseZ) - d.baseX) : 34;
              st.duckOff[i] = Math.max(lo, Math.min(hi, (st.duckOff[i] || 0) + dir * step * 0.022));
            }
            const swim = Math.sin(time * 0.0025 + sp.seed + i * 1.9) * 3.5;
            const bob = Math.sin(time * 0.006 + i * 2.3) * 0.45;
            d.root.position.set(d.baseX + (st.duckOff[i] || 0) + swim, DUCK_Y + bob, d.baseZ);
            d.root.rotation.y = near
              ? (st.duckOff[i] || 0) >= 0
                ? Math.PI / 2
                : -Math.PI / 2
              : Math.cos(time * 0.0025 + sp.seed + i * 1.9) > 0
                ? Math.PI / 2
                : -Math.PI / 2;
          }
        } else if (sp.kind === 'lutins_cadeau') {
          const dir = sp.extra?.dir || 1;
          const walk = Math.sin(time * 0.0008 + sp.seed) * 26 * dir;
          const bob = Math.abs(Math.sin(time * 0.008 + sp.seed)) * 1.6;
          rec.parts.pair.position.set(0, bob, walk);
          rec.parts.pair.rotation.y = Math.cos(time * 0.0008 + sp.seed) * dir > 0 ? 0 : Math.PI;
        } else if (sp.kind === 'lutin_sapin') {
          const wantPeek = nearest && dist < 105 ? 1 : 0;
          st.peek += (wantPeek - st.peek) * Math.min(1, step * 0.008);
          const dir = sp.side < 0 ? 1 : -1; // peek toward the track
          rec.parts.elf.position.x = dir * st.peek * 10.5;
          rec.parts.elf.rotation.z = -dir * st.peek * 0.18;
        }
      }
    }
  }
}
