/*
 * Bonhomme: a snowman runner. https://github.com/gre/bonhomme
 * Copyright (C) 2014-2026 @greweb
 *
 * This program is free software: you can redistribute it and/or modify it under the terms of the
 * GNU General Public License as published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version. See LICENSE.
 */

// decorative rocks (Kanban #174, feedback #111 then « plus souvent, en amas, des zones
// rocheuses »): groups of rocks just outside the field in most chunks, and here and there a rocky
// stretch of a few chunks where the field's sides turn into a dense field of blocks and screes, with one
// dominant look, fading in and out over a chunk or two. Four looks:
//   A rounded snow-capped pebbles (open snow), B faceted alpine granite (forests, rocky stretches),
//   C small stones, sometimes a little cairn (villages, lake shores), D dark half-buried basalt (lava,
//   river banks).
// Five forms of group: 'amas' (a block and smaller ones around), 'gros' (a big outcrop, further out),
// 'eboulis' (a scree: many small stones in a long fan, along the field), 'ligne' (a row of rocks along
// the field's edge) and 'rive' (an 'amas' on a shore, just beside a river, a lake, the lava).
// Purely visual: no collision, never changes the simulation. Placement comes from the village seed (same
// for everybody), never from Math.random. No three.js here (tested in node); rochers3d.js draws them into
// the chunk's merged decor mesh (decor3d.js, no extra draw call).
import { W, CHUNK, ROAD_H, rngInt, hashStr } from './sim.js';
import { ROND } from './crossroads.js';

export const ROCK_STYLES = ['A', 'B', 'C', 'D'];
export const ROCK_FORMS = ['amas', 'gros', 'eboulis', 'ligne', 'rive'];

/** Weights [A, B, C, D] per zone kind of the chunk (no zone: open snow). */
const WEIGHTS = {
  none: [6, 2, 3, 1],
  forest: [2, 6, 2, 1],
  lava: [0, 3, 1, 7],
  river: [4, 1, 3, 3],
  lake: [4, 1, 4, 1],
  village: [3, 1, 5, 0],
  workshop: [2, 4, 2, 1],
  carrefour: [3, 4, 2, 1],
  train: [2, 3, 2, 3],
  sled: [5, 3, 1, 1],
};
/** Map pieces that fill the whole width (water, ice, rails, lava, the workshop's floor): no rock in their
 *  band, but their shores get a group ('rive'). The others (forest, sled run, village, crossing) leave the
 *  sides free. */
const WIDE = new Set(['lake', 'river', 'train', 'lava', 'workshop']);
const SHORE = new Set(['lake', 'river', 'lava']);

// rocky stretches: one chance per block of ZONE_LEN chunks, a core of 2 to 4 chunks, fading over 1.6 chunks
const ZONE_LEN = 6;
const ZONE_ON = 0.42;
const ZONE_STYLE = [2, 6, 0, 3]; // dominant look of a stretch: mostly granite, sometimes basalt or pebbles

export function weightsOf(kind) {
  return WEIGHTS[kind] || WEIGHTS.none;
}

function pickW(r, w, list = ROCK_STYLES) {
  let t = r() * w.reduce((a, b) => a + b, 0);
  for (let k = 0; k < w.length; k++) if ((t -= w[k]) < 0) return list[k];
  return list[0];
}

// rules ≥ 45 (Kanban #183, rochers-piste.js): about one rocky stretch in two, from chunk TRACK_FROM, also
// lays solid rocks on the field (its own random stream: the stretches themselves do not move)
const TRACK_ON = 0.5;
const TRACK_FROM = 6;

/** How rocky chunk i is: { v: 0 (calm) … 1 (rocky stretch), style: its dominant look }. i may be
 *  fractional (a world y / CHUNK: rochers-piste.js follows the density along the field). With `track`:
 *  only the stretches that also have rocks on the field (rules ≥ 45), else v = 0. */
