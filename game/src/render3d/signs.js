/*
 * Bonhomme: a snowman runner. https://github.com/gre/bonhomme
 * Copyright (C) 2014-2026 @greweb
 *
 * This program is free software: you can redistribute it and/or modify it under the terms of the
 * GNU General Public License as published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version. See LICENSE.
 */

// painted signs of the 3D view.
// · TownSign: the « Bienvenue à … » sign at the start (rules ≥ 13), on the two solid posts of the
//   simulation (TOWN_SIGN in sim.js). Four looks — French town sign, ski-resort wooden board, town
//   sign with a « jumelée avec Pôle Nord » plate, gingerbread between candy canes — one per village,
//   picked from its name (the same for everybody that day).
// · Decoration signs (decor3d.js places them, out of the field): a chalet arch or a banner between
//   two firs at a village entrance, a wrought-iron shop sign, a wooden signpost by a road, a
//   fairground marquee at the workshop, two snowmen holding a placard beside the cheering crowd.
// Purely visual. Static parts are merged per material (shared materials cached in the kit); the
// canvas faces own their material and texture (userData.own: disposed with the chunk).
import * as THREE from '../../vendor/three/three.module.min.js';
import { InstancedMesh } from './instanced.js';
import { hashStr } from '../sim/sim.js';
import { layoutName, fitSize } from '../sim/placards.js';
import { std } from './renderer.js';
import { mergeStatic, mergeStaticSteps, drain } from './models.js';
import { t, num } from '../i18n/i18n.js';

const PI = Math.PI;

const add = (parent, geo, mat, x, y, z, sx, sy = sx, sz = sx, shadow = true) => {
  const m = new THREE.Mesh(geo, mat);
  m.position.set(x, y, z);
  m.scale.set(sx, sy, sz);
  m.castShadow = shadow;
  m.receiveShadow = true;
  parent.add(m);
  return m;
};
const V = (x, y, z) => new THREE.Vector3(x, y, z);
/** A cylinder (or box) from a to b. */
function rod(parent, geo, mat, a, b, r) {
  const d = new THREE.Vector3().subVectors(b, a);
  const m = add(parent, geo, mat, (a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2, r, d.length(), r);
  m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), d.normalize());
  return m;
}
/** Deterministic noise for the textures. */
function prng(seed = 7) {
  let s = seed;
  return () => (s = (s * 16807) % 2147483647) / 2147483647;
}
/** Shared plain material (cached in the kit, never disposed). */
function mat(kit, color, o = {}) {
  kit.panMats ||= new Map();
  const key = color + JSON.stringify(o);
  if (!kit.panMats.has(key)) kit.panMats.set(key, std(color, o));
  return kit.panMats.get(key);
}
/** Own geometries the kit shares (never disposed). */
function shared(kit) {
  kit.panGeo ||= {
    torusHook: new THREE.TorusGeometry(1, 0.4, 10, 20, PI),
    torus: new THREE.TorusGeometry(1, 0.32, 8, 20),
    icicle: new THREE.ConeGeometry(1, 1, 5).rotateX(PI),
    curl: (kit.panCurls = new Map()),
  };
  return kit.panGeo;
}
/** Disposes what a sign owns (merged geometries, canvas faces), never the kit's shared things. */
export function disposeSign(root, kit) {
  const keep = new Set([...Object.values(kit.geo), ...Object.values(shared(kit))]);
  root.traverse((o) => {
    if (o.isInstancedMesh) o.dispose();
    if (o.geometry && !keep.has(o.geometry)) o.geometry.dispose();
    if (o.material?.userData?.own) (o.material.map?.dispose(), o.material.dispose());
  });
}

// ── shapes and canvas faces ────────────────────────────────────────────────
function roundRect(w, h, r) {
  const s = new THREE.Shape();
  const x = -w / 2,
    y = -h / 2;
  s.moveTo(x + r, y);
  s.lineTo(x + w - r, y);
  s.quadraticCurveTo(x + w, y, x + w, y + r);
  s.lineTo(x + w, y + h - r);
  s.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  s.lineTo(x + r, y + h);
  s.quadraticCurveTo(x, y + h, x, y + h - r);
  s.lineTo(x, y + r);
  s.quadraticCurveTo(x, y, x + r, y);
  return s;
}
function arrowShape(len, h, dir) {
  const t = h * 0.55;
  const s = new THREE.Shape();
  const pts = [
    [-len / 2, -h / 2],
    [len / 2 - t, -h / 2],
    [len / 2, 0],
    [len / 2 - t, h / 2],
    [-len / 2, h / 2],
    [-len / 2 + h * 0.18, 0],
  ];
  pts.forEach(([x, y], i) => (i ? s.lineTo(x * dir, y) : s.moveTo(x * dir, y)));
  s.closePath();
  return s;
}
function shieldShape(w, h) {
  const s = new THREE.Shape();
  const x0 = -w / 2,
    x1 = w / 2,
    y0 = -h / 2,
    y1 = h / 2 - h * 0.22;
  s.moveTo(x0 + 4, y0);
  s.lineTo(x1 - 4, y0);
  s.quadraticCurveTo(x1, y0, x1, y0 + 4);
  s.lineTo(x1, y1);
  s.bezierCurveTo(x1 - w * 0.1, y1, x1 - w * 0.12, h / 2, x1 - w * 0.25, h / 2);
  s.bezierCurveTo(x1 - w * 0.4, h / 2, w * 0.05, y1, 0, h / 2);
  s.bezierCurveTo(-w * 0.05, y1, x0 + w * 0.4, h / 2, x0 + w * 0.25, h / 2);
  s.bezierCurveTo(x0 + w * 0.12, h / 2, x0 + w * 0.1, y1, x0, y1);
  s.lineTo(x0, y0 + 4);
  s.quadraticCurveTo(x0, y0, x0 + 4, y0);
  return s;
}
function marqueeShape(w, h, bump) {
  const s = new THREE.Shape();
  const x0 = -w / 2,
    x1 = w / 2,
    y0 = -h / 2,
    y1 = h / 2 - bump;
  s.moveTo(x0 + 3, y0);
  s.lineTo(x1 - 3, y0);
  s.quadraticCurveTo(x1, y0, x1, y0 + 3);
  s.lineTo(x1, y1);
  s.lineTo(w * 0.3, y1);
  s.bezierCurveTo(w * 0.22, h / 2 + bump * 0.1, -w * 0.22, h / 2 + bump * 0.1, -w * 0.3, y1);
  s.lineTo(x0, y1);
  s.lineTo(x0, y0 + 3);
  s.quadraticCurveTo(x0, y0, x0 + 3, y0);
  return s;
}
function shapeFaceGeo(shape) {
  const g = new THREE.ShapeGeometry(shape, 24);
  g.computeBoundingBox();
  const b = g.boundingBox;
  const p = g.attributes.position,
    uv = g.attributes.uv;
  for (let i = 0; i < p.count; i++) uv.setXY(i, (p.getX(i) - b.min.x) / (b.max.x - b.min.x), (p.getY(i) - b.min.y) / (b.max.y - b.min.y));
  return { geo: g, w: b.max.x - b.min.x, h: b.max.y - b.min.y };
}
function shapeBack(shape, depth) {
  return new THREE.ExtrudeGeometry(shape, { depth, bevelEnabled: false, curveSegments: 12 }).translate(0, 0, -depth);
}
/** A canvas-textured face (plane w×h or the given geometry); its material and texture are its own. */
/** Painted faces of the decoration signs, by name and look: a sign seen again (the same village, the
 *  same signpost) reuses its canvas instead of painting it again (a few, they are big). */
