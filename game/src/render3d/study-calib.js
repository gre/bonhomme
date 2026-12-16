/*
 * Bonhomme: a snowman runner. https://github.com/gre/bonhomme
 * Copyright (C) 2014-2026 @greweb
 *
 * This program is free software: you can redistribute it and/or modify it under the terms of the
 * GNU General Public License as published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version. See LICENSE.
 */

// Perf study (study branch only, docs/PERF.md « Study branch only »): what the device is, and how fast its
// JavaScript runs against the Raspberry Pi 4 of the node benches. Loaded by the profiler only (?profil=1).
//   [perf-caps] {plat, chrome, cores, mem, gpu, samples, buf, ext, prec, cal}
// `cal`: a fixed JS workload timed here, ms: [100 000 Matrix4.multiplyMatrices, a 200 000-entry Map filled
// then read], the best of 3 rounds each (the first rounds pay the JIT). The same in node:
// node test/study/calib.mjs → the device / Pi factor of every node timing.
import { Matrix4 } from '../../vendor/three/three.module.min.js';
import { fitLines } from './profiler.js';

const MAT_N = 100000;
const MAP_N = 200000;
const ROUNDS = 3;

function matWork() {
  // a rotation multiplied by a small rotation: the values stay bounded, every product depends on the last
  const m = new Matrix4().makeRotationX(0.3);
  const step = new Matrix4().makeRotationY(0.001);
  for (let i = 0; i < MAT_N; i++) m.multiplyMatrices(m, step);
  return m.elements[0];
}

function mapWork() {
  const map = new Map();
  for (let i = 0; i < MAP_N; i++) map.set(i, i);
  let sum = 0;
  for (let i = 0; i < MAP_N; i++) sum += map.get(i);
  return sum;
}

/** The calibration workload: { mat, map } ms (best of the rounds), `first` the first round's, `check` a
 *  checksum of the work done. */
export function calibrate(now = () => performance.now()) {
  const best = [Infinity, Infinity];
  const first = [0, 0];
  let check = 0;
  for (let k = 0; k < ROUNDS; k++) {
    const t0 = now();
    check = matWork();
    const t1 = now();
    check += mapWork();
    const t2 = now();
    if (k === 0) ((first[0] = t1 - t0), (first[1] = t2 - t1));
    best[0] = Math.min(best[0], t1 - t0);
    best[1] = Math.min(best[1], t2 - t1);
  }
  const r1 = (x) => Math.round(x * 10) / 10;
  return { mat: r1(best[0]), map: r1(best[1]), first: first.map(r1), check };
}

/** The [perf-caps] line(s) of a renderer's device (at most 300 characters each). */
export function capsLines(r) {
  const three = r.gl;
  const gl = three.getContext();
  const nav = typeof navigator === 'object' && navigator ? navigator : {};
  const safe = (f, d = null) => {
    try {
      return f() ?? d;
    } catch {
      return d;
    }
  };
  const exts = safe(() => gl.getSupportedExtensions(), []) || [];
  const has = (n) => (exts.includes(n) ? 1 : 0);
  const dbg = safe(() => gl.getExtension('WEBGL_debug_renderer_info'));
  const gpu = String(safe(() => (dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER)), '?')).slice(0, 90);
  const cal = calibrate();
  const caps = {
    plat: nav.platform || '?', // armv8l: a 32-bit Chrome on a 64-bit Android
    chrome: Number(/Chrom(?:e|ium)\/(\d+)/.exec(nav.userAgent || '')?.[1]) || 0,
    cores: nav.hardwareConcurrency || 0,
    mem: nav.deviceMemory || 0,
    gpu,
    samples: safe(() => gl.getParameter(gl.MAX_SAMPLES), 0),
    buf: `${gl.drawingBufferWidth}x${gl.drawingBufferHeight}`,
    // WEBGL_multi_draw, KHR_parallel_shader_compile, EXT_disjoint_timer_query_webgl2, EXT_color_buffer_float
    ext: {
      md: has('WEBGL_multi_draw'),
      psc: has('KHR_parallel_shader_compile'),
      tq: has('EXT_disjoint_timer_query_webgl2'),
      cbf: has('EXT_color_buffer_float'),
    },
    prec: safe(() => three.capabilities.precision, '?'), // the shader precision three chose
    cal: [cal.mat, cal.map], // ms: 100 000 Matrix4 products, a 200 000-entry Map (best of 3; node: test/study/calib.mjs)
    cal1: cal.first, // the first round (cold JIT)
  };
  return fitLines('[perf-caps]', {}, caps);
}
