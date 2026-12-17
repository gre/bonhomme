/*
 * Bonhomme: a snowman runner. https://github.com/gre/bonhomme
 * Copyright (C) 2014-2026 @greweb
 *
 * This program is free software: you can redistribute it and/or modify it under the terms of the
 * GNU General Public License as published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version. See LICENSE.
 */

// Perf study (study branch only, docs/PERF.md « Study branch only »): qx=hitch. One `[perf-hitch]` console
// line for each frame of a run (playing, paused, or melting) that started more than 50 ms after the one
// before, saying what happened in between: in the frame before (its callback) and in the time after it.
// At most 60 lines a page, each at most 300 characters.
//   [perf-hitch] {t, dt, m, tick, tk, js: [pre, scene, render, post, total], gap, jobs, new, gl, at}
//     t      s, when the late frame started;  dt: ms since the start of the frame before
//     m      the app's mode in the frame before (playing | paused | resuming | dead);  tick: the run's tick
//     tk     sim ticks stepped in the frame before
//     js     ms of the frame before: before the draw, the draw without its render calls, its render calls
//            (three's render: the scene, the trails, the post passes), after the draw, the whole callback
//     gap    dt − js total: what was spent outside the frame callback (idle jobs, garbage collection, the
//            browser's own work, other pages)
//     jobs   the build jobs stepped (jobs.js), the three that took the most: [label, steps, ms, where];
//            where: f in the frame's budget, d finished at once on a deadline, i in idle time between frames
//     new    [programs, geometries, textures]: how many more three's renderer.info counts than a frame ago
//            (net: what was disposed of is taken off)
//     gl     [bufferData kB, bufferSubData kB, texture uploads, programs linked], counted at the WebGL
//            context (only wrapped while the toggle is on)
//     at     what else fell in it: win (a profiler window ended: its lines, a toggle flipped), shot (the
//            canvas was read back: toDataURL, toBlob, a lab screenshot), start (a replayed run started:
//            ?rejoue=), ahead (a replayed loop made its next pass ready), hidden (the page was hidden)
import { windowHooks } from '../render3d/study-ab.js';
import { SH, onFrame, onFrameEnd } from './study-hooks.js';

const LATE_MS = 50;
const MAX_LINES = 60;
const LINE_MAX = 300;
const UPLOADS = [
  'texImage2D',
  'texSubImage2D',
  'texImage3D',
  'texSubImage3D',
  'texStorage2D',
  'texStorage3D',
  'compressedTexImage2D',
  'compressedTexSubImage2D',
];
const r1 = (x) => Math.round(x * 10) / 10;

/** Bytes a bufferData / bufferSubData call sends (`src`: a size or a view, `len`: elements of it, if given). */
const bytesOf = (src, off, len) =>
  typeof src === 'number'
    ? src
    : !src
      ? 0
      : len > 0 && src.BYTES_PER_ELEMENT
        ? len * src.BYTES_PER_ELEMENT
        : Math.max(0, src.byteLength - (off || 0) * (src.BYTES_PER_ELEMENT || 1));