export function rockyAt(seed, i, track = false) {
  let best = { v: 0, style: null };
  if (i < 2) return best;
  const k0 = Math.floor(i / ZONE_LEN);
  for (let k = k0 - 1; k <= k0 + 1; k++) {
    if (k < 0) continue;
    const r = rngInt(hashStr(`rochers-zone|${seed}|${k}`));
    if (r() > ZONE_ON) continue;
    const centre = k * ZONE_LEN + 1 + r() * (ZONE_LEN - 2);
    const core = 1 + r() * 1.2;
    const style = pickW(r, ZONE_STYLE);
    if (track && (centre < TRACK_FROM || rngInt(hashStr(`rochers-piste|${seed}|${k}`))() > TRACK_ON)) continue;
    const d = Math.abs(i - centre);
    const v = d <= core ? 1 : Math.max(0, 1 - (d - core) / 1.6);
    const vi = Math.min(v, (i - 1) * 0.5); // just above the start: it fades in too
    if (vi > best.v) best = { v: +vi.toFixed(2), style };
  }
  return best;
}

/** Size of the rocks in world units per unit of a group's scale (rochers3d.js): the pines are 15 to 30
 *  wide, the field 320, the camera sees about 450 on each side: smaller rocks read as specks. */
export const ROCK_K = 2.2;

/** Half extents (x across, z along the field) of a group of scale s. */
function extents(form, style, s, r) {
  const k = s * ROCK_K;
  if (form === 'gros') return [30 * k, 24 * k];
  if (form === 'eboulis') return [(14 + r() * 8) * k, (40 + r() * 30) * s * 1.6];
  if (form === 'ligne') return [9 * k, (30 + r() * 26) * s * 1.5];
  return style === 'D' ? [24 * k, 16 * k] : [20 * k, 14 * k];
}

/** Is (x, z) on (or right beside) a road of a crossing (carrefour3d.js crossBlocks, without three.js)? */
function onCrossing(zone, x, z, pad) {
  if (zone.type === 'rond' && Math.hypot(x - zone.cx, z - zone.cy) < ROND.ro + pad + 20) return true;
  return (zone.roads || []).some((rd) => rd.path?.dist2 && rd.path.dist2(x, z) < (rd.hw + pad + 22) ** 2);
}

/** Rock groups of chunk c: [{ style, form, x, z, s (scale), seed, cairn, foot: [x0, x1, z0, z1] }].
 *  Out of the field (both sides), never on a road, a hazard's path, next to a cannon, on a map piece that
 *  fills the width (its shores are fine), on a crossing's roads, nor on a footprint of `taken` (other decor
 *  props, signs, milestones). */
