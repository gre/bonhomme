/*
 * Bonhomme: a snowman runner. https://github.com/gre/bonhomme
 * Copyright (C) 2014-2026 @greweb
 *
 * This program is free software: you can redistribute it and/or modify it under the terms of the
 * GNU General Public License as published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version. See LICENSE.
 */

// Perf study (study branch only, docs/PERF.md « Study branch only »): qx=nullgl:<set>, WebGL calls of the
// renderer's context replaced by functions that do nothing, and put back exactly (study-ab.js: it can
// alternate, qx=ab:nullgl,nullgl:all|draw|uniform|buffer|state). What is left in js[2] of [perf] is three's
// own JavaScript plus the calls still made. Never with &glcount=1 (its wrappers would be what is removed).
// The no-op takes the method's place on the context (no wrapper stays when the toggle is off), so in a
// nulled window `sw` of [perf] reads 0 when useProgram is in the set (all): the profiler's counter is under it.
//   draw     drawArrays, drawElements, drawArraysInstanced, drawElementsInstanced, drawRangeElements
//   uniform  every uniform* upload (uniform1f … uniform4uiv, uniformMatrix*)
//   buffer   bufferSubData (the updates of existing buffers; a new buffer's bufferData stays)
//   state    the render state: enable, disable, blend*, depth*, stencil*, cullFace, frontFace, colorMask,
//            polygonOffset, lineWidth, sampleCoverage, viewport, scissor, clear*, blitFramebuffer,
//            invalidate(Sub)Framebuffer
//   all      the four above, plus the binds: useProgram, bindVertexArray, bindBuffer, bindTexture,
//            activeTexture, bindFramebuffer, bindRenderbuffer
// The binds are only in `all`: alone they would send the live uniforms and draws to the wrong program
// (GL errors, another cost). In `all` the binds are remembered instead of made, and the rare calls that
// define a GL object (a new buffer's data, a vertex array's layout, a texture's pixels, a render target)
// make the remembered binds for real first, then run: what is built during a nulled window is whole.
// When a set ends: three's state cache and the context are reset together (state, all), three's uniform
// caches are emptied so that every uniform is sent again (uniform, all), and the buffers whose attribute
// changed meanwhile are sent again whole (buffer, all). The picture of a nulled window is frozen or
// wrong (that is the point); the trails drawn into their own texture during it are lost.
//
// Reading it (first run in a real browser: Chrome 158, Mac M1, frozen frame, low): js[2] went UP in the `all`
// windows (0.93 ms against 0.68) and a little in `draw` (0.91 against 0.83). In those same windows js[0] and
// js[1], which make no WebGL call on a frozen frame, rose by as much (+47 % and +58 % in `all`, +5 to +10 % in
// `draw`), and at equal js[0] the `uniform`, `buffer` and `state` windows read 5 to 10 % under the base: it is
// the whole thread that runs slower when the page sends nothing to the GPU process (the device lowers its
// clock or moves the thread), not the no-op path. So never read a nullgl window's js[2] alone:
//  - give qx=busy with it (app/study-run.js: the frame callback padded with a timed workload, so the thread is
//    as busy in every state) and compare js[2] at equal `ref`; or, on a slow device, &banc=3 when that fills
//    the frame; without either, divide js[2] by js[0] + js[1] of the same window (frozen frame only).
//  - what the alternation itself leaves behind, the same in every state of the page: the context object is in
//    V8's dictionary mode from the first restore on (`delete` does that even for one property: checked in
//    Node with %HasFastProperties), and three's call sites have seen two targets (the method, the no-op), so
//    the real calls of the "0" windows may go through V8's generic call path. Both make the base of a nullgl
//    page a little slower than the base of another page: compare the states inside the page, and its "0"
//    windows with those of a qx=ab:null page (at equal `ref`) to see how much that is. On the Mac it did not
//    show (js[2] / js[0]: 3.6 on the nullgl page, 3.7 on the null page).

import { registerToggle } from './study-ab.js';

