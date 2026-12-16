/*
 * Bonhomme: a snowman runner. https://github.com/gre/bonhomme
 * Copyright (C) 2014-2026 @greweb
 *
 * This program is free software: you can redistribute it and/or modify it under the terms of the
 * GNU General Public License as published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version. See LICENSE.
 */

// 3D look of the rules-9 biomes: Santa's workshop (conveyor belts, gifts, elves), the lava
// field (glowing crust, rock islands, vents), small snow mounds, the cheering crowd at the start and the
// « Bienvenue à … » arch. Everything static is merged per material; moving things are instanced.
// No point light and no painted pool of light: the lava and the bulbs are emissive (bloom does the glow).
import * as THREE from '../../vendor/three/three.module.min.js';
import { InstancedMesh, withTwin } from './instanced.js';
import { sendFirst } from './fleets.js';
import { W, rngInt, hashStr, beltAt } from '../sim/sim.js';
import { canvasTex, std, texCopy } from './renderer.js';
import { mergeStaticSteps, drain, mergeColored, puff, seededRand } from './models.js';
import { audio } from '../audio/audio.js';
import { t } from '../i18n/i18n.js';

const TAU = Math.PI * 2;
const rand = (a, b) => a + Math.random() * (b - a);
const tex = {};
const add = (parent, geo, mat, x, y, z, sx, sy = sx, sz = sx, shadow = true) => {
  const m = new THREE.Mesh(geo, mat);
  m.position.set(x, y, z);
  m.scale.set(sx, sy, sz);
  m.castShadow = shadow;
  m.receiveShadow = true;
  parent.add(m);
  return m;
};
const v3 = new THREE.Vector3();
const q0 = new THREE.Quaternion();
const s3 = new THREE.Vector3();
const m4 = new THREE.Matrix4();
const UP = new THREE.Vector3(0, 1, 0);
// colours shared by the particles of the emitters that run every frame (only read: Renderer3D's particles)
const LAVA_EMBERS = [Object.freeze([1, 0.7, 0.2]), Object.freeze([1, 0.35, 0.05])];
const VENT_SMOKE = Object.freeze([0.32, 0.3, 0.3]);
const LAVA_STEAM = Object.freeze([0.92, 0.94, 0.97]);
const MOUND_SPARKLE = Object.freeze([0.85, 0.95, 1]);
const elfV = new THREE.Vector3(); // scratch (the workshop tick runs every frame, and 180 times when built ahead)
const elfM = new THREE.Matrix4();
const RUN_GIFTS = new WeakMap(); // Sim (one per run) → piece id → riding gift → its hit (crushed / knocked off)

// ── textures ────────────────────────────────────────────────────────────────
function floorTex() {
  // warm wooden planks of the workshop floor, a few nail heads, sawdust
  return (tex.floor ||= canvasTex(256, (c, n) => {
    for (let y = 0; y < n; y += 32) {
      const base = [150 + Math.random() * 30, 98 + Math.random() * 20, 58 + Math.random() * 14];
      c.fillStyle = `rgb(${base.map(Math.round)})`;
      c.fillRect(0, y, n, 32);
      for (let i = 0; i < 26; i++) {
        c.strokeStyle = `rgba(${Math.random() < 0.5 ? '70,40,18' : '200,150,100'},${rand(0.12, 0.3)})`;
        c.lineWidth = rand(0.6, 1.6);
        const yy = y + Math.random() * 32;
        c.beginPath();
        c.moveTo(0, yy);
        for (let x = 0; x <= n; x += 16) c.lineTo(x, yy + Math.sin(x * 0.04 + i) * 1.5);
        c.stroke();
      }
      c.fillStyle = 'rgba(40,22,10,0.55)';
      c.fillRect(0, y, n, 2);
      const cut = Math.floor(Math.random() * n);
      c.fillRect(cut, y, 2, 32);
      c.fillStyle = 'rgba(60,60,70,0.6)';
      for (const x of [cut - 8, cut + 10]) (c.fillRect(x, y + 6, 2, 2), c.fillRect(x, y + 24, 2, 2));
    }
  }));
}
function beltTex() {
  // dark rubber with bright chevrons pointing along +u (the way it moves): readable at a glance
  return (tex.belt ||= canvasTex(128, (c, n) => {
    c.fillStyle = '#2a2d36';
    c.fillRect(0, 0, n, n);
    for (let i = 0; i < 600; i++) ((c.fillStyle = `rgba(255,255,255,${rand(0.01, 0.05)})`), c.fillRect(Math.random() * n, Math.random() * n, 2, 1));
    c.fillStyle = 'rgba(0,0,0,0.35)';
    for (let x = 0; x < n; x += 16) c.fillRect(x, 0, 2, n); // slats
    c.strokeStyle = '#ffcf3a';
    c.lineWidth = 13;
    c.lineCap = 'round';
    c.lineJoin = 'round';
    for (const x0 of [16, 80]) {
      c.beginPath();
      c.moveTo(x0, 22);
      c.lineTo(x0 + 30, n / 2);
      c.lineTo(x0, n - 22);
      c.stroke();
    }
  }));
}
function railTex() {
  return (tex.rail ||= canvasTex(64, (c, n) => {
    for (let i = 0; i < 8; i++) {
      c.fillStyle = i % 2 ? '#1d1f25' : '#f5b700';
      c.beginPath();
      c.moveTo(i * 16 - 16, n);
      c.lineTo(i * 16, 0);
      c.lineTo(i * 16 + 16, 0);
      c.lineTo(i * 16, n);
      c.fill();
    }
  }));
}
function signTex(text, sub) {
  return (tex['sign' + text] ||= (() => {
    const c = document.createElement('canvas');
    c.width = 512;
    c.height = 160;
    const x = c.getContext('2d');
    x.fillStyle = '#7a2420';
    x.fillRect(0, 0, 512, 160);
    x.strokeStyle = '#f1c453';
    x.lineWidth = 8;
    x.strokeRect(10, 10, 492, 140);
    x.fillStyle = '#fff6e0';
    x.textAlign = 'center';
    x.textBaseline = 'middle';
    let fs = 54; // smaller when the words are longer (« Atelier du Père Noël »)
    do x.font = `800 ${fs}px "Baloo 2", "Nunito", system-ui, sans-serif`;
    while (x.measureText(text).width > 470 && --fs > 30);
    x.fillText(text, 256, sub ? 64 : 80);
    if (sub) ((x.font = '700 30px "Baloo 2", "Nunito", system-ui, sans-serif'), (x.fillStyle = '#f1c453'), x.fillText(sub, 256, 116));
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = 4;
    return t;
  })());
}

// ── gifts (shared by the workshop belts and the crowd) ─────────────────────
const GIFT_COLORS = ['#e63946', '#2a9d8f', '#3a6fd8', '#f4a300', '#8e44ad', '#ff7aa8', '#2fb35a'];
function giftMeshes(kit, n) {
  kit.giftBodyGeo ||= new THREE.BoxGeometry(1, 1, 1);
  // two crossed ribbons and a bow, merged (one draw call for every ribbon)
  kit.giftRibbonGeo ||= (() => {
    const parts = [];
    const b = (sx, sy, sz, x, y, z) => parts.push({ geo: new THREE.BoxGeometry(sx, sy, sz).translate(x, y, z), color: '#ffffff' });
    b(1.04, 1.04, 0.16, 0, 0, 0);
    b(0.16, 1.04, 1.04, 0, 0, 0);
    parts.push({ geo: new THREE.TorusGeometry(0.16, 0.06, 5, 10).rotateY(0.7).translate(-0.12, 0.6, 0), color: '#ffffff' });
    parts.push({ geo: new THREE.TorusGeometry(0.16, 0.06, 5, 10).rotateY(-0.7).translate(0.12, 0.6, 0), color: '#ffffff' });
    return mergeColored(parts);
  })();
  kit.giftMat ||= new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.45, metalness: 0.05 });
  kit.ribbonMat ||= new THREE.MeshStandardMaterial({
    color: 0xfff1c4,
    roughness: 0.3,
    metalness: 0.35,
    emissive: 0x3a2a00,
    emissiveIntensity: 0.4,
    vertexColors: true,
  });
  const body = new InstancedMesh(kit.giftBodyGeo, kit.giftMat, n);
  const ribbon = new InstancedMesh(kit.giftRibbonGeo, kit.ribbonMat, n);
  for (let i = 0; i < n; i++) body.setColorAt(i, new THREE.Color(GIFT_COLORS[i % GIFT_COLORS.length]));
  body.castShadow = ribbon.castShadow = true;
  body.receiveShadow = true;
  body.frustumCulled = ribbon.frustumCulled = false;
  return { body, ribbon, n };
}
function setGift(g, i, x, y, z, s, rot = 0, flat = 1, wide = 1) {
  const sy = s * 0.8 * flat;
  m4.compose(v3.set(x, y + sy / 2, z), q0.setFromAxisAngle(UP, rot), s3.set(s * wide, sy, s * wide));
  g.body.setMatrixAt(i, m4);
  g.ribbon.setMatrixAt(i, m4);
}
const GIFT_RGB = GIFT_COLORS.map((c) => new THREE.Color(c).toArray());

