/*
 * Bonhomme: a snowman runner. https://github.com/gre/bonhomme
 * Copyright (C) 2014-2026 @greweb
 *
 * This program is free software: you can redistribute it and/or modify it under the terms of the
 * GNU General Public License as published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version. See LICENSE.
 */

// The replay of a run: the game's own simulation (game/src/sim, imported as it is, never copied) fed with
// the inputs the player sent, tick by tick, from the world tick the run started at. What it gives is the
// truth: the score that goes in the ranking, and the trace of the echo.
import { Sim, MAX_TICKS, RULES, decodeRle, chunkStore } from '../../game/src/sim/sim.js';

// The chunks of the villages replayed lately, shared by their runs (a period's runs are all on its village):
// a run need not make them again (chunkStore). Rules as the Sim takes them.
const STORES = new Map();
const STORES_KEPT = 3;
function storeOf(seed, rules) {
  const r = Math.max(1, Math.min(RULES, Math.floor(rules) || RULES));
  const k = String(seed) + '|' + r;
  let s = STORES.get(k);
  if (s) STORES.delete(k);
  else s = chunkStore(String(seed), r);
  STORES.set(k, s);
  if (STORES.size > STORES_KEPT) STORES.delete(STORES.keys().next().value);
  return s;
}

// The last replay's Sim, kept alive (nothing reads it). Replays are rare: once the last Sim of a thread is
// garbage, the next major GCs (V8 runs a few when the thread goes idle) drop what only the objects of a run
// held (hidden classes of the Sim, of its snowman…, its closures) and, with them, the optimized code and the
// type feedback built on them; the next replay then starts nearly cold again (measured after 3 major GCs:
// 75 functions compiled again instead of 20, and 2 to 3 times slower).
let lastSim = null;

/**
 * @param {string} seed the village's seed ('jour:' + hour key)
 * @param {number} startTick world tick of the run's first step
 * @param {number} rules the rules of the hour
 * @param {number[]} rle encodeRle(inputs), one input per tick (PAUSE included)
 * @param {{ track?: boolean, shared?: boolean }} [opt] track: also keep the trace (one sample every TRACK_EVERY
 *   ticks); shared (default): the chunks of the village are those the runs replayed lately made (false: anew)
 * @returns {{ score: number, ticks: number, inputs: number, dead: boolean, early: boolean, x: number, y: number, track: number[] | null }}
 *   ticks: ticks played; inputs: ticks the rle holds; early: he melted before the last input (the inputs go on
 *   after his death: not a run the game sends)
 */
export function replay(seed, startTick, rules, rle, { track = false, shared = true } = {}) {
  const inputs = decodeRle(rle, [], MAX_TICKS + 1);
  const sim = new Sim(seed, { startTick, rules, track, chunks: shared ? storeOf(seed, rules) : null });
  const n = Math.min(inputs.length, MAX_TICKS);
  let early = false;
  for (let i = 0; i < n; i++) {
    if (sim.p.dead) {
      early = true;
      break;
    }
    sim.step(inputs[i]);
  }
  lastSim = sim;
  return {
    score: sim.score,
    ticks: sim.tick,
    inputs: inputs.length,
    dead: !!sim.p.dead,
    early,
    x: Math.round(sim.p.x),
    y: Math.round(sim.p.y),
    track: sim.track,
  };
}

/**
 * Is the run announced by the player the one the inputs play? (Spec « Vérifications de Hour »: length, then
 * replay.) The ticket and the real-time window are checked by Hour, which knows the clock.
 * @returns {{ ok: true, score: number, track: number[] | null } | { ok: false, why: string, score?: number }}
 */
export function verifyRun({ seed, startTick, rules, rle, ticks, score }, opt) {
  if (!Array.isArray(rle) || !(ticks > 0) || ticks > MAX_TICKS) return { ok: false, why: 'length' };
  const r = replay(seed, startTick, rules, rle, opt);
  if (r.inputs !== ticks) return { ok: false, why: 'length' };
  if (r.early || r.ticks !== ticks) return { ok: false, why: 'mismatch', score: r.score };
  if (r.score !== score) return { ok: false, why: 'mismatch', score: r.score };
  return { ok: true, score: r.score, dead: r.dead, x: r.x, y: r.y, track: r.track };
}
