/*
 * Bonhomme: a snowman runner. https://github.com/gre/bonhomme
 * Copyright (C) 2014-2026 @greweb
 *
 * This program is free software: you can redistribute it and/or modify it under the terms of the
 * GNU General Public License as published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version. See LICENSE.
 */

// 3D look of the road crossings (rules ≥ 23, carrefour.js): roads, markings, signs, traffic
// lights with the « bonhomme » pedestrian light, the middle of the roundabout (tumulus, Christmas tree,
// frozen fountain, statue). Built in small steps by the zone job (render3d.js, buildZoneSteps); every
// still part is merged per material (gfx2.mergeStaticSteps): the lamps keep one material per road and
// colour, so the lights change by their material only (no per-lamp draw call). The cars go through the
// CarFleet (fleets.js), any heading. Rendering only: the simulation is carrefour.js.
import * as THREE from '../../vendor/three/three.module.min.js';
import { mergeStaticSteps } from './models.js';
import { W, LANE, ROND, CROSSWALK, FOUNTAIN_R, lightsAt } from '../sim/crossroads.js';
import { t } from '../i18n/i18n.js';

const TAU = Math.PI * 2;
const PITCH = Math.PI / 3; // the game camera looks down at 60°
const FACE_TILT = -(Math.PI / 2 - PITCH) * 0.75; // plates lean back towards the camera (readability)
const ROAD_TOP = 0.35; // above the snow ground (y 0): no z-fighting; markings above it
const MARK = 0.7;
const pts = (path) => Array.from({ length: path.n }, (_, i) => ({ x: path.xs[i], y: path.ys[i] }));

/** Triangles on the ground (y up), each turned to face up; uv from the world. */
class FlatGeo {
  constructor() {
    this.pos = [];
    this.uv = [];
  }
  tri(a, b, c, uva = world(a), uvb = world(b), uvc = world(c)) {
    const cross = (b.y - a.y) * (c.x - a.x) - (b.x - a.x) * (c.y - a.y);
    if (cross < 0) [b, c, uvb, uvc] = [c, b, uvc, uvb];
    for (const [p, u] of [
      [a, uva],
      [b, uvb],
      [c, uvc],
    ]) {
      this.pos.push(p.x, p.h ?? ROAD_TOP, p.y);
      this.uv.push(u[0], u[1]);
    }
  }
  build() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    g.computeVertexNormals();
    return g;
  }
}
const world = (p) => [p.x / 128, p.y / 128];

/** Miter offsets of a polyline: for each point, the unit normal (right of travel) scaled for the join. */
function normals(P) {
  return P.map((q, i) => {
    const a = P[Math.max(0, i - 1)];
    const b = P[Math.min(P.length - 1, i + 1)];
    let nx = -(b.y - a.y);
    let ny = b.x - a.x;
    const l = Math.hypot(nx, ny) || 1;
    nx /= l;
    ny /= l;
    if (i > 0 && i < P.length - 1) {
      const d1 = Math.hypot(q.x - a.x, q.y - a.y) || 1;
      const c = Math.max(0.5, (-(q.y - a.y) / d1) * nx + ((q.x - a.x) / d1) * ny);
      return { x: nx / c, y: ny / c };
    }
    return { x: nx, y: ny };
  });
}
/** A strip along a polyline from offset l to offset r (right of travel > 0). uv: 'world' or along. */
function ribbon(geo, P, l, r, uvMode = 'world', h = ROAD_TOP) {
  const n = normals(P);
  let s = 0;
  for (let i = 0; i < P.length - 1; i++) {
    const p = P[i];
    const q = P[i + 1];
    const ds = Math.hypot(q.x - p.x, q.y - p.y);
    const A = { x: p.x + n[i].x * l, y: p.y + n[i].y * l, h };
    const B = { x: p.x + n[i].x * r, y: p.y + n[i].y * r, h };
    const C = { x: q.x + n[i + 1].x * l, y: q.y + n[i + 1].y * l, h };
    const D = { x: q.x + n[i + 1].x * r, y: q.y + n[i + 1].y * r, h };
    if (uvMode === 'world') {
      geo.tri(A, B, C);
      geo.tri(B, D, C);
    } else {
      const u0 = s / 256;
      const u1 = (s + ds) / 256;
      geo.tri(A, B, C, [u0, 1], [u0, 0], [u1, 1]);
      geo.tri(B, D, C, [u0, 0], [u1, 0], [u1, 1]);
    }
    s += ds;
  }
}
function arcPts(c, r, a0, a1, step = 5) {
  const n = Math.max(2, Math.ceil((Math.abs(a1 - a0) * r) / step));
  return Array.from({ length: n + 1 }, (_, i) => {
    const a = a0 + ((a1 - a0) * i) / n;
    return { x: c.x + Math.cos(a) * r, y: c.y + Math.sin(a) * r };
  });
}
/** Runs of consecutive points where keep(p) holds (at least 2 points each). */
function runs(P, keep) {
  const out = [];
  let cur = [];
  for (const p of P) {
    if (keep(p)) cur.push(p);
    else {
      if (cur.length > 1) out.push(cur);
      cur = [];
    }
  }
  if (cur.length > 1) out.push(cur);
  return out;
}
/** Densify a polyline (shoulders cut cleanly at the other roads' edges). */
function dense(P, step = 6) {
  const out = [P[0]];
  for (let i = 1; i < P.length; i++) {
    const a = P[i - 1];
    const b = P[i];
    const n = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / step));
    for (let k = 1; k <= n; k++) out.push({ x: a.x + ((b.x - a.x) * k) / n, y: a.y + ((b.y - a.y) * k) / n });
  }
  return out;
}