// A crushed gift (retour 35, persistent): the box trodden flat, wider than tall, lid caved in, sides
// bulging, paper crumpled (faceted), two torn flaps sticking out, ribbons bent along the dent and the
// bow flopped flat over an edge. Baked once in unit size (the intact box is 1 wide, 0.8 high); the
// instance only scales, turns and tilts it.
const CRUSH_W = 1.32;
const CRUSH_H = 0.26;
function crushDent(x, y, z) {
  // smooth in (x, z) only, so that body and ribbons at the same spot move together
  const r = Math.min(1, Math.hypot(x / 0.66, z / 0.66));
  const top = (y + CRUSH_H / 2) / CRUSH_H; // 0 at the bottom, 1 on the lid
  const cave = top * 0.17 * (1 - r * r) * (1 + 0.35 * Math.sin(x * 5.1 + z * 3.7)); // lid caved in
  const crumple = top * (0.035 * Math.sin(x * 9.3 + z * 4.1) + 0.03 * Math.sin(z * 11.7 - x * 3.3));
  const bulge = 1 + 0.12 * Math.sin(top * Math.PI) + 0.04 * Math.sin(z * 7.9 + x * 6.1); // sides pushed out
  const lean = 0.06 * x - 0.03 * z; // one corner trodden lower
  return [x * bulge + 0.025 * Math.sin(z * 8.3), y - cave + crumple + lean * top, z * bulge + 0.025 * Math.sin(x * 7.7)];
}
function dented(geo, extra) {
  const p = geo.attributes.position;
  for (let i = 0; i < p.count; i++) {
    let [x, y, z] = crushDent(p.getX(i), p.getY(i), p.getZ(i));
    if (extra) [x, y, z] = extra(x, y, z);
    p.setXYZ(i, x, y, z);
  }
  return geo;
}
function crushedGiftGeos() {
  // the body: vertex shade (×instance colour) darkens the dent and the creases
  const crease = (x, y, z, nx, ny) => 0.62 + 0.38 * Math.max(0, Math.min(1, ny * 0.6 + 0.4 + (y + 0.05) * 1.4));
  const body = [{ geo: dented(new THREE.BoxGeometry(CRUSH_W, CRUSH_H, CRUSH_W, 6, 2, 6)), color: '#ffffff', shade: crease }];
  const flap = (w, d, x, z, yaw, lift) =>
    new THREE.BoxGeometry(w, 0.03, d)
      .translate(0, 0, d / 2)
      .rotateX(-lift)
      .rotateY(yaw)
      .translate(x, CRUSH_H * 0.15, z);
  body.push({ geo: flap(0.42, 0.3, 0.45, 0.62, 0.35, 0.55), color: '#d8d8d8' }); // torn paper flaps
  body.push({ geo: flap(0.3, 0.26, -0.66, -0.3, -1.9, 0.4), color: '#c8c8c8' });
  // ribbons: just over the body, following its dent, bent in zigzags
  const rib = [];
  const R = '#ffffff';
  rib.push({ geo: dented(new THREE.BoxGeometry(CRUSH_W + 0.05, CRUSH_H + 0.05, 0.17, 10, 1, 1), (x, y, z) => [x, y, z + 0.07 * Math.sin(x * 8)]), color: R });
  rib.push({
    geo: dented(new THREE.BoxGeometry(0.17, CRUSH_H + 0.05, CRUSH_W + 0.05, 1, 1, 10), (x, y, z) => [x + 0.06 * Math.sin(z * 7 + 1), y, z]),
    color: R,
  });
  // the bow, squashed flat and slid to a corner, one loop hanging over the edge
  const loop = (a, x, z, tilt) =>
    new THREE.TorusGeometry(0.17, 0.055, 4, 9)
      .scale(1.25, 1, 0.45)
      .rotateX(Math.PI / 2 + tilt)
      .rotateY(a)
      .translate(x, 0.06, z);
  rib.push({ geo: loop(0.5, 0.3, 0.22, 0.15), color: R });
  rib.push({ geo: loop(-0.9, 0.58, 0.34, -0.6), color: R });
  return { body: mergeColored(body), ribbon: mergeColored(rib) };
}

// ── elves: one merged mesh (vertex colours) for every body, instanced hammering arms ─────────
const ELF_SUITS = ['#2f9e44', '#d62828', '#2f9e44', '#1c7c54'];
const ELF_K = 2.1; // elves are small, but they must read from the high camera
export function elfParts(x, y, z, face, suit) {
  const parts = [];
  const put = (geo, color) => {
    geo.scale(ELF_K, ELF_K, ELF_K).rotateY(face).translate(x, y, z);
    parts.push({ geo, color });
  };
  const at = (geo, px, py, pz) => geo.translate(px, py, pz);
  put(at(new THREE.CylinderGeometry(2.4, 3.6, 7, 10), 0, 4.6, 0), suit); // tunic
  put(at(new THREE.CylinderGeometry(3.7, 3.7, 1, 10), 0, 1.3, 0), '#f1c453'); // belt band
  put(at(new THREE.BoxGeometry(1.4, 2, 1.6), -1.2, 0.6, 0), '#3b2414'); // boots
  put(at(new THREE.BoxGeometry(1.4, 2, 1.6), 1.2, 0.6, 0), '#3b2414');
  put(at(new THREE.SphereGeometry(2.6, 12, 8), 0, 10.2, 0), '#f6c9a3'); // head
  put(at(new THREE.ConeGeometry(0.7, 2.6, 5).rotateZ(Math.PI / 2.4), -2.8, 10.6, 0), '#f6c9a3'); // pointy ears
  put(at(new THREE.ConeGeometry(0.7, 2.6, 5).rotateZ(-Math.PI / 2.4), 2.8, 10.6, 0), '#f6c9a3');
  put(at(new THREE.ConeGeometry(2.7, 6.5, 10).rotateX(-0.35), 0, 14.4, 0.9), suit === '#d62828' ? '#2f9e44' : '#d62828'); // hat
  put(at(new THREE.SphereGeometry(1.1, 8, 6), 0, 17.4, 2.1), '#ffffff'); // pompom
  put(at(new THREE.SphereGeometry(0.5, 6, 4), -0.9, 10.6, -2.3), '#1a1a1a'); // eyes (face = -z)
  put(at(new THREE.SphereGeometry(0.5, 6, 4), 0.9, 10.6, -2.3), '#1a1a1a');
  put(at(new THREE.SphereGeometry(0.6, 6, 4), 0, 9.7, -2.6), '#f29e8e'); // nose
  return parts;
}
function hammerGeo() {
  return mergeColored([
    { geo: new THREE.CylinderGeometry(0.8, 0.8, 4.5, 6).translate(0, -2.2, 0), color: '#2f9e44' }, // sleeve
    { geo: new THREE.CylinderGeometry(0.35, 0.35, 5, 5).rotateX(Math.PI / 2).translate(0, -4.6, -2.4), color: '#8a5a32' }, // handle
    { geo: new THREE.BoxGeometry(1.6, 1.6, 2.6).translate(0, -4.6, -5), color: '#9aa3b2' }, // head
  ]);
}

// ── belts: one mesh for every belt top, the texture scrolls along each belt's own way ──
function beltMaterial(timeU) {
  const m = new THREE.MeshStandardMaterial({ map: beltTex(), roughness: 0.75, metalness: 0.1 });
  m.onBeforeCompile = (sh) => {
    sh.uniforms.uTime = timeU;
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float aFlow;\nuniform float uTime;')
      .replace('#include <uv_vertex>', '#include <uv_vertex>\nvMapUv.x -= aFlow * uTime;');
  };
  return m;
}
const OFF_EXT = 700; // off-screen extension (even on ultrawide) for belts passing under the side fences

/** Detect 90° turns where belt A's exit edge meets belt B's head square (same width, perpendicular). */
function detectBeltTurns(belts) {
  const turns = [];
  const toMap = new Map();
  const fromMap = new Map();
  const fromSet = new Set();
  for (const b of belts) {
    const dB = b.vx ? [Math.sign(b.vx), 0] : [0, Math.sign(b.vy)];
    const wB = b.vx ? b.y1 - b.y0 : b.x1 - b.x0;
    const lenB = b.vx ? b.x1 - b.x0 : b.y1 - b.y0;
    if (lenB < wB - 1) continue;
    // Head square of B (where B starts)
    const hx0 = dB[0] < 0 ? b.x1 - wB : b.x0;
    const hx1 = hx0 + wB;
    const hy0 = dB[1] < 0 ? b.y1 - wB : b.y0;
    const hy1 = hy0 + wB;
    for (const a of belts) {
      if (a === b || fromSet.has(a)) continue;
      const dA = a.vx ? [Math.sign(a.vx), 0] : [0, Math.sign(a.vy)];
      if (dA[0] * dB[0] + dA[1] * dB[1] !== 0) continue; // must be perpendicular
      const wA = a.vx ? a.y1 - a.y0 : a.x1 - a.x0;
      if (Math.abs(wA - wB) > 2) continue;
      const touches =
        (dA[0] > 0 && Math.abs(a.x1 - hx0) <= 2 && Math.abs(a.y0 - hy0) <= 2 && Math.abs(a.y1 - hy1) <= 2) ||
        (dA[0] < 0 && Math.abs(a.x0 - hx1) <= 2 && Math.abs(a.y0 - hy0) <= 2 && Math.abs(a.y1 - hy1) <= 2) ||
        (dA[1] > 0 && Math.abs(a.y1 - hy0) <= 2 && Math.abs(a.x0 - hx0) <= 2 && Math.abs(a.x1 - hx1) <= 2) ||
        (dA[1] < 0 && Math.abs(a.y0 - hy1) <= 2 && Math.abs(a.x0 - hx0) <= 2 && Math.abs(a.x1 - hx1) <= 2);
      if (!touches) continue;
      const cx = (hx0 + hx1) / 2;
      const cz = (hy0 + hy1) / 2;
      // Inner pivot corner of the 90° bend
      const px = cx + (-dA[0] + dB[0]) * (wB / 2);
      const pz = cz + (-dA[1] + dB[1]) * (wB / 2);
      const speed = (Math.abs(a.vx || a.vy) + Math.abs(b.vx || b.vy)) / 2;
      const turn = { from: a, to: b, dA, dB, w: wB, px, pz, hx0, hy0, speed };
      turns.push(turn);
      toMap.set(b, turn);
      fromMap.set(a, turn);
      fromSet.add(a);
      break;
    }
  }
  return { turns, toMap, fromMap, fromSet };
}

/** Trim a belt's straight bounds if its entry head square is replaced by a curved 90° elbow,
 *  and extend belts that pass under the side fences far off-screen. */
function trimmedBounds(b, ext, turn) {
  let x0 = b.extLeft ? b.x0 - OFF_EXT : b.vx && !b.short ? b.x0 - ext : b.x0;
  let x1 = b.extRight ? b.x1 + OFF_EXT : b.vx && !b.short ? b.x1 + ext : b.x1;
  let y0 = b.y0;
  let y1 = b.y1;
  if (turn) {
    const [dx, dy] = turn.dB;
    if (dx > 0) x0 += turn.w;
    else if (dx < 0) x1 -= turn.w;
    else if (dy > 0) y0 += turn.w;
    else if (dy < 0) y1 -= turn.w;
  }
  return { x0, x1, y0, y1 };
}

