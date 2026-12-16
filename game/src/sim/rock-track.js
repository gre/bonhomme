/*
 * Bonhomme: a snowman runner. https://github.com/gre/bonhomme
 * Copyright (C) 2014-2026 @greweb
 *
 * This program is free software: you can redistribute it and/or modify it under the terms of the
 * GNU General Public License as published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version. See LICENSE.
 */

// rocks on the field (rules ≥ TRACK_ROCK_RULES, Kanban #183): in about one rocky stretch in
// two (rochers.js rockyAt(…, true)), the rocks come onto the field too, solid, and he must go around them.
// They gather in ridges across the field (from one edge, or from edge to edge with one or two gaps),
// clumps (a block and smaller ones around it) and corridors (two rows of stones along the path), so that
// they draw a winding way up, not a random field. The density follows the stretch: it rises over a chunk
// or two, stays, then goes down again.
//
// Always a way through: a winding main path (pathX, the same for every chunk of the seed, so it carries
// on from one chunk to the next) is kept free of rocks, wide enough for a snowman of ROCK_CRUSH_LIFE
// (bigger ones crush the rocks: Sim #collidePlayer); then a grid of the chunk (cells of CELL, every rock,
// barrier and the field's edges blown up by the half size of that snowman) is searched (BFS) from below
// the rocks to above them; if it ever fails (a barrier in the way…), rocks are taken away, nearest to the
// path first, until it opens again (none at all if need be). No rock on a road, a map piece (with a margin),
// a snowplough's or salt spreader's lane, around the dog's kennel, a cannon, a barrier or a pickup; no rock
// in a chunk with a maze of fences, a road crossing, or under the tall bobsleigh of the chunk below.
//
// Pure function of the seed (no Math.random, no Math.sin / cos: the game's own dsin / dcos), the same for
// everybody; generateChunk (sim.js) adds { rocks, rockPath } to the chunk only when there are some, so the
// chunks of older rules, and those without rocks, are unchanged. rochers3d.js draws them into the chunk's
// merged decor mesh (no extra draw call), render.js as plain stones (2D).
import { W, CHUNK, ROAD_H, rngInt, hashStr, barExt, PICKUP_R, dsin, dcos, RULES_DMATH } from './sim.js';
import { rockyAt, weightsOf, ROCK_STYLES } from './rocks.js';

export const TRACK_ROCK_RULES = 45;
/** From this much snow, he is big enough to crush the rocks of the field (rolling over them). */
export const ROCK_CRUSH_LIFE = 400;
/** Snow lost on each rock crushed that way (a few snowflakes stay on the stone). */
export const ROCK_CRUSH_COST = 4;
/** A jump clears the stones up to this radius (not the blocks). */
export const ROCK_HOP_R = 11;
/** Half size of the hit box (Sim: w × 0.25, h × 0.3) of the biggest snowman the rocks must let through,
 *  ROCK_CRUSH_LIFE (≈ 41), with a little margin. */
export const PATH_HB = 44;
/** He never goes nearer the field's edges than half his drawn width (Sim #resize): for that snowman,
 *  50 × (0.6 + ROCK_CRUSH_LIFE / 150) / 2 (sim.js playerSize). */
export const PATH_EDGE = Math.ceil((50 * (0.6 + ROCK_CRUSH_LIFE / 150)) / 2);
const MARGIN = 10; // the main path: this much more room on each side than the box needs
const KNOT = 260; // the main path changes side every KNOT world units
const CELL = 6; // the grid of the search
const MIN_V = 0.15; // no rock below this density
/** From this density (the heart of a stretch, at the middle of the chunk), the chunk has no road nor
 *  snowplough's lane any more (generateChunk): a scree of mountain. */
export const ROCK_CORE = 0.9;
const MAX_ROCKS = 140;

// one knot on the left (92 … 150), the next on the right (170 … 228): it winds
const knotOf = (seed, k) => (k & 1 ? 170 : 92) + Math.floor(rngInt(hashStr(`rochers-chemin|${seed}|${k}`))() * 59);
// (knotOf kept for the seed of the last call: pathX asks the same few knots again and again, a hash each)
const knots = new Map();
let knotSeed;
const knotX = (seed, k) => {
  if (seed !== knotSeed) (knots.clear(), (knotSeed = seed));
  let x = knots.get(k);
  if (x === undefined) {
    if (knots.size >= 4096) knots.clear();
    knots.set(k, (x = knotOf(seed, k)));
  }
  return x;
};

