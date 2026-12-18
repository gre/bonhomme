/*
 * Bonhomme: a snowman runner. https://github.com/gre/bonhomme
 * Copyright (C) 2014-2026 @greweb
 *
 * This program is free software: you can redistribute it and/or modify it under the terms of the
 * GNU General Public License as published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version. See LICENSE.
 */

// Perf study (study branch only, docs/STUDY.md): the experiments fixed when the renderer is built, before
// its first program compiles. They cannot flip while the page runs: compare two pages (base against the key).
// The renderer calls studyPage() from its constructor only when the address has ?qx=.
//   qx=matte:1        every MeshStandardMaterial lit as Lambert: three's physical fragment shader with the
//                     Lambert lighting model in place of the GGX one. No specular lobe, no DFG look-up texture,
//                     no normal derivatives; the diffuse term as before (a metal still loses its colour:
//                     diffuse × (1 − metalness), and has no reflection left: it turns dark).
//   qx=matte:2        the same, the metals keeping their colour (diffuse not darkened by the metalness: what
//                     three's own Lambert material would show)
//   qx=shaderCheck:0  renderer.debug.checkShaderErrors = false: no link status nor info log asked at each
//                     program's first use (a shader error then shows nothing in the console)
//   qx=warmAsync:1    the shader warm-up compiles through three's compileAsync: the base scene first, then each
//                     warm-up sample; while a lot compiles no picture is drawn (the thread stays free when the
//                     driver has KHR_parallel_shader_compile), then the lot is drawn once as the warm-up does.
//                     One `[perf-warm]` line when the warm-up is over: {t, ms, lots, progs, parallel}.
//   qx=aa:true|false  the canvas' antialiasing (a field of the quality preset, read once here: a context
//                     attribute)
// With any of these, one `[perf-page]` line says what the page was built with, and what the context answers:
//   {aa, matte, shaderCheck, warmAsync, ctx: {aa: the context's own antialias attribute, samples: gl.SAMPLES}}
import * as THREE from '../../vendor/three/three.module.min.js';

const PAGE_KEYS = ['aa', 'matte', 'shaderCheck', 'warmAsync'];
const PSC = 'KHR_parallel_shader_compile';
let matteKind = 0; // ShaderLib is shared by every renderer of the page: patched once

/** three's physical fragment shader lit as Lambert. Before any program compiles. */
export function matteShader(kind = 1) {
  if (matteKind) return matteKind;
  const lib = THREE.ShaderLib.physical;
  // (the physical shader declares vViewPosition itself)
  const pars = THREE.ShaderChunk.lights_lambert_pars_fragment.replace('varying vec3 vViewPosition;', '');
  const diffuse = kind === 2 ? 'diffuseColor.rgb' : 'diffuseColor.rgb * ( 1.0 - metalnessFactor )';
  const src = lib.fragmentShader
    .replace('#include <lights_physical_pars_fragment>', pars)
    // #undef STANDARD: lights_fragment_begin reads the DFG look-up texture under it
    .replace(
      '#include <lights_physical_fragment>',
      `LambertMaterial material;\nmaterial.diffuseColor = ${diffuse};\nmaterial.specularStrength = 0.0;\n#undef STANDARD`,
    );
  if (src === lib.fragmentShader || !src.includes('LambertMaterial material;') || !src.includes('RE_Direct_Lambert')) return 0; // (another three: nothing changed)
  lib.fragmentShader = src;
  if (THREE.ShaderLib.standard.fragmentShader !== src) THREE.ShaderLib.standard.fragmentShader = src;
  return (matteKind = kind === 2 ? 2 : 1);
}

/** The warm-up through compileAsync (see the top of this file). */
function warmAsync(r, log) {
  const gl = r.gl;
  const render = gl.render;
  const t0 = performance.now();
  let seen; // the warm-up sample (null: the scene before any) whose programs are compiled
  let busy = false;
  let over = false;
  let lots = 0;
  let ms = 0;
  gl.render = function (scene, camera) {
    if (over || scene !== r.scene) return render.call(this, scene, camera);
    if (busy) return; // a lot compiles: no picture this frame
    if (r.warm?.done) {
      over = true;
      const parallel = gl.extensions.has(PSC);
      log(
        `[perf-warm] ${JSON.stringify({ t: Math.round((performance.now() - t0) / 100) / 10, ms: Math.round(ms), lots, progs: (gl.info.programs || []).length, parallel })}`,
      );
      return render.call(this, scene, camera);
    }
    const lot = r.warm ? r.warm.group : null;
    if (lot !== seen) {
      seen = lot;
      busy = true;
      r.studyWarmHold = true; // the warm-up waits for this lot
      const t = performance.now();
      const done = () => {
        busy = false;
        lots++;
        ms += performance.now() - t;
      };
      try {
        // (without the extension compileAsync only waits 10 ms after the same compile, and three warns in the
        // console: a problem to the lab)
        if (gl.extensions.has(PSC)) gl.compileAsync(scene, camera).then(done, done);
        else (gl.compile(scene, camera), setTimeout(done, 10));
      } catch {
        done();
      }
      return;
    }
    const out = render.call(this, scene, camera); // the lot drawn once: its programs' first use, its textures sent
    r.studyWarmHold = false;
    return out;
  };
  return 1;
}

/** Applies the page-level study keys of `qx` (STUDY.qx) to renderer `r`, just built (its WebGLRenderer
 *  exists, nothing compiled yet). */
export function studyPage(r, qx, log = (s) => console.log(s)) {
  if (!qx || !PAGE_KEYS.some((k) => k in qx)) return;
  const said = {};
  try {
    if ('aa' in qx) said.aa = Boolean(r.q.aa);
    if (qx.matte) said.matte = matteShader(qx.matte === 2 ? 2 : 1);
    if (qx.shaderCheck === 0 || qx.shaderCheck === false) ((r.gl.debug.checkShaderErrors = false), (said.shaderCheck = 0));
    if (qx.warmAsync) said.warmAsync = warmAsync(r, log);
    const ctx = r.gl.getContext();
    said.ctx = { aa: Boolean(ctx.getContextAttributes?.()?.antialias), samples: ctx.getParameter(ctx.SAMPLES) };
  } catch (e) {
    console.warn('[perf-page] failed', e);
  }
  log(`[perf-page] ${JSON.stringify(said)}`);
}