/** Build continuous end-to-end paths (lines + 90° curved arcs) for gifts to transit completely. */
function buildBeltChains(belts, ext, turnInfo) {
  const chains = [];
  const visited = new Set();
  const starts = belts.filter((b) => !turnInfo.toMap.has(b));
  for (const start of [...starts, ...belts]) {
    if (visited.has(start)) continue;
    const pieces = [];
    let totalLen = 0;
    let speedSum = 0;
    let segCount = 0;
    let cur = start;
    while (cur && !visited.has(cur)) {
      visited.add(cur);
      const turnIn = turnInfo.toMap.get(cur);
      if (turnIn) {
        const arcLen = (Math.PI / 2) * (turnIn.w / 2);
        pieces.push({
          kind: 'arc',
          px: turnIn.px,
          pz: turnIn.pz,
          r: turnIn.w / 2,
          dA: turnIn.dA,
          dB: turnIn.dB,
          len: arcLen,
        });
        totalLen += arcLen;
      }
      const { x0, x1, y0, y1 } = trimmedBounds(cur, ext, turnIn);
      const len = cur.vx ? x1 - x0 : y1 - y0;
      if (len > 0.5) {
        const sx = cur.vx ? (cur.vx > 0 ? x0 : x1) : (x0 + x1) / 2;
        const sz = cur.vx ? (y0 + y1) / 2 : cur.vy > 0 ? y0 : y1;
        const ex = cur.vx ? (cur.vx > 0 ? x1 : x0) : (x0 + x1) / 2;
        const ez = cur.vx ? (y0 + y1) / 2 : cur.vy > 0 ? y1 : y0;
        const yaw = -Math.atan2(ez - sz, ex - sx);
        pieces.push({ kind: 'line', x0: sx, z0: sz, x1: ex, z1: ez, len, yaw });
        totalLen += len;
      }
      speedSum += Math.abs(cur.vx || cur.vy);
      segCount++;
      const turnOut = turnInfo.fromMap.get(cur);
      cur = turnOut ? turnOut.to : null;
    }
    if (totalLen > 1) {
      const openEnds = Boolean(start.extLeft || start.extRight || (!start.short && start.vx));
      chains.push({ id: start.id, pieces, totalLen, speed: speedSum / Math.max(1, segCount), openEnds });
    }
  }
  return chains;
}

/** Sample position (x, z) and tangent angle (yaw) at distance u along a continuous belt chain. */
function sampleBeltChain(chain, u) {
  let rem = u;
  for (const p of chain.pieces) {
    if (rem <= p.len || p === chain.pieces[chain.pieces.length - 1]) {
      const frac = Math.max(0, Math.min(1, p.len > 0 ? rem / p.len : 0));
      if (p.kind === 'line') {
        return { x: p.x0 + (p.x1 - p.x0) * frac, z: p.z0 + (p.z1 - p.z0) * frac, yaw: p.yaw };
      }
      const a = frac * (Math.PI / 2);
      const rx = Math.cos(a) * -p.dB[0] + Math.sin(a) * p.dA[0];
      const rz = Math.cos(a) * -p.dB[1] + Math.sin(a) * p.dA[1];
      const tx = Math.cos(a) * p.dA[0] + Math.sin(a) * p.dB[0];
      const tz = Math.cos(a) * p.dA[1] + Math.sin(a) * p.dB[1];
      return { x: p.px + rx * p.r, z: p.pz + rz * p.r, yaw: -Math.atan2(tz, tx) };
    }
    rem -= p.len;
  }
  return { x: 0, z: 0, yaw: 0 };
}

/** Top surfaces of the belts: u runs along the way each belt moves (chevrons point that way),
 *  including continuous curved 90° elbows where perpendicular belts connect. */
function beltTopGeo(belts, y, ext, turnInfo) {
  const pos = [];
  const uv = [];
  const flow = [];
  const nor = [];
  const idx = [];
  const TILE = 22; // world units per texture tile along the belt
  const pushQuadUp = (p0, p1, p2, p3, u0, v0, u1, v1, u2, v2, u3, v3, fl) => {
    const base = pos.length / 3;
    pos.push(p0[0], y, p0[1], p1[0], y, p1[1], p2[0], y, p2[1], p3[0], y, p3[1]);
    uv.push(u0, v0, u1, v1, u2, v2, u3, v3);
    nor.push(0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0);
    flow.push(fl, fl, fl, fl);
    const e1x = p1[0] - p0[0];
    const e1z = p1[1] - p0[1];
    const e2x = p2[0] - p0[0];
    const e2z = p2[1] - p0[1];
    // cross(e1, e2).y = e1z * e2x - e1x * e2z
    const up = e1z * e2x - e1x * e2z;
    if (up > 0) idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
    else idx.push(base, base + 2, base + 1, base, base + 3, base + 2);
  };

  // u runs on continuously along each chain (belt, elbow, belt…): no jump of the chevrons at the joints
  const beltU = new Map();
  const turnU = new Map();
  for (const start of belts) {
    if (turnInfo.toMap.has(start)) continue;
    let u = 0;
    for (let cur = start; cur && !beltU.has(cur); cur = turnInfo.fromMap.get(cur)?.to) {
      const tin = turnInfo.toMap.get(cur);
      if (tin) {
        turnU.set(tin, u);
        u += ((Math.PI / 2) * (tin.w / 2)) / TILE;
      }
      beltU.set(cur, u);
      const tb = trimmedBounds(cur, ext, tin);
      u += Math.max(0, cur.vx ? tb.x1 - tb.x0 : tb.y1 - tb.y0) / TILE;
    }
  }
  for (const b of belts) {
    const turn = turnInfo.toMap.get(b);
    const { x0, x1, y0, y1 } = trimmedBounds(b, ext, turn);
    const len = b.vx ? x1 - x0 : y1 - y0;
    if (len <= 0.5) continue;
    const along = b.vx ? (b.vx > 0 ? [1, 0] : [-1, 0]) : b.vy > 0 ? [0, 1] : [0, -1];
    const across = [-along[1], along[0]];
    const cx = (x0 + x1) / 2;
    const cz = (y0 + y1) / 2;
    const wid = b.vx ? y1 - y0 : x1 - x0;
    const hw = (wid - 6) / 2;
    const hl = len / 2;
    const fl = (Math.abs(b.vx || b.vy) * 1000) / TILE;
    const uStart = beltU.get(b) ?? (turn ? ((Math.PI / 2) * (turn.w / 2)) / TILE : 0);
    const pts = [
      [-1, -1],
      [1, -1],
      [1, 1],
      [-1, 1],
    ].map(([s, t]) => [cx + along[0] * s * hl + across[0] * t * hw, cz + along[1] * s * hl + across[1] * t * hw]);
    pushQuadUp(pts[0], pts[1], pts[2], pts[3], uStart, 0, uStart + len / TILE, 0, uStart + len / TILE, 1, uStart, 1, fl);
  }

  // Smooth 90° curved elbows connecting perpendicular belts
  const SEGS = 10;
  for (const turn of turnInfo.turns) {
    const { dA, dB, w, px, pz, speed } = turn;
    const rIn = 3;
    const rOut = w - 3;
    const arcLen = (Math.PI / 2) * (w / 2);
    const fl = (speed * 1000) / TILE;
    const acrossA = [-dA[1], dA[0]];
    // Orient V so chevron stripe direction matches incoming belt A
    const rad0DotAcross = acrossA[0] * -dB[0] + acrossA[1] * -dB[1];
    const vIn = rad0DotAcross > 0 ? 0 : 1;
    const vOut = 1 - vIn;
    for (let i = 0; i < SEGS; i++) {
      const t0 = i / SEGS;
      const t1 = (i + 1) / SEGS;
      const a0 = t0 * (Math.PI / 2);
      const a1 = t1 * (Math.PI / 2);
      const r0x = Math.cos(a0) * -dB[0] + Math.sin(a0) * dA[0];
      const r0z = Math.cos(a0) * -dB[1] + Math.sin(a0) * dA[1];
      const r1x = Math.cos(a1) * -dB[0] + Math.sin(a1) * dA[0];
      const r1z = Math.cos(a1) * -dB[1] + Math.sin(a1) * dA[1];
      const uA = turnU.get(turn) ?? 0;
      const u0 = uA + (t0 * arcLen) / TILE;
      const u1 = uA + (t1 * arcLen) / TILE;
      pushQuadUp(
        [px + r0x * rIn, pz + r0z * rIn],
        [px + r1x * rIn, pz + r1z * rIn],
        [px + r1x * rOut, pz + r1z * rOut],
        [px + r0x * rOut, pz + r0z * rOut],
        u0,
        vIn,
        u1,
        vIn,
        u1,
        vOut,
        u0,
        vOut,
        fl,
      );
    }
  }

  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setAttribute('aFlow', new THREE.Float32BufferAttribute(flow, 1));
  g.setIndex(idx);
  return g;
}

/** Santa's workshop: plank floor, belts with rails, rollers and continuous 90° curved turns,
 *  gifts riding on them, gift machines at the ends of the sideways belts, elves hammering at their benches. */
