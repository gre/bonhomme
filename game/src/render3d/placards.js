/*
 * Bonhomme: a snowman runner. https://github.com/gre/bonhomme
 * Copyright (C) 2014-2026 @greweb
 *
 * This program is free software: you can redistribute it and/or modify it under the terms of the
 * GNU General Public License as published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version. See LICENSE.
 */

// placards held up by snowmen of the cheering crowd at the start, with the names of real
// players (who and how: client/fans.js, drawn by the server every 5 minutes, the same for the whole room).
// Seven rival looks: a big framed panel held by two, a card nailed on a stick, one letter each (an ola),
// a cloth banner on two sticks, a chalk slate, a heart or star cut-out, a giant foam hand « N°1 ».
// Cost: one canvas atlas and one material per draw (all the placards' faces and the plain colours: the
// coloured parts sample a white corner of the atlas, times their vertex colour), one merged mesh per
// moving part (a dozen draw calls for five placards). Purely visual.
import * as THREE from '../../vendor/three/three.module.min.js';
import { W, hashStr } from '../sim/sim.js';
import { FAN_SPOTS } from '../sim/fans.js';
import { t } from '../i18n/i18n.js';

const S = 1.5; // the crowd's scale (biomes3d.js CK)
const TILT = -0.55; // placards lean back towards the high camera
const SCARVES = ['#e63946', '#3a6fd8', '#f4a300', '#2a9d8f', '#8e44ad', '#ff7aa8', '#2fb35a', '#ff8c42'];
const F_ROUND = '"Baloo 2", "Nunito", "Arial Rounded MT Bold", system-ui, sans-serif';
const F_MARKER = '"Permanent Marker", "Marker Felt", "Comic Sans MS", "Chalkboard SE", cursive';
const F_CHALK = '"Chalkboard SE", "Comic Sans MS", "Segoe Print", cursive';
const F_BLOCK = '"Arial Black", "Arial Narrow", Impact, system-ui, sans-serif';
const AW = 1024; // atlas size
const AH = 1024;

const m4 = new THREE.Matrix4();
const q = new THREE.Quaternion();
const e = new THREE.Euler();
const v3 = new THREE.Vector3();
const s3 = new THREE.Vector3();
const UP = new THREE.Vector3(0, 1, 0);

// unit template geometries (cloned into the merged meshes), shared by every build
const G = {};
function geos() {
  if (G.ball) return G;
  G.ball = new THREE.SphereGeometry(1, 14, 10);
  G.ballLo = new THREE.SphereGeometry(1, 7, 5);
  G.cyl = new THREE.CylinderGeometry(1, 1, 1, 7);
  G.cone = new THREE.ConeGeometry(1, 1, 7);
  G.box = new THREE.BoxGeometry(1, 1, 1);
  G.torus = new THREE.TorusGeometry(1, 0.32, 6, 14);
  G.plane = new THREE.PlaneGeometry(1, 1);
  return G;
}
const ease = (t) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));

// ── atlas: one canvas per draw, cells packed on shelves; a white corner for the plain colours ──
class Atlas {
  constructor() {
    this.c = document.createElement('canvas');
    this.c.width = AW;
    this.c.height = AH;
    this.ctx = this.c.getContext('2d');
    this.ctx.fillStyle = '#ffffff';
    this.ctx.fillRect(0, 0, 8, 8);
    this.x = 12;
    this.y = 0;
    this.row = 12;
  }
  /** A cell of w × h pixels painted by draw(ctx, w, h) (origin at the cell's corner): its uv rect. */
  cell(w, h, draw) {
    w = Math.min(AW, Math.round(w));
    h = Math.round(h);
    if (this.x + w > AW) ((this.x = 0), (this.y += this.row + 4), (this.row = 0));
    if (this.y + h > AH) h = Math.max(8, AH - this.y); // never happens with five placards (1024²)
    const x = this.x,
      y = this.y;
    this.x += w + 4;
    this.row = Math.max(this.row, h);
    const ctx = this.ctx;
    ctx.save();
    ctx.beginPath();
    ctx.rect(x, y, w, h);
    ctx.clip();
    ctx.translate(x, y);
    draw(ctx, w, h);
    ctx.restore();
    return [x / AW, 1 - (y + h) / AH, (x + w) / AW, 1 - y / AH];
  }
  texture() {
    const t = new THREE.CanvasTexture(this.c);
    t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = 4;
    return t;
  }
}
const WHITE_UV = [4 / AW, 1 - 4 / AH];