/** x of the middle of the main path at world y (smooth, continuous from one chunk to the next). */
export function pathX(seed, y) {
  const u = -y / KNOT;
  const k = Math.floor(u);
  const f = u - k;
  const a = knotX(seed, k);
  return a + (knotX(seed, k + 1) - a) * f * f * (3 - 2 * f);
}

/** Half width of the main path at y: the box of the snowman, more where the path slants (the box then
 *  needs more room across), and a margin. */
export function pathHalf(seed, y) {
  const s = Math.abs(pathX(seed, y - 4) - pathX(seed, y + 4)) / 8;
  return PATH_HB * (1 + s) + MARGIN;
}

function pickW(r, w) {
  let t = r() * w.reduce((a, b) => a + b, 0);
  for (let k = 0; k < w.length; k++) if ((t -= w[k]) < 0) return ROCK_STYLES[k];
  return ROCK_STYLES[0];
}

/** Density of the rocks on the field at world y (0 … 1), following the rocky stretch. */
export const trackDensity = (seed, y) => rockyAt(seed, -y / CHUNK, true).v;

/**
 * The rocks of chunk c (rules ≥ TRACK_ROCK_RULES): { rocks: [{ id, x, y, r, s (look), seed }], path: [[x, y]…]
 * (the main path, every 25, from the bottom of the chunk up: the bot follows it) } or null.
 * c: { i, roads, spawners, barriers, pickups, zone, hazards } as generateChunk made it.
 * opt: { bobTop: () => y | null (rocks only above it), near: () => barriers of the chunks next to it, density: (y) => 0…1, styleAt: (y) => look, pathSeed }.
 */