const painted = new Map();
const PAINTED_MAX = 8;
function canvasFace(geo, w, h, { px = 1024, mat: o = {} } = {}) {
  const c = document.createElement('canvas');
  c.width = px;
  c.height = Math.max(16, Math.round((px * h) / w));
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  const m = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.6, ...o });
  m.userData.own = true;
  const mesh = new THREE.Mesh(geo || new THREE.PlaneGeometry(w, h), m);
  mesh.receiveShadow = true;
  return {
    mesh,
    draw(fn, key) {
      const it = this.paint(function* (ctx, CW, CH) {
        fn(ctx, CW, CH);
      }, key);
      while (!it.next().done);
    },
    /** Paints the face in steps (`fn`: a generator, each yield ends a step: the build jobs, jobs.js);
     *  `key` (decoration signs): the canvas is kept for the next sign with that key. */
    *paint(fn, key) {
      const k = key && `${key}|${c.width}x${c.height}`;
      const done = k && painted.get(k);
      if (done) {
        painted.delete(k);
        painted.set(k, done); // most recent last
        tex.image = done;
        tex.needsUpdate = true;
        return;
      }
      const ctx = c.getContext('2d');
      ctx.clearRect(0, 0, c.width, c.height);
      ctx.save();
      yield* fn(ctx, c.width, c.height);
      ctx.restore();
      tex.needsUpdate = true;
      if (k) {
        painted.set(k, c);
        if (painted.size > PAINTED_MAX) painted.delete(painted.keys().next().value);
      }
    },
  };
}
function tilted(parent, x, y, z, tilt) {
  const g = new THREE.Group();
  g.position.set(x, y, z);
  g.rotation.x = tilt;
  parent.add(g);
  return g;
}
const footSnow = (root, kit, x, z = 0, s = 1) => add(root, kit.geo.sphereLo, kit.snowSmooth, x, 0, z, 6 * s, 2.6 * s, 5.5 * s, false);
function icicles(parent, kit, x0, x1, y, z, seed = 5) {
  kit.panIce ||= new THREE.MeshStandardMaterial({
    color: 0xdff4ff,
    roughness: 0.08,
    metalness: 0.1,
    emissive: 0x6fc4ff,
    emissiveIntensity: 0.35,
    transparent: true,
    opacity: 0.9,
  });
  const r = prng(seed);
  for (let x = x0; x < x1; x += 5 + r() * 6) {
    const l = 2.5 + r() * 5;
    add(parent, shared(kit).icicle, kit.panIce, x, y - l / 2, z, 0.9, l, 0.9, false);
  }
}
/** Red-and-white stripes (candy cane, fairground pole). */
function stripeMat(kit, rx, ry, red = '#d61f2c') {
  kit.panStripes ||= new Map();
  const key = `${rx}|${ry}|${red}`;
  if (!kit.panStripes.has(key)) {
    const c = document.createElement('canvas');
    c.width = c.height = 64;
    const x = c.getContext('2d');
    x.fillStyle = '#fffaf2';
    x.fillRect(0, 0, 64, 64);
    x.fillStyle = red;
    for (let i = -2; i < 4; i++) {
      x.beginPath();
      x.moveTo(i * 32, 64);
      x.lineTo(i * 32 + 14, 64);
      x.lineTo(i * 32 + 46, 0);
      x.lineTo(i * 32 + 32, 0);
      x.fill();
    }
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.repeat.set(rx, ry);
    kit.panStripes.set(key, new THREE.MeshStandardMaterial({ map: t, roughness: 0.25 }));
  }
  return kit.panStripes.get(key);
}

// ── text helpers ───────────────────────────────────────────────────────────
const F_SIGN = '"Arial Narrow", "Liberation Sans Narrow", "Roboto Condensed", Arial, sans-serif';
const F_ROUND = '"Baloo 2", "Nunito", "Nunito Sans", system-ui, sans-serif';
const F_SERIF = 'Georgia, "DejaVu Serif", serif';
/** The largest font size from maxS down (to minS) at which `str` fits in maxW: what a scan one pixel at
 *  a time finds (the width grows with the size), but from an estimate, in a few measures instead of up
 *  to a hundred (12 ms for one sign on a Mac). Leaves ctx.font at that size. */
function fitFont(ctx, str, maxW, maxS, weight, fam, minS = 14) {
  const s = fitSize(str, maxW, maxS, (t, z) => ((ctx.font = `${weight} ${z}px ${fam}`), ctx.measureText(t).width), minS);
  ctx.font = `${weight} ${s}px ${fam}`;
  return s;
}
/** A name in a box: one line, or two at a '\n', else at the hyphen (else the space) nearest the middle
 *  when one line would be too small (« SAINT-MARTIN- / DE-BELLEVILLE »). A list of variants: the first
 *  that stays legible (pancartes.js, layoutName). paint(str, x, y) draws a line. */
function nameBox(ctx, name, cx, cy, maxW, maxS, weight, fam, paint = (s, x, y) => ctx.fillText(s, x, y)) {
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const L = layoutName(name, maxW, maxS, (t, z) => ((ctx.font = `${weight} ${z}px ${fam}`), ctx.measureText(t).width));
  const s = L.size;
  ctx.font = `${weight} ${s}px ${fam}`;
  if (L.lines.length === 2) {
    paint(L.lines[0], cx, cy - s * 0.5);
    paint(L.lines[1], cx, cy + s * 0.52);
  } else paint(L.lines[0], cx, cy);
  return s;
}
const shadowed = (ctx, fill, shade, dx, dy) => (s, x, y) => {
  ctx.fillStyle = shade;
  ctx.fillText(s, x + dx, y + dy);
  ctx.fillStyle = fill;
  ctx.fillText(s, x, y);
};
const outlined = (ctx, fill, stroke, lw) => (s, x, y) => {
  ctx.lineJoin = 'round';
  ctx.strokeStyle = stroke;
  ctx.lineWidth = lw;
  ctx.strokeText(s, x, y);
  ctx.fillStyle = fill;
  ctx.fillText(s, x, y);
};
function woodPlanks(ctx, W, H, n, colors, seed = 3, gap = '#3b2414') {
  const r = prng(seed);
  for (let i = 0; i < n; i++) {
    const y0 = (i * H) / n,
      h = H / n;
    ctx.fillStyle = colors[i % colors.length];
    ctx.fillRect(0, y0, W, h);
    for (let k = 0; k < 22; k++) {
      ctx.strokeStyle = `rgba(${r() < 0.5 ? '60,34,16' : '230,190,140'},${0.08 + r() * 0.18})`;
      ctx.lineWidth = 1 + r() * 2.5;
      const yy = y0 + 4 + r() * (h - 8),
        ph = r() * 9;
      ctx.beginPath();
      ctx.moveTo(0, yy);
      for (let x = 0; x <= W; x += 24) ctx.lineTo(x, yy + Math.sin(x * 0.01 + ph) * 3);
      ctx.stroke();
    }
    if (r() < 0.8) {
      const kx = 40 + r() * (W - 80),
        ky = y0 + h * (0.3 + r() * 0.4);
      ctx.fillStyle = 'rgba(70,38,16,0.5)';
      ctx.beginPath();
      ctx.ellipse(kx, ky, 12 + r() * 10, 5 + r() * 3, 0, 0, PI * 2);
      ctx.fill();
    }
    ctx.fillStyle = gap;
    ctx.fillRect(0, y0, W, Math.max(3, H * 0.008));
  }
}
function mountain(ctx, x, y, s, rock, snow) {
  ctx.fillStyle = rock;
  ctx.beginPath();
  ctx.moveTo(x - s, y);
  ctx.lineTo(x - s * 0.25, y - s * 0.95);
  ctx.lineTo(x + s * 0.1, y - s * 0.5);
  ctx.lineTo(x + s * 0.45, y - s * 0.8);
  ctx.lineTo(x + s, y);
  ctx.fill();
  ctx.fillStyle = snow;
  ctx.beginPath();
  ctx.moveTo(x - s * 0.55, y - s * 0.55);
  ctx.lineTo(x - s * 0.25, y - s * 0.95);
  ctx.lineTo(x + s * 0.02, y - s * 0.6);
  ctx.lineTo(x - s * 0.2, y - s * 0.68);
  ctx.fill();
}
function snowflake(ctx, x, y, r, color, lw) {
  ctx.strokeStyle = color;
  ctx.lineWidth = lw;
  ctx.lineCap = 'round';
  for (let i = 0; i < 3; i++) {
    const a = (i * PI) / 3;
    ctx.beginPath();
    ctx.moveTo(x - Math.cos(a) * r, y - Math.sin(a) * r);
    ctx.lineTo(x + Math.cos(a) * r, y + Math.sin(a) * r);
    ctx.stroke();
  }
}
function rrPath(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}
/** Real French « entrée d'agglomération » face. */
function drawFrenchSign(ctx, CW, CH, w) {
  ctx.fillStyle = '#f7f7f4';
  ctx.fillRect(0, 0, CW, CH);
  ctx.strokeStyle = '#d0141e';
  ctx.lineWidth = CW * 0.033;
  rrPath(ctx, CW * 0.033, CW * 0.033, CW - CW * 0.066, CH - CW * 0.066, CW * 0.045);
  ctx.stroke();
  ctx.fillStyle = '#121212';
  const s = nameBox(ctx, w.name, CW / 2, w.sub ? CH / 2 - CH * 0.08 : CH / 2 + 6, CW - 230, CH * 0.36, 700, F_SIGN);
  if (w.sub) {
    ctx.font = `700 ${Math.round(CH * 0.18)}px ${F_SIGN}`;
    ctx.fillText(w.sub, CW / 2, CH / 2 + s * 0.5 + 30);
  }
}