export const buildWorkshop = (...a) => drain(buildWorkshopSteps(...a));
export function* buildWorkshopSteps(kit, z, root, v, timeU) {
  const sr = seededRand('workshop|' + z.id + '|' + z.y0);
  const g = kit.geo;
  const h = z.y1 - z.y0;
  const cy = (z.y0 + z.y1) / 2;
  const EXT = 64; // the sideways belts run on, out of the field, into the gift machines
  const turnInfo = detectBeltTurns(z.belts);
  // floor: planks on a low platform, a red carpet border
  kit.floorMat ||= std('#ffffff', { map: floorTex(), roughness: 0.82 });
  const fl = texCopy(floorTex());
  fl.repeat.set((W + 260) / 120, h / 120);
  const floorMat = kit.floorMat.clone();
  floorMat.map = fl;
  const floor = add(root, g.box, floorMat, W / 2, 0.4, cy, W + 260, 1.2, h, false);
  floor.receiveShadow = true;
  kit.carpet ||= std('#9b1d20', { roughness: 0.9 });
  for (const zz of [z.y0 + 6, z.y1 - 6]) add(root, g.box, kit.carpet, W / 2, 1.1, zz, W + 260, 0.4, 8, false);
  // snow drifts along the platform edges (it is outdoors)
  for (const [zz, s] of [
    [z.y0, -1],
    [z.y1, 1],
  ])
    for (let x = -120; x < W + 130; x += sr(18, 30)) add(root, g.sphereLo, kit.snowSmooth, x, 0, zz + s * sr(1, 4), sr(9, 16), sr(2.5, 4.5), sr(5, 8), false);
  yield;
  // belt frames, rails and rollers (continuous at 90° turns)
  kit.frameMat2 ||= std('#4a4f5c', { roughness: 0.5, metalness: 0.5 });
  kit.railMat ||= std('#ffffff', { map: railTex(), roughness: 0.6 });
  kit.rollerMat ||= std('#c7ccd6', { roughness: 0.25, metalness: 0.8 });
  const BELT_Y = 3.2;
  for (const b of z.belts) {
    const turnIn = turnInfo.toMap.get(b);
    const hasOut = turnInfo.fromSet.has(b);
    const { x0, x1, y0, y1 } = trimmedBounds(b, EXT, turnIn);
    const cx = (x0 + x1) / 2;
    const bz = (y0 + y1) / 2;
    const bw = x1 - x0;
    const bd = y1 - y0;
    if (bw > 0.5 && bd > 0.5) {
      add(root, g.box, kit.frameMat2, cx, 1.5, bz, bw, 3, bd, false);
      // striped side rails (along the belt)
      if (b.vx) for (const s of [-1, 1]) add(root, g.box, kit.railMat, cx, 4, bz + (s * (bd - 2)) / 2, bw, 2.4, 2.2, false);
      else for (const s of [-1, 1]) add(root, g.box, kit.railMat, cx + (s * (bw - 2)) / 2, 4, bz, 2.2, 2.4, bd, false);
    }
    // rollers only at free (unconnected and non-offscreen) ends
    const geo = g.cyl;
    if (b.vx) {
      const startFree = !turnIn && !(b.vx > 0 ? b.extLeft : b.extRight);
      const endFree = !hasOut && !(b.vx > 0 ? b.extRight : b.extLeft);
      const xStart = b.vx > 0 ? x0 + 2 : x1 - 2;
      const xEnd = b.vx > 0 ? x1 - 2 : x0 + 2;
      if (startFree) add(root, geo, kit.rollerMat, xStart, 2.6, bz, 2.4, bd - 4, 2.4, false).rotation.set(Math.PI / 2, 0, 0);
      if (endFree) add(root, geo, kit.rollerMat, xEnd, 2.6, bz, 2.4, bd - 4, 2.4, false).rotation.set(Math.PI / 2, 0, 0);
    } else {
      const startFree = !turnIn;
      const endFree = !hasOut;
      const zStart = b.vy > 0 ? y0 + 2 : y1 - 2;
      const zEnd = b.vy > 0 ? y1 - 2 : y0 + 2;
      if (startFree) add(root, geo, kit.rollerMat, cx, 2.6, zStart, 2.4, bw - 4, 2.4, false).rotation.set(0, 0, Math.PI / 2);
      if (endFree) add(root, geo, kit.rollerMat, cx, 2.6, zEnd, 2.4, bw - 4, 2.4, false).rotation.set(0, 0, Math.PI / 2);
    }
  }
  // Curved 90° corner frames, outer curved rails and inner corner posts
  for (const turn of turnInfo.turns) {
    const { dA, dB, w, px, pz } = turn;
    const SEGS = 8;
    const rOuter = w - 1.1;
    const rFrame = w * 0.52;
    for (let i = 0; i < SEGS; i++) {
      const aMid = ((i + 0.5) / SEGS) * (Math.PI / 2);
      const rx = Math.cos(aMid) * -dB[0] + Math.sin(aMid) * dA[0];
      const rz = Math.cos(aMid) * -dB[1] + Math.sin(aMid) * dA[1];
      const tx = Math.cos(aMid) * dA[0] + Math.sin(aMid) * dB[0];
      const tz = Math.cos(aMid) * dA[1] + Math.sin(aMid) * dB[1];
      const rotY = -Math.atan2(tz, tx);
      // Curved outer rail segment
      const railLen = ((Math.PI / 2) * rOuter) / SEGS + 1.2;
      add(root, g.box, kit.railMat, px + rx * rOuter, 4, pz + rz * rOuter, railLen, 2.4, 2.2, false).rotation.y = rotY;
      // Curved under-frame slab
      const frameLen = ((Math.PI / 2) * rFrame) / SEGS + 2.5;
      add(root, g.box, kit.frameMat2, px + rx * rFrame, 1.5, pz + rz * rFrame, frameLen, 3, w * 0.96, false).rotation.y = rotY;
    }
    // Rounded inner corner post joining the two inner rails cleanly
    const a45 = Math.PI / 4;
    const inX = px + (Math.cos(a45) * -dB[0] + Math.sin(a45) * dA[0]) * 1.4;
    const inZ = pz + (Math.cos(a45) * -dB[1] + Math.sin(a45) * dA[1]) * 1.4;
    add(root, g.cyl, kit.railMat, inX, 4, inZ, 2.4, 2.4, 2.4, false);
  }
  yield;
  // gift machines at both ends of the sideways belts (out of the field): a box with a chute and a bulb
  kit.machineA ||= std('#c0392b', { roughness: 0.45, metalness: 0.15 });
  kit.machineB ||= std('#1f7a3a', { roughness: 0.45, metalness: 0.15 });
  kit.brass ||= std('#d4a72c', { roughness: 0.3, metalness: 0.8 });
  kit.bulbOn ||= new THREE.MeshStandardMaterial({ color: 0xfff1b0, emissive: 0xffc23a, emissiveIntensity: 2.6 });
  for (const b of z.belts.filter((bb) => bb.vx && !bb.short)) {
    const bz = (b.y0 + b.y1) / 2;
    for (const side of [-1, 1]) {
      const x = side < 0 ? b.x0 - EXT - 18 : b.x1 + EXT + 18;
      const mat = (b.id + (side > 0 ? 1 : 0)) % 2 ? kit.machineA : kit.machineB;
      add(root, g.box, mat, x, 15, bz, 34, 30, 50);
      for (const dz of [-25, 25]) add(root, g.box, kit.brass, x, 30.2, bz + dz, 35, 1.2, 1.6, false); // brass trim
      add(root, g.sphereLo, kit.snowSmooth, x + 6, 30.8, bz + 10, 11, 2.6, 13, false); // a bit of snow on top
      add(root, g.box, kit.railMat, x, 22, bz + 25.2, 34, 4, 0.6, false); // candy stripe band (front)
      add(root, g.box, kit.frameMat2, x - side * 17.5, 8, bz, 2, 12, 34, false); // chute opening
      add(root, g.cone, kit.brass, x, 38, bz, 7, 12, 7).rotation.set(Math.PI, 0, 0); // funnel
      add(root, g.sphereLo, kit.bulbOn, x + side * 10, 33, bz - 16, 2.4, 2.4, 2.4, false);
      add(root, g.cyl, kit.brass, x + side * 10, 31, bz - 16, 0.6, 3, 0.6, false);
    }
  }
  yield;
  // sign « Santa’s workshop » on two posts, out of the field (left), facing the camera
  kit.signPost ||= std('#6a4a2e', { roughness: 0.9 });
  const signMat = new THREE.MeshStandardMaterial({ map: signTex(t('sign.workshop')), roughness: 0.7 });
  const sx = -112;
  const sz = z.y1 - 30;
  add(root, g.box, kit.signPost, sx - 34, 18, sz, 3, 36, 3);
  add(root, g.box, kit.signPost, sx + 34, 18, sz, 3, 36, 3);
  const board = add(root, g.box, kit.signPost, sx, 34, sz - 2, 84, 26, 2.5);
  void board;
  const face = new THREE.Mesh(new THREE.PlaneGeometry(80, 25), signMat);
  face.position.set(sx, 34, sz + 0.6);
  root.add(face);
  add(root, g.box, kit.snowSmooth, sx, 47.6, sz - 1, 88, 2, 5, false);
  // piles of gifts next to the machines, and workbenches with the elves
  const piles = [];
  for (const b of z.belts.filter((bb) => bb.vx && !bb.short))
    for (const side of [-1, 1])
      for (let k = 0; k < 6; k++) piles.push([(side < 0 ? b.x0 - EXT - 18 : b.x1 + EXT + 18) + side * sr(22, 46), (b.y0 + b.y1) / 2 + sr(-30, 30), sr(6, 11)]);
  const elves = [];
  for (const o of z.solids.filter((s) => s.kind === 'elf'))
    elves.push({
      x: o.x + o.side * 4,
      z: o.y + 3,
      face: o.side < 0 ? -Math.PI / 2 + 0.4 : Math.PI / 2 - 0.4,
      bench: [o.x - o.side * 7, o.y - 2],
      suit: ELF_SUITS[o.look % 4],
    });
  // outside: elves at the machines, loading the gifts
  for (const b of z.belts.filter((bb) => bb.vx && !bb.short)) {
    const bz = (b.y0 + b.y1) / 2;
    elves.push({ x: -54, z: bz + 34, face: Math.PI, bench: [-54, bz + 44], suit: ELF_SUITS[b.id % 4] });
    elves.push({ x: W + 54, z: bz - 34, face: 0.3, bench: [W + 54, bz - 44], suit: ELF_SUITS[(b.id + 1) % 4] });
  }
  kit.benchMat ||= std('#8a5a32', { roughness: 0.85 });
  for (const e of elves) {
    add(root, g.box, kit.benchMat, e.bench[0], 7, e.bench[1], 13, 2, 10);
    add(root, g.box, kit.benchMat, e.bench[0], 3, e.bench[1], 10, 6, 7, false);
    piles.push([e.bench[0], e.bench[1], 6, 8]);
  }
  yield;
  yield* mergeStaticSteps(root);
  yield;
  const parts = [];
  for (const [i, e] of elves.entries()) {
    parts.push(...elfParts(e.x, 0, e.z, e.face, e.suit));
    if (i % 2) yield;
  }
  yield;
  kit.elfMat ||= withTwin(new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.65, vertexColors: true }));
  const elfMesh = new THREE.Mesh(mergeColored(parts), kit.elfMat);
  elfMesh.castShadow = true;
  elfMesh.receiveShadow = true;
  elfMesh.userData.ownGeo = true;
  root.add(elfMesh);
  kit.hammerGeo ||= hammerGeo();
  const arms = new InstancedMesh(kit.hammerGeo, kit.elfMat, elves.length);
  arms.castShadow = true;
  arms.frustumCulled = false;
  root.add(arms);
  yield;
  // belt tops (one draw call) and gifts (riding ones + the piles)
  kit.beltMat ||= beltMaterial(timeU);
  const tops = new THREE.Mesh(beltTopGeo(z.belts, BELT_Y, EXT, turnInfo), kit.beltMat);
  tops.receiveShadow = true;
  tops.userData.ownGeo = true;
  root.add(tops);
  const chains = buildBeltChains(z.belts, EXT, turnInfo);
  const riding = [];
  for (const chain of chains) {
    const n = Math.max(2, Math.floor(chain.totalLen / 56));
    for (let k = 0; k < n; k++) {
      riding.push({
        chain,
        off: (k + (chain.id % 2) * 0.5) / n,
        s: 10 + ((k * 7 + chain.id * 3) % 4),
        rot: ((k * 37 + chain.id * 11) % 10) * 0.08,
      });
    }
  }
  yield;
  const gifts = giftMeshes(kit, riding.length + piles.length);
  root.add(gifts.body, gifts.ribbon);
  piles.forEach(([x, zz, s, y = 0], i) => setGift(gifts, riding.length + i, x, y + 1, zz, s, i * 0.7));
  // the crushed look: two more instanced meshes, one slot per riding gift (hidden while intact)
  if (!kit.crushGeo) {
    kit.crushGeo = crushedGiftGeos();
    kit.crushMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.75, metalness: 0, vertexColors: true });
  }
  const crushed = {
    body: new InstancedMesh(kit.crushGeo.body, kit.crushMat, riding.length),
    ribbon: new InstancedMesh(kit.crushGeo.ribbon, kit.ribbonMat, riding.length),
  };
  for (let i = 0; i < riding.length; i++) crushed.body.setColorAt(i, new THREE.Color(GIFT_COLORS[i % GIFT_COLORS.length]));
  crushed.body.castShadow = crushed.ribbon.castShadow = crushed.body.receiveShadow = true;
  crushed.body.frustumCulled = crushed.ribbon.frustumCulled = false;
  root.add(crushed.body, crushed.ribbon);
  const hide = (g, i) => (m4.makeScale(0, 0, 0), g.body.setMatrixAt(i, m4), g.ribbon.setMatrixAt(i, m4));
  const tiltAxis = new THREE.Vector3();
  const tiltQ = new THREE.Quaternion();
  const putCrushed = (i, x, y, z, s, yaw, squash) => {
    // a little tilted (one side trodden lower), fixed per gift
    tiltAxis.set(Math.cos(i * 2.3), 0, Math.sin(i * 2.3));
    q0.setFromAxisAngle(UP, yaw).multiply(tiltQ.setFromAxisAngle(tiltAxis, 0.1));
    m4.compose(v3.set(x, y + s * CRUSH_H * squash * 0.5, z), q0, s3.set(s, s * squash, s));
    crushed.body.setMatrixAt(i, m4);
    crushed.ribbon.setMatrixAt(i, m4);
  };
  // retour 35: a snowman walking into a riding gift crushes it or knocks it off the belt, drawn only:
  // one or the other from (piece, gift, lap of the hit), so that every device shows the same. It stays
  // so for the rest of the run: crushed, it rides on, trodden flat; knocked off, it lies on the floor
  // beside the belt and its place on the belt stays empty. Kept per run (one Sim per run) and per
  // piece, so that a piece rebuilt later in the same run shows it again, and a new run starts intact.
  // No growth: each riding gift has its own instance slot, whatever its state (no cap needed).
  const runHits = (sim) => {
    if (!sim) return (v.giftHits ||= new Map());
    let m = RUN_GIFTS.get(sim);
    if (!m) RUN_GIFTS.set(sim, (m = new Map()));
    return m.get(z.id) || (m.set(z.id, new Map()), m.get(z.id));
  };
  v.tick = (r, sim, time) => {
    const t = sim ? sim.t : time; // the gifts ride with the shared world clock along the ENTIRE continuous belt
    const hits = runHits(sim);
    riding.forEach((gf, i) => {
      const { chain } = gf;
      const L = chain.totalLen;
      const raw = gf.off * L + t * chain.speed;
      const lap = Math.floor(raw / L);
      const u = raw - lap * L;
      const pt = sampleBeltChain(chain, u);
      const edge = Math.min(u, L - u);
      const s = chain.openEnds ? gf.s : gf.s * Math.min(1, edge / 6 + 0.25);
      let h = hits.get(i);
      if (!h && r?.walkers) {
        for (const w of r.walkers) {
          if (w.air || Math.abs(w.x - pt.x) > w.r + s * 0.6 || Math.abs(w.y - pt.z) > w.r * 0.8 + s * 0.6) continue;
          const crush = hashStr(`cadeau|${z.id}|${i}|${lap}`) % 2 === 0;
          const dx = pt.x - w.x;
          const dz = pt.z - w.y;
          const d = Math.hypot(dx, dz) || 1;
          h = {
            crush,
            t0: time,
            x: pt.x,
            z: pt.z,
            yaw: pt.yaw + gf.rot,
            vx: dx / d,
            vz: dz / d,
            spin: (hashStr(`tour|${i}|${lap}`) % 2 ? 1 : -1) * (2 + (i % 3)),
          };
          if (!crush) {
            // where it lands: 34 away, further if that is still on a belt (it must lie on the floor)
            h.dist = 34;
            while (h.dist < 90 && beltAt(z, h.x + h.vx * h.dist, h.z + h.vz * h.dist)) h.dist += 6;
          }
          hits.set(i, h);
          const col = GIFT_RGB[i % GIFT_RGB.length];
          r.burst?.(pt.x, pt.z, crush ? 16 : 7, { color: col, speed: crush ? 0.16 : 0.09, size: 2 + Math.random() * 2.5, life: 650, up: 0.22, drag: 0.93 });
          if (crush) r.burst?.(pt.x, pt.z, 6, { color: [1, 0.93, 0.6], speed: 0.12, size: 1.6, life: 600, up: 0.26, drag: 0.93 });
          if (w.me) audio.play(crush ? 'pop' : 'bump', crush ? 0.45 : 0.3);
          break;
        }
      }
      if (!h) return (setGift(gifts, i, pt.x, BELT_Y, pt.z, s, pt.yaw + gf.rot), hide(crushed, i));
      const e = time - h.t0;
      if (h.crush) {
        // squashed at once (the box gives way in 120 ms), a little bounce, then it rides on, crushed
        if (e < 120) {
          hide(crushed, i);
          return setGift(gifts, i, pt.x, BELT_Y, pt.z, s, pt.yaw + gf.rot, 1 - 0.6 * (e / 120), 1 + 0.2 * (e / 120));
        }
        hide(gifts, i);
        const bounce = e < 520 ? Math.sin(((e - 120) / 400) * Math.PI) * 0.35 * (1 - (e - 120) / 400) : 0;
        return putCrushed(i, pt.x, BELT_Y, pt.z, s, pt.yaw + gf.rot, 1 + bounce);
      }
      // knocked off: slides away from the snowman, hops off the belt, spins, then lies on the floor
      hide(crushed, i);
      const d = Math.min(1, e / 700);
      const ease = 1 - (1 - d) * (1 - d);
      const hop = Math.sin(d * Math.PI) * 7;
      setGift(gifts, i, h.x + h.vx * h.dist * ease, BELT_Y * (1 - d) + d + hop, h.z + h.vz * h.dist * ease, s, h.yaw + h.spin * ease, 1, 1);
    });
    crushed.body.instanceMatrix.needsUpdate = crushed.ribbon.instanceMatrix.needsUpdate = true;
    gifts.body.instanceMatrix.needsUpdate = gifts.ribbon.instanceMatrix.needsUpdate = true;
    elves.forEach((e, i) => {
      const k = Math.sin(time * 0.012 + i * 1.7);
      const sh = elfV.set(2.9 * ELF_K, 0, 0).applyAxisAngle(UP, e.face);
      m4.makeRotationY(e.face);
      m4.multiply(elfM.makeRotationX(-0.6 - Math.max(0, k) * 1.2));
      m4.scale(s3.set(ELF_K, ELF_K, ELF_K));
      m4.setPosition(e.x + sh.x, 7.5 * ELF_K, e.z + sh.z);
      arms.setMatrixAt(i, m4);
    });
    arms.instanceMatrix.needsUpdate = true;
    if (elves.length && Math.random() < 0.05) {
      const e = elves[Math.floor(Math.random() * elves.length)];
      r.burst?.(e.bench[0], e.bench[1], 2, { color: [1, 0.85, 0.4], speed: 0.04, size: 1.4, life: 300, add: true, up: 0.08 });
    }
  };
}