// ── textures (painted once, kept on the kit) ───────────────────────────────────────────────────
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
const FONT = '"Baloo 2", "Nunito", ui-rounded, "Arial Rounded MT Bold", system-ui, sans-serif';
function stopTex() {
  return canvasTex(128, 128, (c) => {
    const oct = (r) => {
      c.beginPath();
      for (let i = 0; i < 8; i++) {
        const a = Math.PI / 8 + (i * Math.PI) / 4;
        c.lineTo(64 + Math.cos(a) * r, 64 + Math.sin(a) * r);
      }
      c.closePath();
    };
    c.fillStyle = '#ffffff';
    oct(63);
    c.fill();
    c.fillStyle = '#d4141c';
    oct(56);
    c.fill();
    c.fillStyle = '#fff';
    c.font = `800 36px ${FONT}`;
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.fillText(t('sign.stop'), 64, 67);
  });
}
function yieldTex() {
  return canvasTex(128, 128, (c) => {
    const tri = (m) => {
      c.beginPath();
      c.moveTo(4 + m * 1.7, 12 + m);
      c.lineTo(124 - m * 1.7, 12 + m);
      c.lineTo(64, 118 - m * 2);
      c.closePath();
    };
    c.fillStyle = '#d4141c';
    tri(0);
    c.fill();
    c.fillStyle = '#ffffff';
    tri(13);
    c.fill();
  });
}
function giratoireTex() {
  return canvasTex(128, 128, (c) => {
    c.fillStyle = '#ffffff';
    c.beginPath();
    c.arc(64, 64, 63, 0, TAU);
    c.fill();
    c.fillStyle = '#1d5fc4';
    c.beginPath();
    c.arc(64, 64, 58, 0, TAU);
    c.fill();
    c.strokeStyle = c.fillStyle = '#fff';
    c.lineWidth = 9;
    for (let k = 0; k < 3; k++) {
      const a0 = (k * TAU) / 3 + 0.35;
      const a1 = a0 + 1.35;
      c.beginPath();
      c.arc(64, 64, 32, -a0, -a1, true);
      c.stroke();
      const ax = 64 + Math.cos(-a1) * 32;
      const ay = 64 + Math.sin(-a1) * 32;
      const tx = Math.sin(-a1);
      const ty = -Math.cos(-a1);
      c.beginPath();
      c.moveTo(ax + tx * 14, ay + ty * 14);
      c.lineTo(ax - ty * 11, ay + tx * 11);
      c.lineTo(ax + ty * 11, ay - tx * 11);
      c.closePath();
      c.fill();
    }
  });
}
/** The little man of the pedestrian light is a snowman (red: standing, green: walking). */
function pedTex(walking, color) {
  return canvasTex(64, 64, (c) => {
    c.fillStyle = '#101317';
    c.fillRect(0, 0, 64, 64);
    c.fillStyle = color;
    const x = 32;
    c.beginPath();
    c.arc(x, 44, 12, 0, TAU);
    c.arc(x, 23, 8.5, 0, TAU);
    c.fill();
    c.fillRect(x - 9, 12, 18, 3);
    c.fillRect(x - 6, 4, 12, 9);
    c.lineWidth = 3.5;
    c.strokeStyle = color;
    c.lineCap = 'round';
    c.beginPath();
    if (walking) {
      c.moveTo(x - 10, 36);
      c.lineTo(x - 20, 30);
      c.moveTo(x + 10, 38);
      c.lineTo(x + 20, 46);
      c.moveTo(x - 6, 55);
      c.lineTo(x - 13, 62);
      c.moveTo(x + 6, 55);
      c.lineTo(x + 13, 62);
    } else {
      c.moveTo(x - 11, 40);
      c.lineTo(x - 19, 50);
      c.moveTo(x + 11, 40);
      c.lineTo(x + 19, 50);
    }
    c.stroke();
  });
}
function wordTex(text) {
  return canvasTex(256, 96, (c) => {
    c.fillStyle = '#fff';
    c.font = `800 84px ${FONT}`;
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.fillText(text, 128, 52);
  });
}
function curbTex() {
  const t = canvasTex(256, 16, (c) => {
    for (let i = 0; i < 16; i++) {
      c.fillStyle = i % 2 ? '#d62a2a' : '#f4f4f4';
      c.fillRect(i * 16, 0, 16, 16);
    }
  });
  t.wrapS = THREE.RepeatWrapping;
  return t;
}

const LAMP = { red: '#ff2a1e', orange: '#ffa21a', green: '#2bff6a' };
const OFF = '#2a2f36';