// ── parts merged into one mesh: position, normal, colour, uv ──
class Part {
  constructor() {
    this.list = []; // { geo (transformed clone), color, uv: null | [u0, v0, u1, v1] }
  }
  put(geo, color, x, y, z, sx, sy = sx, sz = sx, rx = 0, ry = 0, rz = 0, uv = null) {
    q.setFromEuler(e.set(rx, ry, rz, 'YXZ'));
    this.list.push({ geo: geo.clone().applyMatrix4(m4.compose(v3.set(x, y, z), q, s3.set(sx, sy, sz))), color, uv });
  }
  /** A thin cylinder from a to b. */
  stick(color, a, b, r) {
    const d = new THREE.Vector3(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
    const len = d.length();
    q.setFromUnitVectors(UP, d.normalize());
    this.list.push({
      geo: geos()
        .cyl.clone()
        .applyMatrix4(m4.compose(v3.set((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2), q, s3.set(r, len, r))),
      color,
      uv: null,
    });
  }
  /** A face (plane w × h, facing +z) showing the atlas cell uv, at (x, y, z), leaning back by tilt. */
  face(uv, x, y, z, w, h, tilt = TILT, rz = 0, color = '#ffffff', geo = geos().plane) {
    const g = geo.clone();
    q.setFromEuler(e.set(tilt, 0, rz, 'YXZ'));
    g.applyMatrix4(m4.compose(v3.set(x, y, z), q, s3.set(w, h, 1)));
    this.list.push({ geo: g, color, uv });
  }
  build(mat) {
    const pos = [],
      nor = [],
      col = [],
      uvs = [];
    const c = new THREE.Color();
    for (const { geo, color, uv } of this.list) {
      const g = geo.index ? geo.toNonIndexed() : geo;
      g.computeVertexNormals();
      const p = g.attributes.position.array;
      const n = g.attributes.normal.array;
      const u = g.attributes.uv?.array;
      c.set(color);
      for (let i = 0, k = 0; i < p.length; i += 3, k += 2) {
        pos.push(p[i], p[i + 1], p[i + 2]);
        nor.push(n[i], n[i + 1], n[i + 2]);
        col.push(c.r, c.g, c.b);
        if (uv && u) uvs.push(uv[0] + u[k] * (uv[2] - uv[0]), uv[1] + u[k + 1] * (uv[3] - uv[1]));
        else uvs.push(WHITE_UV[0], WHITE_UV[1]);
      }
      g.dispose();
      if (g !== geo) geo.dispose();
    }
    const out = new THREE.BufferGeometry();
    out.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    out.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
    out.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    out.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    const m = new THREE.Mesh(out, mat);
    m.castShadow = true;
    m.receiveShadow = true;
    return m;
  }
}

/** A snowman of the crowd (like biomes3d.js snowfolk, facing +z), arms reaching for the hands. */
function holder(P, x, z, scarf, hands, hat = 0) {
  const g = geos();
  P.put(g.ball, '#f7fbff', x, 5 * S, z, 5.5 * S);
  P.put(g.ball, '#f7fbff', x, 12.5 * S, z, 3.8 * S);
  P.put(g.cone, '#ff7a12', x, 12.6 * S, z + 4.6 * S, 0.7 * S, 3.2 * S, 0.7 * S, Math.PI / 2 - 0.2);
  for (const s of [-1, 1]) P.put(g.ballLo, '#14161c', x + s * 1.3 * S, 13.6 * S, z + 3.3 * S, 0.5 * S);
  P.put(g.torus, scarf, x, 9.6 * S, z, 3.4 * S, 3.4 * S, 3.4 * S, Math.PI / 2);
  if (hat === 0) {
    P.put(g.cyl, '#1d2230', x, 15.6 * S, z, 2.8 * S, 0.8 * S, 2.8 * S);
    P.put(g.cyl, '#1d2230', x, 17.8 * S, z, 2.1 * S, 4 * S, 2.1 * S);
    P.put(g.cyl, scarf, x, 16.3 * S, z, 2.15 * S, 0.9 * S, 2.15 * S);
  } else {
    P.put(g.cone, scarf, x, 17.6 * S, z, 3 * S, 5 * S, 3 * S);
    P.put(g.ballLo, '#ffffff', x, 20.4 * S, z, 1.1 * S);
  }
  const sh = 11 * S;
  hands.forEach((h, k) => {
    const side = h[0] < x ? -1 : 1;
    P.stick('#6a4a2e', [x + side * 4 * S, sh, z], h, 0.55);
    if (k < 2) P.put(g.ballLo, '#6a4a2e', h[0], h[1], h[2], 0.9);
  });
}

// ── text helpers ──
function fit(ctx, str, maxW, size, font, weight = 900) {
  let s = size;
  ctx.font = `${weight} ${s}px ${font}`;
  while (s > 10 && ctx.measureText(str).width > maxW) ctx.font = `${weight} ${(s -= 2)}px ${font}`;
  return s;
}
function heartPath(ctx, cx, cy, r) {
  ctx.beginPath();
  ctx.moveTo(cx, cy + r * 0.95);
  ctx.bezierCurveTo(cx - r * 1.5, cy + r * 0.05, cx - r * 0.95, cy - r * 1.05, cx, cy - r * 0.42);
  ctx.bezierCurveTo(cx + r * 0.95, cy - r * 1.05, cx + r * 1.5, cy + r * 0.05, cx, cy + r * 0.95);
  ctx.closePath();
}
function starPath(ctx, cx, cy, r) {
  ctx.beginPath();
  for (let i = 0; i < 10; i++) {
    const a = -Math.PI / 2 + (i * Math.PI) / 5;
    const rr = i % 2 ? r * 0.48 : r;
    ctx.lineTo(cx + Math.cos(a) * rr, cy + Math.sin(a) * rr);
  }
  ctx.closePath();
}
const prng = (seed) => {
  let s = seed % 2147483647 || 7;
  return () => (s = (s * 16807) % 2147483647) / 2147483647;
};

// ── the seven looks: each returns { parts: [{ mesh part, pivot, anim }], foot: half width } ──
// local frame: x across (the crowd row), z towards the camera, origin on the ground at the spot
const STYLES = {
  // 1. two snowmen hold a big white panel framed in red: « GO BONHOMME! »
  1(A, name, r) {
    const P = new Part();
    const PW = 56,
      PH = 26,
      Y = 41,
      Z = 3;
    const yLow = Y - Math.cos(TILT) * (PH / 2);
    for (const s of [-1, 1]) holder(P, s * 21, -2, SCARVES[(r() * 8) | 0], [[s * 24, yLow + 1, Z - 1]], s > 0 ? 0 : 1);
    P.put(geos().box, '#c9302c', 0, Y, Z - 0.9, PW + 2, PH + 2, 1.2, TILT);
    const uv = A.cell(512, 238, (c, w, h) => {
      c.fillStyle = '#fbfbf7';
      c.fillRect(0, 0, w, h);
      c.strokeStyle = '#d0202e';
      c.lineWidth = 18;
      c.strokeRect(9, 9, w - 18, h - 18);
      c.textAlign = 'center';
      c.textBaseline = 'middle';
      c.fillStyle = '#d0202e';
      if (name) {
        fit(c, t('placard.go'), w * 0.6, 64, F_ROUND);
        c.fillText(t('placard.go'), w / 2, h * 0.3);
        fit(c, t('placard.name', { name }), w * 0.84, 104, F_ROUND);
        c.fillStyle = '#1d3f8f';
        c.fillText(t('placard.name', { name }), w / 2, h * 0.66);
      } else {
        fit(c, t('placard.goGo'), w * 0.8, 130, F_ROUND);
        c.fillText(t('placard.goGo'), w / 2, h * 0.53);
      }
    });
    P.face(uv, 0, Y, Z, PW, PH);
    return { parts: [{ P, anim: (o, t, ph) => (o.position.y = Math.abs(Math.sin(t * 0.004 + ph)) * 1.6) }], foot: 36 };
  },
  // 2. a card nailed on a stick, big black felt pen, a bit crooked: « GO YANN ! »; the stick swings as he hops
  2(A, name, r) {
    const body = new Part();
    const hand = [7, 21, 2];
    holder(body, 0, 0, SCARVES[(r() * 8) | 0], [hand], r() < 0.5 ? 0 : 1);
    const sign = new Part(); // around the hand (pivot)
    sign.stick('#8a6038', [0, -4, 0], [0, 24, 0.4], 0.8);
    const CW = 32,
      CH = 20;
    sign.put(geos().box, '#a8804f', 0, 26, -0.2, CW, CH, 0.9, TILT, 0, -0.07);
    const txt = t('placard.goName', { name });
    const uv = A.cell(320, 200, (c, w, h) => {
      c.fillStyle = '#c9a26a';
      c.fillRect(0, 0, w, h);
      const rr = prng(hashStr(txt));
      for (let i = 0; i < 160; i++) ((c.fillStyle = `rgba(90,60,25,${rr() * 0.16})`), c.fillRect(rr() * w, rr() * h, 2 + rr() * 6, 2));
      c.save();
      c.translate(w / 2, h / 2);
      c.rotate(-0.06);
      c.textAlign = 'center';
      c.textBaseline = 'middle';
      c.fillStyle = '#121212';
      const s = fit(c, t('placard.go'), w * 0.5, 66, F_MARKER, 700);
      c.fillText(t('placard.go'), -w * 0.18, -h * 0.22);
      fit(c, t('placard.name', { name }), w * 0.9, Math.max(s, 70), F_MARKER, 700);
      c.fillText(t('placard.name', { name }), 0, h * 0.2);
      c.restore();
      c.fillStyle = '#555';
      for (const [x, y] of [
        [w * 0.5, h * 0.06],
        [w * 0.5, h * 0.94],
      ])
        (c.beginPath(), c.arc(x, y, 5, 0, 7), c.fill()); // nails
    });
    sign.face(uv, 0, 26, 0.32, CW, CH, TILT, -0.07);
    const hop = (t, ph) => Math.abs(Math.sin(t * 0.007 + ph));
    return {
      parts: [
        { P: body, anim: (o, t, ph) => (o.position.y = hop(t, ph) * 4) },
        { P: sign, at: hand, anim: (o, t, ph) => ((o.position.y = hand[1] + hop(t, ph) * 4), (o.rotation.z = Math.sin(t * 0.007 + ph) * 0.22)) },
      ],
      foot: 18,
    };
  },
  // 3. side by side, one sheet each with a letter of the name (T · H · É · O · !), raised in turn like an ola
  3(A, name, r) {
    const letters = [...name.replace(/[^\p{L}\p{N}]/gu, '')].slice(0, 5);
    if (letters.length < 5) letters.push('!');
    const n = letters.length;
    const GAP = 15;
    const parts = [];
    letters.forEach((ch, k) => {
      const P = new Part();
      const x = (k - (n - 1) / 2) * GAP;
      const z = (k % 2) * -2;
      const Y = 34;
      holder(
        P,
        x,
        z,
        SCARVES[(k * 3 + ((r() * 8) | 0)) % 8],
        [
          [x - 5, Y - 5, z + 2],
          [x + 5, Y - 5, z + 2],
        ],
        k % 2,
      );
      const uv = A.cell(128, 148, (c, w, h) => {
        c.fillStyle = '#ffffff';
        c.fillRect(0, 0, w, h);
        c.strokeStyle = 'rgba(0,0,0,0.12)';
        c.lineWidth = 4;
        c.strokeRect(2, 2, w - 4, h - 4);
        c.textAlign = 'center';
        c.textBaseline = 'middle';
        c.fillStyle = k % 2 ? '#1d58c4' : '#d0202e';
        fit(c, ch, w * 0.9, 128, F_ROUND);
        c.fillText(ch, w / 2, h * 0.56);
      });
      P.face(uv, x, Y, z + 2.6, 13, 15);
      parts.push({
        P,
        anim: (o, t) => {
          // the wave runs along the row, every 2.6 s
          const w = (((t * 0.001 * 1.1 - k * 0.22) % 2.6) + 2.6) % 2.6;
          const up = w < 0.7 ? Math.sin((w / 0.7) * Math.PI) : 0;
          o.position.y = up * 9;
        },
      });
    });
    return { parts, foot: (n * GAP) / 2 + 4 };
  },
  // 4. a cloth banner on two sticks, held by two of the front row, rippling: « FAN CLUB MAMIE »
  4(A, name, r) {
    const P = new Part();
    const X = 30,
      Y0 = 30,
      Y1 = 47;
    for (const s of [-1, 1]) {
      holder(P, s * 27, 0, SCARVES[(r() * 8) | 0], [[s * (X - 1), 22, 2.5]], s > 0 ? 1 : 0);
      P.stick('#7a5634', [s * X, 8, 3], [s * X, Y1 + 3, 3], 0.9);
      P.put(geos().ballLo, '#e8c04a', s * X, Y1 + 3.6, 3, 1.4);
    }
    const uv = A.cell(640, 170, (c, w, h) => {
      c.fillStyle = '#1e4fb0';
      c.fillRect(0, 0, w, h);
      c.fillStyle = '#f4c430';
      c.fillRect(0, 10, w, 8);
      c.fillRect(0, h - 18, w, 8);
      c.textAlign = 'center';
      c.textBaseline = 'middle';
      c.fillStyle = '#ffffff';
      const s = fit(c, t('placard.fanClub', { name }), w * 0.92, 92, F_BLOCK);
      c.fillText(t('placard.fanClub', { name }), w / 2, h / 2 + s * 0.04);
    });
    const cloth = new Part();
    cloth.face(uv, 0, 0, 0, 2 * X, Y1 - Y0, 0, 0, '#ffffff', (G.cloth ||= new THREE.PlaneGeometry(1, 1, 16, 2)));
    return {
      parts: [
        { P, anim: (o, t, ph) => (o.position.y = Math.abs(Math.sin(t * 0.003 + ph)) * 1.2) },
        { P: cloth, at: [0, (Y0 + Y1) / 2, 3], cloth: true, anim: (o, t, ph) => (o.position.y = (Y0 + Y1) / 2 + Math.abs(Math.sin(t * 0.003 + ph)) * 1.2) },
      ],
      foot: 36,
    };
  },
  // 5. a small black slate written in chalk, with a heart: « ♥ BONHOMME »
  5(A, name, r) {
    const P = new Part();
    const Y = 33,
      SW = 28,
      SH = 19;
    holder(
      P,
      0,
      0,
      SCARVES[(r() * 8) | 0],
      [
        [-12, Y - 6, 3],
        [12, Y - 6, 3],
      ],
      r() < 0.5 ? 0 : 1,
    );
    P.put(geos().box, '#8b5a2b', 0, Y, 2.6, SW + 2.4, SH + 2.4, 1.2, TILT);
    const uv = A.cell(300, 204, (c, w, h) => {
      c.fillStyle = '#25302b';
      c.fillRect(0, 0, w, h);
      const rr = prng(hashStr(name) + 5);
      for (let i = 0; i < 40; i++)
        ((c.strokeStyle = `rgba(255,255,255,${0.03 + rr() * 0.05})`),
          (c.lineWidth = 8 + rr() * 20),
          c.beginPath(),
          c.moveTo(rr() * w, rr() * h),
          c.lineTo(rr() * w, rr() * h),
          c.stroke()); // smudges
      c.textAlign = 'center';
      c.textBaseline = 'middle';
      c.fillStyle = 'rgba(250,250,245,0.93)';
      const s = fit(c, name, w * 0.86, 78, F_CHALK, 700);
      c.fillText(name, w / 2, h * 0.66);
      heartPath(c, w / 2, h * 0.27, Math.min(34, s * 0.5));
      c.lineWidth = 7;
      c.strokeStyle = 'rgba(255,140,160,0.95)';
      c.stroke();
    });
    P.face(uv, 0, Y, 3.3, SW, SH);
    return { parts: [{ P, anim: (o, t, ph) => (o.position.y = Math.abs(Math.sin(t * 0.0055 + ph)) * 3) }], foot: 16 };
  },
  // 6. a cut-out card, a red heart or a yellow star, the name on it: « YANN »
  6(A, name, r) {
    const P = new Part();
    const Y = 37,
      SZ = 30;
    const star = hashStr(name) % 2 === 1;
    holder(
      P,
      0,
      0,
      SCARVES[(r() * 8) | 0],
      [
        [-9, Y - 9, 3],
        [9, Y - 9, 3],
      ],
      r() < 0.5 ? 0 : 1,
    );
    const uv = A.cell(256, 256, (c, w, h) => {
      c.clearRect(0, 0, w, h);
      (star ? starPath : heartPath)(c, w / 2, h * (star ? 0.53 : 0.5), w * (star ? 0.49 : 0.4));
      c.fillStyle = star ? '#ffcc1a' : '#e3263a';
      c.fill();
      c.lineWidth = 8;
      c.strokeStyle = star ? '#e09a00' : '#a5121f';
      c.stroke();
      c.textAlign = 'center';
      c.textBaseline = 'middle';
      c.fillStyle = star ? '#7a3c00' : '#ffffff';
      fit(c, name, w * (star ? 0.5 : 0.62), 80, F_ROUND);
      c.fillText(name, w / 2, h * (star ? 0.56 : 0.44));
    });
    P.face(uv, 0, Y, 3.4, SZ, SZ);
    P.face(uv, 0, Y, 2.6, SZ, SZ, TILT, 0, star ? '#b07000' : '#7a0d18'); // its thickness, darker, behind
    return { parts: [{ P, anim: (o, t, ph) => (o.position.y = Math.abs(Math.sin(t * 0.006 + ph)) * 3.5) }], foot: 16 };
  },
  // 7. a giant foam hand, index up « N°1 », the name on the palm: « THÉO N°1 »
  7(A, name, r) {
    const body = new Part();
    const hand = [8, 22, 2];
    holder(body, 0, 0, SCARVES[(r() * 8) | 0], [hand, [-9, 14, 3]], r() < 0.5 ? 0 : 1);
    const foam = new Part();
    const FW = 22,
      FH = 36;
    const blue = r() < 0.5;
    const col = blue ? '#2f6fdf' : '#2fb35a';
    const uv = A.cell(220, 360, (c, w, h) => {
      c.clearRect(0, 0, w, h);
      c.fillStyle = col;
      c.strokeStyle = blue ? '#173f8f' : '#17733a';
      c.lineWidth = 7;
      c.beginPath();
      c.roundRect(w * 0.36, h * 0.03, w * 0.28, h * 0.5, w * 0.14); // index finger
      c.fill();
      c.stroke();
      c.beginPath();
      c.roundRect(w * 0.08, h * 0.38, w * 0.84, h * 0.46, w * 0.2); // fist
      c.fill();
      c.stroke();
      c.fillRect(w * 0.39, h * 0.36, w * 0.22, h * 0.08); // the joint, without the stroke
      for (let i = 1; i < 4; i++)
        ((c.lineWidth = 4), c.beginPath(), c.moveTo(w * 0.1, h * (0.38 + i * 0.07)), c.lineTo(w * 0.3, h * (0.38 + i * 0.07)), c.stroke()); // folded fingers
      c.fillStyle = blue ? '#173f8f' : '#17733a';
      c.fillRect(w * 0.26, h * 0.84, w * 0.48, h * 0.15); // the sleeve
      c.textAlign = 'center';
      c.textBaseline = 'middle';
      c.fillStyle = '#ffffff';
      fit(c, '#1', w * 0.26, 46, F_BLOCK);
      c.save();
      c.translate(w / 2, h * 0.2);
      c.rotate(-Math.PI / 2);
      c.fillText('#1', 0, 0);
      c.restore();
      c.fillStyle = '#ffe14d';
      fit(c, name, w * 0.74, 58, F_BLOCK);
      c.fillText(name, w * 0.55, h * 0.64);
    });
    foam.face(uv, 0, FH / 2 - 4, 0.6, FW, FH, TILT * 0.7);
    foam.face(uv, 0, FH / 2 - 4, -0.4, FW, FH, TILT * 0.7, 0, blue ? '#173f8f' : '#17733a');
    const hop = (t, ph) => Math.abs(Math.sin(t * 0.006 + ph));
    return {
      parts: [
        { P: body, anim: (o, t, ph) => (o.position.y = hop(t, ph) * 3) },
        { P: foam, at: hand, anim: (o, t, ph) => ((o.position.y = hand[1] + hop(t, ph) * 3), (o.rotation.z = -0.15 + Math.sin(t * 0.004 + ph) * 0.25)) },
      ],
      foot: 16,
    };
  },
};

/** World centre of a spot (in the middle of the crowd's three ranks). */
export const spotXZ = (sp) => [sp.side < 0 ? -57 : W + 57, sp.z];

/** The placards of the crowd, renewed when the draw changes (sink / rise, no pop). */
export class FanSigns {
  constructor(kit, scene) {
    geos();
    this.kit = kit;
    this.scene = scene;
    this.root = new THREE.Group();
    scene.add(this.root);
    this.sets = []; // { group, mat, tex, k, dir, items: [{ o, anim, ph, cloth }], holes }
    this.key = null;
  }
  /** The current draw (fans.js list): a new set rises, the old one sinks. */
  set(list, rich) {
    const key = rich ? JSON.stringify(list || []) : '';
    if (key === this.key) return;
    this.key = key;
    for (const s of this.sets) s.dir = -1;
    if (rich && list?.length) this.sets.push(this.#build(list));
  }
  #build(list) {
    const A = new Atlas();
    const group = new THREE.Group();
    const items = [];
    const holes = [];
    const pending = [];
    for (const it of list) {
      const sp = FAN_SPOTS[it.spot];
      const fn = STYLES[it.style];
      if (!sp || !fn) continue;
      const r = prng(hashStr(it.name + '|' + it.style) + 1);
      const d = fn(A, it.name, r);
      const [x, z] = spotXZ(sp);
      const g = new THREE.Group();
      g.position.set(x, 0, z);
      g.rotation.y = -sp.side * 0.22; // a little towards the track
      group.add(g);
      holes.push([x - d.foot - 4, x + d.foot + 4, z - 16, z + 14]);
      pending.push({ g, d, ph: (hashStr(it.name) % 1000) / 160 });
    }
    const tex = A.texture();
    const mat = new THREE.MeshStandardMaterial({ map: tex, vertexColors: true, roughness: 0.8, alphaTest: 0.5, side: THREE.DoubleSide });
    for (const { g, d, ph } of pending) {
      for (const p of d.parts) {
        const mesh = p.P.build(mat);
        if (p.at) mesh.position.set(p.at[0], p.at[1], p.at[2]); // built around its pivot (hand, banner centre)
        g.add(mesh);
        const item = { o: mesh, anim: p.anim, ph };
        if (p.cloth) {
          mesh.castShadow = false;
          item.cloth = mesh.geometry.attributes.position;
          item.base = Float32Array.from(item.cloth.array);
        }
        items.push(item);
      }
    }
    this.root.add(group);
    return { group, mat, tex, k: 0, dir: 1, items, holes };
  }
  /** Where crowd members must not stand (the holders took their place). */
  get holes() {
    return this.sets.flatMap((s) => s.holes);
  }
  update(time, dt, visible) {
    this.root.visible = visible;
    for (const s of this.sets) {
      s.k = Math.max(0, Math.min(1, s.k + (s.dir * dt) / 1400));
      const k = ease(s.k);
      s.group.position.y = -46 * (1 - k); // they come up from (and go down into) the crowd
      s.group.visible = k > 0.01;
      if (!visible) continue;
      for (const it of s.items) {
        it.anim(it.o, time, it.ph);
        if (it.cloth) {
          const a = it.cloth.array;
          const b = it.base;
          for (let i = 0; i < a.length; i += 3) {
            const x = b[i];
            a[i + 2] = b[i + 2] + Math.sin(x * 0.22 - time * 0.006) * 1.6 * Math.min(1, (30 - Math.abs(x)) / 8);
            a[i + 1] = b[i + 1] + Math.sin(x * 0.15 - time * 0.004) * 0.6;
          }
          it.cloth.needsUpdate = true;
        }
      }
    }
    // gone: freed
    for (const s of this.sets.filter((s) => s.dir < 0 && s.k <= 0)) this.#free(s);
  }
  #free(s) {
    this.root.remove(s.group);
    s.group.traverse((o) => o.geometry?.dispose());
    s.tex.dispose();
    s.mat.dispose();
    this.sets.splice(this.sets.indexOf(s), 1);
  }
  dispose() {
    for (const s of [...this.sets]) this.#free(s);
    this.scene.remove(this.root);
  }
}