// ── LAVA ────────────────────────────────────────────────────────────────────
const NOISE = /* glsl */ `
float lh(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
float ln(vec2 p) { vec2 i = floor(p), f = fract(p); vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(lh(i), lh(i + vec2(1.0, 0.0)), u.x), mix(lh(i + vec2(0.0, 1.0)), lh(i + vec2(1.0, 1.0)), u.x), u.y); }
float lfbm(vec2 p) { float a = 0.5, s = 0.0; for (int i = 0; i < 4; i++) { s += a * ln(p); p = p * 2.03 + vec2(1.7, 9.2); a *= 0.5; } return s; }
// distance to the nearest crust plate border (F2 - F1 of a jittered grid)
float lcell(vec2 p, float t) {
  vec2 i = floor(p), f = fract(p);
  float d1 = 8.0, d2 = 8.0;
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
    vec2 g = vec2(float(x), float(y));
    vec2 o = vec2(lh(i + g), lh(i + g + 17.3));
    o = 0.5 + 0.38 * sin(t * 0.35 + 6.2831 * o);
    float d = length(g + o - f);
    if (d < d1) { d2 = d1; d1 = d; } else if (d < d2) d2 = d;
  }
  return d2 - d1;
}`;
function lavaMaterial(timeU, z) {
  const m = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.9, metalness: 0, emissive: 0xffffff });
  const isl = z.islands.slice(0, 12).map((o) => new THREE.Vector3(o.x, o.y, o.r));
  while (isl.length < 12) isl.push(new THREE.Vector3(-9999, -9999, 1));
  const vents = z.chimneys.slice(0, 2).map((o) => new THREE.Vector2(o.x, o.y));
  while (vents.length < 2) vents.push(new THREE.Vector2(-9999, -9999));
  m.onBeforeCompile = (sh) => {
    sh.uniforms.uTime = timeU;
    sh.uniforms.uZone = { value: new THREE.Vector2(z.y0, z.y1) };
    sh.uniforms.uIsl = { value: isl };
    sh.uniforms.uVent = { value: vents };
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vWp;')
      .replace('#include <project_vertex>', '#include <project_vertex>\nvWp = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    sh.fragmentShader = sh.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>\nvarying vec3 vWp;\nuniform float uTime;\nuniform vec2 uZone;\nuniform vec3 uIsl[12];\nuniform vec2 uVent[2];\n${NOISE}`,
      )
      .replace(
        '#include <emissivemap_fragment>',
        /* glsl */ `#include <emissivemap_fragment>
  {
    float t = uTime;
    vec2 p = vWp.xz * 0.011;
    // the shore is ragged: the lava eats into the snow unevenly
    float e = min(vWp.z - uZone.x, uZone.y - vWp.z);
    float rag = 3.0 + 9.0 * lfbm(vWp.xz * 0.05 + (vWp.z > (uZone.x + uZone.y) * 0.5 ? 3.0 : 0.0));
    if (e < rag) discard;
    // molten lava flowing slowly, warped
    vec2 q = vec2(lfbm(p * 1.3 + vec2(0.0, t * 0.035)), lfbm(p * 1.3 + vec2(5.2, -t * 0.03)));
    float flow = lfbm(p * 2.2 + q * 2.0 + vec2(t * 0.025, -t * 0.015));
    // floating plates of black crust, with bright seams between them
    float c = lcell(p * 2.1 + q * 1.3, t * 0.5);
    float plate = smoothstep(0.05 + 0.05 * flow, 0.17, c) * smoothstep(0.3, 0.5, lfbm(p * 1.4 - q + 7.0));
    float glow = (1.0 - plate) * (0.55 + 0.6 * flow);
    glow *= 0.86 + 0.14 * sin(t * 1.3 + flow * 11.0);
    // cooler, darker rock near the shores and around the islands; hotter around the vents
    float cool = smoothstep(rag, rag + 22.0, e);
    for (int i = 0; i < 12; i++) {
      float d = length(vWp.xz - uIsl[i].xy) - uIsl[i].z;
      cool *= 0.3 + 0.7 * smoothstep(0.0, 14.0, d);
    }
    float hot = 0.0;
    for (int i = 0; i < 2; i++) hot = max(hot, 1.0 - smoothstep(6.0, 34.0, length(vWp.xz - uVent[i])));
    glow = clamp(glow * cool + hot * 0.5 * cool, 0.0, 1.0);
    vec3 crust = mix(vec3(0.05, 0.04, 0.04), vec3(0.14, 0.1, 0.09), lfbm(vWp.xz * 0.15));
    diffuseColor.rgb = mix(crust, vec3(0.3, 0.07, 0.02), glow);
    vec3 hotCol = mix(vec3(0.75, 0.1, 0.01), vec3(1.0, 0.45, 0.06), smoothstep(0.35, 0.8, glow));
    hotCol = mix(hotCol, vec3(1.0, 0.8, 0.35), smoothstep(0.85, 1.0, glow));
    totalEmissiveRadiance = hotCol * glow * 2.0;
  }`,
      );
  };
  m.customProgramCacheKey = () => 'lava-v2';
  return m;
}
/** A low rock with a lumpy rim (unit radius, unit height, sitting on y = 0). */
function rockGeo(seed, top = false) {
  const g = top ? new THREE.SphereGeometry(1, 16, 6, 0, TAU, 0, Math.PI / 2) : new THREE.CylinderGeometry(0.92, 1.1, 1, 16, 2).translate(0, 0.5, 0);
  const p = g.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i);
    const y = p.getY(i);
    const zz = p.getZ(i);
    const a = Math.atan2(zz, x);
    const k = 1 + 0.12 * Math.sin(a * 3 + seed) + 0.08 * Math.sin(a * 7 + seed * 2.3);
    p.setXYZ(i, x * k, y, zz * k);
  }
  g.computeVertexNormals();
  return g;
}
/** The lava field: a wide glowing crust (one shader), rock islands, vents, scorched shores; embers
 *  and steam drift up. Heat on the screen edges is a look (braise), driven by the renderer. */