// ── the town sign at the start ─────────────────────────────────────────────
// Bigger than the posts' gap (about 1.4× the first one), raised, leaning back towards the high
// camera. The posts stop under the lower edge of the panel (no post through it); the panel is set
// back so that they stand within a few units of the solid posts of the simulation.
const TS = { SW: 124, Y: 110, TILT: -0.85, POST_Z: 4 };
/** Panel group of the town sign: lower edge just in front of the posts. */
function townPanel(root, SH) {
  const zLow = Math.sin(-TS.TILT) * (SH / 2);
  const yLow = TS.Y - Math.cos(-TS.TILT) * (SH / 2);
  const panel = tilted(root, 0, TS.Y, TS.POST_Z + 1.4 - zLow, TS.TILT);
  return { panel, yLow };
}

function townActuel(kit, H, plate = false) {
  const g = kit.geo;
  const root = new THREE.Group();
  const SW = TS.SW,
    SH = SW * 0.45;
  const { panel, yLow } = townPanel(root, SH);
  const post = mat(kit, '#8d949e', { roughness: 0.45, metalness: 0.6 });
  const metal = mat(kit, '#dfe3e8', { roughness: 0.5, metalness: 0.3 });
  for (const sx of [-H, H]) {
    add(root, g.cyl, post, sx, (yLow - 0.6) / 2, TS.POST_Z, 2.8, yLow - 0.6, 2.8);
    footSnow(root, kit, sx, TS.POST_Z, 1);
  }
  add(panel, g.box, metal, 0, 0, -0.9, SW, SH, 1.6);
  add(panel, g.sphere, kit.snowSmooth, 0, SH / 2 + 1, -0.9, SW / 2 - 1, 3, 3.2);
  const main = canvasFace(null, SW, SH);
  main.mesh.position.z = 0.1;
  panel.add(main.mesh);
  const faces = [main.mesh];
  let sub = null;
  if (plate) {
    // the plate hangs under the sign, between the posts
    const PW = 86,
      PH = 28,
      GAP = 2;
    const py = -SH / 2 - GAP - PH / 2;
    add(panel, g.box, metal, 0, py, -0.9, PW, PH, 1.4);
    for (const x of [-PW * 0.32, PW * 0.32]) add(panel, g.box, post, x, -SH / 2 - GAP / 2, -1.8, 3, GAP + 5, 0.7);
    sub = canvasFace(null, PW, PH, { px: 768 });
    sub.mesh.position.set(0, py, 0.1);
    panel.add(sub.mesh);
    faces.push(sub.mesh);
  }
  mergeStatic(root, new Set(faces));
  return {
    root,
    setText(w) {
      main.draw((ctx, CW, CH) => drawFrenchSign(ctx, CW, CH, w));
      sub?.draw((ctx, CW, CH) => {
        ctx.fillStyle = '#f7f7f4';
        ctx.fillRect(0, 0, CW, CH);
        ctx.fillStyle = '#1f4fa3';
        rrPath(ctx, 14, 14, CW - 28, CH - 28, 22);
        ctx.fill();
        // a candy-striped North Pole on the left, a ring of stars on the right
        const px = CW * 0.1;
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(px - 12, CH * 0.24, 24, CH * 0.56);
        ctx.fillStyle = '#d6202e';
        for (let y = CH * 0.24; y < CH * 0.78; y += 26) ctx.fillRect(px - 12, y, 24, 12);
        ctx.fillStyle = '#ffd23f';
        ctx.beginPath();
        ctx.arc(px, CH * 0.22, 14, 0, PI * 2);
        ctx.fill();
        for (let i = 0; i < 12; i++) {
          const a = (i / 12) * PI * 2;
          ctx.beginPath();
          ctx.arc(CW * 0.9 + Math.cos(a) * 46, CH / 2 + Math.sin(a) * 46, 6, 0, PI * 2);
          ctx.fill();
        }
        ctx.fillStyle = '#ffffff';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.font = `700 ${Math.round(CH * 0.24)}px ${F_SIGN}`;
        ctx.fillText(t(w.race ? 'sign.goodLuck' : 'sign.twinned'), CW / 2, CH * 0.31);
        ctx.font = `700 ${Math.round(CH * 0.42)}px ${F_SIGN}`;
        ctx.fillText(t(w.race ? 'sign.everyone' : 'sign.northPole'), CW / 2, CH * 0.66);
      });
    },
  };
}

