/*
 * Bonhomme: a snowman runner. https://github.com/gre/bonhomme
 * Copyright (C) 2014-2026 @greweb
 *
 * This program is free software: you can redistribute it and/or modify it under the terms of the
 * GNU General Public License as published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version. See LICENSE.
 */

// Perf study (study branch only, docs/PERF.md « Study branch only »): what the frame loop and the run test
// at their study hooks (loop.js, run.js). Everything is off here; the study modules, loaded only with their
// flags (study-replay.js: ?rejoue=; study-run.js: ?qx=), fill it. A hook is one test when off.
export const SH = {
  frame: null, // (now) at the start of each frame callback
  frameEnd: null, // () at its end (the frames that drew)
  replay: null, // { input(sim) }: the run's inputs come from a record (?rejoue=)
  noHud: 0, // 1: no per-frame HUD write (qx=noHud); 2: nor the per-tick ones (qx=noHud:all)
  pre: null, // { mark(part) }: the parts of the frame callback timed (qx=preSplit)
  note: null, // (word, next = true): worth a word in the [perf-hitch] line of the frame about to start, or going on (qx=hitch)
  cap: null, // (now) → true: this frame callback is left out, a steady frame cap (qx=cap:<fps>, study-run.js)
  lean: null, // the page written only where something changed (qx=domLean, study-lean.js)
};

/** Adds `f(now)` to the frame-start hook (after the ones already there). */
export function onFrame(f) {
  const g = SH.frame;
  SH.frame = g ? (now) => (g(now), f(now)) : f;
}

/** Adds `f()` to the frame-end hook. */
export function onFrameEnd(f) {
  const g = SH.frameEnd;
  SH.frameEnd = g ? () => (g(), f()) : f;
}

// the parts of [perf-pre] (study-run.js): of a frame callback, then of one tick of the run (run.js stepRun)
export const PRE = {
  head: 0,
  loop: 1,
  cos: 2,
  snd: 3,
  upd: 4,
  hud: 5,
  cam: 6,
  view: 7,
  draw: 8,
  post: 9,
  in: 10,
  sim: 11,
  net: 12,
  dom: 13,
  ev: 14,
  fx: 15,
  hint: 16,
  rest: 17,
};