export const buildLava = (...a) => drain(buildLavaSteps(...a));
export function* buildLavaSteps(kit, z, root, v, timeU) {
  const sr = seededRand('lava|' + z.id + '|' + z.y0);
  const g = kit.geo;
  const h = z.y1 - z.y0;
  const cy = (z.y0 + z.y1) / 2;
  const LEN = 1400;
  const lava = new THREE.Mesh(new THREE.PlaneGeometry(LEN, h).rotateX(-Math.PI / 2), lavaMaterial(timeU, z));
  lava.position.set(W / 2, 0.35, cy);
  lava.receiveShadow = true;
  lava.userData.ownGeo = true;
  root.add(lava);
  // scorched shores: dark wet rock under the snow edge
  kit.scorch ||= std('#2b2626', { roughness: 0.55, metalness: 0.1 });
  for (const [zz, s] of [
    [z.y0, -1],
    [z.y1, 1],
  ]) {
    // dark wet rock under the ragged edge of the lava, then the snow melting into it
    add(root, g.box, kit.scorch, W / 2, -0.2, zz - s * 8, LEN, 0.8, 18, false);
    let k = 0;
    for (let x = -LEN / 2 + W / 2; x < LEN / 2 + W / 2; x += sr(10, 20)) {
      if (++k % 24 === 0) yield; // a stretch of shore per step
      add(root, g.sphereLo, kit.snowSmooth, x, 0, zz + s * sr(0, 3), sr(7, 13), sr(1.5, 3), sr(4, 7), false);
      if (sr() < 0.4) add(root, g.sphereLo, kit.scorch, x + sr(-5, 5), 0.1, zz - s * sr(2, 7), sr(3, 6), sr(0.8, 1.6), sr(2, 4), false);
    }
    yield;
  }
  // islands: lumpy rocks with a frosty top
  kit.rockMat ||= std('#4a4442', { roughness: 0.95, flatShading: true });
  kit.rockTop ||= std('#d9dde3', { roughness: 0.8, flatShading: true });
  kit.rockGeos ||= [0, 1, 2, 3].map((k) => [rockGeo(k * 1.9), rockGeo(k * 1.9, true)]);
  for (const [k, o] of z.islands.entries()) {
    const [body, top] = kit.rockGeos[k % 4];
    const m = add(root, body, kit.rockMat, o.x, 0, o.y, o.r, 4.5, o.r);
    m.rotation.y = k;
    const cap = add(root, top, kit.rockTop, o.x, 4.4, o.y, o.r * 0.86, 2.2, o.r * 0.86);
    cap.rotation.y = k;
    for (let j = 0; j < 3; j++) {
      const a = (j / 3) * TAU + k;
      add(root, g.sphereLo, kit.rockMat, o.x + Math.cos(a) * o.r * 0.98, 0.8, o.y + Math.sin(a) * o.r * 0.98, sr(3, 5), sr(1.5, 3), sr(3, 5));
    }
    if (k % 4 === 3) yield;
  }
  yield;
  // vents: a cone of dark rock with a glowing mouth
  kit.ventMouth ||= new THREE.MeshStandardMaterial({ color: 0x401000, emissive: 0xff5a10, emissiveIntensity: 3.2 });
  for (const c of z.chimneys) {
    add(root, (kit.ventGeo ||= new THREE.CylinderGeometry(0.42, 1, 1, 14)), kit.scorch, c.x, 7, c.y, 22, 14, 22);
    add(root, g.cyl, kit.ventMouth, c.x, 14.1, c.y, 8.6, 0.4, 8.6, false);
  }
  yield;
  yield* mergeStaticSteps(root, new Set([lava]));
  v.lava = lava;
  v.tick = (r, sim, time, dt) => {
    // embers rising from the cracks, smoke from the vents, steam where the snow meets the lava
    const zTop = r.viewZ?.[0] ?? z.y0;
    const zBot = r.viewZ?.[1] ?? z.y1;
    if (z.y1 < zTop || z.y0 > zBot) return;
    const k = dt / 16.7;
    for (let i = 0; i < 2 * k; i++) {
      if (Math.random() > 0.8) continue;
      const x = rand(-180, W + 180);
      const zz = rand(z.y0 + 8, z.y1 - 8);
      r.fx.length < 1250 &&
        r.fx.push({
          x,
          y: 1,
          z: zz,
          vx: rand(-0.01, 0.01),
          vz: rand(-0.01, 0.01),
          vy: rand(0.03, 0.07),
          age: 0,
          life: rand(700, 1400),
          size: rand(0.8, 1.6),
          color: LAVA_EMBERS[Math.random() < 0.5 ? 0 : 1],
          add: true,
          drag: 0.99,
          grow: 0,
          alpha: 1,
        });
    }
    for (const c of z.chimneys)
      if (Math.random() < 0.12 * k)
        puff(r, c.x + rand(-2, 2), 11, c.y + rand(-2, 2), {
          vx: rand(-0.01, 0.01),
          vz: -0.004,
          vy: rand(0.03, 0.05),
          size: rand(4, 7),
          grow: 2.4,
          life: 1900,
          alpha: 0.4,
          color: VENT_SMOKE,
        });
    if (Math.random() < 0.25 * k) {
      const top = Math.random() < 0.5;
      puff(r, rand(-60, W + 60), 2, top ? z.y0 + 4 : z.y1 - 4, {
        vy: rand(0.02, 0.035),
        size: rand(5, 8),
        grow: 2,
        life: 1500,
        alpha: 0.3,
        color: LAVA_STEAM,
      });
    }
  };
}

// ── small snow mounds (instanced): a shovelled heap of fresh snow with a little shovel stuck in it ──
function moundGeo() {
  const g = new THREE.SphereGeometry(1, 18, 10, 0, TAU, 0, Math.PI / 2);
  const p = g.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i);
    const y = p.getY(i);
    const zz = p.getZ(i);
    const a = Math.atan2(zz, x);
    const k = 1 + 0.1 * Math.sin(a * 3) + 0.07 * Math.sin(a * 5 + 1) + 0.12 * y * Math.sin(a * 2 + 2);
    p.setXYZ(i, x * k, y * (1 + 0.18 * Math.sin(a * 4)) * (1 - 0.25 * Math.max(0, y - 0.7)), zz * k);
  }
  g.computeVertexNormals();
  return g;
}
function shovelGeo() {
  return mergeColored([
    { geo: new THREE.CylinderGeometry(0.5, 0.5, 15, 6).translate(0, 7.5, 0), color: '#a0682f' },
    { geo: new THREE.BoxGeometry(4, 0.9, 1.1).translate(0, 15.2, 0), color: '#3a3a3a' }, // grip
    { geo: new THREE.BoxGeometry(5.2, 6, 0.6).translate(0, -1.5, 0), color: '#d62828' }, // blade (in the snow)
  ]);
}
/** One small snow mound as a plain group (menu thumbnails, see drawObjet3D). */
export function moundGroup(kit) {
  kit.moundMat ||= withTwin(
    new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.5,
      normalMap: kit.snowTex.normal,
      normalScale: new THREE.Vector2(0.7, 0.7),
      emissive: 0xaad0ff,
      emissiveIntensity: 0.28,
    }),
  );
  kit.shovelMat ||= withTwin(new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.55, vertexColors: true }));
  const g = new THREE.Group();
  const heap = moundGeo();
  for (const [x, z, a, sx, sy, sz] of [
    [0, 0, 0, 21, 12, 19],
    [16, 6, 1, 8, 5, 7],
    [-15, 8, 2, 7, 4, 6],
  ]) {
    const m = new THREE.Mesh(heap, kit.moundMat);
    m.position.set(x, 0, z);
    m.rotation.y = a;
    m.scale.set(sx, sy, sz);
    g.add(m);
  }
  const shovel = new THREE.Mesh(shovelGeo(), kit.shovelMat);
  shovel.position.set(6, 10, -2);
  shovel.rotation.set(-0.35, 0, 0.3);
  shovel.scale.setScalar(1.5);
  g.add(shovel);
  return g;
}
export class Mounds {
  constructor(kit, scene, n = 24) {
    kit.moundMat ||= withTwin(
      new THREE.MeshStandardMaterial({
        color: 0xffffff,
        roughness: 0.5,
        normalMap: kit.snowTex.normal,
        normalScale: new THREE.Vector2(0.7, 0.7),
        emissive: 0xaad0ff,
        emissiveIntensity: 0.28,
      }),
    );
    kit.shovelMat ||= withTwin(new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.55, vertexColors: true }));
    this.heap = new InstancedMesh(moundGeo(), kit.moundMat, n * 3);
    this.shovel = new InstancedMesh(shovelGeo(), kit.shovelMat, n);
    for (const m of [this.heap, this.shovel]) {
      m.castShadow = true;
      m.receiveShadow = true;
      m.frustumCulled = false;
      m.count = 0;
      scene.add(m);
    }
    this.n = n;
  }
  update(r, chunks, sim, zTop, zBot, time) {
    let k = 0;
    let j = 0;
    const e = (this._e ||= new THREE.Euler());
    for (const c of chunks) {
      for (const it of c.pickups || []) {
        if (it.kind !== 'mound' || it.y < zTop - 40 || it.y > zBot + 40 || sim.taken?.has(it.id) || j >= this.n) continue;
        const ph = it.x * 0.13 + it.y * 0.07;
        this.heap.setMatrixAt(k++, m4.compose(v3.set(it.x, 0, it.y), q0.setFromAxisAngle(UP, ph), s3.set(21, 12, 19)));
        this.heap.setMatrixAt(k++, m4.compose(v3.set(it.x + 16, 0, it.y + 6), q0.setFromAxisAngle(UP, ph + 1), s3.set(8, 5, 7)));
        this.heap.setMatrixAt(k++, m4.compose(v3.set(it.x - 15, 0, it.y + 8), q0.setFromAxisAngle(UP, ph + 2), s3.set(7, 4, 6)));
        e.set(-0.35, ph, 0.3);
        this.shovel.setMatrixAt(j++, m4.compose(v3.set(it.x + 6, 10, it.y - 2), q0.setFromEuler(e), s3.set(1.5, 1.5, 1.5)));
        if (Math.random() < 0.08)
          r.fx.length < 1250 &&
            r.fx.push({
              x: it.x + rand(-12, 12),
              y: rand(4, 10),
              z: it.y + rand(-8, 8),
              vx: 0,
              vz: 0,
              vy: 0.012,
              age: 0,
              life: 460,
              size: rand(1.3, 2.2),
              color: MOUND_SPARKLE,
              add: true,
              drag: 1,
              grow: 0,
              alpha: 1,
            });
      }
    }
    this.heap.count = k;
    this.shovel.count = j;
    sendFirst(this.heap.instanceMatrix, k);
    sendFirst(this.shovel.instanceMatrix, j);
  }
}