function townBois(kit, H) {
  const g = kit.geo;
  const root = new THREE.Group();
  const SW = TS.SW - 6,
    SH = 54;
  const { panel, yLow } = townPanel(root, SH);
  const log = mat(kit, '#7a4f2c', { roughness: 0.92 });
  const plank = mat(kit, '#5e3a20', { roughness: 0.9 });
  for (const sx of [-H, H]) {
    add(root, g.cyl, log, sx, (yLow - 0.6) / 2, TS.POST_Z, 3.4, yLow - 0.6, 3.4);
    footSnow(root, kit, sx, TS.POST_Z, 1.1);
  }
  // the board, framed by two logs that rise above it (in its plane: nothing goes through it)
  for (let i = 0; i < 4; i++) add(panel, g.box, plank, 0, -SH / 2 + SH / 8 + (i * SH) / 4, -1.6, SW, SH / 4 - 0.3, 3);
  for (const s of [-1, 1]) {
    add(panel, g.cyl, log, s * (SW / 2 + 3), 4, -1.6, 3.6, SH + 16, 3.6);
    add(panel, g.sphereLo, kit.snowSmooth, s * (SW / 2 + 3), SH / 2 + 12.5, -1.6, 4.2, 2.4, 4.2, false);
  }
  add(panel, g.sphere, kit.snowSmooth, 0, SH / 2 + 0.6, -1.6, SW / 2 + 0.5, 3.4, 3);
  const face = canvasFace(null, SW, SH, { mat: { roughness: 0.85 } });
  face.mesh.position.z = 0.06;
  panel.add(face.mesh);
  mergeStatic(root, new Set([face.mesh]));
  return {
    root,
    setText(w) {
      face.draw((ctx, CW, CH) => {
        woodPlanks(ctx, CW, CH, 4, ['#8d5b33', '#7f512d', '#93613a', '#86562f']);
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        const cream = '#fff4de',
          dark = 'rgba(30,14,4,0.85)';
        if (w.top) ((ctx.font = `italic 700 ${Math.round(CH * 0.15)}px ${F_SERIF}`), shadowed(ctx, cream, dark, 3, 4)(w.top, CW / 2, CH * 0.17));
        nameBox(ctx, w.name, CW / 2, w.top ? CH * 0.5 : CH / 2, CW * 0.9, CH * 0.38, 800, F_ROUND, shadowed(ctx, cream, dark, 4, 6));
        if (w.sub) {
          ctx.font = `700 ${Math.round(CH * 0.13)}px ${F_ROUND}`;
          const tw = ctx.measureText(w.sub).width;
          mountain(ctx, CW / 2 - tw / 2 - 46, CH * 0.87, 32, 'rgba(255,244,222,0.9)', '#ffffff');
          shadowed(ctx, cream, dark, 3, 4)(w.sub, CW / 2 + 14, CH * 0.83);
        }
      });
    },
  };
}

function townSucre(kit, H) {
  const g = kit.geo;
  const root = new THREE.Group();
  const SW = TS.SW - 14,
    SH = 54;
  const { panel, yLow } = townPanel(root, SH);
  const cane = stripeMat(kit, 1, 10);
  const hookM = stripeMat(kit, 5, 1);
  for (const sx of [-H, H]) {
    add(root, g.cyl, cane, sx, (yLow - 0.6) / 2, TS.POST_Z, 3, yLow - 0.6, 3);
    footSnow(root, kit, sx, TS.POST_Z, 1.1);
  }
  // two candy canes stand beside the board (in its plane), hooks curling outwards
  const HR = 7.5,
    CR = 3;
  for (const s of [-1, 1]) {
    const x = s * (SW / 2 + 5);
    add(panel, g.cyl, cane, x, 2, -1.5, CR, SH + 18, CR);
    const hook = add(panel, shared(kit).torusHook, hookM, x + s * HR, SH / 2 + 11, -1.5, HR);
    if (s < 0) hook.rotation.y = PI;
  }
  add(panel, shapeBack(roundRect(SW, SH, 10), 3.5), mat(kit, '#9a5a26', { roughness: 0.8 }), 0, 0, 0, 1);
  const f = shapeFaceGeo(roundRect(SW, SH, 10));
  const face = canvasFace(f.geo, f.w, f.h, { mat: { roughness: 0.7 } });
  face.mesh.position.z = 0.06;
  panel.add(face.mesh);
  add(panel, g.sphere, mat(kit, '#ffffff', { roughness: 0.35 }), 0, SH / 2 - 0.5, -1, SW / 2 - 5, 3.2, 2.8);
  const GUM = ['#e63946', '#3ddc97', '#ffd23f', '#4cc9f0'];
  [
    [-1, 1],
    [1, 1],
    [-1, -1],
    [1, -1],
  ].forEach(([a, b], i) =>
    add(
      panel,
      g.sphere,
      mat(kit, GUM[i], { roughness: 0.15, emissive: GUM[i], emissiveIntensity: 0.15 }),
      a * (SW / 2 - 6.5),
      b * (SH / 2 - 6.5),
      1.4,
      3,
      3,
      2,
    ),
  );
  mergeStatic(root, new Set([face.mesh]));
  return {
    root,
    setText(w) {
      face.draw((ctx, CW, CH) => {
        const gr = ctx.createRadialGradient(CW / 2, CH / 2, 60, CW / 2, CH / 2, CW * 0.6);
        gr.addColorStop(0, '#c07a3a');
        gr.addColorStop(1, '#9a5a26');
        ctx.fillStyle = gr;
        ctx.fillRect(0, 0, CW, CH);
        const r = prng(5);
        for (let i = 0; i < 300; i++)
          ((ctx.fillStyle = `rgba(80,40,10,${r() * 0.25})`), ctx.beginPath(), ctx.arc(r() * CW, r() * CH, 2 + r() * 3, 0, PI * 2), ctx.fill());
        // piped icing: a zigzag along the top and the bottom
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 10;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.beginPath();
        const m = 44,
          per = (CW - 2 * m) / 16;
        for (let i = 0; i <= 16; i++) ctx[i ? 'lineTo' : 'moveTo'](m + i * per, m + (i % 2 ? 10 : -4));
        for (let i = 0; i <= 16; i++) ctx[i ? 'lineTo' : 'moveTo'](m + i * per, CH - m + (i % 2 ? -10 : 4));
        ctx.stroke();
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        if (w.top) ((ctx.font = `800 ${Math.round(CH * 0.13)}px ${F_ROUND}`), (ctx.fillStyle = '#ffe7f0'), ctx.fillText(w.top, CW / 2, CH * 0.24));
        nameBox(ctx, w.name, CW / 2, w.top ? CH * 0.53 : CH / 2, CW * 0.82, CH * 0.36, 900, F_ROUND, shadowed(ctx, '#ffffff', 'rgba(60,25,5,0.55)', 3, 5));
        if (w.sub) ((ctx.font = `800 ${Math.round(CH * 0.11)}px ${F_ROUND}`), (ctx.fillStyle = '#ffe7f0'), ctx.fillText(w.sub, CW / 2, CH * 0.79));
      });
    },
  };
}

const TOWN = { actuel: (kit, H) => townActuel(kit, H), bois: townBois, jumelage: (kit, H) => townActuel(kit, H, true), sucre: townSucre };
export const TOWN_LOOKS = Object.keys(TOWN);
/** Look of the town sign of a village: from its name, the same for everybody. */
export const townLookOf = (name) => TOWN_LOOKS[(hashStr('panneau|' + name) >>> 0) % TOWN_LOOKS.length];

/** The town sign: a stable root at the posts; its look is rebuilt when the village changes. */
export class TownSign {
  constructor(kit, scene, spot) {
    this.kit = kit;
    this.half = (spot.x1 - spot.x0) / 2;
    this.root = new THREE.Group();
    this.root.position.set((spot.x0 + spot.x1) / 2, 0, spot.y);
    scene.add(this.root);
    this.key = null;
    this.look = null;
    this.cur = null;
  }
  set(text, alt = 0) {
    const key = text + '|' + alt;
    if (key === this.key) return;
    this.key = key;
    const raw = text;
    const race = raw === 'Course !';
    const look = townLookOf(raw);
    if (look !== this.look) {
      if (this.cur) (this.root.remove(this.cur.root), disposeSign(this.cur.root, this.kit));
      this.cur = TOWN[look](this.kit, this.half);
      this.root.add(this.cur.root);
      this.look = look;
    }
    const leTop = raw.startsWith('Le ') && t('sign.welcomeLe') !== '-' ? t('sign.welcomeLe') : '';
    this.cur.setText({
      race,
      // « Le Mont » in French: « Bienvenue au MONT » (sign.welcomeLe is empty in English: « Welcome to LE MONT »)
      top: race ? '' : leTop ? leTop : t('sign.welcome'),
      name: race ? t('sign.race') : (leTop ? raw.slice(3) : raw).toUpperCase(),
      sub: race || !alt ? '' : t('sign.alt', { alt: num(alt) }),
    });
  }
}

