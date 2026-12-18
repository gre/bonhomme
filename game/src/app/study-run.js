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
//   cap:<fps>    a steady frame cap (loop.js): a frame callback that comes before its slot on a grid of
//                1000 / fps ms (2 ms of slack) does nothing: no tick, no draw. The world clock goes on, the next
//                frame steps the ticks left. Bare `cap`: 30. The quality adaptation does not run while capped.
//   domLean      study-lean.js: the page written only where something changed (HUD, touch buttons, hints,
//                pockets, gamepad poll)
//   busy[:<ms>]  each frame callback that drew is padded with a fixed JavaScript workload (Matrix4 products, as
//                `cal[0]` of [perf-caps]) until it has lasted <ms>; bare: 75 % of the display's frame (the smallest
//                step of the frames' timestamps). The main thread is then as busy whatever a toggle removes, so
//                the device's clock does not follow the alternation (a CPU that slows down when the page asks
//                less of it, or of the GPU process, makes the JS left read too high: seen with nullgl). The
//                (Bare: one frame in 32 is left alone; the step to the next frame then gives the display's frame.)
//                workload is timed: `ref` in [perf], ms per 100 000 products over the window (to compare with
//                `cal[0]`): the CPU's speed in that window. At least 1000 products a frame, so `ref` is there
//                even when the frame is already longer than <ms>.
import { registerToggle, windowHooks } from '../render3d/study-ab.js';
import { SH, PRE, onFrame, onFrameEnd } from './study-hooks.js';
import { installHitch } from './study-hitch.js';
import { setLean } from './study-lean.js';
import { Matrix4 } from '../../vendor/three/three.module.min.js';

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

/** qx=cap:<fps>: `SH.cap(now)` true when this frame callback comes before its slot. */
function capToggle() {
  return {
    name: 'cap',
    set(v) {
      if (v === false) return void (SH.cap = null);
      const period = 1000 / (typeof v === 'number' && v >= 1 ? Math.min(v, 240) : 30);
      let next = 0; // when the next frame is due
      SH.cap = (now) => {
        if (now < next - 2) return true;
        // (late by more than a slot, or the first frame: the grid starts again from here)
        next = now - next > period ? now + period : next + period;
        return false;
      };
    },
  };
}

/** qx=busy[:<ms>]: the frame callback padded with a timed, fixed workload (see the top of this file). What it
 *  spun goes to `r.studyRef` ([ms, lots of 100 products]); the profiler makes `ref` of it. */
function busyToggle(r) {
  const LOT = 100; // products between two looks at the clock
  const MIN_LOTS = 10;
  const MAX_LOTS = 100000; // (a clock that stands still: not forever)
  const m = new Matrix4();
  const step = new Matrix4().makeRotationY(0.001);
  let on = false;
  let ms = 0; // 0: 75 % of the display's frame
  let hooked = false;
  let t0 = 0; // the frame callback's start
  let lastStamp = 0;
  let padded = false; // the frame before was padded: the step to this one says nothing of the display
  let n = 0; // frame callbacks since on
  let period = Infinity; // the display's frame: the smallest step between two frames' timestamps after a frame left alone
  const start = (now) => {
    if (!on) return;
    t0 = performance.now();
    const d = now - lastStamp;
    if (lastStamp && !padded && d > 2 && d < period) period = d;
    lastStamp = now;
    padded = false;
    n++;
  };
  const end = () => {
    if (!on || !t0) return;
    // (bare: one frame in 32 is left alone, the step after it tells the display's frame even once the padding is on)
    const want = ms || ((n & 31) !== 0 && Number.isFinite(period) ? 0.75 * period : 0);
    const until = t0 + want;
    const a = performance.now();
    let b = a;
    let lots = 0;
    m.makeRotationX(0.3);
    do {
      for (let i = 0; i < LOT; i++) m.multiplyMatrices(m, step);
      lots++;
      b = performance.now();
    } while (lots < MIN_LOTS || (b < until && lots < MAX_LOTS));
    padded = lots > MIN_LOTS;
    r.studyRef[0] += b - a;
    r.studyRef[1] += lots;
    t0 = 0;
  };
  return {
    name: 'busy',
    set(v) {
      on = v !== false;
      ms = typeof v === 'number' && v >= 1 ? Math.min(v, 200) : 0;
      r.studyRef = on ? [0, 0] : null;
      lastStamp = 0;
      period = Infinity;
      padded = false;
      n = 0;
      if (on && !hooked) ((hooked = true), onFrame(start), onFrameEnd(end));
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
  registerToggle(capToggle(), qx);
  registerToggle({ name: 'domLean', set: (v) => setLean(SH, v !== false) }, qx);
  registerToggle(busyToggle(r), qx);
}
