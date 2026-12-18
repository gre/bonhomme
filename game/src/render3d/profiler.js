/*
 * Bonhomme: a snowman runner. https://github.com/gre/bonhomme
 * Copyright (C) 2014-2026 @greweb
 *
 * This program is free software: you can redistribute it and/or modify it under the terms of the
 * GNU General Public License as published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version. See LICENSE.
 */

// The renderer's profiler (?profil=1, perf study, docs/PERF.md). Loaded only with that flag: without it,
// nothing of this file runs. It wraps a few methods of this renderer (draw, render, renderBufferDirect,
// the composer's render, the jobs) and of its WebGL context (useProgram; every call with &glcount=1), and
// requestAnimationFrame, to time and count each frame; it never changes what is drawn.
// Every 2.5 s of frames (the window of adapt.js), console lines of at most 300 characters (what the jeux
// test lab keeps of a line), a JSON object each, means per frame over the window:
//   [perf] {t, v, m, tick, q, auto, px, scale, buf, mpx, banc, n, fps, ft, js, gap, tk, fin, calls, ktri, pass,
//           progs, sw, tex, geo}
//   [perf-cat] {pass: 'main' | 'shadow', <category>: draw calls, …}  (&cat=1: the main pass, then the shadow
//              pass; the first main line starts with `tag`: ms of the window's category walks, not a category)
//   [perf-gl] {n, <WebGL call>: count, …}  (&glcount=1)
// and the same in a small panel, top left (<pre id="perf">).
// Study branch only (docs/PERF.md « Study branch only »): the category walk only with &cat=1; `gap`, `tk`, `n`;
// one [perf-caps] line at the start (study-calib.js); qx=ab:<toggle> flips a runtime toggle at each window
// (study-ab.js), `v` its state, the frames after a flip left out of the window; `fin` (qx=finish); the lines
// that follow its windows ([perf-pre], app/study-run.js).
import { makeAb, refreshToggles, registerToggle, windowHooks } from './study-ab.js';

const WINDOW_MS = 2500;
const LINE_MAX = 300;
const SKIP_FRAMES = 15; // frames left out of the next window after a toggle changed (a flip may cost: re-sort, uploads)

// What each field of the renderer draws (field name → category); a field not listed is its own category.
const FIELD_CAT = {
  ground: 'ground',
  zones: 'zones',
  crossPosts: 'crossroads',
  decor: 'decor',
  roads: 'roads',
  roadsAll: 'roads',
  cars: 'cars',
  carPool: 'cars',
  carFleet: 'cars',
  pines: 'pines',
  pineShadows: 'pines',
  charPines: 'wildfire',
  fireHalo: 'wildfire',
  crowd: 'crowd',
  faune: 'fauna',
  flocks: 'flocks',
  men: 'players',
  manPool: 'players',
  fallBatch: 'falls',
  carrotViews: 'falls',
  markers: 'lines',
  puffs: 'particles',
  sparks: 'particles',
  flakes: 'particles',
  glints: 'particles',
  splashes: 'splashes',
  snowballs: 'balls',
  fireballs: 'balls',
  fireGlow: 'balls',
  ballBlobs: 'balls',
  contacts: 'balls',
  pushBallMeshes: 'balls',
  hazards: 'hazards',
  shopLayer: 'merchant',
  startFence: 'fence',
  posts: 'fences',
  postCaps: 'fences',
  edgeRopes: 'fences',
  sign: 'signs',
  scoreboard: 'board',
  flags: 'board',
  jalons: 'milestones',
  flakeFleet: 'gold',
  pickups: 'items',
  cannons: 'cannons',
  barriers: 'barriers',
  reactifs: 'reactives',
  mounds: 'mounds',
  fogBanks: 'fog',
  texts: 'texts',
  deathAnims: 'deaths',
  debris: 'debris',
  rideSled: 'sleds',
  looseSled: 'sleds',
  otherLoose: 'sleds',
  warm: 'warmup',
};
// fields never walked: the renderer's tools, not what it draws (or not in its scene)
const SKIP = new Set([
  'scene',
  'gl',
  'camera',
  'kit',
  'carGeo',
  'jobs',
  'trails',
  'looks',
  'fxl',
  'composer',
  'lightPass',
  'sun',
  'hemi',
  'carLights',
  'fireLights',
  'canvas',
  'wildfire',
  'prof',
  'studyPost',
]);
const MAX_VISITS = 50000; // a bound on one tagging walk