// ── decoration signs (local origin on the ground, facing +z: the camera) ───────────────────────
/** Chalet arch: two timber posts, a little snowy roof, a folk-painted board hanging under the beam. */
function* decoChalet(kit, txt) {
  const g = kit.geo;
  const root = new THREE.Group();
  const H = 40;
  const timber = mat(kit, '#8a5a32', { roughness: 0.9 });
  const dark = mat(kit, '#5b3a20', { roughness: 0.9 });
  const BEAM = 96;
  for (const sx of [-H, H]) {
    add(root, g.box, timber, sx, BEAM / 2, 0, 5, BEAM, 5);
    footSnow(root, kit, sx, 0, 1.2);
    rod(root, g.box, timber, V(sx, BEAM - 16, 0), V(sx - Math.sign(sx) * 13, BEAM - 2, 0), 3);
  }
  add(root, g.box, timber, 0, BEAM + 1.5, 0, 2 * H + 16, 6, 6);
  for (const s of [-1, 1]) {
    const roof = add(root, g.box, dark, 0, BEAM + 7.5, s * 4.6, 2 * H + 22, 1.4, 11.5);
    roof.rotation.x = s * 0.62;
    const snow = add(root, g.box, kit.snowSmooth, 0, BEAM + 8.6, s * 4.9, 2 * H + 22, 1.8, 11, false);
    snow.rotation.x = s * 0.62;
  }
  icicles(root, kit, -H - 9, H + 9, BEAM + 3.6, 9.6, 8);
  const SW = 2 * H - 8,
    SH = 36;
  const hang = tilted(root, 0, BEAM - 2, 6, -0.85);
  for (const x of [-SW * 0.35, SW * 0.35]) add(hang, g.cyl, mat(kit, '#2a2a2e', { metalness: 0.6, roughness: 0.4 }), x, -2.5, 0, 0.45, 5, 0.45);
  const body = new THREE.Group();
  body.position.y = -5 - SH / 2;
  hang.add(body);
  add(body, shapeBack(roundRect(SW, SH, 3), 2), dark, 0, 0, 0, 1);
  const f = shapeFaceGeo(roundRect(SW - 2.4, SH - 2.4, 2.4));
  const face = canvasFace(f.geo, f.w, f.h, { mat: { roughness: 0.8 } });
  face.mesh.position.z = 0.06;
  body.add(face.mesh);
  yield 'forme';
  yield* mergeStaticSteps(root, new Set([face.mesh]));
  yield;
  yield* face.paint(
    function* (ctx, CW, CH) {
      woodPlanks(ctx, CW, CH, 1, ['#e0b57a'], 14, 'rgba(0,0,0,0)');
      ctx.strokeStyle = '#b3242c';
      ctx.lineWidth = 10;
      rrPath(ctx, 26, 26, CW - 52, CH - 52, 24);
      ctx.stroke();
      const flower = (x, y, s) => {
        ctx.fillStyle = '#2f6b45';
        ctx.beginPath();
        ctx.ellipse(x - s * 0.9, y + s * 0.6, s * 0.7, s * 0.3, -0.5, 0, PI * 2);
        ctx.ellipse(x + s * 0.9, y + s * 0.6, s * 0.7, s * 0.3, 0.5, 0, PI * 2);
        ctx.fill();
        ctx.fillStyle = '#b3242c';
        for (let i = 0; i < 5; i++) {
          const a = (i / 5) * PI * 2;
          ctx.beginPath();
          ctx.arc(x + Math.cos(a) * s * 0.45, y + Math.sin(a) * s * 0.45, s * 0.38, 0, PI * 2);
          ctx.fill();
        }
        ctx.fillStyle = '#ffd23f';
        ctx.beginPath();
        ctx.arc(x, y, s * 0.3, 0, PI * 2);
        ctx.fill();
      };
      flower(CW * 0.075, CH * 0.5, 22);
      flower(CW * 0.925, CH * 0.5, 22);
      yield; // the background, then the text
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      if (txt.top) ((ctx.font = `italic 700 ${Math.round(CH * 0.16)}px ${F_SERIF}`), (ctx.fillStyle = '#7a2a18'), ctx.fillText(txt.top, CW / 2, CH * 0.25));
      nameBox(
        ctx,
        txt.name.toUpperCase(),
        CW / 2,
        txt.top ? CH * 0.6 : CH / 2,
        CW * 0.8,
        CH * 0.4,
        900,
        F_ROUND,
        shadowed(ctx, '#3a1606', 'rgba(255,240,210,0.8)', 3, 3),
      );
    },
    'decoChalet|' + JSON.stringify(txt),
  );
  yield 'peinture-chalet';
  return { root, foot: 62 };
}

/** A banner stretched between two small firs, bunting above. */
function* decoBanderole(kit, txt) {
  const g = kit.geo;
  const root = new THREE.Group();
  const H = 38;
  for (const sx of [-H, H]) {
    add(root, g.cyl, kit.wood, sx, 14, 0, 2.6, 28, 2.6);
    [
      [9, 26, 34],
      [7.6, 24, 52],
      [6.2, 22, 70],
      [4.6, 18, 86],
      [3, 12, 98],
    ].forEach(([r, h, y], i) => {
      add(root, g.cone7, i % 2 ? kit.pineB : kit.pineA, sx, y, 0, r, h, r);
      add(root, g.cone7, kit.snowSmooth, sx, y + h * 0.28, 0, r * 0.62, h * 0.42, r * 0.62, false);
    });
    footSnow(root, kit, sx, 0, 1.3);
  }
  const BW = 2 * H - 6,
    BH = 26,
    Y = 68,
    Z = 9;
  const cloth = new THREE.PlaneGeometry(BW, BH, 20, 4);
  const p = cloth.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const u = p.getX(i) / (BW / 2);
    p.setY(i, p.getY(i) - 3.2 * (1 - u * u));
    p.setZ(i, Math.sin(u * 5 + p.getY(i) * 0.1) * 0.6);
  }
  cloth.computeVertexNormals();
  const panel = tilted(root, 0, Y, Z, -0.75);
  const face = canvasFace(cloth, BW, BH, { mat: { roughness: 0.9, side: THREE.DoubleSide, alphaTest: 0.5 } });
  face.mesh.castShadow = true;
  panel.add(face.mesh);
  const rope = mat(kit, '#d9c9a3', { roughness: 1 });
  panel.updateMatrixWorld(true);
  for (const s of [-1, 1])
    for (const yy of [BH / 2 - 1, -BH / 2 + 1]) {
      const a = panel.localToWorld(V(s * (BW / 2 - 0.5), yy, 0));
      rod(root, g.cyl, rope, a, V(s * H, a.y + 2, 0), 0.35);
    }
  const FLAGS = ['#e63946', '#ffd23f', '#3ddc97', '#4cc9f0', '#ff9f1c', '#9b5de5'];
  const tri = (kit.panTriGeo ||= (() => {
    const t = new THREE.BufferGeometry().setFromPoints([V(-1, 0, 0), V(1, 0, 0), V(0, -1.6, 0)]);
    t.computeVertexNormals();
    return t;
  })());
  const n = 11;
  for (let i = 0; i < n; i++) {
    const u = (i + 0.5) / n,
      x = -H + u * 2 * H,
      y = 98 - 6 * Math.sin(u * PI);
    const fl = add(root, tri, mat(kit, FLAGS[i % FLAGS.length], { side: THREE.DoubleSide, roughness: 0.8 }), x, y, 3, 2.6, 2.6, 2.6, false);
    fl.rotation.x = -0.6;
  }
  for (let i = 0; i < 12; i++) {
    const u0 = i / 12,
      u1 = (i + 1) / 12;
    rod(root, g.cyl, rope, V(-H + u0 * 2 * H, 98 - 6 * Math.sin(u0 * PI), 3), V(-H + u1 * 2 * H, 98 - 6 * Math.sin(u1 * PI), 3), 0.25);
  }
  yield 'forme';
  yield* mergeStaticSteps(root, new Set([face.mesh]));
  yield;
  yield* face.paint(
    function* (ctx, CW, CH) {
      const top = CH * 0.04,
        bot = CH * 0.9;
      ctx.fillStyle = '#c81d2c';
      ctx.fillRect(0, top, CW, bot - top);
      const k = 18,
        sw = CW / k;
      for (let i = 0; i < k; i++) (ctx.beginPath(), ctx.arc(sw * (i + 0.5), bot, sw / 2, 0, PI), ctx.fill());
      ctx.strokeStyle = '#ffe08a';
      ctx.lineWidth = 5;
      ctx.setLineDash([16, 10]);
      ctx.strokeRect(22, top + 20, CW - 44, bot - top - 32);
      ctx.setLineDash([]);
      yield; // the background, then the text
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      if (txt.top) ((ctx.font = `800 ${Math.round(CH * 0.15)}px ${F_ROUND}`), (ctx.fillStyle = '#ffe08a'), ctx.fillText(txt.top, CW / 2, CH * 0.24));
      nameBox(ctx, txt.name, CW / 2, txt.top ? CH * 0.56 : CH * 0.47, CW * 0.86, CH * 0.42, 900, F_ROUND, shadowed(ctx, '#ffffff', '#6d0a13', 4, 5));
    },
    'decoBanderole|' + JSON.stringify(txt),
  );
  yield 'peinture-banderole';
  return { root, foot: 52 };
}