// ── the cheering crowd at the start (instanced, bouncing, waving scarves and flags) ──────────
const CK = 1.5; // crowd scale
const COATS = ['#e63946', '#3a6fd8', '#f4a300', '#2a9d8f', '#8e44ad', '#ff7aa8', '#2fb35a', '#ff8c42'];
function personGeo() {
  // a villager: coat, legs, head with a bobble hat (hat and coat take the instance colour)
  return {
    coat: mergeColored([
      { geo: new THREE.CylinderGeometry(3.2, 4.4, 10, 10).translate(0, 8.5, 0), color: '#ffffff' },
      { geo: new THREE.SphereGeometry(2.9, 10, 6).translate(0, 19.4, 0).scale(1, 1, 1), color: '#ffffff' }, // (hat dome, coloured)
      { geo: new THREE.SphereGeometry(1.2, 6, 4).translate(0, 22.6, 0), color: '#ffffff' },
    ]),
    rest: mergeColored([
      { geo: new THREE.CylinderGeometry(1.2, 1.2, 4, 6).translate(-1.6, 2, 0), color: '#2b2f3a' },
      { geo: new THREE.CylinderGeometry(1.2, 1.2, 4, 6).translate(1.6, 2, 0), color: '#2b2f3a' },
      { geo: new THREE.SphereGeometry(3, 12, 8).translate(0, 16.4, 0), color: '#f6c9a3' },
      { geo: new THREE.SphereGeometry(0.45, 6, 4).translate(-1.1, 16.8, -2.7), color: '#1a1a1a' },
      { geo: new THREE.SphereGeometry(0.45, 6, 4).translate(1.1, 16.8, -2.7), color: '#1a1a1a' },
      { geo: new THREE.TorusGeometry(2.6, 0.9, 6, 12).rotateX(Math.PI / 2).translate(0, 13.6, 0), color: '#f2f2f2' }, // collar
    ]),
  };
}
function snowfolkGeo() {
  return {
    body: mergeColored([
      { geo: new THREE.SphereGeometry(5.5, 14, 10).translate(0, 5, 0), color: '#f7fbff' },
      { geo: new THREE.SphereGeometry(3.8, 14, 10).translate(0, 12.5, 0), color: '#f7fbff' },
      { geo: new THREE.ConeGeometry(0.7, 3.2, 6).rotateX(-Math.PI / 2).translate(0, 12.6, -4.6), color: '#ff7a12' },
      { geo: new THREE.SphereGeometry(0.5, 6, 4).translate(-1.3, 13.6, -3.3), color: '#14161c' },
      { geo: new THREE.SphereGeometry(0.5, 6, 4).translate(1.3, 13.6, -3.3), color: '#14161c' },
    ]),
    scarf: mergeColored([
      { geo: new THREE.TorusGeometry(3.4, 1.1, 6, 14).rotateX(Math.PI / 2).translate(0, 9.6, 0), color: '#ffffff' },
      { geo: new THREE.BoxGeometry(2, 5, 0.9).translate(2.2, 7, -3.2), color: '#ffffff' },
      { geo: new THREE.CylinderGeometry(2.8, 2.8, 0.8, 12).translate(0, 15.6, 0), color: '#ffffff' }, // hat brim + top (coloured)
      { geo: new THREE.CylinderGeometry(2.1, 2.1, 4, 12).translate(0, 17.8, 0), color: '#ffffff' },
    ]),
  };
}
function armGeo() {
  // a raised arm holding a little flag (the cloth takes the instance colour through a white part)
  return mergeColored([
    { geo: new THREE.CylinderGeometry(0.9, 0.9, 6, 6).translate(0, 3, 0), color: '#ffffff' },
    { geo: new THREE.CylinderGeometry(0.25, 0.25, 9, 4).translate(0, 8, 0), color: '#6a4a2e' },
    { geo: new THREE.BoxGeometry(0.3, 4, 6).translate(0, 10.2, 3), color: '#ffffff' },
  ]);
}
const ease = (t) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));
const PANIC_RISE = 700; // ms to run off
const PANIC_HOLD = 1800; // ms kept away after the last fire near
const PANIC_BACK = 3500; // ms to walk back
function crowdMix(n) {
  let x = (n + 1) | 0;
  x = Math.imul(x ^ (x >>> 16), 0x45d9f3b);
  x = Math.imul(x ^ (x >>> 16), 0x45d9f3b);
  return (x ^ (x >>> 16)) >>> 0;
}
export class Crowd {
  constructor(kit, scene) {
    this.root = new THREE.Group();
    scene.add(this.root);
    const people = [];
    // three ranks on each side of the track, from the arch to the start line area
    let id = 0;
    for (const side of [-1, 1]) {
      for (let rank = 0; rank < 3; rank++) {
        for (let zz = 196 + rank * 12; zz < 480; zz += 30 + ((id * 7) % 11)) {
          const x = side < 0 ? -28 - rank * 25 - ((id * 13) % 8) : W + 28 + rank * 25 + ((id * 11) % 8);
          people.push({
            id,
            rank,
            x,
            z: zz + ((id * 5) % 7),
            side,
            snow: (id * 7) % 5 === 1,
            color: COATS[(id * 5 + rank) % COATS.length],
            flag: (id * 3) % 4 === 0,
            ph: (id * 2.39) % TAU,
            speed: 0.009 + ((id * 13) % 7) * 0.0009,
            off: false,
          });
          id++;
        }
      }
    }
    this.allPeople = people;
    this.people = people;
    this.density = 1;
    const pg = (kit.personGeo ||= personGeo());
    const sg = (kit.snowfolkGeo ||= snowfolkGeo());
    kit.crowdMat ||= new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.7, vertexColors: true });
    kit.crowdMatC ||= new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.75, vertexColors: true });
    const inst = (geo, mat, n, colored) => {
      const m = new InstancedMesh(geo, mat, Math.max(1, n));
      m.castShadow = true;
      m.receiveShadow = true;
      m.frustumCulled = false;
      if (colored) for (let i = 0; i < n; i++) m.setColorAt(i, new THREE.Color('#ffffff'));
      this.root.add(m);
      return m;
    };
    const vil = people.filter((p) => !p.snow);
    const sno = people.filter((p) => p.snow);
    this.coat = inst(pg.coat, kit.crowdMatC, vil.length, true);
    this.rest = inst(pg.rest, kit.crowdMat, vil.length);
    this.sbody = inst(sg.body, kit.crowdMat, sno.length);
    this.scarf = inst(sg.scarf, kit.crowdMatC, sno.length, true);
    this.arms = inst((kit.armGeo ||= armGeo()), kit.crowdMatC, people.length * 2, true);
    vil.forEach((p, i) => this.coat.setColorAt(i, new THREE.Color(p.color)));
    sno.forEach((p, i) => this.scarf.setColorAt(i, new THREE.Color(p.color)));
    people.forEach((p, i) => {
      this.arms.setColorAt(i * 2, new THREE.Color(p.snow ? '#6a4a2e' : p.color));
      this.arms.setColorAt(i * 2 + 1, new THREE.Color(p.snow ? '#6a4a2e' : p.color));
    });
    this.vil = vil;
    this.sno = sno;
    this.oz = 0;
  }
  #applyDensity(density) {
    const d = Math.max(0, Math.min(1, Number.isFinite(density) ? density : 1));
    if (d === this.density) return;
    this.density = d;
    if (d >= 1) {
      this.people = this.allPeople;
    } else if (d <= 0) {
      this.people = [];
    } else {
      const keep = Math.round(this.allPeople.length * d);
      const ranked = [...this.allPeople].sort((a, b) => a.rank - b.rank || crowdMix(a.id) - crowdMix(b.id));
      this.people = ranked.slice(0, keep).sort((a, b) => a.id - b.id);
    }
    const vil = this.people.filter((p) => !p.snow);
    const sno = this.people.filter((p) => p.snow);
    this.vil = vil;
    this.sno = sno;
    this.coat.count = this.rest.count = vil.length;
    this.coat.visible = this.rest.visible = vil.length > 0;
    this.sbody.count = this.scarf.count = sno.length;
    this.sbody.visible = this.scarf.visible = sno.length > 0;
    this.arms.count = this.people.length * 2;
    this.arms.visible = this.people.length > 0;
    if (vil.length > 0) {
      vil.forEach((p, i) => this.coat.setColorAt(i, new THREE.Color(p.color)));
      if (this.coat.instanceColor) this.coat.instanceColor.needsUpdate = true;
    }
    if (sno.length > 0) {
      sno.forEach((p, i) => this.scarf.setColorAt(i, new THREE.Color(p.color)));
      if (this.scarf.instanceColor) this.scarf.instanceColor.needsUpdate = true;
    }
    if (this.people.length > 0) {
      this.people.forEach((p, i) => {
        this.arms.setColorAt(i * 2, new THREE.Color(p.snow ? '#6a4a2e' : p.color));
        this.arms.setColorAt(i * 2 + 1, new THREE.Color(p.snow ? '#6a4a2e' : p.color));
      });
      if (this.arms.instanceColor) this.arms.instanceColor.needsUpdate = true;
    }
  }
  /** The same crowd moved by `oz` along the track (the milestones, jalons3d.js); `skip(x, z)`: nobody stands there. */
  place(oz, skip, inset = 0) {
    // inset: everyone that much further in, towards the track (the practice village's milestone: its
    // sides are full of the showcase, the crowd lines the path inside the fences instead)
    const moved = oz !== this.oz;
    this.oz = this.root.position.z = oz;
    this.inset = inset;
    for (const p of this.allPeople) {
      p.off = skip ? skip(p.x - p.side * inset, p.z + oz) : false;
      if (moved) p.f0 = p.f1 = null; // another milestone: nobody is scared there
    }
  }
  /** Panic of person p at world time `time` (0..1), from the fires near it (world x, z, reach r): it runs
   *  away from the first one, arms up, keeps away while there is fire, then calms down and walks back.
   *  On the world clock and the world's fire (fireballs, trees on fire). */
  #panic(p, hx, hz, time, fires) {
    if (p.f0 != null && time < p.f0) p.f0 = p.f1 = null; // the clock went back (a new run)
    if (fires)
      for (const f of fires) {
        const dx = hx - f.x;
        const dz = hz - f.z;
        if (dx * dx + dz * dz > f.r * f.r) continue;
        if (p.f1 != null) {
          // scared again (still away, or on the way back): on from where it stands, the same way
          const back = (time - p.f1 - PANIC_HOLD) / PANIC_BACK;
          const fear = Math.min(1, (time - p.f0) / PANIC_RISE) * (back <= 0 ? 1 : 1 - ease(back));
          p.f0 = time - fear * PANIC_RISE;
        } else {
          // a fresh scare: away from that fire, and away from the track
          const ox = dx / (Math.hypot(dx, dz) || 1) + p.side * 0.9;
          const l = Math.hypot(ox, dz / (Math.hypot(dx, dz) || 1)) || 1;
          p.f0 = time;
          p.fx = ox / l;
          p.fz = dz / (Math.hypot(dx, dz) || 1) / l;
        }
        p.f1 = time;
        break;
      }
    if (p.f1 == null) return 0;
    const rise = Math.min(1, (time - p.f0) / PANIC_RISE);
    const back = (time - p.f1 - PANIC_HOLD) / PANIC_BACK;
    if (back >= 1) return ((p.f0 = p.f1 = null), 0);
    return rise * (back <= 0 ? 1 : 1 - ease(back));
  }
  /** Bounce and wave; they cheer harder when a snowman runs past, and run from the fire (`fires`: world
   *  x, z and reach r of each fireball or burning tree near the track, Renderer3D). */
  update(time, zTop, zBot, runner, density = 1, fires = null) {
    this.#applyDensity(density);
    const vis = zTop < this.oz + 500 && zBot > this.oz + 120;
    if (!vis || !this.people.length) {
      this.root.visible = false;
      return;
    }
    this.root.visible = true;
    const q = new THREE.Quaternion();
    const qa = new THREE.Quaternion();
    const e = new THREE.Euler();
    let iv = 0;
    let is = 0;
    const holes = this.holes || [];
    let hot = null; // the fires near this crowd
    if (fires) for (const f of fires) if (f.z > this.oz + 120 && f.z < this.oz + 560) (hot ||= []).push(f);
    this.people.forEach((p, i) => {
      // where a placard group stands (pancartes3d.js), its holders take the place of these
      const gone = holes.length && holes.some((h) => p.x > h[0] && p.x < h[1] && p.z > h[2] && p.z < h[3]);
      const near = runner ? Math.max(0, 1 - Math.abs(runner.y - p.z - this.oz) / 160) : 0;
      const k = p.off || gone ? 0 : CK;
      const hx = p.x - p.side * (this.inset || 0);
      const fear = k && (hot || p.f1 != null) ? this.#panic(p, hx, p.z + this.oz, time, hot) : 0;
      const b = Math.abs(Math.sin(time * p.speed + p.ph));
      let hop = b * (2.5 + 4.5 * near);
      let face = (p.side < 0 ? Math.PI / 2 - 0.25 : -Math.PI / 2 + 0.25) + Math.sin(time * 0.002 + p.ph) * 0.2; // towards the track, a bit towards the camera
      let px = hx;
      let pz = p.z;
      if (fear > 0) {
        // away from the fire, then back home facing it: a quick trot, no more cheering
        const run = ease(fear) * (34 + (p.id % 5) * 6);
        px += p.fx * run;
        pz += p.fz * run;
        const fleeing = time - p.f1 < PANIC_HOLD;
        const to = fleeing ? Math.atan2(p.fx, p.fz) : Math.atan2(-p.fx, -p.fz);
        const d = Math.atan2(Math.sin(to - face), Math.cos(to - face));
        face += d * Math.min(1, fear * 3);
        hop = hop * (1 - fear) + Math.abs(Math.sin(time * 0.028 + p.ph)) * 3.2 * fear;
      }
      q.setFromAxisAngle(UP, face);
      m4.compose(v3.set(px, hop, pz), q, s3.set(k, k, k));
      if (p.snow) (this.sbody.setMatrixAt(is, m4), this.scarf.setMatrixAt(is, m4), is++);
      else (this.coat.setMatrixAt(iv, m4), this.rest.setMatrixAt(iv, m4), iv++);
      // arms: both up and waving (with a flag for some), body-relative
      const shoulderY = p.snow ? 11 : 12.5;
      const off = p.snow ? 4.2 : 3.6;
      for (const s of [-1, 1]) {
        const wave = Math.sin(time * (p.speed * 2.2) + p.ph + (s > 0 ? 1 : 0)) * 0.5;
        let az = s * (-0.5 - 0.35 * near) + wave * (s > 0 ? 1 : -1) * 0.6;
        // panic: both arms straight up, flailing
        if (fear > 0) az += (s * -0.1 + Math.sin(time * 0.05 + p.ph + s * 1.7) * 0.45 - az) * Math.min(1, fear * 2);
        e.set(0, 0, az);
        qa.setFromEuler(e);
        const local = new THREE.Vector3(s * off * CK, shoulderY * CK, 0).applyQuaternion(q);
        m4.compose(v3.set(px + local.x, local.y + hop, pz + local.z), q.clone().multiply(qa), s3.set(k, (s > 0 && p.flag ? 1 : 0.7) * k, k));
        this.arms.setMatrixAt(i * 2 + (s > 0 ? 1 : 0), m4);
      }
    });
    if (this.vil.length > 0) this.coat.instanceMatrix.needsUpdate = this.rest.instanceMatrix.needsUpdate = true;
    if (this.sno.length > 0) this.sbody.instanceMatrix.needsUpdate = this.scarf.instanceMatrix.needsUpdate = true;
    this.arms.instanceMatrix.needsUpdate = true;
  }
}