export function trackRocks(seed, c, opt = {}) {
  const i = c.i;
  const y0 = -i * CHUNK;
  const pseed = opt.pathSeed || seed;
  const dens = opt.density || ((y) => trackDensity(seed, y));
  if (![0, 0.25, 0.5, 0.75, 1].some((f) => dens(y0 + f * CHUNK) >= MIN_V)) return null;
  if (c.barriers.some((b) => b.maze)) return null; // a maze is a path to find already
  const top = opt.bobTop ? (opt.bobTop() ?? Infinity) - 20 : Infinity;
  // where no rock goes
  const bands = [];
  for (const rd of c.roads) bands.push([rd.y - 12, rd.y + ROAD_H + 12]);
  if (c.zone) bands.push([c.zone.y0 - 30, c.zone.y1 + 30]);
  for (const h of c.hazards || []) {
    if (h.h) bands.push([h.y - h.h / 2 - 14, h.y + h.h / 2 + 14]);
    else if (h.kind === 'dog') bands.push([h.y - 60, h.y + 60]);
  }
  const keep = []; // [x, y, half width, half height]
  for (const sp of c.spawners) if (sp.kind !== 'car') keep.push([sp.x, sp.y, 30, 30]);
  for (const it of c.pickups) keep.push([it.x, it.y, (PICKUP_R[it.kind] || 12) + 6, (PICKUP_R[it.kind] || 12) + 6]);
  const bars = opt.near ? [...c.barriers, ...opt.near()] : c.barriers;
  for (const b of bars) {
    const [hw, hh] = barExt(b);
    keep.push([b.x, b.y, hw + PATH_HB + 16, hh + PATH_HB + 16]); // room to walk around it (the search makes sure)
  }
  // a barrier on the main path near the chunk's top or bottom edge (in this chunk or the next): no rock
  // near that edge, on either side (both chunks see it), so that the way around it stays as it was
  const EDGE_M = 170;
  for (const yb of [y0, y0 + CHUNK]) {
    const hit = bars.some((b) => {
      const [hw, hh] = barExt(b);
      return Math.abs(b.y - yb) < EDGE_M + hh && Math.abs(b.x - pathX(pseed, b.y)) < hw + pathHalf(pseed, b.y);
    });
    if (hit) bands.push([yb - EDGE_M - PATH_HB, yb + EDGE_M + PATH_HB]);
  }
  // the formations, from the bottom of the chunk up
  const r = rngInt(hashStr(`rochers-piste-morceau|${seed}|${i}`));
  // rules ≥ RULES_DMATH: t^1.5 as t × sqrt(t) (exact on every engine), Math.pow before
  const pow15 = (opt.rules ?? 0) >= RULES_DMATH ? (t) => t * Math.sqrt(t) : (t) => t ** 1.5;
  const dom = rockyAt(seed, i, true).style || 'B';
  const w = weightsOf(c.zone?.kind || 'none');
  const styleOf = (y) => (opt.styleAt ? opt.styleAt(y) : r() < 0.85 ? dom : pickW(r, w));
  const raw = [];
  const holes = []; // [x, y, half width]: a second, narrower gap in a ridge
  const put = (x, y, rad) => raw.push({ x: Math.round(x), y: Math.round(y), r: Math.max(5, Math.round(rad)), s: styleOf(y) });
  const ridge = (y, v) => {
    const slant = (r() - 0.5) * 0.5;
    let x0 = -6;
    let x1 = W + 6;
    if (v < 0.55 || r() < 0.3) {
      // from one edge: a spur the path goes around
      const len = W * (0.35 + 0.4 * v + 0.15 * r());
      if (r() < 0.5) x1 = len;
      else x0 = W - len;
    }
    // one to three rows: big blocks in front, smaller ones behind (a scree)
    const rows = 1 + (v > 0.5 ? 1 : 0) + (r() < 0.5 * v ? 1 : 0);
    for (let row = 0; row < rows; row++) {
      const dy = row ? (row % 2 ? -1 : 1) * (14 + 9 * row + r() * 6) : 0;
      const k = row ? 0.55 : 1;
      for (let x = x0 + (row ? r() * 12 : 0); x < x1;) {
        const rad = (12 + 20 * pow15(r()) * (0.6 + 0.4 * v)) * k;
        x += rad * 0.8;
        put(x, y + dy + slant * (x - W / 2) + (r() - 0.5) * 12, rad);
        x += rad * 0.8 + r() * 8 * (1 - v);
      }
    }
    if (x0 < 0 && x1 > W && r() < 0.5) holes.push([30 + r() * (W - 60), y, 30 + r() * 24]);
    return 30 + 20 * rows;
  };
  const clump = (y, v) => {
    const R = 19 + 13 * r() * (0.6 + 0.4 * v);
    let cx = 20 + r() * (W - 40);
    const px = pathX(pseed, y);
    const ph = pathHalf(pseed, y);
    if (Math.abs(cx - px) < ph + R) cx = px > W / 2 ? Math.max(R * 0.5, px - ph - R - r() * 30) : Math.min(W - R * 0.5, px + ph + R + r() * 30);
    put(cx, y, R);
    const n = 3 + Math.floor(r() * (3 + 3 * v));
    for (let k = 0; k < n; k++) {
      const a = (k / n) * 6.283185307179586 + r() * 0.8;
      const rr = R * (0.3 + 0.35 * r());
      const d = R * 0.7 + rr * (0.6 + 0.5 * r());
      put(cx + dcos(a) * d * 1.15, y + dsin(a) * d * 0.9, rr);
    }
    return R * 2.2;
  };
  const corridor = (y, v) => {
    const len = 110 + r() * 130;
    for (let yy = y; yy > y - len; yy -= 20 + r() * 8) {
      const px = pathX(pseed, yy);
      const ph = pathHalf(pseed, yy);
      for (const side of [-1, 1]) {
        if (r() > 0.85) continue;
        const rad = 7 + 9 * r();
        const x = px + side * (ph + rad + 2 + r() * 8);
        put(x, yy, rad);
        if (r() < 0.55 * v) put(x + side * (rad + 8 + r() * 26), yy + (r() - 0.5) * 12, 9 + 12 * r());
      }
    }
    return len;
  };
  for (let y = y0 + CHUNK - 18 - r() * 50; y > y0 + 12;) {
    const v = dens(y);
    if (v < MIN_V) {
      y -= 30;
      continue;
    }
    const t = r();
    const size = t < 0.4 + 0.15 * v ? ridge(y, v) : t < 0.82 ? clump(y, v) : corridor(y, v);
    y -= size + (24 + 120 * (1 - v)) * (0.7 + 0.6 * r());
  }
  // and stones scattered between them (a rocky ground), more where it is denser
  for (let k = 0, n = Math.round(14 * dens(y0 + CHUNK / 2)); k < n; k++) put(r() * W, y0 + 8 + r() * (CHUNK - 16), 5 + 5 * r());
  // what stays: inside the chunk, nowhere it must not be, never on the main path
  const ok = (o) => {
    if (o.y - o.r < y0 + 2 || o.y + o.r > y0 + CHUNK - 2 || o.y + o.r > top) return false;
    if (o.x < 2 || o.x > W - 2) return false;
    if (bands.some(([a, b]) => o.y + o.r > a && o.y - o.r < b)) return false;
    if (keep.some(([x, y, hw, hh]) => Math.abs(o.x - x) < hw + o.r && Math.abs(o.y - y) < hh + o.r)) return false;
    if (holes.some(([x, y, hw]) => Math.abs(o.x - x) < hw + o.r * 0.5 && Math.abs(o.y - y) < 40)) return false;
    for (const yy of [o.y - o.r, o.y, o.y + o.r]) if (Math.abs(o.x - pathX(pseed, yy)) < pathHalf(pseed, yy) + o.r) return false;
    return true;
  };
  let rocks = raw.filter(ok).slice(0, MAX_ROCKS);
  // the search, and rocks taken away (nearest to a barrier or to the main path first) until it gets through
  const boxes = bars.map((b) => [b.x, b.y, ...barExt(b)]);
  const far = (o) => {
    let d = Math.abs(o.x - pathX(pseed, o.y)) - pathHalf(pseed, o.y) - o.r;
    for (const [x, y, hw, hh] of boxes) d = Math.min(d, Math.max(Math.abs(o.x - x) - hw, Math.abs(o.y - y) - hh) - o.r - 2 * PATH_HB);
    return d;
  };
  // (one cell more than the box: the grid of a search over several chunks is not in phase with this one)
  while (rocks.length && !passable(pseed, y0, rocks, bars, PATH_HB + CELL)) {
    const order = rocks.map((o, k) => [far(o), k]).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const drop = new Set(order.slice(0, Math.max(1, Math.ceil(rocks.length / 10))).map(([, k]) => k));
    rocks = rocks.filter((_, k) => !drop.has(k));
  }
  if (!rocks.length) return null;
  const base = hashStr(`rochers-piste-forme|${seed}|${i}`);
  rocks = rocks.map((o, k) => ({ id: i * 1000 + k, x: o.x, y: o.y, r: o.r, s: o.s, seed: (base + 7919 * (k + 1)) >>> 0 }));
  const path = [];
  for (let y = y0 + CHUNK; y >= y0; y -= 25) path.push([Math.round(pathX(pseed, y)), y]);
  return { rocks, path };
}