/** Wrought-iron frame with a curly crest and an alpine shop sign hanging from it. */
function* decoFerForge(kit, txt) {
  const g = kit.geo;
  const root = new THREE.Group();
  const H = 36;
  const iron = mat(kit, '#1f2024', { roughness: 0.45, metalness: 0.55 });
  const gold = mat(kit, '#d8a93a', { roughness: 0.3, metalness: 0.8 });
  const BAR = 96;
  for (const sx of [-H, H]) {
    add(root, g.cyl, iron, sx, BAR / 2 + 2, 0, 1.6, BAR + 4, 1.6);
    add(root, g.cyl, iron, sx, 2.5, 0, 2.8, 5, 2.8);
    add(root, g.sphere, gold, sx, BAR + 5.5, 0, 2.2);
    footSnow(root, kit, sx);
  }
  const bar = add(root, g.cyl, iron, 0, BAR, 0, 1.3, 2 * H + 6, 1.3);
  bar.rotation.z = PI / 2;
  add(root, g.box, kit.snowSmooth, 0, BAR + 1.4, 0, 2 * H, 1.2, 2.6, false);
  const curls = shared(kit).curl;
  const curl = (r, arc) => {
    const k = r + '|' + arc;
    if (!curls.has(k)) curls.set(k, new THREE.TorusGeometry(r, 0.55, 6, 18, arc));
    return curls.get(k);
  };
  for (const s of [-1, 1]) {
    const c1 = add(root, curl(5, PI * 1.5), iron, s * 6, BAR + 5.2, 0, 1);
    c1.rotation.z = s > 0 ? -PI / 2 : PI;
    const c2 = add(root, curl(3, PI * 1.6), iron, s * 15, BAR + 3.2, 0, 1);
    c2.rotation.z = s > 0 ? PI / 2 : 0;
    const c3 = add(root, curl(6, PI * 0.5), iron, s * (H - 6), BAR - 6, 0, 1);
    c3.rotation.z = s > 0 ? 0 : PI / 2;
  }
  add(root, g.sphere, gold, 0, BAR + 11, 0, 1.6);
  const SW = 2 * H - 6,
    SH = 38;
  const hang = tilted(root, 0, BAR - 1, 0, -0.85);
  for (const x of [-SW * 0.33, SW * 0.33]) add(hang, g.cyl, iron, x, -2, 0, 0.45, 4, 0.45);
  const body = new THREE.Group();
  body.position.y = -4 - SH / 2;
  hang.add(body);
  add(body, shapeBack(shieldShape(SW, SH), 1.4), mat(kit, '#2f5a3a', { roughness: 0.6 }), 0, 0, 0, 1);
  const f = shapeFaceGeo(shieldShape(SW - 3, SH - 3));
  const face = canvasFace(f.geo, f.w, f.h, { mat: { roughness: 0.65 } });
  face.mesh.position.set(0, -0.3, 0.06);
  body.add(face.mesh);
  yield 'forme';
  yield* mergeStaticSteps(root, new Set([face.mesh]));
  yield;
  yield* face.paint(
    function* (ctx, CW, CH) {
      ctx.fillStyle = '#f4e6c6';
      ctx.fillRect(0, 0, CW, CH);
      ctx.strokeStyle = '#c89b2e';
      ctx.lineWidth = 10;
      ctx.strokeRect(24, CH * 0.24, CW - 48, CH * 0.76 - 24);
      const fir = (x, y, s) => {
        ctx.fillStyle = '#2f6b45';
        ctx.beginPath();
        ctx.moveTo(x, y - s);
        ctx.lineTo(x + s * 0.55, y);
        ctx.lineTo(x - s * 0.55, y);
        ctx.fill();
      };
      fir(CW * 0.08, CH * 0.92, 60);
      fir(CW * 0.92, CH * 0.92, 60);
      ctx.fillStyle = '#b3242c';
      ctx.beginPath();
      const hx = CW / 2,
        hy = CH * 0.12,
        hs = 26;
      ctx.moveTo(hx, hy + hs);
      ctx.bezierCurveTo(hx - hs * 2, hy - hs * 0.3, hx - hs * 0.6, hy - hs * 1.4, hx, hy - hs * 0.3);
      ctx.bezierCurveTo(hx + hs * 0.6, hy - hs * 1.4, hx + hs * 2, hy - hs * 0.3, hx, hy + hs);
      ctx.fill();
      yield; // the background, then the text
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      if (txt.top) ((ctx.font = `italic 700 ${Math.round(CH * 0.12)}px ${F_SERIF}`), (ctx.fillStyle = '#2f5a3a'), ctx.fillText(txt.top, CW / 2, CH * 0.37));
      ctx.fillStyle = '#9e1f26';
      nameBox(ctx, txt.name, CW / 2, txt.top ? CH * 0.62 : CH * 0.56, CW * 0.8, CH * 0.3, 800, F_SERIF);
    },
    'decoFerForge|' + JSON.stringify(txt),
  );
  yield 'peinture-ferforge';
  return { root, foot: 46 };
}