/** Category of a renderer field. */
export const fieldCategory = (key) => FIELD_CAT[key] || key;

/** A snowman view of `men` (id 'me': ours; an echo: a ghost of a best run; else another live player). */
export const manCategory = (id, v) => (id === 'me' ? 'snowman' : v?.echo ? 'echoes' : 'players');

/** A hazard's view: the grizzly (grizzly.js), the UFO (ufo.js), or another hazard. */
export const hazardCategory = (v) => (v?.bear ? 'grizzly' : v?.body && v?.beam ? 'ufo' : 'hazards');

/** A zone's view: a crossroads (crossroads.js) or another map piece. */
export const zoneCategory = (v) => (v && 'peds' in v ? 'crossroads' : 'zones');

/** Value at quantile q (0..1) of a sorted array. */
export function quantile(sorted, q) {
  if (!sorted.length) return 0;
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.round(q * (sorted.length - 1))))];
}

const r1 = (x) => Math.round(x * 10) / 10;
const r2 = (x) => Math.round(x * 100) / 100;

/** `prefix {json}` lines of at most `max` characters: the entries of `obj` spread over as many lines as
 *  needed, each line starting with the entries of `head`. */
export function fitLines(prefix, head, obj, max = LINE_MAX) {
  const lines = [];
  let cur = { ...head };
  let n = 0;
  for (const [k, v] of Object.entries(obj)) {
    const next = { ...cur, [k]: v };
    if (n && `${prefix} ${JSON.stringify(next)}`.length > max) {
      lines.push(`${prefix} ${JSON.stringify(cur)}`);
      cur = { ...head, [k]: v };
      n = 1;
    } else ((cur = next), n++);
  }
  if (n || !lines.length) lines.push(`${prefix} ${JSON.stringify(cur)}`);
  return lines;
}

/** Counts (category → total over `frames`) → mean per frame, largest first, zeros left out. */
export function perFrame(counts, frames) {
  const out = {};
  for (const [k, v] of [...counts].sort((a, b) => b[1] - a[1])) if (r1(v / (frames || 1)) > 0) out[k] = r1(v / (frames || 1));
  return out;
}

/** The [perf] line of a window (see the top of this file for the fields). Never over `max` characters: a
 *  line that would be (a long state name, big numbers everywhere) loses fields until it fits, those that can
 *  be found again first: mpx (from buf), auto when unknown, scale when 1, then tex, geo, ktri, progs, q, m. */
export function perfLine(s, max = LINE_MAX) {
  let line = `[perf] ${JSON.stringify(s)}`;
  if (line.length <= max) return line;
  const o = { ...s };
  for (const k of ['mpx', 'auto', 'scale', 'tex', 'geo', 'ktri', 'progs', 'q', 'm']) {
    if ((k === 'auto' && o.auto != null) || (k === 'scale' && o.scale !== 1)) continue;
    delete o[k];
    line = `[perf] ${JSON.stringify(o)}`;
    if (line.length <= max) break;
  }
  return line;
}

/** The panel's text for a window's report. */
export function panelText(s, main, shadow) {
  const top = (o, n) =>
    Object.entries(o)
      .slice(0, n)
      .map(([k, v]) => `${k} ${v}`)
      .join(' · ');
  return [
    `${s.q}${s.auto == null ? '' : s.auto ? ' auto' : ' manual'} px ${s.px} ×${s.scale} ${s.buf} ${s.mpx} Mpx${s.banc > 1 ? ` banc ${s.banc}` : ''}`,
    `${s.fps} fps · frame p50/p95/max ${s.ft.join(' / ')} ms`,
    `js pre ${s.js[0]} scene ${s.js[1]} render ${s.js[2]} total ${s.js[3]} ms${s.gap == null ? '' : ` · gap ${s.gap}`}${s.fin == null ? '' : ` · finish ${s.fin}`}${s.v == null ? '' : ` · v ${s.v}`}`,
    `calls ${s.calls} (main ${s.pass[0]} shadow ${s.pass[1]} trails ${s.pass[2]} post ${s.pass[3]}) · ${s.ktri}k tris`,
    `programs ${s.progs} · switches ${s.sw} · tex ${s.tex} · geo ${s.geo}`,
    `main: ${top(main, 9)}`,
    `shadow: ${top(shadow, 6)}`,
  ].join('\n');
}

