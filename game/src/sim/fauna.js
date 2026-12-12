/*
 * Bonhomme: a snowman runner. https://github.com/gre/bonhomme
 * Copyright (C) 2014-2026 @greweb
 *
 * This program is free software: you can redistribute it and/or modify it under the terms of the
 * GNU General Public License as published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version. See LICENSE.
 */

// Pure seeded placement of B2 living fauna & outside elves (no DOM, no three.js).
// Deterministic from (seed, chunk), render-only (rules unchanged), never overlaps pickups/hazards.
import { W, CHUNK, ROAD_H, rngInt, hashStr, riverEdges } from './sim.js';

/** Pure placement of animals and outside elves for chunk c.
 *  Returns [{ id, kind, x, z, side, seed, extra }]. */
export function fauneOf(seed, c) {
  if (!c) return [];
  if (c.i < 1) return [];
  const r = rngInt(hashStr(`decor-faune|${seed}|${c.i}`));
  const out = [];
  const y0 = -c.i * CHUNK;
  const z = c.zone;
  const busyY = (yy, pad = 28) =>
    c.roads.some((rd) => yy > rd.y - pad && yy < rd.y + ROAD_H + pad) ||
    (z && yy > z.y0 - pad && yy < z.y1 + pad) ||
    (c.hazards || []).some((h) => h.h && yy > h.y - h.h / 2 - pad && yy < h.y + h.h / 2 + pad);
  const add = (kind, x, zz, side, extra = null) => {
    out.push({
      id: `${c.i}:${kind}:${out.length}`,
      kind,
      x: Math.round(x),
      z: Math.round(zz),
      side,
      seed: (r() * 1e9) >>> 0,
      extra,
    });
  };

  // 1) Mésanges: 3–4 birds pecking near off-track firs, or occasionally perched on a fence
  const fence = (c.barriers || []).find((b) => b.kind === 'fence' && !b.a && b.w >= 48);
  if (fence && r() < 0.25) {
    const count = 3 + (r() < 0.45 ? 1 : 0);
    const birds = [];
    for (let i = 0; i < count; i++) {
      birds.push({
        dx: Math.round((i - (count - 1) / 2) * 10 + (r() - 0.5) * 3),
        dz: 0,
        onFence: true,
      });
    }
    add('mesange', fence.x, fence.y, fence.x < W / 2 ? -1 : 1, { birds, onFence: true });
  } else if (c.i === 1 || z?.kind === 'forest' || r() < 0.42) {
    const side = r() < 0.5 ? -1 : 1;
    for (let t = 0; t < 6; t++) {
      const zz = y0 + 55 + r() * (CHUNK - 110);
      if (busyY(zz, 30) && z?.kind !== 'forest') continue;
      const x = side < 0 ? -24 - r() * 26 : W + 24 + r() * 26;
      const count = 3 + (r() < 0.45 ? 1 : 0);
      const birds = [];
      for (let i = 0; i < count; i++) {
        birds.push({
          dx: Math.round((r() - 0.5) * 20),
          dz: Math.round((r() - 0.5) * 20),
          onFence: false,
        });
      }
      add('mesange', x, zz, side, { birds, onFence: false });
      break;
    }
  }

  // 2) Renard: rare, off-track in forest (or very rarely off-track on open snow)
  const foxProb = z?.kind === 'forest' ? 0.24 : c.i >= 3 ? 0.045 : 0;
  if (r() < foxProb) {
    const side = r() < 0.5 ? -1 : 1;
    const x = side < 0 ? -42 - r() * 24 : W + 42 + r() * 24;
    const zMid = z?.kind === 'forest' ? (z.y0 + z.y1) / 2 : y0 + CHUNK * (0.35 + r() * 0.3);
    if (z?.kind === 'forest' || !busyY(zMid, 44)) {
      const span = 38 + Math.round(r() * 22);
      add('renard', x, zMid, side, { z0: Math.round(zMid - span), z1: Math.round(zMid + span) });
    }
  }

  // 3) Chat: in villages, perched on a window ledge or a low wall
  if (z?.kind === 'village' && r() < 0.85) {
    const houses = (z.solids || []).filter((o) => o.kind === 'house');
    if (houses.length && r() < 0.7) {
      const h = houses[Math.floor(r() * houses.length)];
      const x = h.x + (r() - 0.5) * h.w * 0.35;
      add('chat', x, h.y + h.h / 2 + 2, x < W / 2 ? -1 : 1, {
        perch: 'ledge',
        ledgeY: 12,
        coat: Math.floor(r() * 3),
      });
    } else {
      const side = r() < 0.5 ? -1 : 1;
      add('chat', side < 0 ? -16 : W + 16, (z.y0 + z.y1) / 2, side, {
        perch: 'wall',
        ledgeY: 7.5,
        coat: Math.floor(r() * 3),
      });
    }
  }

  // 4) Canards: on open water of rivers and lakes
  if (z?.kind === 'river') {
    const bridges = z.bridges || [];
    const ducks = [];
    for (let t = 0; t < 16 && ducks.length < 3; t++) {
      const x = 32 + r() * (W - 64);
      if (bridges.some((b) => Math.abs(x - b.x) < (b.w || 46) * 0.7 + 16)) continue;
      const [ya, yb] = z.shape ? riverEdges(z, x) : [z.y0, z.y1];
      const pad = Math.min(10, (yb - ya) * 0.25);
      const zz = ya + pad + r() * Math.max(4, yb - ya - 2 * pad);
      ducks.push({ dx: Math.round(x - W / 2), dz: Math.round(zz - (z.y0 + z.y1) / 2), male: ducks.length === 0 || r() < 0.45 });
    }
    if (ducks.length) {
      add('canard', W / 2, (z.y0 + z.y1) / 2, 0, { ducks, water: 'river', y0: z.y0, y1: z.y1 });
    }
  } else if (z?.kind === 'lake' && r() < 0.75) {
    const side = r() < 0.5 ? -1 : 1;
    const x = side < 0 ? 34 + r() * 26 : W - 34 - r() * 26;
    const zz = z.y0 + 36 + r() * Math.max(20, z.y1 - z.y0 - 72);
    const count = 2 + (r() < 0.4 ? 1 : 0);
    const ducks = [];
    for (let i = 0; i < count; i++) {
      ducks.push({ dx: Math.round((r() - 0.5) * 22), dz: Math.round((r() - 0.5) * 18), male: i === 0 });
    }
    add('canard', x, zz, side, { ducks, water: 'lake', y0: z.y0, y1: z.y1 });
  }

  // 5) Lutins hors de l'atelier: around workshops and rarely elsewhere off-track
  const elfProb = z?.kind === 'workshop' ? 1 : c.i >= 2 ? 0.14 : 0;
  if (r() < elfProb) {
    const side = r() < 0.5 ? -1 : 1;
    const zz = z?.kind === 'workshop' ? (r() < 0.5 ? z.y1 + 24 : z.y0 - 24) : y0 + 80 + r() * (CHUNK - 160);
    if (z?.kind === 'workshop' || !busyY(zz, 34)) {
      const x = side < 0 ? -34 - r() * 22 : W + 34 + r() * 22;
      const carry = r() < 0.52;
      if (carry) {
        add('lutins_cadeau', x, zz, side, {
          suitA: r() < 0.5 ? '#2f9e44' : '#d62828',
          suitB: r() < 0.5 ? '#1c7c54' : '#d62828',
          dir: r() < 0.5 ? 1 : -1,
        });
      } else {
        add('lutin_sapin', x, zz, side, {
          suit: r() < 0.5 ? '#2f9e44' : '#d62828',
        });
      }
    }
  }

  return out;
}