const DRAW = ['drawArrays', 'drawElements', 'drawArraysInstanced', 'drawElementsInstanced', 'drawRangeElements'];
const UNIFORM = [];
for (const n of [1, 2, 3, 4]) for (const t of ['f', 'i', 'ui']) UNIFORM.push(`uniform${n}${t}`, `uniform${n}${t}v`);
UNIFORM.push('uniformMatrix2fv', 'uniformMatrix3fv', 'uniformMatrix4fv');
UNIFORM.push('uniformMatrix2x3fv', 'uniformMatrix2x4fv', 'uniformMatrix3x2fv', 'uniformMatrix3x4fv', 'uniformMatrix4x2fv', 'uniformMatrix4x3fv');
const BUFFER = ['bufferSubData'];
const STATE = `enable disable blendFunc blendFuncSeparate blendEquation blendEquationSeparate blendColor depthMask depthFunc
depthRange stencilMask stencilMaskSeparate stencilFunc stencilFuncSeparate stencilOp stencilOpSeparate cullFace frontFace
colorMask polygonOffset lineWidth sampleCoverage viewport scissor clear clearColor clearDepth clearStencil clearBufferfv
clearBufferiv clearBufferuiv clearBufferfi blitFramebuffer invalidateFramebuffer invalidateSubFramebuffer`.split(/\s+/);
const BINDS = ['useProgram', 'bindVertexArray', 'bindBuffer', 'bindTexture', 'activeTexture', 'bindFramebuffer', 'bindRenderbuffer'];
// the calls that define a GL object under a bind (only wrapped in `all`, where the binds are not made)
const DEF_VAO_BUFFER = ['vertexAttribPointer', 'vertexAttribIPointer'];
const DEF_VAO = ['enableVertexAttribArray', 'disableVertexAttribArray', 'vertexAttribDivisor'];
const DEF_BUFFER = ['bufferData'];
const DEF_TEX = `texImage2D texSubImage2D texStorage2D texImage3D texSubImage3D texStorage3D compressedTexImage2D
compressedTexSubImage2D compressedTexImage3D compressedTexSubImage3D texParameteri texParameterf generateMipmap`.split(/\s+/);
const DEF_TEX_FB = ['copyTexImage2D', 'copyTexSubImage2D', 'copyTexSubImage3D'];
const DEF_FB = `framebufferTexture2D framebufferRenderbuffer framebufferTextureLayer checkFramebufferStatus readPixels drawBuffers
readBuffer renderbufferStorage renderbufferStorageMultisample`.split(/\s+/);

/** What each set replaces (the names of the context's methods). */
export const NULLGL_SETS = { draw: DRAW, uniform: UNIFORM, buffer: BUFFER, state: STATE, all: [...DRAW, ...UNIFORM, ...BUFFER, ...STATE, ...BINDS] };

const noop = () => {};

/** Every buffer attribute the scene's objects draw from → its version now. */
function attributeVersions(scene) {
  const out = new Map();
  const add = (a) => {
    const b = a?.isInterleavedBufferAttribute ? a.data : a;
    if (b && typeof b.version === 'number') out.set(b, b.version);
  };
  scene.traverse((o) => {
    const g = o.geometry;
    if (g?.isBufferGeometry) {
      add(g.index);
      for (const k in g.attributes) add(g.attributes[k]);
    }
    if (o.isInstancedMesh) (add(o.instanceMatrix), add(o.instanceColor));
  });
  return out;
}

/** three's cache of the values each program's uniforms hold, emptied: all of them are sent again. */
function forgetUniforms(three) {
  const forget = (u) => {
    if (u.cache) u.cache.length = 0;
    if (u.seq) for (const c of u.seq) forget(c);
  };
  for (const p of three.info.programs || []) {
    try {
      forget(p.getUniforms());
    } catch {
      // (a program not linked yet: it has sent nothing)
    }
  }
}