/** Materials shared by every crossing (programs and textures once). */
function shared(kit) {
  if (kit.cross) return kit.cross;
  const t = kit.shoulderTex.clone();
  t.needsUpdate = true;
  const plate = (tex) =>
    new THREE.MeshStandardMaterial({
      map: tex,
      transparent: true,
      alphaTest: 0.4,
      roughness: 0.5,
      emissive: 0xffffff,
      emissiveMap: tex,
      emissiveIntensity: 0.18,
    });
  const C = {
    shoulder: new THREE.MeshStandardMaterial({ map: t, transparent: true, depthWrite: false, roughness: 0.8, polygonOffset: true, polygonOffsetFactor: -2 }),
    pole: new THREE.MeshStandardMaterial({ color: '#8b96a5', roughness: 0.45, metalness: 0.6 }),
    darkPole: new THREE.MeshStandardMaterial({ color: '#3a4250', roughness: 0.45, metalness: 0.6 }),
    box: new THREE.MeshStandardMaterial({ color: '#1d2129', roughness: 0.5, metalness: 0.3 }),
    stone: new THREE.MeshStandardMaterial({ color: '#b9b2a6', roughness: 0.85 }),
    ice: new THREE.MeshStandardMaterial({ color: '#cdeeff', roughness: 0.08, metalness: 0.15, emissive: '#5fb8ff', emissiveIntensity: 0.25 }),
    gold: new THREE.MeshStandardMaterial({ color: 0xffc94a, emissive: 0xc07a00, emissiveIntensity: 0.7, roughness: 0.25, metalness: 0.6 }),
    green: new THREE.MeshStandardMaterial({ color: '#1f6a43', roughness: 0.85, flatShading: true }),
    red: new THREE.MeshStandardMaterial({ color: '#e0242c', roughness: 0.2, metalness: 0.5 }),
    blue: new THREE.MeshStandardMaterial({ color: '#2f6fe0', roughness: 0.2, metalness: 0.5 }),
    bulb: new THREE.MeshStandardMaterial({ color: '#fff2b0', emissive: '#ffd25a', emissiveIntensity: 2.5 }),
    star: new THREE.MeshStandardMaterial({ color: '#ffd84a', emissive: '#ffb800', emissiveIntensity: 1.6, metalness: 0.4, roughness: 0.3 }),
    lantern: new THREE.MeshStandardMaterial({ color: '#fff2b0', emissive: '#ffcc55', emissiveIntensity: 2 }),
    flag: new THREE.MeshStandardMaterial({ color: '#e8402e', side: THREE.DoubleSide, roughness: 0.6 }),
    gifts: ['#d8232f', '#2c7be5', '#f2b705'].map((c) => new THREE.MeshStandardMaterial({ color: c, roughness: 0.5 })),
    curb: null,
    plates: {},
    words: {},
    tex: { stop: stopTex(), yield: yieldTex(), gira: giratoireTex(), pedRed: pedTex(false, '#ff3b2f'), pedGreen: pedTex(true, '#3dff7a') },
    plate,
    glowGeo: new THREE.PlaneGeometry(1, 1).rotateX(-PITCH), // faces the game camera
    lampGeo: new THREE.CircleGeometry(3.6, 20),
    pedGeo: new THREE.PlaneGeometry(11, 11),
    geos: {},
  };
  // geometries shared by every crossing (the merge copies them; never disposed)
  C.geo = (key, make) => (C.geos[key] ||= make());
  const ct = curbTex();
  ct.repeat.set(Math.round((TAU * ROND.ri) / 64), 1);
  C.curb = new THREE.MeshStandardMaterial({ map: ct, roughness: 0.6 });
  C.word = (text) =>
    (C.words[text] ||= ((tex) =>
      new THREE.MeshStandardMaterial({
        map: tex,
        transparent: true,
        depthWrite: false,
        roughness: 0.5,
        emissive: 0x30343c,
        emissiveMap: tex,
        emissiveIntensity: 1,
        polygonOffset: true,
        polygonOffsetFactor: -3,
      }))(wordTex(text)));
  C.plateOf = (key) => (C.plates[key] ||= plate(C.tex[key]));
  kit.cross = C;
  return C;
}

