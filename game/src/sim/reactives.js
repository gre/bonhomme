/*
 * Bonhomme: a snowman runner. https://github.com/gre/bonhomme
 * Copyright (C) 2014-2026 @greweb
 *
 * This program is free software: you can redistribute it and/or modify it under the terms of the
 * GNU General Public License as published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version. See LICENSE.
 */

// Pure seeded placement of B3 passing-reaction decor objects (no DOM, no three.js).
// Deterministic from (seed, chunk), never overlaps roads, zones, hazards, or cannons.
import { W, CHUNK, ROAD_H, rngInt, hashStr } from './sim.js';

/** Pure placement of reactive decor props for chunk c (render-only, rules unchanged).
 *  Returns [{ id, kind, x, z, side, seed, extra? }]. */
export function reactifsOf(seed, c) {
  if (!c) return [];
  if (c.i < 1) return [];
  const r = rngInt(hashStr(`decor-reactifs|${seed}|${c.i}`));
  const out = [];
  const y0 = -c.i * CHUNK;
  const z = c.zone;
  const busyY = (yy, pad = 28) =>
    c.roads.some((rd) => yy > rd.y - pad && yy < rd.y + ROAD_H + pad) ||
    (z && yy > z.y0 - pad && yy < z.y1 + pad) ||
    (c.hazards || []).some((h) => h.h && yy > h.y - h.h / 2 - pad && yy < h.y + h.h / 2 + pad) ||
    c.spawners.some((sp) => sp.kind !== 'car' && Math.abs(sp.y - yy) < pad + 20);
  const add = (kind, x, zz, side, extra = null) => {
    out.push({ id: `${c.i}:${kind}:${out.length}`, kind, x: Math.round(x), z: Math.round(zz), side, seed: (r() * 1e9) >>> 0, extra });
  };

  // 1) Cônes qui basculent: along road edges (off-lane)
  if (c.roads.length && r() < 0.55) {
    const rd = c.roads[Math.floor(r() * c.roads.length)];
    const side = r() < 0.5 ? -1 : 1;
    const x = side < 0 ? 18 + r() * 24 : W - 18 - r() * 24;
    const zz = rd.y + (r() < 0.5 ? -8 : ROAD_H + 8);
    if (!c.spawners.some((sp) => sp.kind !== 'car' && Math.hypot(sp.x - x, sp.y - zz) < 42)) {
      add('cone', x, zz, side);
      if (r() < 0.5) add('cone', x + (side < 0 ? 14 : -14), zz, side);
    }
  }

  // 2) Glaçons qui tombent + 7) Linge qui sèche + 4) Carillon: in village zones
  if (z?.kind === 'village') {
    const houses = (z.solids || []).filter((o) => o.kind === 'house');
    for (const h of houses) {
      if (r() < 0.45) add('icicle', h.x + (r() - 0.5) * (h.w * 0.6), h.y + h.h / 2 + 6, 0, { roofY: 28 });
    }
    if (houses.length >= 2 && r() < 0.65) {
      const a = houses[0];
      const b = houses.find((h) => h !== a && Math.abs(h.y - a.y) < 35 && Math.abs(h.x - a.x) < 160);
      if (b) add('laundry', (a.x + b.x) / 2, (a.y + b.y) / 2 + a.h / 2 + 8, 0, { span: Math.abs(b.x - a.x) - a.w * 0.5 });
    }
    if (r() < 0.5) {
      const side = r() < 0.5 ? -1 : 1;
      add('chime', side < 0 ? -18 : W + 18, (z.y0 + z.y1) / 2, side);
    }
  }

  // 3) Sapin poudré: small snow-laden pine along track edge (clear of roads/zones/hazards)
  if (r() < 0.45) {
    const side = r() < 0.5 ? -1 : 1;
    for (let t = 0; t < 6; t++) {
      const zz = y0 + 50 + r() * (CHUNK - 100);
      if (busyY(zz, 34)) continue;
      add('powderpine', side < 0 ? -16 : W + 16, zz, side);
      break;
    }
  }

  // 4) Carillon in forest edges
  if (z?.kind === 'forest' && r() < 0.55) {
    const side = r() < 0.5 ? -1 : 1;
    add('chime', side < 0 ? -20 : W + 20, (z.y0 + z.y1) / 2, side);
  }

  // 5) Gift pile at the foot of a forest pine (very rare: feedback #110, task #173)
  if (z?.kind === 'forest' && r() < 0.25) {
    const trees = (z.solids || []).filter((o) => o.kind === 'tree');
    if (trees.length) {
      const start = Math.floor(r() * trees.length);
      const count = 2 + Math.floor(r() * 3); // 2 to 4 gifts nestled together
      for (let k = 0; k < trees.length; k++) {
        if (placeGiftPile(add, r, c, trees[(start + k) % trees.length], count)) break;
      }
    }
  }

  // 6) Ballons: cluster tied to a post off-track
  if ((c.i === 1 || z?.kind === 'village' || r() < 0.25) && !busyY(y0 + CHUNK * 0.5, 34)) {
    const side = r() < 0.5 ? -1 : 1;
    const zz = z?.kind === 'village' ? z.y1 + 14 : y0 + CHUNK * 0.5;
    if (!busyY(zz, 24)) add('balloons', side < 0 ? -24 : W + 24, zz, side);
  }

  return out;
}

/** Place a small pile of 2–4 matte pushable gifts nestled at the foot of a pine tree. */
function placeGiftPile(add, r, c, tree, count) {
  const trees = (c.zone?.solids || []).filter((o) => o.kind === 'tree');
  // Favor the camera-facing side (+z) and steer away from the track edges
  let baseAng = Math.PI * (0.28 + r() * 0.44);
  if (tree.x < 64) baseAng = Math.PI * (0.18 + r() * 0.25);
  else if (tree.x > W - 64) baseAng = Math.PI * (0.57 + r() * 0.25);

  const placed = [];
  for (let k = 0; k < count; k++) {
    const ang = baseAng + (k - (count - 1) / 2) * 0.38 + (r() - 0.5) * 0.14;
    const dist = tree.r + 8 + (k % 2) * 4.5 + r() * 3;
    const gx = Math.round(tree.x + Math.cos(ang) * dist);
    const gz = Math.round(tree.y + Math.sin(ang) * dist);
    if (gx < 18 || gx > W - 18) continue;
    if (trees.some((o) => o !== tree && Math.hypot(o.x - gx, o.y - gz) < o.r + 12)) continue;
    if ((c.pickups || []).some((p) => Math.hypot(p.x - gx, p.y - gz) < 22)) continue;
    if ((c.barriers || []).some((b) => Math.hypot(b.x - gx, b.y - gz) < 24)) continue;
    if (placed.some((p) => Math.hypot(p.x - gx, p.z - gz) < 8)) continue;
    placed.push({
      x: gx,
      z: gz,
      extra: {
        treeId: tree.id,
        scale: +(0.78 + r() * 0.4).toFixed(2),
        rot: +(r() * Math.PI * 2).toFixed(2),
        color: Math.floor(r() * 4),
      },
    });
  }
  if (placed.length < 2) return false;
  for (const p of placed) add('pushgift', p.x, p.z, 0, p.extra);
  return true;
}