/** The categories of what the renderer holds: Object3D → category, for the roots its fields hold (a part
 *  of a tagged object has its category, unless tagged itself). One walk of the renderer's fields. */
export function tagRenderer(r) {
  const tags = new Map();
  const tag = (o, cat) => o?.isObject3D && !tags.has(o) && tags.set(o, cat);
  const tagView = (v, cat) => {
    if (!v || typeof v !== 'object') return;
    if (v.isObject3D) return void tag(v, cat);
    for (const x of Object.values(v)) tag(x, cat); // a view: its root, label, sled, bubble…
  };
  // the finer categories first (the first tag of an object wins)
  for (const [id, v] of r.men || []) tagView(v, manCategory(id, v));
  for (const [, v] of r.hazards || []) tagView(v, hazardCategory(v));
  for (const [, v] of r.zones || []) tagView(v, zoneCategory(v));
  const d = r.decor;
  if (d) {
    for (const s of d.crowd?.signs || []) tag(s, 'placards');
    tag(d.fans?.root, 'placards');
    for (const v of d.built?.values() || []) for (const s of v.signs || []) tag(s?.root || s, 'signs');
  }
  // then everything the renderer holds, by field (a part of something already tagged keeps that tag)
  const seen = new Set([r, r.scene, r.kit, r.gl]); // (some parts hold the renderer itself)
  let visits = 0;
  const inTagged = (o) => {
    for (let a = o; a && a !== r.scene; a = a.parent) if (tags.has(a)) return true;
    return false;
  };
  const walk = (v, cat, depth) => {
    if (!v || typeof v !== 'object' || seen.has(v) || ++visits > MAX_VISITS) return;
    seen.add(v);
    if (v.isObject3D) return void (inTagged(v) || tags.set(v, cat));
    if (typeof v.step === 'function' && typeof v.chunk === 'function') return; // a simulation (sim.js)
    if (depth > 4 || v.isMaterial || v.isTexture || v.isBufferGeometry || v.isBufferAttribute || ArrayBuffer.isView(v) || v instanceof WeakMap) return;
    if (v instanceof Map || v instanceof Set) for (const x of v.values()) walk(x, cat, depth + 1);
    else if (Array.isArray(v)) {
      if (typeof v[0] === 'object') for (const x of v) walk(x, cat, depth + 1); // (not a list of numbers)
    } else for (const x of Object.values(v)) walk(x, cat, depth + 1);
  };
  for (const [k, v] of Object.entries(r)) if (!SKIP.has(k)) walk(v, fieldCategory(k), 0);
  return tags;
}

const idleCall = (f) => (typeof requestIdleCallback === 'function' ? requestIdleCallback(f, { timeout: 500 }) : setTimeout(f, 0));

/** Puts the profiler on a renderer (Renderer3D). Rendering only: reads the scene, never changes it.
 *  (`now`, `idle`: the clock and the between-frames scheduler, for the tests) */