/** A crossing, in small steps (the zone job). man(w): a snowman model for the statue (render3d.js). */
export function* buildCarrefourSteps(kit, z, man) {
  const C = shared(kit);
  const root = new THREE.Group();
  const v = { root, lamps: null, peds: null, off: new Set() };
  const add = (geo, mat, x, y, zz, sx = 1, sy = 1, sz = 1, cast = true) => {
    const m = new THREE.Mesh(geo, mat);
    m.position.set(x, y, zz);
    m.scale.set(sx, sy, sz);
    m.castShadow = cast;
    m.receiveShadow = true;
    root.add(m);
    return m;
  };
  // per crossing: the lamp materials (one per road and colour: the lights switch by material)
  const lampMats = {};
  const glowMats = {};
  const lampMat = (axis, k) =>
    (lampMats[axis + k] ||= new THREE.MeshStandardMaterial({ color: OFF, emissive: LAMP[k], emissiveIntensity: 0.05, roughness: 0.3 }));
  const glowMat = (key, color) =>
    (glowMats[key] ||= new THREE.MeshBasicMaterial({
      map: kit.glowTex,
      color,
      transparent: true,
      opacity: 0.95,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    }));
  const pedMats = {};
  const pedMat = (axis, k) =>
    (pedMats[axis + k] ||= new THREE.MeshStandardMaterial({
      map: k === 'red' ? C.tex.pedRed : C.tex.pedGreen,
      emissive: 0xffffff,
      emissiveMap: k === 'red' ? C.tex.pedRed : C.tex.pedGreen,
      emissiveIntensity: 0.04,
      roughness: 0.4,
    }));

  const blob = (x, y, sx = 10, sz = 8) => add(kit.geo.plane, kit.blob, x + 2, 0.4, y + 2, sx, 1, sz, false);
  const post = (x, y, height, mat = C.pole) => {
    add(kit.geo.cyl, mat, x, height / 2, y, 1.3, height, 1.3);
    blob(x, y);
  };
  /** A plate on a pole, facing the camera (leaning back a little). */
  const plate = (key, x, y, h, size) => {
    const g = new THREE.Group();
    g.position.set(x, h, y);
    g.rotation.x = FACE_TILT;
    const quad = C.geo('plate' + size, () => new THREE.PlaneGeometry(size, size));
    const front = new THREE.Mesh(quad, C.plateOf(key));
    front.position.z = 0.6;
    front.castShadow = true;
    g.add(front);
    const back = new THREE.Mesh(quad, (C.plateBack ||= new THREE.MeshStandardMaterial({ color: '#c8ced8', roughness: 0.6, side: THREE.BackSide })));
    g.add(back);
    root.add(g);
  };
  /** A glow facing the camera (camera-facing quads merge, sprites would not). */
  const glow = (x, h, y, size, mat) => add(C.glowGeo, mat, x, h, y, size, size, size, false);
  /** Car traffic light (feedback #67): sleek slim pole and compact 3-lamp housing, subtle glow. */
  const carLight = (x, y, axis) => {
    post(x, y, 36, C.darkPole);
    const g = new THREE.Group();
    g.position.set(x, 40, y);
    g.scale.setScalar(0.9);
    g.rotation.x = FACE_TILT;
    const box = new THREE.Mesh(kit.geo.box, C.box);
    box.scale.set(8.5, 24, 4);
    box.castShadow = true;
    g.add(box);
    [
      ['red', 7.2],
      ['orange', 0],
      ['green', -7.2],
    ].forEach(([k, dy]) => {
      const lamp = new THREE.Mesh(C.lampGeo, lampMat(axis, k));
      lamp.scale.setScalar(0.8);
      lamp.position.set(0, dy, 2.2);
      g.add(lamp);
    });
    root.add(g);
    g.updateMatrixWorld(true);
    for (const [k, dy] of [
      ['red', 7.2],
      ['orange', 0],
      ['green', -7.2],
    ]) {
      const p = new THREE.Vector3(0, dy, 3.6).applyMatrix4(g.matrix);
      glow(p.x, p.y, p.z, 16, glowMat(axis + k, LAMP[k]));
    }
  };
  /** Pedestrian light (feedback #67): sleek compact snowman light. */
  const pedLight = (x, y, axis) => {
    post(x, y, 27, C.darkPole);
    const g = new THREE.Group();
    g.position.set(x, 33, y);
    g.scale.setScalar(0.92);
    g.rotation.x = FACE_TILT;
    const box = new THREE.Mesh(kit.geo.box, C.box);
    box.scale.set(9.5, 19, 4);
    box.castShadow = true;
    g.add(box);
    for (const [k, dy] of [
      ['red', 4.6],
      ['green', -4.6],
    ]) {
      const m = new THREE.Mesh(C.pedGeo, pedMat(axis, k));
      m.scale.setScalar(0.75);
      m.position.set(0, dy, 2.2);
      g.add(m);
    }
    root.add(g);
    g.updateMatrixWorld(true);
    for (const [k, dy, col] of [
      ['red', 4.6, '#ff3b2f'],
      ['green', -4.6, '#3dff7a'],
    ]) {
      const p = new THREE.Vector3(0, dy, 3.6).applyMatrix4(g.matrix);
      glow(p.x, p.y, p.z, 17, glowMat('ped' + axis + k, col));
    }
  };
  /** A word painted on the road, readable by a driver going along (ux, uy). */
  /** A word painted across a lane, readable by a driver going along `path` (its top ahead), centred
   *  at s; it follows the road where it bends. */
  const word = (text, path, s, len = 58) => {
    const geo = new FlatGeo();
    const depth = len * 0.375;
    const q = {};
    const row = (k) => {
      path.at(s - depth / 2 + (depth * k) / 4, q);
      const rx = -q.uy;
      const ry = q.ux; // right of travel
      const c = LO - LANE / 2; // (in the middle of its half of the road)
      const x = q.x - rx * c;
      const y = q.y - ry * c;
      return [
        { x: x - rx * (len / 2), y: y - ry * (len / 2), h: MARK + 0.1 },
        { x: x + rx * (len / 2), y: y + ry * (len / 2), h: MARK + 0.1 },
      ];
    };
    let prev = row(0);
    for (let k = 1; k <= 4; k++) {
      const cur = row(k);
      const v0 = (k - 1) / 4;
      const v1 = k / 4;
      geo.tri(prev[0], prev[1], cur[1], [0, v0], [1, v0], [1, v1]);
      geo.tri(prev[0], cur[1], cur[0], [0, v0], [1, v1], [0, v1]);
      prev = cur;
    }
    const m = new THREE.Mesh(geo.build(), C.word(text));
    m.receiveShadow = true;
    m.renderOrder = 2;
    m.userData.ownGeo = true;
    root.add(m);
  };
  /** Flat rectangle (centre, half length along (ux, uy), half width). */
  const rect = (geo, x, y, ux, uy, hl, hw, h = MARK) => {
    const P = (u, w) => ({ x: x + ux * u - uy * w, y: y + uy * u + ux * w, h });
    const A = P(-hl, -hw);
    const B = P(hl, -hw);
    const Cc = P(hl, hw);
    const D = P(-hl, hw);
    geo.tri(A, B, Cc);
    geo.tri(A, Cc, D);
  };
  /** Dashes along a path (centre line), skipping where skip(x, y). */
  const dashes = (geo, path, w, dash = 22, gap = 18, skip = () => false) => {
    const o = {};
    const q = {};
    for (let s = 0; s + dash < path.length; s += dash + gap) {
      path.at(s, o);
      path.at(s + dash, q);
      if (skip(o.x, o.y) || skip(q.x, q.y)) continue;
      const P = [];
      for (let k = 0; k <= 4; k++) {
        const r = path.at(s + (dash * k) / 4, {});
        P.push({ x: r.x, y: r.y });
      }
      ribbon(geo, P, -w / 2, w / 2, 'world', MARK);
    }
  };

  const { cx, cy } = z;
  const LO = z.laneOff ?? LANE / 2; // the cars' lanes from the centre line (32 from rules 26)
  const asph = new FlatGeo();
  const paint = new FlatGeo();
  const shoulders = new FlatGeo();
  if (z.type === 'rond') {
    const { ri, ro, lane } = ROND;
    const N = 120;
    for (let i = 0; i < N; i++) {
      const a0 = (i / N) * TAU;
      const a1 = ((i + 1) / N) * TAU;
      const P = (a, r) => ({ x: cx + Math.cos(a) * r, y: cy + Math.sin(a) * r });
      const A = P(a0, ri - 4);
      const B = P(a0, ro);
      const Cc = P(a1, ri - 4);
      const D = P(a1, ro);
      asph.tri(A, B, Cc);
      asph.tri(B, D, Cc);
    }
    for (const b of z.branches) {
      const P = pts(b.path);
      P.unshift({ x: cx + b.ux * (ro - 24), y: cy + b.uy * (ro - 24) }); // into the ring
      ribbon(asph, P, -lane, lane);
    }
    yield;
    // shoulders: the edges of the branches and the outer edge of the ring, cut where another road is
    const inRoad = (p, skip) =>
      Math.hypot(p.x - cx, p.y - cy) < ro - 2 || z.branches.some((b) => b !== skip && b.path.dist2(p.x, p.y) < (lane - 1) * (lane - 1));
    for (const b of z.branches) {
      const left = dense(pts(b.path.offset(-lane))).reverse(); // road on the left once reversed
      const right = dense(pts(b.path.offset(lane)));
      for (const P of [left, right]) {
        for (const run of runs(P, (p) => !inRoad(p, b))) ribbon(shoulders, run, -8, 18, 'along', 0.5);
        yield;
      }
    }
    const ring = arcPts({ x: cx, y: cy }, ro, TAU, 0, 3); // angle decreasing: the road on the left
    for (const run of runs(ring, (p) => !z.branches.some((b) => b.path.dist2(p.x, p.y) < (lane - 1) * (lane - 1))))
      ribbon(shoulders, run, -8, 18, 'along', 0.5);
    yield;
    // markings: centre dashes of each branch, give-way « shark teeth », painted islands
    for (const b of z.branches) {
      yield;
      dashes(paint, b.path, 2.6, 22, 18, (x, y) => Math.hypot(x - cx, y - cy) < ro + 70);
      const right = { x: b.uy, y: -b.ux }; // right of the way in
      const tip = { x: cx + b.ux * (ro + 55), y: cy + b.uy * (ro + 55), h: MARK };
      const l = { x: cx + b.ux * (ro + 8) + right.x * 7, y: cy + b.uy * (ro + 8) + right.y * 7, h: MARK };
      const r = { x: cx + b.ux * (ro + 8) - right.x * 7, y: cy + b.uy * (ro + 8) - right.y * 7, h: MARK };
      paint.tri(tip, l, r);
      const yl = z.yieldAt;
      for (let k = 0; k < 4; k++) {
        const o = 14 + k * 11.5;
        const c0 = { x: cx + b.ux * yl + right.x * (o - 4.8), y: cy + b.uy * yl + right.y * (o - 4.8), h: MARK };
        const c1 = { x: cx + b.ux * yl + right.x * (o + 4.8), y: cy + b.uy * yl + right.y * (o + 4.8), h: MARK };
        const pk = { x: cx + b.ux * (yl + 15) + right.x * o, y: cy + b.uy * (yl + 15) + right.y * o, h: MARK };
        paint.tri(c0, c1, pk);
      }
    }
    ribbon(paint, arcPts({ x: cx, y: cy }, ri + 4, 0, TAU, 4), -1.3, 1.3, 'world', MARK);
    yield;
    // kerb: red and white
    const curb = new THREE.Mesh(
      C.geo('curb', () => new THREE.CylinderGeometry(ri, ri + 1.5, 5, 96, 1, true)),
      C.curb,
    );
    curb.position.set(cx, 2.5, cy);
    curb.castShadow = curb.receiveShadow = true;
    root.add(curb);
    // signs at each way in: give way, and the round blue roundabout sign under it
    for (const b of z.branches) {
      const right = { x: b.uy, y: -b.ux };
      const t = z.yieldAt + 28;
      const x = cx + b.ux * t + right.x * (lane + 12);
      const y = cy + b.uy * t + right.y * (lane + 12);
      post(x, y, 50);
      plate('yield', x, y, 52, 28);
      plate('gira', x, y, 31, 22);
    }
    yield;
    yield* centre(z, kit, C, root, add, glow, glowMat, man);
  } else {
    const HW = LANE;
    for (const rd of z.roads) ribbon(asph, pts(rd.path), -HW, HW);
    yield;
    const other = (rd) => z.roads.find((q) => q !== rd);
    for (const rd of z.roads) {
      const o = other(rd).path;
      const keep = (p) => o.dist2(p.x, p.y) > (HW - 1) * (HW - 1);
      for (const P of [dense(pts(rd.path.offset(-HW))).reverse(), dense(pts(rd.path.offset(HW)))]) {
        for (const run of runs(P, keep)) ribbon(shoulders, run, -8, 18, 'along', 0.5);
        yield;
      }
    }
    yield;
    // markings
    const feux = z.type === 'feux';
    const back = feux ? CROSSWALK + 14 : 0;
    const near = (m) => (x, y) => z.roads.every((rd) => rd.path.dist2(x, y) < (HW + m) * (HW + m));
    for (const rd of z.roads) (dashes(paint, rd.path, 2.6, 22, 18, near(back + 40)), yield);
    const o = {};
    const routes = Object.values(z.routes);
    const lineW = feux ? 2.6 : 4;
    for (const r of routes) {
      // continuous centre line just before the crossing (left edge of the lane), the stop line across the lane
      r.path.at(r.stop - 24, o);
      if (feux || r.axis === 'minor') {
        rect(paint, o.x + o.uy * LO, o.y - o.ux * LO, o.ux, o.uy, 24, 1.3); // (on the centre line)
        r.path.at(r.stop, o);
        const k = LO - LANE / 2; // (the stop line across the whole half of the road)
        rect(paint, o.x + o.uy * k, o.y - o.ux * k, o.ux, o.uy, lineW, LANE / 2 - 1);
      }
      if (feux) {
        // zebra crossing across the whole road, between the stop line and the crossing
        r.path.at(r.enter - 6 - CROSSWALK / 2, o);
        const mx = o.x + o.uy * LO;
        const my = o.y - o.ux * LO;
        for (let k = 0; k < 6; k++) {
          const w = -HW + 10 + k * 20;
          rect(paint, mx - o.uy * w, my + o.ux * w, o.ux, o.uy, CROSSWALK / 2 - 2, 5);
        }
      } else if (r.axis === 'minor') {
        word(t('sign.stop'), r.path, r.stop - 112); // behind a waiting car (its nose on the line): still readable
      }
    }
    yield;
    // signs and lights, on the right of each way in, just before its line
    const spot = (r, back2 = 6) => {
      r.path.at(r.stop - back2, o);
      return { x: o.x - o.uy * (LANE - LO + 16), y: o.y + o.ux * (LANE - LO + 16) };
    };
    for (const r of routes) {
      const s = spot(r);
      if (feux) carLight(s.x, s.y, r.axis);
      else if (r.axis === 'minor') {
        post(s.x, s.y, 36);
        plate('stop', s.x, s.y, 40, 30);
      }
    }
    if (feux) {
      // pedestrian lights at the far (upper) end of each zebra the snowman crosses going up: across road
      // A (and, slanted, across road B as well), facing him
      for (const r of routes) {
        if (!z.biais && r.axis !== 'A') continue;
        r.path.at(r.enter - 6 - CROSSWALK / 2, o);
        const mx = o.x + o.uy * LO;
        const my = o.y - o.ux * LO;
        const ends = [-1, 1].map((sg) => ({ x: mx - o.uy * sg * (HW + 16), y: my + o.ux * sg * (HW + 16) }));
        const top = ends[0].y < ends[1].y ? ends[0] : ends[1];
        if (top.x > -20 && top.x < W + 20) pedLight(top.x, top.y, r.axis);
      }
    }
    yield;
  }
  // the asphalt (one mesh), with the snowmen's trails over it like on the other roads (trails.js)
  const ag = asph.build();
  const am = new THREE.Mesh(ag, kit.asphalt);
  am.receiveShadow = true;
  am.userData.ownGeo = true;
  const sh = new THREE.Mesh(shoulders.build(), C.shoulder);
  sh.receiveShadow = true;
  sh.userData.ownGeo = true;
  const pm = new THREE.Mesh(paint.build(), kit.paint);
  pm.receiveShadow = true;
  pm.renderOrder = 1;
  pm.userData.ownGeo = true;
  yield;
  yield* mergeStaticSteps(root);
  root.add(am, sh, pm);
  if (kit.roadTrailMat) {
    const tl = new THREE.Mesh(ag, kit.roadTrailMat);
    tl.position.y = 0.08;
    tl.receiveShadow = true;
    tl.renderOrder = 1;
    root.add(tl);
  }
  // the merged lamps and glows: switched by their materials (one draw call each)
  v.lampMats = lampMats;
  v.pedMats = pedMats;
  v.glows = new Map();
  root.traverse((m) => {
    if (!m.isMesh) return;
    for (const [k, mat] of Object.entries(glowMats)) if (m.material === mat) v.glows.set(k, m);
  });
  v.tick = z.type === 'feux' ? (r, sim, time) => lights(v, z, sim.t, time) : null;
  if (v.tick) lights(v, z, 0, 0);
  return v;
}

