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
import { Sim, MAX_TICKS, decodeRle } from '../../game/src/sim/sim.js';

/**
 * @param {string} seed the village's seed ('jour:' + hour key)
 * @param {number} startTick world tick of the run's first step
 * @param {number} rules the rules of the hour
 * @param {number[]} rle encodeRle(inputs), one input per tick (PAUSE included)
 * @param {{ track?: boolean }} [opt] track: also keep the trace (one sample every TRACK_EVERY ticks)
 * @returns {{ score: number, ticks: number, inputs: number, dead: boolean, early: boolean, x: number, y: number, track: number[] | null }}
 *   ticks: ticks played; inputs: ticks the rle holds; early: he melted before the last input (the inputs go on
 *   after his death: not a run the game sends)
 */
export function replay(seed, startTick, rules, rle, { track = false } = {}) {
  const inputs = decodeRle(rle, [], MAX_TICKS + 1);
  const sim = new Sim(seed, { startTick, rules, track });
  const n = Math.min(inputs.length, MAX_TICKS);
  let early = false;
  for (let i = 0; i < n; i++) {
    if (sim.p.dead) {
      early = true;
      break;
    }
    sim.step(inputs[i]);
  }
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