/**
 * Can a snowman of half size PATH_HB (kept PATH_EDGE from the field's edges) get from below the rocks of
 * the chunk to above them? The rows the rocks reach (blown up by PATH_HB) make bands; each band is searched from the free cells of the row just
 * below it to the free cells of the row just above it (between two bands the rows are free of rocks: any
 * place there leads to any other), or from / to the main path where a band touches the chunk's edge (the
 * main path is free of rocks in every chunk: that is where it carries on into the next one).
 */
export function passable(pseed, y0, rocks, barriers = [], hb = PATH_HB, edge = PATH_EDGE) {
  const cols = Math.floor(W / CELL);
  const rows = Math.ceil(CHUNK / CELL);
  const cx = (k) => (k + 0.5) * CELL;
  const cy = (k) => y0 + (k + 0.5) * CELL;
  const blocked = new Uint8Array(cols * rows);
  const near = new Uint8Array(rows); // rows a rock reaches
  const spans = []; // rows of each barrier
  const mark = (x, y, hw, hh, rock) => {
    const r0 = Math.max(0, Math.floor((y - hh - hb - y0) / CELL));
    const r1 = Math.min(rows - 1, Math.ceil((y + hh + hb - y0) / CELL));
    if (!rock && r0 <= r1) spans.push([r0, r1]);
    const c0 = Math.max(0, Math.floor((x - hw - hb) / CELL));
    const c1 = Math.min(cols - 1, Math.ceil((x + hw + hb) / CELL));
    // (the columns it reaches are the same on each of its rows: found once)
    let q0 = c0;
    let q1 = c1;
    while (q0 <= q1 && !(Math.abs((q0 + 0.5) * CELL - x) < hw + hb)) q0++;
    while (q1 >= q0 && !(Math.abs((q1 + 0.5) * CELL - x) < hw + hb)) q1--;
    for (let ry = r0; ry <= r1; ry++) {
      if (Math.abs(y0 + (ry + 0.5) * CELL - y) >= hh + hb) continue;
      if (rock) near[ry] = 1;
      if (q0 <= q1) blocked.fill(1, ry * cols + q0, ry * cols + q1 + 1);
    }
  };
  // (the cells too near the field's edges: by column, the same on every row)
  for (let qx = 0; qx < cols; qx++) {
    const x = (qx + 0.5) * CELL;
    if (x < edge || x > W - edge) for (let ry = 0; ry < rows; ry++) blocked[ry * cols + qx] = 1;
  }
  for (let k = 0; k < rocks.length; k++) {
    const o = rocks[k];
    mark(o.x, o.y, o.r, o.r, true);
  }
  for (const b of barriers) {
    const [hw, hh] = barExt(b);
    mark(b.x, b.y, hw, hh, false);
  }
  // a barrier the rows of the rocks reach joins their band (else the rows between two bands might not
  // lead everywhere)
  for (let grown = true; grown;) {
    grown = false;
    for (const [r0, r1] of spans) {
      let touch = false;
      for (let ry = Math.max(0, r0 - 1); ry <= Math.min(rows - 1, r1 + 1) && !touch; ry++) touch = near[ry] === 1;
      if (!touch) continue;
      for (let ry = r0; ry <= r1; ry++) if (!near[ry]) ((near[ry] = 1), (grown = true));
    }
  }
  const free = (ry, qx) => !blocked[ry * cols + qx];
  const onPath = (ry, qx) => Math.abs(cx(qx) - pathX(pseed, cy(ry))) <= pathHalf(pseed, cy(ry)) - hb;
  // the bands, from the bottom of the chunk (row rows - 1) up
  for (let b = rows - 1; b >= 0;) {
    if (!near[b]) {
      b--;
      continue;
    }
    let a = b;
    while (a > 0 && near[a - 1]) a--;
    // sources: the row below the band (or the main path at the chunk's bottom edge)
    const seen = new Uint8Array(cols * rows);
    const queue = [];
    const srcRow = b + 1 < rows ? b + 1 : b;
    for (let qx = 0; qx < cols; qx++) {
      if (!free(srcRow, qx) || (srcRow === b && !onPath(b, qx))) continue;
      seen[srcRow * cols + qx] = 1;
      queue.push(srcRow * cols + qx);
    }
    const dstRow = a - 1 >= 0 ? a - 1 : a;
    let found = false;
    for (let h = 0; h < queue.length && !found; h++) {
      const q = queue[h];
      const ry = Math.floor(q / cols);
      const qx = q - ry * cols;
      if (ry === dstRow && (dstRow !== a || onPath(a, qx))) found = true;
      // its four neighbours (up, left, right, down), within the rows of the search and the field
      if (ry - 1 >= dstRow && ry - 1 <= srcRow && !seen[q - cols] && !blocked[q - cols]) ((seen[q - cols] = 1), queue.push(q - cols));
      if (ry >= dstRow && ry <= srcRow) {
        if (qx > 0 && !seen[q - 1] && !blocked[q - 1]) ((seen[q - 1] = 1), queue.push(q - 1));
        if (qx + 1 < cols && !seen[q + 1] && !blocked[q + 1]) ((seen[q + 1] = 1), queue.push(q + 1));
      }
      if (ry + 1 >= dstRow && ry + 1 <= srcRow && !seen[q + cols] && !blocked[q + cols]) ((seen[q + cols] = 1), queue.push(q + cols));
    }
    if (!found) return false;
    b = a - 1;
  }
  return true;
}