/** Traffic lights at world time t (the same for everybody: the world's clock). */
function lights(v, z, t, time) {
  const L = lightsAt(z, t);
  const blinkOn = Math.floor(time / 350) % 2 === 0;
  for (const axis of ['A', 'B']) {
    for (const k of ['red', 'orange', 'green']) {
      const on = L[axis] === k;
      const m = v.lampMats[axis + k];
      if (m && m.userData.on !== on) {
        m.userData.on = on;
        m.emissiveIntensity = on ? 3.2 : 0.05;
        m.color.set(on ? LAMP[k] : OFF);
      }
      const g = v.glows.get(axis + k);
      if (g) g.visible = on;
    }
    const st = L['ped' + axis];
    const green = st === 'green' || (st === 'blink' && blinkOn);
    const red = v.pedMats[axis + 'red'];
    if (red) {
      red.emissiveIntensity = st === 'red' ? 2.4 : 0.04;
      v.pedMats[axis + 'green'].emissiveIntensity = green ? 2.4 : 0.04;
      const gr = v.glows.get('ped' + axis + 'red');
      const gg = v.glows.get('ped' + axis + 'green');
      if (gr) gr.visible = st === 'red';
      if (gg) gg.visible = green;
    }
  }
}

/** The middle of a roundabout: the tumulus, a decorated Christmas tree, a frozen fountain, a statue. */
function* centre(z, kit, C, root, add, glow, glowMat, man) {
  const { cx, cy } = z;
  const ri = ROND.ri;
  if (z.centre === 'tumulus') {
    // the mound: a dome of snow over the whole island, a few lumps, a little flag at the top
    const R = ROND.mound + 3;
    const H = 42;
    add(
      C.geo('dome', () => new THREE.SphereGeometry(1, 48, 16, 0, TAU, 0, Math.PI / 2)),
      kit.snowMat,
      cx,
      2,
      cy,
      R,
      H,
      R,
    );
    for (let k = 0; k < 9; k++) {
      const a = k * 2.3 + 0.4;
      const r = 40 + (k % 3) * 13;
      const s = 7 + (k % 4) * 2;
      const hh = H * Math.sqrt(Math.max(0, 1 - (r / R) ** 2));
      add(kit.geo.sphereLo, kit.snowSmooth, cx + Math.cos(a) * r, 2 + hh, cy + Math.sin(a) * r, s, s * 0.55, s);
    }
    add(kit.geo.cyl, kit.stick, cx, 2 + H + 13, cy, 0.9, 26, 0.9);
    add(
      C.geo('flag', () => new THREE.PlaneGeometry(14, 9)),
      C.flag,
      cx + 7,
      2 + H + 21,
      cy,
    );
    return;
  }
  // the island: snow, a little higher than the road
  add(kit.geo.cyl, kit.snowMat, cx, 1.5, cy, ri - 1, 3, ri - 1, false);
  yield;
  if (z.centre === 'sapin') {
    add(kit.geo.cyl, kit.wood, cx, 10, cy, 6, 20, 6);
    const tiers = [
      [46, 34, 34],
      [38, 30, 56],
      [29, 26, 76],
      [19, 22, 93],
    ]; // radius, height, base y
    for (const [r, h, y] of tiers) {
      add(kit.geo.cone7, C.green, cx, y + h / 2 - 8, cy, r, h + 8, r);
      add(kit.geo.cone7, kit.snowSmooth, cx, y + h / 2 + 2, cy, r * 0.62, (h + 8) * 0.55, r * 0.62).rotation.y = 0.45;
    }
    const balls = [C.red, C.gold, C.blue];
    let k = 0;
    for (const [r, h, y] of tiers) {
      const n = Math.round(r / 5);
      for (let i = 0; i < n; i++, k++) {
        const a = (i / n) * TAU + y * 0.07;
        add(kit.geo.sphereLo, balls[k % 3], cx + Math.cos(a) * r * 0.86, y - 2, cy + Math.sin(a) * r * 0.86, 3.4, 3.4, 3.4);
        const b = a + Math.PI / n;
        add(kit.geo.sphereLo, C.bulb, cx + Math.cos(b) * r * 0.7, y + h * 0.3, cy + Math.sin(b) * r * 0.7, 1.6, 1.6, 1.6, false);
      }
    }
    yield;
    add(
      C.geo('star', () => new THREE.OctahedronGeometry(1)),
      C.star,
      cx,
      124,
      cy,
      8,
      10,
      3,
    );
    glow(cx, 124, cy, 46, glowMat('star', '#ffd25a'));
    // presents under the tree (decoration; the real one, a power-up, stands in front)
    [
      [0, -30, 22, 0.3],
      [1, -26, -18, -0.4],
      [2, 30, -14, 0.9],
    ].forEach(([c, x, zz, a]) => {
      add(kit.geo.box, C.gifts[c], cx + x, 7, cy + zz, 14, 11, 14).rotation.y = a;
      add(kit.geo.box, C.gold, cx + x, 7.2, cy + zz, 15, 11.4, 3, false).rotation.y = a;
    });
  } else if (z.centre === 'fontaine') {
    add(
      C.geo('rim', () => new THREE.TorusGeometry(FOUNTAIN_R + 2, 5, 10, 64).rotateX(Math.PI / 2)),
      C.stone,
      cx,
      7,
      cy,
    );
    add(kit.geo.cyl, C.stone, cx, 3, cy, FOUNTAIN_R + 2, 6, FOUNTAIN_R + 2, false);
    add(kit.geo.cyl, C.ice, cx, 7, cy, FOUNTAIN_R - 1, 2, FOUNTAIN_R - 1, false);
    add(kit.geo.cyl, C.stone, cx, 20, cy, 7, 28, 7);
    add(kit.geo.cyl, C.stone, cx, 33, cy, 24, 4, 24);
    add(kit.geo.cyl, C.ice, cx, 35.5, cy, 21, 1.5, 21, false);
    add(kit.geo.cyl, C.stone, cx, 46, cy, 4, 22, 4);
    add(kit.geo.cyl, C.stone, cx, 56, cy, 12, 3, 12);
    add(kit.geo.sphereLo, C.ice, cx, 60, cy, 6, 8, 6);
    for (let i = 0; i < 14; i++) {
      const a = (i / 14) * TAU;
      const l = 8 + (i % 3) * 4;
      add(kit.geo.cone, C.ice, cx + Math.cos(a) * 23, 31 - l / 2, cy + Math.sin(a) * 23, 1.8, l, 1.8, false).rotation.x = Math.PI;
    }
    for (let i = 0; i < 10; i++) {
      const a = (i / 10) * TAU + 0.2;
      add(kit.geo.sphereLo, kit.snowSmooth, cx + Math.cos(a) * (FOUNTAIN_R + 2), 10, cy + Math.sin(a) * (FOUNTAIN_R + 2), 9, 4, 7, false).rotation.y = -a;
    }
  } else if (z.centre === 'statue') {
    add(kit.geo.cyl, C.stone, cx, 8, cy, 34, 16, 34);
    add(kit.geo.cyl, C.stone, cx, 17, cy, 30, 2, 30);
    const s = man?.(190);
    if (s) {
      s.position.set(cx, 18, cy);
      s.userData.brk = 's:0'; // rules ≥ 33 (retour 41): a roll knocks the statue down (gfx2.setWrecked), the plinth stays
      root.add(s);
    }
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * TAU + 0.4;
      add(kit.geo.cyl, kit.gunmetal, cx + Math.cos(a) * 56, 6, cy + Math.sin(a) * 56, 1, 12, 1);
      add(kit.geo.sphereLo, C.lantern, cx + Math.cos(a) * 56, 13, cy + Math.sin(a) * 56, 2.6, 2.6, 2.6, false);
    }
  }
}

/** Is (x, y) on a road of the crossing (+ margin)? Pines and fence posts keep off (render3d.js). */
export function crossBlocks(z, x, y, r = 0) {
  if (y < z.y0 - 260 || y > z.y1 + 260) return false;
  if (z.type === 'rond') {
    const d = Math.hypot(x - z.cx, y - z.cy);
    if (d < ROND.ro + r + 20) return true;
  }
  return z.roads.some((rd) => rd.path.dist2(x, y) < (rd.hw + r + 22) ** 2);
}

/** Height of the tumulus' snow under (x, y) (0 off it): the snowmen climb on it (render only). */
export function moundHeight(z, x, y) {
  if (z.type !== 'rond' || z.centre !== 'tumulus') return 0;
  const R = ROND.mound + 3;
  const d2 = ((x - z.cx) ** 2 + (y - z.cy) ** 2) / (R * R);
  return d2 < 1 ? 2 + 42 * Math.sqrt(1 - d2) : 0;
}