/** The toggle `hitch` of renderer `r` (`mode()`: the app's mode, `sim()`: its simulation). */
export function installHitch(r, { mode, sim, log = (s) => console.log(s) }) {
  const three = r.gl;
  const info = three.info;
  const ctx = three.getContext();
  let on = false;
  let lines = 0;
  let undo = []; // puts back what the toggle wrapped
  // the frame before the one starting (a « span »: from its start to the next frame's start)
  let t0 = 0; // its start (0: none yet)
  let span = null;
  let inFrame = false;
  let finishing = 0;
  const jobs = new Map(); // label → [steps, ms, where]
  const carry = []; // words for the frame about to start (SH.note: said from a frame-start hook before this one's)
  const fresh = (t) => ({
    t,
    drawT0: 0,
    drawT1: 0,
    end: 0,
    render: 0,
    mode: null,
    sim: sim(),
    tick: sim()?.tick ?? 0,
    tk: 0,
    progs: (info.programs || []).length,
    geo: info.memory.geometries,
    tex: info.memory.textures,
    data: 0,
    sub: 0,
    up: 0,
    link: 0,
    at: carry.splice(0),
  });
  const note = (w) => span && !span.at.includes(w) && span.at.push(w);

  /** Wraps obj[name] with make(orig); returns what puts it back (if nobody wrapped it since). */
  function wrap(obj, name, make) {
    const orig = obj[name];
    if (typeof orig !== 'function') return;
    const own = Object.prototype.hasOwnProperty.call(obj, name);
    const w = make(orig);
    obj[name] = w;
    undo.push(() => {
      if (obj[name] !== w) return;
      if (own) obj[name] = orig;
      else delete obj[name];
    });
  }

  function install() {
    wrap(
      r,
      'draw',
      (draw) =>
        function (view) {
          if (span) span.drawT0 = performance.now();
          const out = draw.call(this, view);
          if (span) span.drawT1 = performance.now();
          return out;
        },
    );
    wrap(
      three,
      'render',
      (render) =>
        function (scene, camera) {
          const t = performance.now();
          const out = render.call(this, scene, camera);
          if (span) span.render += performance.now() - t;
          return out;
        },
    );
    wrap(
      r.jobs,
      'finish',
      (finish) =>
        function (j) {
          finishing++;
          try {
            return finish.call(this, j);
          } finally {
            finishing--;
          }
        },
    );
    r.jobs.onStep = (j, ms) => {
      const where = finishing ? 'd' : inFrame ? 'f' : 'i';
      const e = jobs.get(j.label) || jobs.set(j.label, [0, 0, '']).get(j.label);
      e[0]++;
      e[1] += ms;
      if (!e[2].includes(where)) e[2] += where;
    };
    wrap(
      ctx,
      'bufferData',
      (f) =>
        function (target, src, usage, off, len) {
          if (span) span.data += bytesOf(src, off, len);
          return f.apply(this, arguments);
        },
    );
    wrap(
      ctx,
      'bufferSubData',
      (f) =>
        function (target, at, src, off, len) {
          if (span) span.sub += bytesOf(src, off, len);
          return f.apply(this, arguments);
        },
    );
    for (const name of UPLOADS)
      wrap(
        ctx,
        name,
        (f) =>
          function () {
            if (span) span.up++;
            return f.apply(this, arguments);
          },
      );
    wrap(
      ctx,
      'linkProgram',
      (f) =>
        function (p) {
          if (span) span.link++;
          return f.call(this, p);
        },
    );
    // the canvas read back (a lab screenshot draws the page from it)
    for (const name of ['toDataURL', 'toBlob'])
      wrap(
        r.canvas,
        name,
        (f) =>
          function () {
            note('shot');
            return f.apply(this, arguments);
          },
      );
  }
  function uninstall() {
    for (let i = undo.length - 1; i >= 0; i--) undo[i]();
    undo = [];
    r.jobs.onStep = null;
    span = null;
    t0 = 0;
    jobs.clear();
  }

  function say(now, dt, s) {
    const total = s.end ? s.end - s.t : 0;
    const top = [...jobs].sort((a, b) => b[1][1] - a[1][1]).map(([label, [n, ms, where]]) => [String(label).slice(0, 16), n, r1(ms), where]);
    const o = {
      t: r1(now / 1000),
      dt: r1(dt),
      m: s.mode,
      tick: s.tick + Math.max(0, s.tk),
      tk: s.tk,
      js: s.drawT0 ? [r1(s.drawT0 - s.t), r1(s.drawT1 - s.drawT0 - s.render), r1(s.render), r1(s.end - s.drawT1), r1(total)] : [r1(total)],
      gap: r1(dt - total),
      jobs: top.length ? top.slice(0, 3) : undefined,
      new: [(info.programs || []).length - s.progs, info.memory.geometries - s.geo, info.memory.textures - s.tex],
      gl: [Math.round(s.data / 1024), Math.round(s.sub / 1024), s.up, s.link],
      at: s.at.length ? s.at.join('+') : undefined,
    };
    let text = `[perf-hitch] ${JSON.stringify(o)}`;
    for (let n = 2; text.length > LINE_MAX && n >= 0; n--) text = `[perf-hitch] ${JSON.stringify({ ...o, jobs: n ? top.slice(0, n) : undefined })}`;
    log(text);
    lines++;
  }

  onFrame(() => {
    if (!on) return;
    const now = performance.now();
    const s = span;
    if (s && t0) {
      const dt = now - t0;
      // a frame of a run (the frame before was in one): late?
      if (dt > LATE_MS && s.mode && s.mode !== 'menu' && lines < MAX_LINES) say(now, dt, s);
    }
    jobs.clear();
    t0 = now;
    span = fresh(now);
    inFrame = true;
  });
  onFrameEnd(() => {
    if (!on || !span) return;
    span.end = performance.now();
    span.mode = mode();
    const sm = sim();
    span.tk = sm && sm === span.sim ? sm.tick - span.tick : -1; // (-1: another simulation since: a run started)
    if (span.tk < 0) span.tick = sm?.tick ?? 0;
    inFrame = false;
  });
  windowHooks.push({ report: () => void note('win'), start() {} });
  if (typeof document === 'object' && document?.addEventListener) document.addEventListener('visibilitychange', () => void note('hidden'));

  return {
    name: 'hitch',
    set(v) {
      const want = v !== false;
      if (want === on) return;
      on = want;
      // (a word for the frame about to start, from a frame-start hook; `next` false: for the frame going on)
      if (on) (install(), (SH.note = (w, next = true) => void (next ? carry.push(w) : note(w))));
      else (uninstall(), (SH.note = null));
    },
  };
}