/** Wooden signpost: one pole, arrows pointing both ways (texts: [[text, sub, dir, colour, ink], …]). */
function* decoFleches(kit, arrows) {
  const g = kit.geo;
  const root = new THREE.Group();
  const pole = mat(kit, '#7d5431', { roughness: 0.9 });
  const back = mat(kit, '#5b3a1f', { roughness: 0.9 });
  const TILT = -0.8;
  const top = 56 + arrows.length * 15;
  add(root, g.cyl, pole, 0, top / 2, 0, 2.6, top, 2.6);
  add(root, g.cone7, pole, 0, top + 1.5, 0, 2.8, 3, 2.8);
  add(root, g.sphereLo, kit.snowSmooth, 0, top + 1.2, 0, 3.2, 2, 3.2, false);
  footSnow(root, kit, 0, 0, 1.2);
  const faces = [];
  const draws = [];
  arrows.forEach(([text, sub, dir, bg, ink], i) => {
    const len = 54,
      h = 14;
    const zc = 3 + (h / 2) * Math.sin(-TILT) + 0.6; // the whole board in front of the pole
    const grp = tilted(root, dir * (len / 2 - 4), 50 + i * 15, zc, TILT);
    add(grp, shapeBack(arrowShape(len, h, dir), 1.6), back, 0, 0, 0, 1);
    const f = shapeFaceGeo(arrowShape(len - 2, h - 2, dir));
    const face = canvasFace(f.geo, f.w, f.h, { px: 768, mat: { roughness: 0.75 } });
    face.mesh.position.z = 0.06;
    grp.add(face.mesh);
    add(grp, g.sphere, kit.snowSmooth, -dir * h * 0.3, h / 2 + 0.3, -0.8, len / 2 - h * 0.6, 1.6, 1.4, false);
    faces.push(face);
    draws.push(() =>
      face.draw(
        (ctx, CW, CH) => {
          ctx.fillStyle = bg;
          ctx.fillRect(0, 0, CW, CH);
          ctx.fillStyle = ink;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          const cx = CW / 2 - (dir * ((h * 0.55) / len) * CW) / 2; // centred on the body, not the tip
          const s = fitFont(ctx, text, CW * 0.66, CH * (sub ? 0.46 : 0.62), 800, F_ROUND);
          ctx.fillText(text, cx, sub ? CH * 0.36 : CH / 2);
          if (sub) ((ctx.font = `700 ${Math.round(Math.min(s, CH * 0.32))}px ${F_ROUND}`), ctx.fillText(sub, cx, CH * 0.74));
        },
        'fleche|' + JSON.stringify([text, sub, dir, bg, ink]),
      ),
    );
  });
  for (const d of draws) (yield, d(), yield 'peinture-fleches');
  yield 'forme';
  yield* mergeStaticSteps(root, new Set(faces.map((f) => f.mesh)));
  return { root, foot: 58 };
}

/** Fairground marquee: name in real bulbs, a blinking border, on two striped poles. */
function* decoAmpoules(kit, txt) {
  const g = kit.geo;
  const root = new THREE.Group();
  const H = 36,
    SW = 2 * H + 16,
    SH = 44,
    BUMP = 9,
    Y = 82,
    TILT = -0.85;
  const yLow = Y - Math.cos(-TILT) * (SH / 2),
    zLow = Math.sin(-TILT) * (SH / 2);
  const poleMat = stripeMat(kit, 1, 8, '#d6202e');
  const gold = mat(kit, '#e7b53c', { roughness: 0.3, metalness: 0.7 });
  for (const sx of [-H, H]) {
    add(root, g.cyl, poleMat, sx, (yLow - 1) / 2, zLow - 1.4, 2.4, yLow - 1, 2.4);
    add(root, g.cyl, gold, sx, 1.5, zLow - 1.4, 3.6, 3, 3.6);
    footSnow(root, kit, sx, zLow - 1.4);
  }
  const panel = tilted(root, 0, Y, 0, TILT);
  add(panel, shapeBack(marqueeShape(SW, SH, BUMP), 2), mat(kit, '#4a0c18', { roughness: 0.5 }), 0, 0, 0, 1);
  const f = shapeFaceGeo(marqueeShape(SW - 3, SH - 3, BUMP - 0.5));
  const face = canvasFace(f.geo, f.w, f.h, { mat: { roughness: 0.5 } });
  face.mesh.position.set(0, -0.25, 0.06);
  panel.add(face.mesh);
  add(panel, g.sphere, gold, 0, SH / 2 + 1.6, -1, 2.2);
  add(panel, g.sphere, kit.snowSmooth, 0, SH / 2 + 0.4, -1, SW * 0.18, 1.4, 1.6, false);
  for (const s of [-1, 1]) add(panel, g.sphere, kit.snowSmooth, s * SW * 0.4, SH / 2 - BUMP + 0.4, -1, SW * 0.1, 1.2, 1.6, false);
  // bulbs: the border plus the letters of the name (sampled from the text on a grid)
  const NAME_W = SW - 16,
    NAME_H = 15,
    NAME_Y = -3.5,
    PX = 12;
  const pts = [];
  marqueeShape(SW - 5.5, SH - 5.5, BUMP - 1)
    .getSpacedPoints(64)
    .slice(0, -1)
    .forEach((p, i) => pts.push([p.x, p.y - 0.25, i % 2 ? '#ff5a5a' : '#ffe27a', 0.85]));
  // the letters' bulbs, sampled once per name (reading a canvas back is slow: 30-60 ms on a desktop)
  kit.panLetters ||= new Map();
  if (!kit.panLetters.has(String(txt.name))) {
    yield;
    const c = document.createElement('canvas');
    c.width = NAME_W * PX;
    c.height = NAME_H * PX;
    const x = c.getContext('2d', { willReadFrequently: true });
    x.fillStyle = '#fff';
    nameBox(x, txt.name, c.width / 2, c.height / 2, c.width, c.height, 900, F_SIGN);
    const img = x.getImageData(0, 0, c.width, c.height).data;
    const letters = [];
    const STEP = 1.55;
    for (let v = STEP / 2; v < NAME_H; v += STEP)
      for (let u = STEP / 2; u < NAME_W; u += STEP)
        if (img[(Math.floor(v * PX) * c.width + Math.floor(u * PX)) * 4 + 3] > 140) letters.push([u - NAME_W / 2, NAME_Y + NAME_H / 2 - v, '#fff3c0', 0.62]);
    kit.panLetters.set(String(txt.name), letters);
    yield 'lettres';
  }
  pts.push(...kit.panLetters.get(String(txt.name)));
  kit.panBulbGeo ||= new THREE.SphereGeometry(1, 8, 6);
  shared(kit).bulb = kit.panBulbGeo;
  kit.panBulbMat ||= new THREE.MeshBasicMaterial({ color: 0xffffff });
  const bulbs = new InstancedMesh(kit.panBulbGeo, kit.panBulbMat, pts.length);
  const m4 = new THREE.Matrix4(),
    col = new THREE.Color();
  pts.forEach(
    ([px, py, cc, r], i) => (bulbs.setMatrixAt(i, m4.makeScale(r, r, r).setPosition(px, py, 0.6)), bulbs.setColorAt(i, col.set(cc).multiplyScalar(2))),
  );
  bulbs.computeBoundingSphere();
  panel.add(bulbs);
  yield 'forme';
  yield* mergeStaticSteps(root, new Set([face.mesh, bulbs]));
  yield;
  yield* face.paint(
    function* (ctx, CW, CH) {
      const gr = ctx.createLinearGradient(0, 0, 0, CH);
      gr.addColorStop(0, '#8e1a2c');
      gr.addColorStop(1, '#5b0f1c');
      ctx.fillStyle = gr;
      ctx.fillRect(0, 0, CW, CH);
      ctx.strokeStyle = '#e7b53c';
      ctx.lineWidth = 8;
      rrPath(ctx, 62, CH * 0.27, CW - 124, CH * 0.73 - 50, 18);
      ctx.stroke();
      yield; // the background, then the text
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = '#ffd86b';
      ctx.font = `800 ${Math.round(CH * 0.1)}px ${F_ROUND}`;
      ctx.fillText(txt.top || '★ ★ ★', CW / 2, CH * 0.15);
      const s = CW / f.w;
      nameBox(ctx, txt.name, CW / 2, CH / 2 - (NAME_Y - 0.25) * s, NAME_W * s, NAME_H * s, 900, F_SIGN, outlined(ctx, '#ffcf4a', '#3a0610', 10));
      if (txt.sub) ((ctx.font = `800 ${Math.round(CH * 0.085)}px ${F_ROUND}`), (ctx.fillStyle = '#ffd86b'), ctx.fillText(txt.sub, CW / 2, CH * 0.86));
    },
    'decoAmpoules|' + JSON.stringify(txt),
  );
  yield 'peinture-ampoules';
  return { root, foot: 52 };
}