export function rochersOf(seed, c, taken = []) {
  if (c.i < 1) return [];
  const r = rngInt(hashStr(`rochers|${seed}|${c.i}`));
  const y0 = -c.i * CHUNK;
  const kind = c.zone?.kind || 'none';
  const village = kind === 'village';
  const rocky = rockyAt(seed, c.i);
  const v = village ? rocky.v * 0.4 : rocky.v; // houses: a quieter rocky stretch
  const dom = kind === 'lava' ? 'D' : rocky.style;
  const w = weightsOf(kind).slice();
  if (v > 0 && dom) w[ROCK_STYLES.indexOf(dom)] += 16 * v;
  const bands = c.roads.map((rd) => [rd.y - 22, rd.y + ROAD_H + 22]);
  if (c.zone && WIDE.has(kind)) bands.push([c.zone.y0 - 16, c.zone.y1 + 16]);
  for (const h of c.hazards || []) if (h.h) bands.push([h.y - h.h / 2 - 30, h.y + h.h / 2 + 30]);
  for (const sp of c.spawners) if (sp.kind !== 'car') bands.push([sp.y - 26, sp.y + 26]); // the cannons stand in the field: only their own row
  const cross = kind === 'carrefour' ? c.zone : null;
  // how many groups: one to three in most chunks (a calm one now and then), up to a dozen in a stretch
  const calm = v === 0 && r() < 0.12;
  let want = calm ? 0 : 1 + (r() < 0.6 ? 1 : 0) + (r() < 0.25 ? 1 : 0) + Math.round(v * (9 + r() * 5));
  const shores = c.zone && SHORE.has(kind) ? [c.zone.y0 - 16, c.zone.y1 + 16] : [];
  if (shores.length) want = Math.max(want, 2);
  // the free stretches of the chunk along z (between roads, hazards, cannons' rows, wide map pieces)
  let free = [[y0 + 6, y0 + CHUNK - 6]];
  for (const [a, b] of bands)
    free = free.flatMap(([p, q]) =>
      b <= p || a >= q
        ? [[p, q]]
        : [
            [p, a],
            [b, q],
          ].filter(([u, v]) => v - u > 24),
    );
  const out = [];
  let side = r() < 0.5 ? -1 : 1;
  for (let g = 0; g < want && free.length; g++, side = r() < 0.6 ? -side : side) {
    const shore = g < shores.length && r() < 0.85 ? shores[g] : null;
    const form = shore != null ? 'rive' : pickW(r, village ? [5, 0, 0, 2] : [5, 0.6 + 3.4 * v, 0.6 + 4 * v, 1 + v], ['amas', 'gros', 'eboulis', 'ligne']);
    let style = form === 'eboulis' && dom && r() < 0.8 ? dom : pickW(r, w);
    if (form === 'gros' && style === 'C') style = dom || 'B'; // an outcrop is granite, basalt or a big pebble
    const s0 = form === 'gros' ? 0.9 + r() * 0.45 : 0.75 + 0.2 * v + r() * (0.35 + 0.25 * v);
    const [hw0, hd0] = extents(form, style, s0, r);
    const total = free.reduce((n, [p, q]) => n + q - p, 0);
    for (let t = 0; t < 30; t++) {
      // a free stretch (the longer, the likelier), the group shrunk to fit it if needed
      let pick = r() * total;
      const [p, q] = free.find(([u, v]) => (pick -= v - u) < 0) || free[free.length - 1];
      const room = (q - p) / 2 - 4;
      let [s, hw, hd] = [s0, hw0, hd0];
      if (shore == null && hd > room) {
        const k = room / hd;
        if (form === 'eboulis' || form === 'ligne') {
          if (room < 24) continue;
          hd = room; // a shorter scree or row
        } else {
          if (k < 0.55) continue;
          [s, hw, hd] = [s * k, hw * k, hd * k]; // a smaller group
        }
      }
      s = +s.toFixed(2);
      hw = Math.round(hw);
      hd = Math.round(hd);
      let z;
      if (shore != null) z = Math.round(shore < c.zone.y0 ? shore - hd - r() * 20 : shore + hd + r() * 20);
      else z = Math.round(p + 4 + hd + r() * Math.max(0, q - p - 8 - 2 * hd));
      if (z - hd < y0 + 4 || z + hd > y0 + CHUNK - 4) continue;
      // distance from the field's edge (the edge ropes stand at -9 / W + 9): a row hugs the edge, an
      // outcrop stands back, the rest anywhere in the first 130 to 250 (further in a rocky stretch)
      const near = form === 'ligne' ? 16 + r() * 22 : form === 'gros' ? 50 + r() * 170 : 18 + r() * (110 + 120 * v);
      const d = (village ? Math.max(near, 34) : near) + hw;
      const x = Math.round(side < 0 ? -d : W + d);
      if (bands.some(([a, b]) => z + hd > a && z - hd < b)) continue;
      if (
        cross &&
        [
          [x, z],
          [x - hw, z - hd],
          [x + hw, z - hd],
          [x - hw, z + hd],
          [x + hw, z + hd],
        ].some(([px, pz]) => onCrossing(cross, px, pz, 4))
      )
        continue;
      const f = [x - hw - 4, x + hw + 4, z - hd - 4, z + hd + 4];
      if ([...taken, ...out.map((o) => o.foot)].some((o) => f[0] < o[1] && f[1] > o[0] && f[2] < o[3] && f[3] > o[2])) continue;
      out.push({ style, form, x, z, s, hw, hd, seed: Math.floor(r() * 1e9), cairn: style === 'C' && form === 'amas' && r() < 0.3, foot: f });
      break;
    }
  }
  return out;
}