export function attachProfiler(
  r,
  { glcount = false, banc = 1, cat = false, ab: abSpec = null, caps = true, log = (s) => console.log(s), now = () => performance.now(), idle = idleCall } = {},
) {
  const gl = r.gl;
  const info = gl.info;
  const ctx = gl.getContext();
  info.autoReset = false; // reset at the start of each frame: the info of the whole frame (trails, shadows, post)

  // ── what each draw call draws: the renderer's fields, walked every window (&cat=1, or the `cat` toggle) ──
  let catOn = Boolean(cat);
  let tags = new Map(); // Object3D → category
  let cache = new WeakMap(); // drawn object → category
  const missed = new WeakSet(); // drawn objects no field held (the start line…): they ask for one walk, not one each 250 ms
  let stale = catOn;
  let tagAt = -Infinity;
  let tagMs = 0;
  function retag() {
    const t0 = now();
    tags = tagRenderer(r);
    cache = new WeakMap();
    stale = false;
    tagAt = t0;
    tagMs += now() - t0;
    return tags;
  }
  function catOf(o) {
    let c = cache.get(o);
    if (c) return c;
    let top = o;
    for (let a = o; a && a !== r.scene; a = a.parent) {
      c = tags.get(a);
      if (c) return (cache.set(o, c), c);
      top = a;
    }
    if (top === r.warm?.group) return 'warmup'; // the shader warm-up's samples (a new group each frame)
    cache.set(o, 'other'); // until the next walk
    if (!missed.has(o)) ((stale = true), missed.add(o)); // built since the last walk: walked again soon, once
    return 'other';
  }

  // ── the window's sums ──
  const main = new Map();
  const shadow = new Map();
  const pass = [0, 0, 0, 0]; // main, shadow, trails, post (and looks)
  const gls = glcount ? new Map() : null;
  let frames = 0;
  let winStart = now();
  let lastDraw = 0;
  let times = [];
  let jsPre = 0;
  let jsDraw = 0;
  let jsRender = 0;
  let jsTotal = 0;
  let jsFrames = 0;
  let calls = 0;
  let tris = 0;
  let switches = 0;
  let renderMs = 0;
  let inComposer = false;
  let frameT0 = 0; // start of the requestAnimationFrame callback being run
  let drawT0 = 0;
  let drawT1 = 0;
  let drew = false;
  let lastView = null;
  let ticks = 0; // sim ticks stepped over the window's frames
  let lastSim = null;
  let lastTick = 0;
  let finMs = 0; // gl.finish() after the render (qx=finish, study-tools.js), timed there into r.studyFin
  let finSeen = false;
  // qx=ab:<toggle>: one runtime toggle flipped at each window; the frames after a flip are left out
  const ab = makeAb(abSpec, r, log);
  let skip = 0; // frames still to leave out before the next window starts
  let skipped = false; // the frame being drawn is left out

  // every WebGL call, by name (&glcount=1); then useProgram: a program switch (three skips same-program calls)
  if (gls) {
    const names = new Set();
    for (let o = ctx; o && o !== Object.prototype; o = Object.getPrototypeOf(o)) for (const k of Object.getOwnPropertyNames(o)) names.add(k);
    for (const k of names) {
      let f;
      try {
        f = ctx[k];
      } catch {
        continue;
      }
      if (typeof f !== 'function' || k === 'constructor') continue;
      ctx[k] = function (...a) {
        gls.set(k, (gls.get(k) || 0) + 1);
        return f.apply(this, a);
      };
    }
  }
  const useProgram = ctx.useProgram;
  ctx.useProgram = function (p) {
    switches++;
    return useProgram.call(this, p);
  };

  // every draw call: which pass, which category
  const rbd = gl.renderBufferDirect;
  gl.renderBufferDirect = function (camera, scene, geometry, material, object, group) {
    const c0 = info.render.calls;
    const out = rbd.call(this, camera, scene, geometry, material, object, group);
    const n = info.render.calls - c0;
    if (n) {
      if (scene === r.scene) {
        if (catOn) {
          const c = catOf(object);
          main.set(c, (main.get(c) || 0) + n);
        }
        pass[0] += n;
      } else if (scene === null) {
        if (catOn) {
          const c = catOf(object);
          shadow.set(c, (shadow.get(c) || 0) + n);
        }
        pass[1] += n;
      } else if (scene === r.trails?.scene || scene === r.trails?.clearScene) pass[2] += n;
      else pass[3] += n;
    }
    return out;
  };

  // the render call of the frame (the scene, or the composer's whole pipeline), timed
  const render = gl.render;
  gl.render = function (scene, camera) {
    if (inComposer || scene !== r.scene) return render.call(this, scene, camera);
    const t0 = now();
    render.call(this, scene, camera);
    renderMs += now() - t0;
  };
  let composer = null;
  const wrapComposer = () => {
    composer = r.composer;
    if (!composer || composer.profiled) return;
    composer.profiled = true;
    const crender = composer.render;
    composer.render = function (...a) {
      const t0 = now();
      inComposer = true;
      try {
        return crender.apply(this, a);
      } finally {
        inComposer = false;
        renderMs += now() - t0;
      }
    };
  };

  // the frame loop's callbacks: JS before and after the draw
  const raf = globalThis.requestAnimationFrame;
  if (typeof raf === 'function')
    globalThis.requestAnimationFrame = (cb) =>
      raf((t) => {
        frameT0 = now();
        drew = false;
        cb(t);
        if (!drew || skipped) return;
        const t1 = now();
        jsPre += drawT0 - frameT0;
        jsTotal += t1 - frameT0;
        jsFrames++;
      });

  // the panel
  let panel = null;
  if (typeof document === 'object' && document?.createElement) {
    panel = document.createElement('pre');
    panel.id = 'perf';
    Object.assign(panel.style, {
      position: 'fixed',
      left: '0',
      top: '0',
      zIndex: '2147483647',
      margin: '0',
      padding: '3px 5px',
      font: '10px/1.25 ui-monospace, Menlo, Consolas, monospace',
      color: '#fff',
      background: '#000',
      pointerEvents: 'none',
      whiteSpace: 'pre',
      maxWidth: '100vw',
      overflow: 'hidden',
    });
    panel.textContent = 'perf…';
    document.body?.appendChild?.(panel);
  }

  const draw = r.draw;
  r.draw = function (view) {
    const t0 = now();
    if (lastDraw) times.push(t0 - lastDraw);
    lastDraw = t0;
    drawT0 = t0;
    lastView = view;
    if (r.composer !== composer) wrapComposer();
    info.reset();
    renderMs = 0;
    draw.call(this, view);
    drawT1 = now();
    drew = true;
    const sim = view?.sim;
    if (sim) {
      if (sim === lastSim && sim.tick > lastTick) ticks += sim.tick - lastTick;
      lastSim = sim;
      lastTick = sim.tick;
    }
    if (r.studyFin) ((finMs += r.studyFin), (r.studyFin = 0), (finSeen = true));
    skipped = skip > 0;
    if (skipped) {
      if (--skip === 0) startWindow(drawT1); // the next frame is the window's first
      return;
    }
    jsDraw += drawT1 - t0;
    jsRender += renderMs;
    calls += info.render.calls;
    tris += info.render.triangles;
    frames++;
    if (catOn && stale && drawT1 - tagAt > 250) ((tagAt = drawT1), idle(retag)); // between two frames
    if (drawT1 - winStart >= WINDOW_MS) report(drawT1);
  };

  /** A new window starts at `t`: every sum back to zero. */
  function startWindow(t) {
    main.clear();
    shadow.clear();
    pass.fill(0);
    gls?.clear();
    times = [];
    frames = jsFrames = 0;
    jsPre = jsDraw = jsRender = jsTotal = 0;
    calls = tris = switches = 0;
    ticks = 0;
    finMs = 0;
    if (r.studyRef) r.studyRef[0] = r.studyRef[1] = 0;
    tagMs = 0;
    winStart = t;
    stale = catOn;
    for (const w of windowHooks) w.start();
  }

  function report(t) {
    const n = frames || 1;
    const sec = (t - winStart) / 1000;
    const sorted = times.slice().sort((a, b) => a - b);
    const ctxGl = gl.getContext();
    const bw = ctxGl.drawingBufferWidth;
    const bh = ctxGl.drawingBufferHeight;
    const jn = jsFrames || 1;
    const v = lastView;
    let interval = 0;
    for (const x of times) interval += x;
    interval /= times.length || 1;
    const total = jsFrames ? jsTotal / jn : jsDraw / n;
    const s = {
      t: r1(t / 1000),
      v: ab ? ab.state : undefined, // the alternated toggle's state over this window ("0": off)
      m: !v ? '?' : v.moment || (v.playing ? 'run' : 'menu'),
      tick: v?.sim?.tick ?? 0,
      q: r.quality,
      auto: r.studyAuto ?? null,
      px: r2(gl.getPixelRatio()),
      scale: r2(r.pixelScale || 1),
      buf: `${bw}x${bh}`,
      mpx: r2((bw * bh) / 1e6),
      banc,
      n: frames, // frames of the window (after a flip: without the frames left out)
      fps: r1(frames / (sec || 1)),
      ft: [r1(quantile(sorted, 0.5)), r1(quantile(sorted, 0.95)), r1(sorted[sorted.length - 1] || 0)],
      // JS ms per frame: before the draw (sim steps, sounds, camera, loot and pockets), the draw without the render
      // call (scene update, trails, build jobs), the render call alone (whole pipeline, × banc), the whole frame
      // callback (with what comes after the draw: the HUD, the joystick)
      js: [r2(jsPre / jn), r2((jsDraw - jsRender - finMs) / n), r2(jsRender / n), r2(total)],
      gap: r2(interval - total), // mean frame interval minus the frame callback: what a frame spends outside it
      tk: r2(ticks / n), // sim ticks stepped per frame
      fin: finSeen ? r2(finMs / n) : undefined, // gl.finish() after the render (qx=finish): in js[3], not in js[1] nor js[2]
      // qx=busy: ms per 100 000 Matrix4 products in the frames' padding (app/study-run.js): the CPU's speed over this window
      ref: r.studyRef && r.studyRef[1] ? r2((r.studyRef[0] / r.studyRef[1]) * 1000) : undefined,
      calls: Math.round(calls / n),
      ktri: r1(tris / n / 1000),
      pass: pass.map((x) => Math.round(x / n)),
      progs: (info.programs || []).length,
      sw: Math.round(switches / n),
      tex: info.memory.textures,
      geo: info.memory.geometries,
    };
    if (banc === 1) delete s.banc;
    const m = perFrame(main, n);
    const sh = perFrame(shadow, n);
    // an alternated window's line (with v) leaves out what its other fields give or what does not move with
    // a toggle (mpx: from buf; textures and geometries alive): room for v, n, gap, tk, fin within 300 characters
    log(perfLine(ab ? { ...s, mpx: undefined, tex: undefined, geo: undefined } : s));
    for (const w of windowHooks) w.report(s, log); // [perf-pre] (qx=preSplit), a word in [perf-hitch] (qx=hitch)
    if (catOn) {
      // tag: ms of this window's tagging walks (idle time between frames, or in a frame on a device with none)
      for (const l of fitLines('[perf-cat]', { pass: 'main' }, tagMs >= 0.05 ? { tag: r1(tagMs), ...m } : m)) log(l);
      for (const l of fitLines('[perf-cat]', { pass: 'shadow' }, sh)) log(l);
    }
    if (gls) {
      let tot = 0;
      for (const x of gls.values()) tot += x;
      const top = perFrame(gls, n);
      const one = fitLines('[perf-gl]', { n: r1(tot / n) }, top)[0];
      log(one);
    }
    if (panel) panel.textContent = panelText(s, m, sh) + (tagMs > 1 ? `\n(tagging ${r1(tagMs)} ms over the window)` : '');
    startWindow(t);
    // the alternation: the next state now, then the toggles that are on take in what appeared since; the
    // frames that pay for it are left out of the next window
    if (ab) ab.flip();
    if (refreshToggles(ab?.name) || ab) skip = SKIP_FRAMES;
  }

  // the category walk as a runtime toggle (qx=ab:cat: what the walk itself costs)
  registerToggle({
    name: 'cat',
    set(v) {
      catOn = Boolean(v) || Boolean(cat);
      stale = catOn;
    },
  });
  if (caps) import('./study-calib.js').then((m) => m.capsLines(r).forEach(log)).catch((e) => console.warn('perf-caps', e));

  r.prof = { retag, report: () => report(now()), catOf, ab };
  if (catOn) retag();
  return r.prof;
}