// ── atmosphere: low fog banks and snowstorms, placed from the village seed (same for everybody) ──
/** Fog banks of chunk i: 0 to 2 soft patches drifting slowly. */
export function fogBanksOf(seed, i) {
  if (i < 2) return [];
  const r = rngInt(hashStr(`fog|${seed}|${i}`));
  if (r() > 0.28) return [];
  const out = [];
  const n = 1 + (r() < 0.35 ? 1 : 0);
  for (let k = 0; k < n; k++) out.push({ x: -60 + r() * (W + 120), y: -i * 500 + 60 + r() * 380, s: 260 + r() * 200, ph: r() * 10 });
  return out;
}
/** Snowstorm over a map piece of some biomes (lake, forest, sled run, village, workshop): 35 % of them. */
export function stormOf(seed, z, i) {
  if (!z || !['lake', 'forest', 'sled', 'village', 'workshop'].includes(z.kind)) return false;
  return rngInt(hashStr(`storm|${seed}|${i}`))() < 0.35;
}
export class FogBanks {
  constructor(scene, timeU, n = 10) {
    this.mat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      fog: false,
      uniforms: { uTime: timeU, uColor: { value: new THREE.Color('#eef3fa') } },
      vertexShader: /* glsl */ `
        attribute float aPh;
        varying vec2 vUv; varying vec3 vWp; varying float vPh;
        void main() {
          vUv = uv; vPh = aPh;
          vec4 wp = modelMatrix * instanceMatrix * vec4(position, 1.0);
          vWp = wp.xyz;
          gl_Position = projectionMatrix * viewMatrix * wp;
        }`,
      fragmentShader: /* glsl */ `
        uniform float uTime; uniform vec3 uColor;
        varying vec2 vUv; varying vec3 vWp; varying float vPh;
        float h(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
        float n(vec2 p) { vec2 i = floor(p), f = fract(p); vec2 u = f * f * (3.0 - 2.0 * f);
          return mix(mix(h(i), h(i + vec2(1.0, 0.0)), u.x), mix(h(i + vec2(0.0, 1.0)), h(i + vec2(1.0, 1.0)), u.x), u.y); }
        float fbm(vec2 p) { float a = 0.5, s = 0.0; for (int i = 0; i < 4; i++) { s += a * n(p); p = p * 2.03 + 1.7; a *= 0.5; } return s; }
        void main() {
          vec2 d = vUv - 0.5;
          float fall = 1.0 - smoothstep(0.15, 0.5, length(d));
          vec2 p = vWp.xz * 0.012 + vec2(uTime * 0.025, uTime * 0.01) + vPh;
          float f = fbm(p + fbm(p * 1.5 - uTime * 0.02));
          float a = smoothstep(0.35, 0.75, f) * fall * 0.32;
          if (a < 0.003) discard;
          gl_FragColor = vec4(uColor, a);
          #include <colorspace_fragment>
        }`,
    });
    this.geo = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
    this.ph = new THREE.InstancedBufferAttribute(new Float32Array(n), 1);
    this.geo.setAttribute('aPh', this.ph);
    this.mesh = new InstancedMesh(this.geo, this.mat, n);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 5;
    this.mesh.count = 0;
    this.n = n;
    scene.add(this.mesh);
  }
  update(seed, chunks, zTop, zBot, on) {
    let k = 0;
    if (on)
      for (const c of chunks)
        for (const b of fogBanksOf(seed, c.i)) {
          if (k >= this.n || b.y < zTop - b.s || b.y > zBot + b.s) continue;
          this.mesh.setMatrixAt(k, m4.compose(v3.set(b.x, 24 + (k % 3) * 6, b.y), q0, s3.set(b.s * 1.6, 1, b.s)));
          this.ph.array[k++] = b.ph;
        }
    this.mesh.count = k;
    sendFirst(this.mesh.instanceMatrix, k);
    sendFirst(this.ph, k);
  }
}
