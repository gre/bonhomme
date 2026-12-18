/*
 * Bonhomme: a snowman runner. https://github.com/gre/bonhomme
 * Copyright (C) 2014-2026 @greweb
 *
 * This program is free software: you can redistribute it and/or modify it under the terms of the
 * GNU General Public License as published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version. See LICENSE.
 */

// Perf study (study branch only, docs/PERF.md « Study branch only »): the measuring toggles, all switchable
// while the page runs (study-ab.js: qx=<name>:<value> for the whole page, qx=ab:<name> to alternate). Loaded
// by the renderer only when the address has ?qx=; each toggle is off unless its key is given.
//   null               does nothing: the A/A noise floor of the alternation (qx=ab:null)
//   finish             gl.finish() right after the frame's render, timed apart: "fin" in [perf]
//   cut:<state>        nodraw: the camera on a layer no object is on (three updates the matrices, walks the
//                              graph, sets the lights up, draws nothing);
//                      nowalk: scene.visible = false (matrices updated, no walk: no light, no draw);
//                      nomw:   scene.matrixWorldAutoUpdate = false (the whole frame drawn, no matrix update:
//                              only right on a frozen frame, ?fige=);
//                      fixed:  nowalk + nomw (what a render call costs with nothing in it)
//   nullgl:<set>       WebGL calls replaced by no-ops (study-nullgl.js): all | draw | uniform | buffer | state
//   flat               one MeshBasicMaterial per kind of mesh (study-flat.js)
//   hide:<cat>+<cat>   the objects of profiler categories out of the frame (study-flat.js)
//   noIdle             the build jobs stepped inside the frames only, never from requestIdleCallback (jobs.js)
// (the run-side ones, noHud, preSplit, hitch, falls, cap, domLean: app/study-run.js; the experiments: study-three.js)
import { refreshToggles, registerToggle, mixToggle } from './study-ab.js';
import { installNullgl } from './study-nullgl.js';
import { installFlat, installHide } from './study-flat.js';
import { installStudyThree } from './study-three.js';

const NO_LAYER = 31; // a layer no object of the game is on

function cutToggle(r) {
  let undo = null; // puts back what the cut in place changed
  const cuts = {
    nodraw() {
      const cam = r.camera.layers.mask;
      const lights = []; // the lights stay in: the light setup is the same, no program changes when the cut ends
      r.scene.traverse((o) => o.isLight && (lights.push(o, o.layers.mask), o.layers.enable(NO_LAYER)));
      r.camera.layers.set(NO_LAYER);
      return () => {
        r.camera.layers.mask = cam;
        for (let i = 0; i < lights.length; i += 2) lights[i].layers.mask = lights[i + 1];
      };
    },
    nowalk() {
      const visible = r.scene.visible;
      r.scene.visible = false;
      return () => void (r.scene.visible = visible);
    },
    nomw() {
      const auto = r.scene.matrixWorldAutoUpdate;
      r.scene.matrixWorldAutoUpdate = false;
      return () => void (r.scene.matrixWorldAutoUpdate = auto);
    },
    fixed() {
      const a = cuts.nowalk();
      const b = cuts.nomw();
      return () => (b(), a());
    },
  };
  return {
    name: 'cut',
    set(v) {
      if (undo) (undo(), (undo = null));
      if (v !== false && cuts[v]) undo = cuts[v]();
    },
  };
}

/** gl.finish() right after the frame's render (renderer.js draw: `studyPost`), its ms summed in
 *  `r.studyFin` (the profiler takes them: "fin"). */
function finishToggle(r) {
  const ctx = r.gl.getContext();
  const finish = () => {
    const t0 = performance.now();
    ctx.finish();
    r.studyFin += performance.now() - t0;
  };
  return {
    name: 'finish',
    set(v) {
      r.studyFin = 0;
      r.studyPost = v === false ? null : finish;
    },
  };
}

/** Registers the measuring toggles of renderer `r` (`study`: STUDY). */
export function installStudyTools(r, study) {
  const qx = study.qx;
  registerToggle({ name: 'null', set() {} }, qx);
  registerToggle(finishToggle(r), qx);
  registerToggle(cutToggle(r), qx);
  installNullgl(r, qx);
  installFlat(r, qx, study.ab?.name === 'flat');
  installHide(r, qx);
  registerToggle({ name: 'noIdle', set: (v) => r.jobs.setNoIdle(v !== false) }, qx);
  installStudyThree(r, qx); // the experiments: progSort, tpBands, blobFirst, mwDirty, fogStep, leanFx, jobSlice, upMerge
  registerToggle(mixToggle(r), qx); // several toggles as one (qx=ab:mix,mix:a=1|b=2), after the ones it may name
  // without the profiler (its windows refresh the toggles): flat and hide take in new objects every 2.5 s
  if (!study.profil && (qx.flat || qx.hide)) setInterval(() => refreshToggles(), 2500)?.unref?.();
}