/** A snowman statue facing the camera (big: top hat, small: bobble hat). */
function snowStatue(root, kit, x, big) {
  const g = kit.geo;
  const k = big ? 1.25 : 0.95;
  const r = [9.5 * k, 7 * k, 5.4 * k];
  const y = [r[0] * 0.92, r[0] * 1.75 + r[1] * 0.8, r[0] * 1.75 + r[1] * 1.55 + r[2] * 0.85];
  for (let i = 0; i < 3; i++) add(root, g.sphere, kit.snowSmooth, x, y[i], 0, r[i]);
  const hz = r[2] * 0.92;
  for (const s of [-1, 1]) add(root, g.sphereLo, kit.coal, x + s * r[2] * 0.36, y[2] + r[2] * 0.22, hz * 0.93, 0.75 * k + 0.15);
  const nose = add(root, g.cone, kit.carrot, x, y[2] - r[2] * 0.05, hz + 2.2 * k, 1.1 * k, 5 * k, 1.1 * k);
  nose.rotation.x = PI / 2 - 0.25;
  for (let i = 0; i < 3; i++)
    add(root, g.sphereLo, kit.coal, x, y[1] + r[1] * (0.45 - i * 0.38), r[1] * (0.96 - Math.abs(0.45 - i * 0.38) * 0.25), 0.7 * k + 0.1);
  const red = mat(kit, '#d62839', { roughness: 0.8 });
  if (big) {
    add(root, g.cyl, kit.coal, x, y[2] + r[2] * 0.82, 0, r[2] * 1.15, 1, r[2] * 1.15);
    add(root, g.cyl, kit.coal, x, y[2] + r[2] * 1.45, 0, r[2] * 0.72, r[2] * 1.2, r[2] * 0.72);
    add(root, g.cyl, red, x, y[2] + r[2] * 1.0, 0, r[2] * 0.74, 1.4, r[2] * 0.74);
  } else {
    add(root, g.cone, mat(kit, '#2f7fd6', { roughness: 0.85 }), x, y[2] + r[2] * 1.2, 0, r[2] * 0.9, r[2] * 1.4, r[2] * 0.9);
    add(root, g.sphereLo, kit.snowSmooth, x, y[2] + r[2] * 1.95, 0, 1.6);
  }
  const scarf = add(root, shared(kit).torus, big ? red : mat(kit, '#f4b400', { roughness: 0.8 }), x, y[1] + r[1] * 0.85, 0, r[2] * 1.02);
  scarf.rotation.x = PI / 2;
  return { shoulder: y[1] + r[1] * 0.5, r1: r[1] };
}
/** Two snowmen holding up a hand-painted placard on sticks. */
function* decoBonhommes(kit, txt) {
  const g = kit.geo;
  const root = new THREE.Group();
  const H = 34,
    SW = 2 * H - 4,
    SH = 30,
    Y = 88,
    TILT = -0.8,
    PZ = 7;
  const zc = PZ - Math.sin(-TILT) * (SH / 2) + 1.2;
  const yLow = Y - Math.cos(-TILT) * (SH / 2);
  for (const s of [-1, 1]) {
    const st = snowStatue(root, kit, s * H, s > 0);
    footSnow(root, kit, s * H, 0, 1.6);
    const px = s * (H - 12);
    const handY = st.shoulder + 6;
    rod(root, g.cyl, kit.stick, V(px, handY - 8, PZ), V(px, yLow, PZ), 0.9);
    rod(root, g.cyl, kit.stick, V(s * (H - st.r1 * 0.8), st.shoulder, 1), V(px, handY, PZ), 0.55);
    rod(root, g.cyl, kit.stick, V(s * (H + st.r1 * 0.8), st.shoulder, 1), V(s * (H + st.r1 + 6), st.shoulder + 5, 0), 0.55);
  }
  const panel = tilted(root, 0, Y, zc, TILT);
  add(panel, g.box, mat(kit, '#b98a52', { roughness: 0.95 }), 0, 0, -0.8, SW, SH, 1.4);
  add(panel, g.sphere, kit.snowSmooth, 0, SH / 2 + 0.2, -0.8, SW / 2 - 1, 1.8, 1.4, false);
  const face = canvasFace(null, SW - 1, SH - 1, { mat: { roughness: 0.95 } });
  face.mesh.position.z = 0.06;
  panel.add(face.mesh);
  yield 'forme';
  yield* mergeStaticSteps(root, new Set([face.mesh]));
  yield;
  yield* face.paint(
    function* (ctx, CW, CH) {
      ctx.fillStyle = '#efd3a2';
      ctx.fillRect(0, 0, CW, CH);
      const r = prng(9);
      for (let i = 0; i < 400; i++) ((ctx.fillStyle = `rgba(120,80,30,${r() * 0.12})`), ctx.fillRect(r() * CW, r() * CH, 3 + r() * 8, 2));
      ctx.strokeStyle = '#2b6cc4';
      ctx.lineWidth = 9;
      ctx.setLineDash([26, 14]);
      rrPath(ctx, 26, 26, CW - 52, CH - 52, 30);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.save();
      ctx.translate(CW / 2, CH / 2);
      ctx.rotate(-0.03);
      yield; // the background, then the text
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      nameBox(ctx, txt.name, 0, 0, CW * 0.8, CH * 0.5, 900, F_ROUND, outlined(ctx, '#d0202e', '#ffffff', 10));
      ctx.restore();
      for (const [x, y] of [
        [CW * 0.08, CH * 0.22],
        [CW * 0.92, CH * 0.22],
        [CW * 0.08, CH * 0.78],
        [CW * 0.92, CH * 0.78],
      ])
        snowflake(ctx, x, y, 22, '#2b6cc4', 6);
    },
    'decoBonhommes|' + JSON.stringify(txt),
  );
  yield 'peinture-bonhommes';
  return { root, foot: 52 };
}

const DECO = {
  chalet: decoChalet,
  banderole: decoBanderole,
  'fer-forge': decoFerForge,
  fleches: decoFleches,
  ampoules: decoAmpoules,
  bonhommes: decoBonhommes,
};
export const DECO_SCALE = 1.25; // a little bigger than life: they are seen from far above
/** Builds a decoration sign at (x, z): { root, foot: [x0, x1, z0, z1] }. */
export const buildSignDecor = (...a) => drain(buildSignDecorSteps(...a));
/** The same, in small steps (a generator, for the build jobs: jobs.js). */
export function* buildSignDecorSteps(kit, kind, x, z, txt) {
  const d = yield* DECO[kind](kit, txt);
  d.root.position.set(x, 0, z);
  d.root.scale.setScalar(DECO_SCALE);
  const f = d.foot * DECO_SCALE;
  return { root: d.root, foot: [x - f, x + f, z - 32, z + 32] };
}
