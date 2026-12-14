/*
 * Bonhomme: a snowman runner. https://github.com/gre/bonhomme
 * Copyright (C) 2014-2026 @greweb
 *
 * This program is free software: you can redistribute it and/or modify it under the terms of the
 * GNU General Public License as published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version. See LICENSE.
 */

// Pure seeded placement of the flocks of birds pecking on the snow (no DOM, no three.js).
// Deterministic from (seed, chunk), render-only (rules unchanged): the same flocks for everybody.
import { W, CHUNK, ROAD_H, rngInt, hashStr, barExt } from './sim.js';
import { reactifsOf } from './reactives.js';
import { cannonReaches } from './items.js';

export const FLOCK_R = 34; // the birds peck within this radius of the flock's centre
/** Flock sizes: min + floor((max - min + 1) * u^skew), u uniform. Skewed toward small flocks:
 *  small birds mostly 3–8 (median 5), sometimes ~12 (1 in 4), rarely up to 25 (1 in 10 above 19);
 *  crows mostly 2–4, rarely up to 10. */
export const FLOCK_SIZE = { birds: { min: 3, max: 25, skew: 3 }, crows: { min: 2, max: 10, skew: 3 } };
const sizeOf = ({ min, max, skew }, u) => Math.min(max, min + Math.floor((max - min + 1) * u ** skew));
const CLEAR = FLOCK_R + 16; // free snow around the centre (the birds walk a little past FLOCK_R)

/** How often this village tries a flock: chance per chunk (50 m), 0.5 to 0.9. Most chunks have no free
 *  open snow (roads, map pieces, cannons' fire), so it comes to a flock every 250 to 550 m. */
export function flockDensity(seed) {
  return 0.5 + 0.4 * rngInt(hashStr(`flocks|${seed}`))();
}

/** The flock of chunk c, or null: { id, x, z, n, species, seed }. `near(k)` gives chunk k (the map
 *  pieces of the chunks around can reach into this one), `boxes` the merchants' zones [x0, y0, x1, y1]. */
export function flockOf(seed, c, near = () => null, boxes = []) {
  if (!c || c.i < 3 || c.type === 'carrefour') return null; // not by the start (its crowd), nor on a crossing
  const r = rngInt(hashStr(`flock|${seed}|${c.i}`));
  if (r() >= flockDensity(seed)) return null;
  if ((c.hazards || []).some((h) => h.kind === 'sun' || h.kind === 'dog' || h.kind === 'ufo')) return null;
  const zones = [c.zone, near(c.i - 1)?.zone, near(c.i + 1)?.zone].filter(Boolean);
  const reacts = reactifsOf(seed, c);
  // what lies near the chunk's edges counts too: the chunk itself and the ones below and above
  const cs = [c, near(c.i - 1), near(c.i + 1)].filter(Boolean);
  const all = (key) => cs.flatMap((k) => k[key] || []);
  const [roads, hazards, barriers, pickups, rocks] = ['roads', 'hazards', 'barriers', 'pickups', 'rocks'].map(all);
  const guns = all('spawners').filter((sp) => sp.kind !== 'car');
  const y0 = -c.i * CHUNK;
  const free = (x, y) => {
    const d = CLEAR;
    if (roads.some((rd) => y > rd.y - d && y < rd.y + ROAD_H + d)) return false;
    if (zones.some((z) => y > z.y0 - d && y < z.y1 + d)) return false;
    if (hazards.some((h) => h.y != null && Math.abs(h.y - y) < (h.h || 60) / 2 + d)) return false;
    for (const b of barriers) {
      const [ex, ey] = barExt(b);
      if (Math.abs(b.x - x) < ex + d && Math.abs(b.y - y) < ey + d) return false;
    }
    // nor where the snowballs and fireballs fly (cannons of this chunk and of the ones around)
    const box = [x - d, y - d, x + d, y + d];
    // (a turning cannon sprays all around, its shots thinning out with the distance: not within 35 m of one)
    if (guns.some((sp) => (sp.rot ? Math.hypot(sp.x - x, sp.y - y) < d + 300 : cannonReaches(sp, box, true)))) return false;
    if (pickups.some((it) => Math.abs(it.x - x) < d && Math.abs(it.y - y) < d)) return false;
    if (rocks.some((o) => Math.abs(o.x - x) < o.r + d && Math.abs(o.y - y) < o.r + d)) return false;
    if (reacts.some((o) => Math.abs(o.x - x) < d && Math.abs(o.z - y) < d)) return false;
    if (boxes.some(([bx0, by0, bx1, by1]) => x > bx0 - d && x < bx1 + d && y > by0 - d && y < by1 + d)) return false;
    return true;
  };
  for (let t = 0; t < 24; t++) {
    const x = CLEAR + r() * (W - 2 * CLEAR);
    const y = y0 + CLEAR + r() * (CHUNK - 2 * CLEAR);
    if (!free(x, y)) continue;
    const u = r();
    const species = u < 0.55 ? 0 : u < 0.8 ? 1 : 2;
    const n = sizeOf(species === 2 ? FLOCK_SIZE.crows : FLOCK_SIZE.birds, r());
    return { id: `${c.i}:flock`, x: Math.round(x), z: Math.round(y), n, species, seed: (r() * 1e9) >>> 0 };
  }
  return null;
}