/** The nullgl toggle of renderer `r`. */
export function nullglToggle(r) {
  const three = r.gl;
  const gl = three.getContext();
  let active = null; // { set, saved: [name, had own property, function], versions }

  function replace(saved, name, f) {
    if (typeof gl[name] !== 'function') return;
    saved.push([name, Object.prototype.hasOwnProperty.call(gl, name), gl[name]]);
    gl[name] = f;
  }

  /** `all`: the binds remembered, made for real only for the calls that define an object. */
  function nullBinds(saved) {
    const real = {};
    for (const n of BINDS) real[n] = gl[n];
    const ARRAY = gl.ARRAY_BUFFER;
    const ELEMENT = gl.ELEMENT_ARRAY_BUFFER;
    const FB = gl.FRAMEBUFFER;
    const DRAW_FB = gl.DRAW_FRAMEBUFFER;
    const READ_FB = gl.READ_FRAMEBUFFER;
    const CUBE = gl.TEXTURE_CUBE_MAP;
    const CUBE_FACE0 = gl.TEXTURE_CUBE_MAP_POSITIVE_X;
    let vao = null;
    let array = null;
    let unit = gl.TEXTURE0;
    let drawFb = null;
    let readFb = null;
    let rb = null;
    const buffers = new Map(); // other buffer targets → buffer
    const textures = new Map(); // unit * 65536 + target → texture
    const syncVao = () => real.bindVertexArray.call(gl, vao);
    const syncBuffer = (target) => {
      syncVao(); // (the element array binding belongs to the vertex array)
      if (target === ARRAY) real.bindBuffer.call(gl, ARRAY, array);
      else if (target !== ELEMENT) real.bindBuffer.call(gl, target, buffers.get(target) ?? null);
    };
    const syncTex = (target) => {
      const t = target >= CUBE_FACE0 && target < CUBE_FACE0 + 6 ? CUBE : target;
      real.activeTexture.call(gl, unit);
      real.bindTexture.call(gl, t, textures.get(unit * 65536 + t) ?? null);
    };
    const syncFb = () => {
      real.bindFramebuffer.call(gl, DRAW_FB, drawFb);
      real.bindFramebuffer.call(gl, READ_FB, readFb);
      real.bindRenderbuffer.call(gl, gl.RENDERBUFFER, rb);
    };
    replace(saved, 'useProgram', noop);
    replace(saved, 'bindVertexArray', (v) => void (vao = v));
    replace(saved, 'bindBuffer', (target, b) => {
      if (target === ARRAY) array = b;
      else if (target === ELEMENT) (syncVao(), real.bindBuffer.call(gl, target, b));
      else buffers.set(target, b);
    });
    replace(saved, 'activeTexture', (u) => void (unit = u));
    replace(saved, 'bindTexture', (target, t) => void textures.set(unit * 65536 + target, t));
    replace(saved, 'bindFramebuffer', (target, f) => {
      if (target === FB) drawFb = readFb = f;
      else if (target === DRAW_FB) drawFb = f;
      else readFb = f;
    });
    replace(saved, 'bindRenderbuffer', (target, x) => void (rb = x));
    const before = (names, sync) => {
      for (const n of names) {
        const f = gl[n];
        if (typeof f !== 'function') continue;
        replace(saved, n, function (...a) {
          sync(a[0]);
          return f.apply(gl, a);
        });
      }
    };
    before(DEF_VAO, syncVao);
    before(DEF_VAO_BUFFER, () => syncBuffer(ARRAY));
    before(DEF_BUFFER, syncBuffer);
    before(DEF_TEX, syncTex);
    before(DEF_TEX_FB, (target) => (syncTex(target), syncFb()));
    before(DEF_FB, syncFb);
  }

  function off() {
    if (!active) return;
    const { set, saved, versions } = active;
    active = null;
    // the methods back as they were (the last replaced first: `all` replaces some twice)
    for (let i = saved.length - 1; i >= 0; i--) {
      const [name, own, f] = saved[i];
      if (own) gl[name] = f;
      else delete gl[name];
    }
    if (set === 'all') gl.bindVertexArray(null); // (three's reset leaves the vertex array alone when it believes none is bound)
    if (set === 'state' || set === 'all') three.resetState(); // three's cache and the context agree again
    if (set === 'uniform' || set === 'all') forgetUniforms(three);
    if (versions) {
      // attributes changed during the window: three believes them sent
      for (const [a, v] of attributeVersions(r.scene)) {
        if (versions.get(a) === v) continue;
        a.clearUpdateRanges?.();
        a.version++;
      }
    }
  }

  function on(set) {
    const names = NULLGL_SETS[set];
    if (!names) return void console.warn(`[perf-nullgl] no set "${set}" (${Object.keys(NULLGL_SETS).join(', ')})`);
    const saved = [];
    if (set === 'all') three.resetState(); // from here three makes every bind it relies on: all of them are remembered
    for (const n of names) if (!BINDS.includes(n)) replace(saved, n, noop);
    if (set === 'all') nullBinds(saved);
    active = { set, saved, versions: set === 'buffer' || set === 'all' ? attributeVersions(r.scene) : null };
  }

  return {
    name: 'nullgl',
    set(v) {
      off();
      if (v !== false) on(v === true ? 'all' : String(v));
    },
  };
}

export const installNullgl = (r, qx) => registerToggle(nullglToggle(r), qx);
