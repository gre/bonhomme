/*
 * Bonhomme: a snowman runner. https://github.com/gre/bonhomme
 * Copyright (C) 2014-2026 @greweb
 *
 * This program is free software: you can redistribute it and/or modify it under the terms of the
 * GNU General Public License as published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version. See LICENSE.
 */

// Perf study (study branch only, docs/PERF.md « Study branch only »): the run-side toggles and lines. Loaded
// by main.js only when the address has ?qx=; each is off unless its key is given, and each is a toggle of
// study-ab.js (qx=<name> for the whole page, qx=ab:<name> to alternate it at each profiler window).
//   noHud        the frame's writes on the HUD left out (loop.js: the loot and emote chips, the pockets, the
//                joystick, hud.js updateHud); noHud:all: and the tick's (run.js stepRun: the three class
//                toggles of the touch buttons, the controls help, the coach, the roll hint). The run goes on;
//                the HUD shows what it showed, and the pocket keys no longer know the merchant is there.
//   preSplit     the frame callback's time split in its parts, one `[perf-pre]` line per profiler window (2.5 s
//                without the profiler):
//                  {t, v, n, tk, f: {head, loop, cos, snd, upd, hud, cam, view, post}, k: {in, sim, net, dom, ev, fx, hint, rest}}
//                f: ms per frame. head: quality, the clock, the menu's world; loop: the tick loop without its
//                ticks; cos: facing, footprints; snd: music, wind, cars, the train bell; upd: renderer.update
//                (particles); hud: loot chips and pockets; cam: renderer.follow; view: what the draw is given
//                (echoes, players, carrots, board, danger); post: after the draw (joystick, updateHud).
//                k: ms per tick of the run (× tk for a frame). in: the inputs; sim: sim.step; net: the inputs
//                kept + backend.onTick; dom: the path and the three class toggles; ev: the tick's events
//                (pockets, sounds, feedback, loot); fx: renderer.onEvents; hint: controls help, coach, roll
//                hint; rest: milestones, records. [perf].js[0] ≈ head + loop + cos + snd + upd + hud + cam + view
//                + tk × (the k's). One `[perf-pre]` legend line first: {clock: the smallest step of
//                performance.now() seen, ms}.
//   hitch        study-hitch.js: one `[perf-hitch]` line per frame of a run that came more than 50 ms late
import { registerToggle, windowHooks } from '../render3d/study-ab.js';
import { SH, PRE, onFrame } from './study-hooks.js';
import { installHitch } from './study-hitch.js';

const WINDOW_MS = 2500;
const LINE_MAX = 300;
const FRAME_PARTS = ['head', 'loop', 'cos', 'snd', 'upd', 'hud', 'cam', 'view', 'post'];
const TICK_PARTS = ['in', 'sim', 'net', 'dom', 'ev', 'fx', 'hint', 'rest'];
const r3 = (x) => Math.round(x * 1000) / 1000;

/** The smallest step performance.now() shows (ms): what one timed part is rounded to. */
function clockStep() {
  let best = Infinity;
  let a = performance.now();
  for (let i = 0, steps = 0; i < 10000 && steps < 20; i++) {
    const b = performance.now();
    if (b > a) ((best = Math.min(best, b - a)), (a = b), steps++);
  }
  return Number.isFinite(best) ? r3(best) : 0;
}

/** qx=preSplit: the timed parts of the frame callback (loop.js, run.js: `SH.pre.mark(part)`). */
function preSplit(profil, log) {
  const acc = new Float64Array(Object.keys(PRE).length);
  let t = 0;
  let frames = 0;
  let ticks = 0;
  let on = false;
  let told = false;
  let winAt = 0;
  const split = {
    mark(i) {
      const n = performance.now();
      acc[i] += n - t;
      t = n;
      if (i === PRE.sim) ticks++;
      else if (i === PRE.view) frames++; // (as the profiler: a frame counts in the window its draw starts in)
    },
  };
  const start = () => {
    acc.fill(0);
    frames = ticks = 0;
  };
  function report(s = null, out = log) {
    if (!on || !frames) return;
    // (three decimals; fewer if the line would pass 300 characters)
    let text = '';
    for (let digits = 3; digits >= 0; digits--) {
      const p = 10 ** digits;
      const round = (x) => Math.round(x * p) / p;
      const f = {};
      const k = {};
      for (const name of FRAME_PARTS) f[name] = round(acc[PRE[name]] / frames);
      if (ticks) for (const name of TICK_PARTS) k[name] = round(acc[PRE[name]] / ticks);
      const o = { t: s ? s.t : Math.round(performance.now() / 100) / 10, v: s?.v, n: frames, tk: Math.round((ticks / frames) * 100) / 100, f, k };
      text = `[perf-pre] ${JSON.stringify(o)}`;
      if (text.length <= LINE_MAX) break;
    }
    out(text);
  }
  windowHooks.push({ report, start });
  onFrame(() => {
    if (!on) return;
    t = performance.now();
    // without the profiler: this module's own windows
    if (!profil && t - winAt >= WINDOW_MS) (winAt && report(), start(), (winAt = t));
  });
  return {
    name: 'preSplit',
    set(v) {
      on = v !== false;
      SH.pre = on ? split : null;
      start();
      if (on && !told) ((told = true), log(`[perf-pre] ${JSON.stringify({ clock: clockStep(), f: 'ms per frame', k: 'ms per tick', tk: 'ticks per frame' })}`));
      if (on && !profil) winAt = 0;
    },
  };
}

/** Registers the run-side toggles (`r`: the renderer, `study`: STUDY, `mode()`: the app's mode, `sim()`: its
 *  simulation). */
export function installRunStudy(r, study, { mode, sim, log = (s) => console.log(s) }) {
  const qx = study.qx;
  registerToggle({ name: 'noHud', set: (v) => void (SH.noHud = v === false ? 0 : v === 'all' || v === 2 ? 2 : 1) }, qx);
  registerToggle(preSplit(study.profil, log), qx);
  registerToggle(installHitch(r, { mode, sim, log }), qx);
}
