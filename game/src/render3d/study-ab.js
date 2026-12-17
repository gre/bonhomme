/*
 * Bonhomme: a snowman runner. https://github.com/gre/bonhomme
 * Copyright (C) 2014-2026 @greweb
 *
 * This program is free software: you can redistribute it and/or modify it under the terms of the
 * GNU General Public License as published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version. See LICENSE.
 */

// Perf study (study branch only, docs/PERF.md « Study branch only »): the runtime toggles and their
// alternation inside one page. Nothing here runs without ?qx=.
//  - a toggle: { name, set(value | false), refresh?() }, registered once by the module that owns it
//    (registerToggle). set(false) puts back exactly what set(value) changed; refresh() (optional) lets a
//    toggle that is on take in what appeared since (new objects), called at each profiler window.
//  - qx=<name>:<value> alone turns the toggle on for the whole page (when it registers);
//  - qx=ab:<name> (with ?profil=1) flips it at each profiler window instead: off ("0"), then each value of
//    its own qx key (a bare toggle: "1"; a cycle: qx=ab:cut,cut:nodraw|nowalk|nomw), then off again…
//    The profiler writes the window's state in [perf] ("v") and skips the frames that follow a flip.
//  - a name nobody registered is a field of the quality preset (qx=ab:pixel,pixel:0.75|1|1.25,
//    qx=ab:trailEvery,trailEvery:2): written on the renderer's preset, then resize() (for the pixel ratio).
//    Only for the fields read at each frame or by resize(), and while the level does not change.

const toggles = new Map(); // name → toggle
const isOn = (v) => v !== false && v !== 0 && v !== '' && v != null;

/** Registers a runtime toggle. With `qx` (STUDY.qx): turned on now if the address gives its key (an
 *  alternation takes the key out of qx, study.js takeAb: it then starts off). */
export function registerToggle(toggle, qx = null) {
  toggle.value = false;
  toggles.set(toggle.name, toggle);
  if (qx && isOn(qx[toggle.name])) setToggle(toggle.name, qx[toggle.name]);
  return toggle;
}

/** Sets a registered toggle (false: off). Never throws: a study toggle that fails says so, once a state. */
export function setToggle(name, value) {
  const t = toggles.get(name);
  if (!t) return false;
  const v = isOn(value) ? value : false;
  try {
    t.set(v);
    t.value = v;
  } catch (e) {
    console.warn(`[perf-ab] toggle ${name} failed`, e);
  }
  return true;
}

export const getToggle = (name) => toggles.get(name) || null;

/** The toggles that are on take in what appeared since they were set (all but `except`). True if one did. */
export function refreshToggles(except = null) {
  let any = false;
  for (const t of toggles.values()) {
    if (t.name === except || t.value === false || !t.refresh) continue;
    try {
      t.refresh();
      any = true;
    } catch (e) {
      console.warn(`[perf-ab] toggle ${t.name} refresh failed`, e);
    }
  }
  return any;
}

/** A field of the renderer's quality preset as a toggle (see the top of this file). */
function presetToggle(r, name) {
  const had = Object.prototype.hasOwnProperty.call(r.q, name);
  const own = r.q[name];
  return registerToggle({
    name,
    preset: true,
    set(v) {
      if (v === false) had ? (r.q[name] = own) : delete r.q[name];
      else r.q[name] = v;
      r.resize?.();
    },
  });
}

/** What follows the profiler's windows (app/study-run.js: [perf-pre], [perf-hitch]): { report(s, log), start() },
 *  `report` right after a window's [perf] line (`s`: its fields), `start` when the next window starts (after
 *  the frames left out). Without the profiler nobody calls them: their owner keeps its own clock. */
export const windowHooks = [];

export const stateLabel = (v) => (v === false ? '0' : v === true ? '1' : String(v));

/** The alternation of `spec` (STUDY.ab: { name, values }) on renderer `r`: `state` (the label of the
 *  state now: "0" off, else the value), `flip()` (to the next state; returns its label). The toggle is
 *  looked up at the first flip (its module may load after the profiler). */
export function makeAb(spec, r, log = (s) => console.log(s)) {
  if (!spec) return null;
  const labels = ['0', ...spec.values.map(stateLabel)];
  let i = 0;
  let told = false;
  return {
    name: spec.name,
    labels,
    get state() {
      return labels[i];
    },
    flip() {
      const t = toggles.get(spec.name) || presetToggle(r, spec.name);
      if (!told) ((told = true), log(`[perf-ab] ${JSON.stringify({ ab: spec.name, states: labels, kind: t.preset ? 'preset' : 'toggle' })}`));
      i = (i + 1) % labels.length;
      setToggle(spec.name, i ? spec.values[i - 1] : false);
      return labels[i];
    },
  };
}
