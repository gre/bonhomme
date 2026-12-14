/*
 * Bonhomme: a snowman runner. https://github.com/gre/bonhomme
 * Copyright (C) 2014-2026 @greweb
 *
 * This program is free software: you can redistribute it and/or modify it under the terms of the
 * GNU General Public License as published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version. See LICENSE.
 */

// « Too big to pass »: he pushes up against a row of houses, trees, hay bales or rocks whose gaps a
// smaller snowman would go through, but not him, and he has not gone any further for a while. Then the
// HUD says a roll goes through (hud.js, once per browser session). Read from the sim's state only: the
// sim is not changed (display only).
import { W, DIR_Y, START_LIFE, playerSize, edgeHalf, barExt, dashMin } from '../sim/sim.js';
import { ROCK_CRUSH_LIFE, TRACK_ROCK_RULES } from '../sim/rock-track.js';

/** His body's half width, as it hits things (Sim #collidePlayer). */
const bodyHalf = (life) => playerSize(life).w * 0.25;
const SMALL = bodyHalf(START_LIFE); // a snowman at his start size

/** The widest free span between the blocked spans [x0, x1] on [lo, hi]. */
export function widestGap(spans, lo, hi) {
  let best = 0;
  let x = lo;
  for (const [a, b] of [...spans].sort((u, v) => u[0] - v[0])) {
    if (a > x) best = Math.max(best, Math.min(a, hi) - x);
    x = Math.max(x, b);
    if (x >= hi) break;
  }
  return Math.max(best, hi - x);
}

/** Too wide for every gap of the row, which a snowman of the start size goes through. */
export const tooWide = (gap, half) => gap < 2 * half && gap >= 2 * SMALL;

/** The x spans of what stops him in the strip just ahead of him (y up the map is smaller). The fences
 *  are left out (a jump clears them when he is big), the slalom flags too (they bend). */
export function spansAhead(sim) {
  const p = sim.p;
  const ph = p.h * 0.3;
  const y0 = p.y - ph - 24;
  const y1 = p.y - ph + 4;
  const out = [];
  const add = (x, y, hw, hh) => {
    if (y + hh > y0 && y - hh < y1) out.push([x - hw, x + hw]);
  };
  for (const cw of sim.active.values()) {
    const c = cw.chunk;
    for (const b of c.barriers || []) {
      if (b.kind === 'fence' || sim.broken.has(b.id)) continue;
      const st = b.kind === 'bale' ? sim.bales?.get(b.id) : null; // a hay bale he pushed
      const [hw, hh] = barExt(st ? { ...b, x: st.x, y: st.y, a: st.a } : b);
      add(st ? st.x : b.x, st ? st.y : b.y, hw, hh);
    }
    const z = c.zone;
    (z?.solids || []).forEach((o, k) => {
      if (o.kind === 'post' || (o.kind === 'house' && sim.wrecked?.has(`h:${z.id}:${k}`))) return;
      if (o.round) add(o.x, o.y, o.r, o.r);
      else add(o.x, o.y, o.w / 2, o.h / 2);
    });
    if (sim.rules >= TRACK_ROCK_RULES && p.life < ROCK_CRUSH_LIFE) for (const o of c.rocks || []) add(o.x, o.y, o.r, o.r);
  }
  return out;
}

/** Too big to go up from where he is: no gap of the row ahead is wide enough for him, one is for a smaller snowman. */
export function tooBigAhead(sim) {
  const p = sim.p;
  const half = bodyHalf(p.life);
  if (half <= SMALL) return false; // not bigger than at the start
  const eh = edgeHalf(p.w, sim.rules);
  const spans = spansAhead(sim);
  if (!spans.length) return false;
  return tooWide(widestGap(spans, eh - half, W - eh + half), half);
}

/** He wants to go up (the input's direction points up the map). */
export const pushesUp = (d) => {
  const dir = d & 63;
  return dir > 0 && dir <= DIR_Y.length - 1 && DIR_Y[dir] < -0.35;
};

/** A roll can start now. */
export const rollReady = (sim) => sim.p.dashCd <= 0 && !(sim.p.dash > 0) && sim.p.life > dashMin(sim.rules);

/**
 * Feed it one frame per tick: { progress (sim.p.maxProgress), up, bump (sim.p.bump), tooBig, ready }.
 * True on the tick he has been held back for `hold` ticks: pushing up against something he is too big to
 * pass, not one step further, with a roll ready. Short let-goes of the stick (≤ `slack` ticks) are forgiven.
 */
export function createStuckWatch({ hold = 150, slack = 20 } = {}) {
  let best = Infinity;
  let n = 0;
  let off = 0;
  return function step({ progress, up, bump, tooBig, ready }) {
    if (progress < best - 6) {
      best = progress; // he went further up
      n = 0;
    }
    if (up && bump && tooBig) {
      n++;
      off = 0;
    } else if (++off > slack) n = 0;
    return n >= hold && ready;
  };
}
