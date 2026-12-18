/*
 * Bonhomme: a snowman runner. https://github.com/gre/bonhomme
 * Copyright (C) 2014-2026 @greweb
 *
 * This program is free software: you can redistribute it and/or modify it under the terms of the
 * GNU General Public License as published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version. See LICENSE.
 */

// Perf study flags, read once from the page's address (docs/PERF.md). Without any of them the game runs
// as it always does: every flag below has a neutral default.
//   ?profil=1        the profiler (profiler.js): one `[perf]` and `[perf-cat]` console line every 2.5 s, a panel
//   &glcount=1       (with profil) every WebGL call counted by name: `[perf-gl]`
//   ?banc=N          the scene (its whole pipeline) drawn N times per frame (1..16); quality adaptation held
//   ?qx=k:v,k:v      fields of the quality preset replaced, on every level (re-applied at each change)
//   ?fige=N          the run stops stepping after N ticks of the run (render goes on): stable A/B pictures
//   ?q=<level>       start on this level as if picked by hand (auto|low|medium|high|ultra), not saved
// Study branch only (never merged as is, docs/PERF.md « Study branch only »):
//   &cat=1           (with profil) the profiler's category walk and its `[perf-cat]` lines (off without it)
//   qx=ab:<name>     (with profil) the runtime toggle <name> flipped at each profiler window (study-ab.js),
//                    the window's state in `[perf]` as "v"; a cycle: the toggle's own values, `|` between them
//                    (qx=ab:cut,cut:nodraw|nowalk|nomw). The toggles: study-tools.js, app/study-run.js
//                    abLead:<n>: n more windows of "0" before the first flip
//   ?rejoue=A|B      the page plays by itself a recorded run of the render bench (app/study-replay.js), again
//                    and again, keeping nothing; A:<from>-<to>: only these ticks of it, in a loop
//   qx=noHud, noIdle, preSplit, hitch, falls:<n>   the run-side toggles and lines (app/study-run.js)
//   qx=progSort, tpBands, blobFirst, mwDirty, fogStep:<s>, leanFx, jobSlice, upMerge   the experiments that flip
//                    while the page runs (study-three.js); qx=cap:<fps>, domLean (app/study-run.js, study-lean.js)
//   qx=matte, shaderCheck:0, warmAsync, aa:true   fixed when the renderer is built (study-page.js)
// The whole list, with what each prints: docs/STUDY.md

/** `qx` value → { key: value }: numbers, true/false, anything else a string; `key:` is '' and a bare `key`
 *  is true. Null when empty. */
export function parseQx(s) {
  if (!s) return null;
  const out = {};
  let n = 0;
  for (const kv of String(s).split(',')) {
    const i = kv.indexOf(':');
    const k = (i < 0 ? kv : kv.slice(0, i)).trim();
    if (!k || k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
    const v = i < 0 ? null : kv.slice(i + 1).trim();
    out[k] = v === null ? true : v === '' ? '' : v === 'true' ? true : v === 'false' ? false : Number.isFinite(Number(v)) ? Number(v) : v;
    n++;
  }
  return n ? out : null;
}

const qxValue = (v) => (v === 'true' ? true : v === 'false' ? false : v !== '' && Number.isFinite(Number(v)) ? Number(v) : v);

/** The alternation asked by `qx` (ab:<name>): { name, values } (the states after "0": the toggle's own qx
 *  value, split at `|`; a bare toggle: [true]), or null. Takes `ab` and the toggle's key out of `qx`: what
 *  is left goes on the quality preset, the alternation drives its toggle alone. */
export function takeAb(qx) {
  if (!qx || typeof qx.ab !== 'string' || !qx.ab || qx.ab in Object.prototype) return (qx && delete qx.ab, null);
  const name = qx.ab;
  const raw = name in qx ? qx[name] : true;
  // abLead:<n>: n more windows of state "0" before the first flip (a replayed run is the same in every job, and so
  // are the windows: with abLead:1 in one job of two, each state is also measured on the other state's windows)
  const lead = Number.isInteger(qx.abLead) && qx.abLead > 0 ? Math.min(qx.abLead, 20) : 0;
  delete qx.ab;
  delete qx.abLead;
  delete qx[name];
  const values =
    typeof raw === 'string'
      ? raw
          .replace(/ /g, '+') // (a `+` of the address reads as a space: hide:particles+balls is one state, named with its `+`)
          .split('|')
          .filter((x) => x !== '')
          .map(qxValue)
      : [raw];
  const out = { name, values: values.length ? values : [true] };
  if (lead) out.lead = lead;
  return out;
}

/** `rejoue` value → { run: 'A' | 'B', from, to } (ticks of the run, null when not given), or null.
 *  A | B | A:<from> | A:<from>-<to> */
export function parseRejoue(s) {
  const m = /^([AB])(?::(\d{1,5})(?:-(\d{1,5}))?)?$/.exec(s || '');
  if (!m) return null;
  const from = m[2] == null ? null : Number(m[2]);
  const to = m[3] == null ? null : Number(m[3]);
  return to !== null && to <= from ? null : { run: m[1], from, to };
}

/** The study flags of an address' query string (`location.search`). */
export function parseStudy(search = '') {
  let p;
  try {
    p = new URLSearchParams(search);
  } catch {
    p = new URLSearchParams();
  }
  const profil = p.get('profil') === '1';
  const banc = p.has('banc') ? Math.min(16, Math.max(1, Math.floor(Number(p.get('banc'))) || 1)) : 1;
  const fige = p.has('fige') && /^\d+$/.test(p.get('fige')) ? Number(p.get('fige')) : Infinity;
  const qx = parseQx(p.get('qx'));
  const ab = takeAb(qx); // (with an alternation `qx` stays an object, even empty: the preset is then a copy)
  return {
    profil,
    glcount: profil && p.get('glcount') === '1',
    banc,
    // ?banc= (even banc=1): the level and the resolution stay put, no adaptation; an alternation holds them too
    // (the adaptation would answer each state's frame times)
    hold: p.has('banc') || Boolean(ab),
    qx: ab || (qx && Object.keys(qx).length) ? qx : null,
    fige,
    q: p.get('q') || null,
    cat: profil && p.get('cat') === '1',
    ab,
    rejoue: parseRejoue(p.get('rejoue')),
  };
}

/** The address' keys of the study flags: left out of the links a player shares (a private room's). */
export const STUDY_KEYS = ['profil', 'glcount', 'banc', 'qx', 'fige', 'q', 'cat', 'rejoue'];

export const STUDY = Object.freeze(parseStudy(typeof location === 'object' && location ? location.search : ''));

/** Study switches read by the game's own modules outside the renderer (each one test when off); their
 *  toggles (study-three.js) flip them while the page runs.
 *   jobSlice  decor.js, fall-markers.js: build jobs in smaller steps (on from the page's start with qx=jobSlice:1)
 *   send      fleets.js sendFirst: (attr, n) in its place (qx=upMerge: a range that did not change is not sent) */
export const SF = { jobSlice: Boolean(STUDY.qx?.jobSlice), send: null };
