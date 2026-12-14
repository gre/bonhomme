/*
 * Bonhomme: a snowman runner. https://github.com/gre/bonhomme
 * Copyright (C) 2014-2026 @greweb
 *
 * This program is free software: you can redistribute it and/or modify it under the terms of the
 * GNU General Public License as published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version. See LICENSE.
 */

// Snow ground and trails for the three.js renderer (purely visual, never touches the simulation).
//
// Trails: a render target that scrolls with the world as a ring buffer along z. Every frame the
// snowmen (and the snow they lose, and the fireballs above) "stamp" into it:
//   R = groove depth, G = raised rim of pushed snow, B = wet / melted snow,
//   A = trail style of the wardrobe (0 plain, 0.25 glitter).
// Stamps use the original 2014 footprint brushes (assets/textures/footprints.png, the author’s own art) to get
// a grainy, packed-snow edge. The ground shader reads this texture to darken the bottom of the
// groove (shadow), light the rim, and bend the normals (the sun then shades both sides).
//
// Tyre tracks: a second texture on the same ring (same mapping, same clearing), where the cars'
// wheels draw thin lines of slush (R) that fade with the world clock; only the roads read it.
import * as THREE from '../../vendor/three/three.module.min.js';
import { TRACE } from './flags.js';

// Trail looks (?trace=). Default F (chosen Dec 2026); ?trace=0 = the v1.2 groove (darker bottom, bright rim).
// Every other look is lighter than the fresh snow: packed snow left behind, never a dark ribbon.
//   A packed snow   smooth bright band, soft edge, relief lit only where it faces the sun
//   B frost glitter A + twinkling ice glints in the packed snow
//   C 2014 stamps   irregular white brush stamps (size, offset, gaps), like the original game
//   D powder ridges packed centre + little powder piles pushed to both sides
//   E rolled prints a chain of round packed prints (the ball bounces), no continuous ribbon
//   F fresh powder  D + glints + wavier, patchier path with varied piles (the default)
const MODE = { '': 0, A: 1, B: 2, C: 3, D: 4, E: 5, F: 6 }[TRACE] ?? 0;
// path shape per look: lateral wobble (× r), width wobble, gaps, stamp spacing (× r), side piles
const SHAPE = [
  { jit: 0, wvar: 0, skip: 0, step: 0.3 },
  { jit: 0.1, wvar: 0.14, skip: 0, step: 0.3 },
  { jit: 0.1, wvar: 0.14, skip: 0, step: 0.3 },
  { jit: 0.22, wvar: 0.22, skip: 0.3, step: 0.42, rand: 0.25 },
  { jit: 0.08, wvar: 0.12, skip: 0, step: 0.3, piles: 0.42 },
  { jit: 0.2, wvar: 0.2, skip: 0, step: 0.8, rand: 0.18, prints: true },
  { jit: 0.26, wvar: 0.32, skip: 0, step: 0.3, piles: 0.5, rand: 0.1, patch: true, pileVar: true },
][MODE];

const X0 = -200; // trail texture covers x ∈ [X0, X0 + TW]
const TW = 720;
const TH = 2048; // ring length along z (world units)
const SIZES = { low: [384, 1024], medium: [512, 1536], high: [1024, 2048] };
const MAX_STAMPS = 768;
const MAX_TYRES = 192; // wheel segments per flush (2 per car per frame): the cars past it wait a frame
const TYRE_FADE = 14000; // ms of world time for a fresh track to fade out (linear)

const TRAIL_STYLE = { neige: 0, pattes: 0, paillettes: 0.25 };

/** The world band the trail ring holds is [to, to + TH - 96] (stamps elsewhere would wrap around). When
 *  the view [zTop, zBot] goes up or (retour 40: the practice village, below the start) down, the ring
 *  follows: returns the new `to` and the world bands to clear (their rows get reused). Pure. */
export function ringMove(clearedTo, zTop, zBot) {
  const target = zTop - 64;
  if (target < clearedTo) return { to: target, bands: [[Math.max(target, clearedTo - TH + 1), clearedTo]] };
  if (zBot + 32 > clearedTo + TH - 96) {
    const to = Math.min(target, zBot + 32 - (TH - 96));
    return { to, bands: [[Math.max(clearedTo + TH - 96, to), to + TH]] }; // (a jump of more than the ring: all of it)
  }
  return { to: clearedTo, bands: [] };
}
export const TRAIL_RING = { TH, guard: 96 };

export class Trails {
  constructor(gl, quality = 'medium') {
    this.gl = gl;
    this.uniforms = {
      uTrail: { value: null },
      uTrailMap: { value: new THREE.Vector4(X0, TW, TH, 0) },
      uTrailTime: { value: 0 },
      uTyre: { value: null },
    };
    this.camera = new THREE.OrthographicCamera(X0, X0 + TW, TH, 0, -10, 10);
    this.scene = new THREE.Scene();
    // stamps: instanced quads, MAX blending (a groove never gets shallower)
    const geo = new THREE.InstancedBufferGeometry();
    const quad = new THREE.PlaneGeometry(2, 2);
    geo.setIndex(quad.index);
    geo.setAttribute('position', quad.attributes.position);
    this.aPos = new THREE.InstancedBufferAttribute(new Float32Array(MAX_STAMPS * 2), 2).setUsage(THREE.DynamicDrawUsage);
    this.aRad = new THREE.InstancedBufferAttribute(new Float32Array(MAX_STAMPS), 1).setUsage(THREE.DynamicDrawUsage);
    this.aKind = new THREE.InstancedBufferAttribute(new Float32Array(MAX_STAMPS * 4), 4).setUsage(THREE.DynamicDrawUsage);
    this.aRot = new THREE.InstancedBufferAttribute(new Float32Array(MAX_STAMPS * 2), 2).setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('aPos', this.aPos);
    geo.setAttribute('aRad', this.aRad);
    geo.setAttribute('aKind', this.aKind);
    geo.setAttribute('aRot', this.aRot);
    this.brush = new THREE.TextureLoader().load('assets/textures/footprints.png');
    this.stampMat = new THREE.ShaderMaterial({
      defines: { TRACE_MODE: MODE },
      uniforms: { uBrush: { value: this.brush } },
      transparent: true,
      depthTest: false,
      depthWrite: false,
      blending: THREE.CustomBlending,
      blendEquation: THREE.MaxEquation,
      blendSrc: THREE.OneFactor,
      blendDst: THREE.OneFactor,
      vertexShader: `
        attribute vec2 aPos; attribute float aRad; attribute vec4 aKind; attribute vec2 aRot;
        varying vec2 vP; varying vec4 vK; varying vec2 vB;
        void main() {
          vP = position.xy * 1.35;               // quad covers the rim too
          vK = aKind;
          float c = cos(aRot.x), s = sin(aRot.x);
          vec2 q = mat2(c, s, -s, c) * vP;
          float v = aRot.y;                      // brush variant 0..5 (3x2 atlas)
          vB = (vec2(mod(v, 3.0), floor(v / 3.0)) + q * 0.5 / 1.35 + 0.5) / vec2(3.0, 2.0);
          gl_Position = projectionMatrix * modelViewMatrix * vec4(aPos + vP * aRad, 0.0, 1.0);
        }`,
      fragmentShader: `
        uniform sampler2D uBrush;
        varying vec2 vP; varying vec4 vK; varying vec2 vB;
        void main() {
          float d = length(vP);
          float grain = texture2D(uBrush, vB).a;
          float groove = (1.0 - smoothstep(0.45, 1.0, d)) * (0.78 + 0.22 * grain);
          float rim = smoothstep(0.7, 1.0, d) * (1.0 - smoothstep(1.0, 1.35, d)) * (0.45 + 0.55 * grain);
          float wet = (1.0 - smoothstep(0.3, 1.1, d)) * (0.7 + 0.3 * grain);
          #if TRACE_MODE == 3
            groove = grain * (1.0 - smoothstep(0.8, 1.3, d));   // the 2014 brush itself: splattery edge
            rim = 0.0;
          #endif
          if (vK.x < 0.0) {
            // a little pile of powder pushed aside (G only): grainy round blob
            float pile = smoothstep(0.15, 0.85, (1.0 - smoothstep(0.0, 1.1, d)) * (0.35 + 0.9 * grain)) * -vK.x;
            gl_FragColor = vec4(0.0, pile, 0.0, 0.0);
            return;
          }
          gl_FragColor = vec4(groove * vK.x, rim * vK.y, wet * vK.z, vK.w * (1.0 - smoothstep(0.75, 1.0, d)));
        }`,
    });
    this.stamps = new THREE.Mesh(geo, this.stampMat);
    this.stamps.frustumCulled = false;
    this.scene.add(this.stamps);
    // band clearing (the ring buffer re-uses the rows far behind for the rows ahead)
    this.clearScene = new THREE.Scene();
    // writes 0 in all four channels (the style channel included)
    this.clearMat = new THREE.ShaderMaterial({
      blending: THREE.NoBlending,
      depthTest: false,
      depthWrite: false,
      vertexShader: 'void main() { gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
      fragmentShader: 'void main() { gl_FragColor = vec4(0.0); }',
    });
    this.clearQuads = [0, 1].map(() => {
      const m = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), this.clearMat);
      m.frustumCulled = false;
      this.clearScene.add(m);
      return m;
    });
    // tyre tracks: instanced segments (a capsule from a to b), MAX blending like the stamps
    const tg = new THREE.InstancedBufferGeometry();
    tg.setIndex(quad.index);
    tg.setAttribute('position', quad.attributes.position);
    this.tA = new THREE.InstancedBufferAttribute(new Float32Array(MAX_TYRES * 4), 4).setUsage(THREE.DynamicDrawUsage);
    this.tW = new THREE.InstancedBufferAttribute(new Float32Array(MAX_TYRES * 2), 2).setUsage(THREE.DynamicDrawUsage);
    tg.setAttribute('aAB', this.tA);
    tg.setAttribute('aW', this.tW);
    this.tyreMat = new THREE.ShaderMaterial({
      transparent: true,
      depthTest: false,
      depthWrite: false,
      blending: THREE.CustomBlending,
      blendEquation: THREE.MaxEquation,
      blendSrc: THREE.OneFactor,
      blendDst: THREE.OneFactor,
      vertexShader: `
        attribute vec4 aAB; attribute vec2 aW;
        varying vec2 vP; varying float vS; varying vec2 vW;
        void main() {
          vec2 a = aAB.xy, b = aAB.zw;
          vec2 d = b - a;
          float len = length(d);
          vec2 u = len > 1e-3 ? d / len : vec2(1.0, 0.0);
          vec2 n = vec2(-u.y, u.x);
          float hw = aW.x;
          // the quad covers the segment, its round caps and the slush on both sides (1.8 half-widths)
          vec2 p = mix(a - u * hw * 1.8, b + u * hw * 1.8, position.x * 0.5 + 0.5) + n * position.y * hw * 1.8;
          vP = vec2(dot(p - a, u), position.y * 1.8);
          vS = len;
          vW = aW;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 0.0, 1.0);
        }`,
      fragmentShader: `
        varying vec2 vP; varying float vS; varying vec2 vW;
        void main() {
          // distance to the segment, in half-widths: a capsule with a soft edge (R), the slush it
          // pushes to both sides (G)
          float t = clamp(vP.x, 0.0, vS);
          float d = length(vec2((vP.x - t) / vW.x, vP.y));
          float line = 1.0 - smoothstep(0.5, 0.95, d);
          float rim = smoothstep(0.7, 1.0, d) * (1.0 - smoothstep(1.25, 1.8, d));
          gl_FragColor = vec4(line, rim * 0.8, 0.0, 0.0) * vW.y;
        }`,
    });
    this.tyreMesh = new THREE.Mesh(tg, this.tyreMat);
    this.tyreMesh.frustumCulled = false;
    this.tyreScene = new THREE.Scene();
    this.tyreScene.add(this.tyreMesh);
    // the fading: now and then, the whole tyre texture loses a little (subtracted: 8 bits never stall)
    this.fadeMat = new THREE.ShaderMaterial({
      uniforms: { uK: { value: 0 } },
      transparent: true,
      depthTest: false,
      depthWrite: false,
      blending: THREE.CustomBlending,
      blendEquation: THREE.ReverseSubtractEquation,
      blendSrc: THREE.OneFactor,
      blendDst: THREE.OneFactor,
      vertexShader: 'void main() { gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
      fragmentShader: 'uniform float uK; void main() { gl_FragColor = vec4(uK); }',
    });
    this.fadeQuad = new THREE.Mesh(new THREE.PlaneGeometry(TW + 4, TH + 4), this.fadeMat);
    this.fadeQuad.position.set(X0 + TW / 2, TH / 2, 0);
    this.fadeQuad.frustumCulled = false;
    this.fadeScene = new THREE.Scene();
    this.fadeScene.add(this.fadeQuad);
    this.tn = 0;
    this.wheels = new Map(); // car key -> its two rear wheels' last points [xL, zL, xR, zR, seen]
    this.n = 0;
    this.last = new Map();
    this.gain = 1; // strength of the next stamps (the other players' trails are lighter, see render3d)
    this.setQuality(quality);
  }

  setQuality(q) {
    const [w, h] = SIZES[q] || SIZES.medium;
    if (this.rt && this.rt.width === w) return;
    this.rt?.dispose();
    this.rt = new THREE.WebGLRenderTarget(w, h, {
      depthBuffer: false,
      stencilBuffer: false,
      generateMipmaps: false,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
    });
    this.rt.texture.wrapT = THREE.RepeatWrapping;
    this.uniforms.uTrail.value = this.rt.texture;
    // tyre tracks: half the resolution across (they mostly run along x), the same along z
    this.tyreRT?.dispose();
    this.tyreRT = new THREE.WebGLRenderTarget(w >> 1, h, {
      depthBuffer: false,
      stencilBuffer: false,
      generateMipmaps: false,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
    });
    this.tyreRT.texture.wrapT = THREE.RepeatWrapping;
    this.uniforms.uTyre.value = this.tyreRT.texture;
    this.reset();
  }

  /** Forget every trail (new run, back to the menu). */
  reset() {
    this.needClear = true;
    this.clearedTo = null;
    this.last.clear();
    this.wheels.clear();
    this.n = 0;
    this.tn = 0;
  }

  /** Tyre tracks of the cars (render only, from their simulated places): each car's two rear wheels draw a
   *  thin line of slush from where they were at the last call. cars: [{ key, x, y, vx, ca?, sa?, cross? }],
   *  already limited to the ones in view; past MAX_TYRES segments, the others wait for the next flush. */
  tyres(cars) {
    for (const c of cars) {
      const full = this.tn + 4 > MAX_TYRES; // (2 segments, each maybe twice at the seam)
      // heading: the crossroads' cars turn (ca, sa), the others drive along x
      const ux = c.cross ? c.ca : c.vx < 0 ? -1 : 1;
      const uz = c.cross ? c.sa : 0;
      // rear axle 27 behind the centre, the wheels 20 on each side (models.js, the v2 car)
      const bx = c.x - ux * 27;
      const bz = c.y - uz * 27;
      const xL = bx - uz * 20;
      const zL = bz + ux * 20;
      const xR = bx + uz * 20;
      const zR = bz - ux * 20;
      let w = this.wheels.get(c.key);
      if (!w) this.wheels.set(c.key, (w = [xL, zL, xR, zR, true]));
      w[4] = true;
      if (full) continue; // past the cap: it keeps its last points and draws the whole way next time
      const d = Math.abs(w[0] - xL) + Math.abs(w[1] - zL);
      if (d < 0.5) continue; // stopped (a red light) or just seen: nothing new, the last point stays
      if (d < 160) {
        this.#segment(w[0], w[1], xL, zL);
        this.#segment(w[2], w[3], xR, zR);
      }
      ((w[0] = xL), (w[1] = zL), (w[2] = xR), (w[3] = zR));
    }
  }

  #segment(x0, z0, x1, z1) {
    if (this.clearedTo == null) return;
    if (Math.max(x0, x1) < X0 || Math.min(x0, x1) > X0 + TW) return;
    if (Math.min(z0, z1) < this.clearedTo || Math.max(z0, z1) > this.clearedTo + TH - 96) return;
    const zr = ((z0 % TH) + TH) % TH;
    const z1r = zr + z1 - z0;
    this.#pushTyre(x0, zr, x1, z1r);
    // near the seam of the ring: also on the other side
    if (Math.min(zr, z1r) < 7) this.#pushTyre(x0, zr + TH, x1, z1r + TH);
    else if (Math.max(zr, z1r) > TH - 7) this.#pushTyre(x0, zr - TH, x1, z1r - TH);
  }

  #pushTyre(x0, z0, x1, z1) {
    if (this.tn >= MAX_TYRES) return;
    const i = this.tn++;
    this.tA.array[i * 4] = x0;
    this.tA.array[i * 4 + 1] = z0;
    this.tA.array[i * 4 + 2] = x1;
    this.tA.array[i * 4 + 3] = z1;
    this.tW.array[i * 2] = 3.5; // half a tyre track (the tyre is 6 wide, models.js, plus its splash)
    this.tW.array[i * 2 + 1] = 0.5 + Math.random() * 0.2; // a little uneven: slush, not paint
  }

  /** One stamp at world (x, z), radius r. kind: { groove, rim, wet } in 0..1. */
  stamp(x, z, r, groove = 1, rim = 1, wet = 0, style = 0) {
    if (x < X0 - r || x > X0 + TW + r) return;
    // The ring only holds [clearedTo, clearedTo + TH): a stamp outside it would wrap around and
    // show up somewhere else on screen, with nobody there (e.g. a player 1 500 units away).
    if (this.clearedTo != null && (z < this.clearedTo - r || z > this.clearedTo + TH - 96 + r)) return;
    const zr = ((z % TH) + TH) % TH;
    this.#push(x, zr, r, groove, rim, wet, style);
    // near the seam of the ring: also stamp on the other side
    if (zr < r * 1.4) this.#push(x, zr + TH, r, groove, rim, wet, style);
    else if (zr > TH - r * 1.4) this.#push(x, zr - TH, r, groove, rim, wet, style);
  }

  #push(x, z, r, g, rim, wet, style = 0) {
    if (this.n >= MAX_STAMPS) return;
    const i = this.n++;
    if (this.gain !== 1) ((g *= this.gain), (rim *= this.gain), (wet *= this.gain));
    this.aPos.array[i * 2] = x;
    this.aPos.array[i * 2 + 1] = z;
    this.aRad.array[i] = r;
    this.aKind.array[i * 4] = g;
    this.aKind.array[i * 4 + 1] = rim;
    this.aKind.array[i * 4 + 2] = wet;
    this.aKind.array[i * 4 + 3] = style;
    this.aRot.array[i * 2] = Math.random() * Math.PI * 2;
    this.aRot.array[i * 2 + 1] = Math.floor(Math.random() * 6);
  }

  /** Continuous groove for something that moves (id = snowman, ball…): stamps along its path.
   *  look: wardrobe trail ('neige', 'paillettes', 'pattes'). */
  trace(id, x, z, r, groove = 1, rim = 1, wet = 0, look = 'neige') {
    const style = TRAIL_STYLE[look] || 0;
    if (look === 'pattes') return this.#prints(id, x, z, r, wet, style);
    if (MODE) return this.#shaped(id, x, z, r, groove, rim, wet, style);
    const l = this.last.get(id);
    if (!l) {
      this.last.set(id, { x, z, seen: true });
      return this.stamp(x, z, r, groove, rim, wet, style);
    }
    l.seen = true;
    const dx = x - l.x;
    const dz = z - l.z;
    const d = Math.sqrt(dx * dx + dz * dz);
    if (d < r * 0.12) return; // not moved enough yet: wait (the last stamp stays the reference)
    this.last.set(id, { x, z, seen: true });
    if (d > 260) return this.stamp(x, z, r, groove, rim, wet, style); // teleport (new run): no line
    const step = Math.max(1.5, r * 0.3);
    const n = Math.min(64, Math.ceil(d / step));
    for (let k = 1; k <= n; k++) this.stamp(l.x + (dx * k) / n, l.z + (dz * k) / n, r, groove, rim, wet, style);
  }

  /** Study looks: the same path, but wobbling, varying in width, with gaps, piles or prints. */
  #shaped(id, x, z, r, groove, rim, wet, style) {
    const S = SHAPE;
    let l = this.last.get(id);
    if (!l?.ph) {
      // new path, or one started by another look (paws → rolling switches to a groove): keep its last point
      const ph = Array.from({ length: 7 }, () => Math.random() * 6.283);
      const fresh = { x, z, seen: true, s: 0, acc: 0, pile: 0, ph };
      if (l) Object.assign(fresh, { x: l.x, z: l.z });
      this.last.set(id, (l = fresh));
      if (fresh.x === x && fresh.z === z) return;
    }
    l.seen = true;
    const dx = x - l.x;
    const dz = z - l.z;
    const d = Math.sqrt(dx * dx + dz * dz);
    if (d < 0.5) return;
    if (d > 260) return Object.assign(l, { x, z, acc: 0 });
    const ux = dx / d;
    const uz = dz / d;
    const step = Math.max(1.5, r * S.step);
    l.acc += d;
    while (l.acc >= step) {
      l.acc -= step;
      const t = 1 - l.acc / d;
      const s = l.s + d * t;
      const px = l.x + dx * t;
      const pz = l.z + dz * t;
      // smooth wobble along the distance travelled: no straight ribbon, no per-stamp noise
      let wob = Math.sin(s / (r * 2.3) + l.ph[0]) * 0.6 + Math.sin(s / (r * 0.9) + l.ph[1]) * 0.4;
      let wid = Math.sin(s / (r * 1.7) + l.ph[2]) * 0.6 + Math.sin(s / (r * 0.6) + l.ph[3]) * 0.4;
      let g = groove;
      if (S.patch) {
        // F: slower swings too, and patches where the snow is barely packed (powder falling off him)
        wob = wob * 0.75 + Math.sin(s / (r * 5.1) + l.ph[4]) * 0.45;
        wid = wid * 0.8 + Math.sin(s / (r * 3.7) + l.ph[5]) * 0.35;
        const pk = Math.sin(s / (r * 2.9) + l.ph[6]) + Math.sin(s / (r * 1.3) + l.ph[4] * 2) * 0.5;
        g *= pk < -0.9 ? 0.35 + Math.random() * 0.2 : 0.8 + Math.random() * 0.2;
      }
      const rnd = S.rand ? 1 + (Math.random() - 0.5) * 2 * S.rand : 1;
      const off = (S.jit * wob + (S.rand ? (Math.random() - 0.5) * S.rand : 0)) * r;
      const rr = r * (1 + S.wvar * wid) * rnd;
      if (!(S.skip && Math.random() < S.skip)) this.stamp(px - uz * off, pz + ux * off, rr, g, S.prints ? 1 : rim, wet, style);
      if (S.piles) {
        l.pile += step;
        while (l.pile >= r * S.piles) {
          l.pile -= r * S.piles * (S.pileVar ? 0.3 + Math.random() * 1.3 : 1);
          for (const side of [-1, 1]) {
            if (Math.random() < (S.pileVar ? 0.3 + 0.3 * Math.sin(s / (r * 4) + side) : 0.4)) continue;
            const o = rr * (1.02 + Math.random() * 0.3) * side + off;
            const jx = (Math.random() - 0.5) * r * 0.3;
            this.stamp(
              px - uz * o + ux * jx,
              pz + ux * o + uz * jx,
              r * (S.pileVar ? 0.1 + Math.random() ** 2 * 0.48 : 0.16 + Math.random() * 0.3),
              -(0.5 + Math.random() * 0.5),
              0,
              0,
              0,
            );
          }
        }
      }
    }
    l.s += d;
    l.x = x;
    l.z = z;
  }

  /** Separate prints instead of a groove: animal paws. */
  #prints(id, x, z, r, wet, style) {
    let l = this.last.get(id);
    if (l?.side == null) {
      // new path, or one started as a groove (end of a roll): restart the prints from its last point
      const fresh = { x: l ? l.x : x, z: l ? l.z : z, seen: true, acc: 0, side: 1 };
      this.last.set(id, (l = fresh));
      if (fresh.x === x && fresh.z === z) return;
    }
    l.seen = true;
    const dx = x - l.x;
    const dz = z - l.z;
    const d = Math.sqrt(dx * dx + dz * dz);
    if (d < 0.5) return;
    if (d > 260) return Object.assign(l, { x, z, acc: 0 });
    const ux = dx / d;
    const uz = dz / d;
    const every = r * 1.5;
    l.acc = (l.acc || 0) + d;
    while (l.acc >= every) {
      l.acc -= every;
      const t = 1 - l.acc / d;
      const px = l.x + dx * t;
      const pz = l.z + dz * t;
      l.side = -(l.side || 1);
      const cx = px - uz * l.side * r * 0.45;
      const cz = pz + ux * l.side * r * 0.45;
      this.stamp(cx, cz, r * 0.3, 0.95, 0.8, wet, style);
      for (const a of [-0.6, 0, 0.6]) {
        const ax = ux * Math.cos(a) - uz * Math.sin(a);
        const az = uz * Math.cos(a) + ux * Math.sin(a);
        this.stamp(cx + ax * r * 0.42, cz + az * r * 0.42, r * 0.12, 0.95, 0.7, wet, style);
      }
    }
    l.x = x;
    l.z = z;
  }

  /** Before each frame: clear the rows that are about to appear ahead, render the new stamps. */
  flush(zTop, zBot = zTop, wt = 0) {
    const gl = this.gl;
    this.uniforms.uTrailTime.value = performance.now() / 1000;
    // retour 40: the ring also follows the view downwards (the practice village, below the start)
    const down = this.clearedTo != null && ringMove(this.clearedTo, zTop, zBot).to > this.clearedTo;
    // the tyre tracks fade with the world clock (a paused game keeps them), by whole steps of 1/255 (what
    // an 8-bit target subtracts), 2 at least; the remainder carries over. Only while some can be left.
    if (this.tn) this.tyreWt = wt;
    const dt = wt - (this.fadeT ?? wt);
    const steps = dt > 0 ? Math.min(255, Math.floor((dt / TYRE_FADE) * 255)) : 0;
    const fadeNow = steps >= 2 && wt - (this.tyreWt ?? -Infinity) < TYRE_FADE * 1.2;
    if (dt <= 0 || dt > TYRE_FADE) this.fadeT = wt; // (the clock went back or jumped: start again from here)
    else if (fadeNow) this.fadeT += (steps / 255) * TYRE_FADE;
    else if (steps >= 2) this.fadeT = wt; // nothing left to fade
    // nothing to clear nor stamp this frame: skip the render-target switch (a full tile flush on mobile GPUs)
    if (!this.needClear && !this.n && !this.tn && !fadeNow && !down && this.clearedTo != null && zTop - 64 >= this.clearedTo) {
      this.#forget();
      return;
    }
    const prevTarget = gl.getRenderTarget();
    const prevAuto = gl.autoClear;
    gl.autoClear = false;
    gl.setRenderTarget(this.rt);
    if (this.needClear) {
      const cc = gl.getClearColor(new THREE.Color());
      const ca = gl.getClearAlpha();
      gl.setClearColor(0x000000, 0);
      gl.clear(true, false, false);
      gl.setRenderTarget(this.tyreRT);
      gl.clear(true, false, false);
      gl.setRenderTarget(this.rt);
      gl.setClearColor(cc, ca);
      this.needClear = false;
      this.clearedTo = zTop;
    }
    if (this.clearedTo == null) this.clearedTo = zTop - 64;
    const mv = ringMove(this.clearedTo, zTop, zBot);
    for (const [z0, z1] of mv.bands) this.#clearBand(z0, z1);
    this.clearedTo = mv.to;
    if (this.n) {
      for (const a of [this.aPos, this.aRad, this.aKind, this.aRot]) {
        a.clearUpdateRanges(); // only the stamps of this frame go to the GPU (768 slots)
        a.addUpdateRange(0, this.n * a.itemSize);
        a.needsUpdate = true;
      }
      this.stamps.geometry.instanceCount = this.n;
      gl.render(this.scene, this.camera);
      this.n = 0;
    }
    if (this.tn || fadeNow) {
      gl.setRenderTarget(this.tyreRT);
      if (fadeNow) {
        this.fadeMat.uniforms.uK.value = steps / 255;
        gl.render(this.fadeScene, this.camera);
      }
      if (this.tn) {
        for (const a of [this.tA, this.tW]) {
          a.clearUpdateRanges();
          a.addUpdateRange(0, this.tn * a.itemSize);
          a.needsUpdate = true;
        }
        this.tyreMesh.geometry.instanceCount = this.tn;
        gl.render(this.tyreScene, this.camera);
        this.tn = 0;
      }
    }
    gl.setRenderTarget(prevTarget);
    gl.autoClear = prevAuto;
    this.#forget();
  }

  /** The paths (snowmen, cars) not seen since the last flush are forgotten. */
  #forget() {
    for (const [id, l] of this.last) {
      if (!l.seen) this.last.delete(id);
      else l.seen = false;
    }
    for (const [k, w] of this.wheels) {
      if (!w[4]) this.wheels.delete(k);
      else w[4] = false;
    }
  }

  #clearBand(z0, z1) {
    const a = ((z0 % TH) + TH) % TH;
    const len = z1 - z0;
    const parts =
      a + len <= TH
        ? [[a, len]]
        : [
            [a, TH - a],
            [0, a + len - TH],
          ];
    this.clearQuads.forEach((q, i) => {
      const p = parts[i];
      q.visible = Boolean(p);
      if (!p) return;
      q.position.set(X0 + TW / 2, p[0] + p[1] / 2, 0);
      q.scale.set(TW + 4, p[1] + 1, 1);
    });
    this.gl.render(this.clearScene, this.camera);
    this.gl.setRenderTarget(this.tyreRT);
    this.gl.render(this.clearScene, this.camera);
    this.gl.setRenderTarget(this.rt);
  }
}

// the trails in the ground shader: reads uTrail at wp, changes `snow`, sets tGroove, tRim, tWet, tRelief, tSpark
const TRAIL_GLSL = `        vec4 tr = texture2D(uTrail, vec2((wp.x - uTrailMap.x) / uTrailMap.y, mod(wp.y, uTrailMap.z) / uTrailMap.z));
        float tu = (wp.x - uTrailMap.x) / uTrailMap.y;
        tr *= smoothstep(0.0, 0.02, tu) * (1.0 - smoothstep(0.98, 1.0, tu)); // nothing outside the trail map (no clamped streaks)
        float tGroove = tr.r;
        float tRim = tr.g * (1.0 - tr.r);
        float tWet = tr.b;
        float tRelief = -tGroove * 7.0 + tRim * 2.5;
        float tSpark = 0.0;
        #if TRACE_MODE == 0
          snow = mix(snow, snow * vec3(0.5, 0.58, 0.74), tGroove * 0.7);   // shadowed bottom of the groove
          snow = mix(snow, vec3(1.06, 1.07, 1.1), tRim * 0.6);             // packed, bright rim
        #else
          // packed snow is smoother and whiter than the grainy fresh snow: the trail is lighter
          vec3 packedCol = vec3(1.03, 1.05, 1.1);   // cool white: the warm sun keeps it neutral
          float tEdge = tRim * (1.0 - tGroove);
          #if TRACE_MODE == 1 || TRACE_MODE == 2
            snow = mix(snow, packedCol, tGroove * 0.85);
            snow = mix(snow, vec3(1.08, 1.1, 1.14), tEdge * 0.6);
            tRelief = -tGroove * 2.2 + tEdge * 3.4;
          #elif TRACE_MODE == 3
            snow = mix(snow, vec3(1.07, 1.09, 1.13), tGroove * 0.95);
            tRelief = tGroove * 1.6;
          #elif TRACE_MODE == 4 || TRACE_MODE == 6
            snow = mix(snow, packedCol, tGroove * 0.7);
            snow = mix(snow, vec3(1.1, 1.12, 1.16), tRim * 0.8);         // powder piles: the whitest
            tRelief = -tGroove * 1.6 + tRim * 3.2;
          #elif TRACE_MODE == 5
            snow = mix(snow, packedCol, tGroove * 0.8);
            snow = mix(snow, vec3(1.08, 1.1, 1.14), tEdge * 0.65);
            tRelief = -tGroove * 3.0 + tEdge * 3.2;
          #endif
          #if TRACE_MODE == 2 || TRACE_MODE == 6
            // frost glitter: sparse ice crystals in the packed snow that twinkle
            vec2 gc = floor(wp * 1.3);
            float gh = fract(sin(dot(gc, vec2(12.9898, 78.233))) * 43758.5453);
            float gr = length(fract(wp * 1.3) - 0.5);
            float tw = pow(max(0.0, sin(uTrailTime * (1.4 + gh * 2.0) + gh * 70.0)), 10.0);
            tSpark = step(0.82, gh) * (1.0 - smoothstep(0.05, 0.3, gr)) * tw * clamp(tGroove + tRim * 0.6, 0.0, 1.0);
          #endif
        #endif
        snow = mix(snow, snow * vec3(0.55, 0.62, 0.74), tWet * 0.55);    // wet, melted snow
        float sty = tr.a;
        if (sty > 0.12) {
          // glitter: tiny golden specks in the groove
          float h = fract(sin(dot(floor(wp * 0.9), vec2(12.9898, 78.233))) * 43758.5453);
          snow += vec3(1.0, 0.82, 0.35) * step(0.86, h) * clamp(tGroove + tRim, 0.0, 1.0) * 0.9;
        }
`;

// Off the field (forest borders, x < 0 or x > fieldW): the snow a little darker and bluer, so the
// playable corridor reads brighter than the off-piste (#83: same white everywhere before). GROUND_OFF 0
// (?qx=contrast:0) gives back the former, fainter tint.
const OFF_PISTE = `        #if GROUND_OFF
          float field = smoothstep(-26.0, 0.0, wp.x) * (1.0 - smoothstep(uFieldW, uFieldW + 26.0, wp.x));
          snow *= mix(vec3(0.82, 0.86, 0.93), vec3(1.0), field);
        #else
          float field = smoothstep(-8.0, 0.0, wp.x) * (1.0 - smoothstep(uFieldW, uFieldW + 8.0, wp.x));
          snow *= mix(vec3(0.95, 0.965, 0.99), vec3(1.0), field);
        #endif`;

/** Ground material: the author's snow texture at two scales + large-scale variation + trails. */
export function snowGroundMaterial({ snowTex, macroTex, normalTex, trails, fieldW, contrast = true }) {
  const mat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.82,
    metalness: 0,
    normalMap: normalTex,
    normalScale: new THREE.Vector2(0.28, 0.28),
  });
  mat.defines = { TRACE_MODE: MODE, TRACE_SHADE: [0, 0.45, 0.3, 0.2, 0.35, 0.45, 0.55][MODE].toFixed(2), GROUND_OFF: contrast ? 1 : 0 };
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, trails.uniforms, { uSnow: { value: snowTex }, uMacro: { value: macroTex }, uFieldW: { value: fieldW } });
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vWPos;')
      .replace('#include <fog_vertex>', '#include <fog_vertex>\nvWPos = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        varying vec3 vWPos;
        uniform sampler2D uSnow; uniform sampler2D uMacro; uniform sampler2D uTrail; uniform vec4 uTrailMap; uniform float uFieldW; uniform float uTrailTime;
        vec2 mirrorUV(vec2 p) { return abs(mod(p, 2.0) - 1.0); }
        vec3 bumpNormal(vec3 pos, vec3 n, float h) {
          vec3 sx = dFdx(pos), sy = dFdy(pos);
          vec3 r1 = cross(sy, n), r2 = cross(n, sx);
          float det = dot(sx, r1);
          vec3 grad = sign(det) * (dFdx(h) * r1 + dFdy(h) * r2);
          return normalize(abs(det) * n - grad);
        }`,
      )
      .replace(
        '#include <map_fragment>',
        `vec2 wp = vWPos.xz;
        vec3 s1 = texture2D(uSnow, mirrorUV(wp / 300.0)).rgb;
        vec3 s2 = texture2D(uSnow, mirrorUV(mat2(0.8, -0.6, 0.6, 0.8) * wp / 820.0 + 0.37)).rgb;
        float macro = texture2D(uMacro, wp / 2300.0).r;
        vec3 snow = mix(s1, s2, 0.4);
        snow = 0.98 - (0.98 - snow) * 0.8;                 // soft grain: the colour comes from the props, not the ground
        snow *= 0.94 + 0.1 * macro;                        // gentle large-scale variation: no visible tiling
${OFF_PISTE}
${TRAIL_GLSL}        diffuseColor.rgb *= snow;`,
      )
      .replace(
        '#include <roughnessmap_fragment>',
        '#include <roughnessmap_fragment>\nroughnessFactor = mix(roughnessFactor, 0.25, tWet);\nroughnessFactor = mix(roughnessFactor, 0.6, tGroove * 0.5);',
      )
      .replace(
        '#include <normal_fragment_maps>',
        `#include <normal_fragment_maps>
        #if TRACE_MODE == 0
          normal = bumpNormal(-vViewPosition, normal, tRelief);
        #else
          {
            // relief that only adds light: a slope turned to the sun shines, one turned away
            // keeps (almost) the flat shading, so the trail never reads darker than the snow
            vec3 nb = bumpNormal(-vViewPosition, normal, tRelief);
            #if NUM_DIR_LIGHTS > 0
              vec3 Ld = directionalLights[0].direction;
              normal = dot(nb, Ld) > dot(normal, Ld) ? nb : normalize(mix(normal, nb, TRACE_SHADE));
            #else
              normal = nb;
            #endif
          }
        #endif`,
      )
      .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += vec3(0.85, 0.93, 1.0) * tSpark * 2.2;');
  };
  mat.customProgramCacheKey = () => 'bonhomme-snow-ground-' + MODE + (contrast ? 'c' : '');
  return mat;
}

// the same trail code for the low ground: reads tr0 (fetched outside), assigns the outer variables
/** Trails over a road (feedback 22, 34, 82): a lightweight transparent layer above the asphalt that reads
 *  the same trail texture, so the snow trail has the exact same soft, continuous shape as on the snow (no
 *  blocky noise / checkerboard). MeshBasicMaterial keeps it cheap on Mali-T830 so it stays on in low quality. */
export function roadTrailMaterial(trails) {
  const mat = new THREE.MeshBasicMaterial({
    color: 0xe2ebf5,
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -3,
    polygonOffsetUnits: -3,
  });
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, trails.uniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vWPos;')
      .replace('#include <fog_vertex>', '#include <fog_vertex>\nvWPos = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vWPos;\nuniform sampler2D uTrail; uniform sampler2D uTyre; uniform vec4 uTrailMap;')
      .replace(
        '#include <map_fragment>',
        `vec2 wp = vWPos.xz;
        float tu = (wp.x - uTrailMap.x) / uTrailMap.y;
        vec2 tuv = vec2(tu, mod(wp.y, uTrailMap.z) / uTrailMap.z);
        float edge = smoothstep(0.0, 0.02, tu) * (1.0 - smoothstep(0.98, 1.0, tu));
        vec4 tr = texture2D(uTrail, tuv) * edge;
        vec2 ty = texture2D(uTyre, tuv).rg * edge;   // the cars' tyre tracks (fading): wet line, slush pushed aside
        // smooth snow trail on the dark asphalt; darker slush where wet (fireballs / melting)
        float a = clamp(tr.r * 0.9 + tr.g * (1.0 - tr.r) * 0.45 + tr.b * 0.25, 0.0, 1.0) * 0.62;
        float at = ty.r * 0.85;
        float ar = ty.g * (1.0 - ty.r) * 0.35;
        float am = max(a, max(at, ar));
        if (am < 0.006) discard;
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.42, 0.49, 0.58), clamp(tr.b * 0.85, 0.0, 1.0));
        // tyre tracks: a dark wet line edged with grey slush on the asphalt, dark furrows through the
        // snow the snowmen left there
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.74, 0.8, 0.87), ar / am);
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.11, 0.13, 0.16), at / am);
        diffuseColor.a *= am;`,
      );
  };
  mat.customProgramCacheKey = () => 'bonhomme-road-trails-4';
  return mat;
}

const TRAIL_LITE = TRAIL_GLSL.replace(/vec4 tr = texture2D\(uTrail,[^\n]*\n/, 'vec4 tr = tr0;\n').replace(
  /float (tGroove|tRim|tWet|tRelief|tSpark) =/g,
  '$1 =',
);

/** Ground material of the low level (weak tablets): the same snow and trails, for a fraction of the
 *  cost. The ground is flat, so its lighting needs no per-pixel PBR: the sky and the sun are passed in
 *  as two colours (`lights`, from setGroundLights) and only the trails bend the normal (relief
 *  computed on the plane, without the view-space tangent frame). No normal map of the grain, no
 *  specular sheen, no shadow (low has none). On a Mali-T830 this ground was half the frame time
 *  (PERF.md). A MeshBasicMaterial underneath: fog, tone mapping and colour space as on every other
 *  material. */
export function snowGroundLite({ snowTex, macroTex, trails, fieldW, study = {}, contrast = true }) {
  const mat = new THREE.MeshBasicMaterial({ color: 0xffffff });
  const lights = { uSkyL: { value: new THREE.Color() }, uSunL: { value: new THREE.Color() }, uSunDir: { value: new THREE.Vector3(0, 1, 0) } };
  mat.userData.lights = lights;
  mat.defines = {
    TRACE_MODE: MODE,
    TRACE_SHADE: [0, 0.45, 0.3, 0.2, 0.35, 0.45, 0.55][MODE].toFixed(2),
    GF_TEX: study.tex ?? 3,
    GF_RELIEF: study.relief ?? 1,
    GF_TRAIL: study.trail ?? 1,
    GROUND_OFF: contrast ? 1 : 0,
  };
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, trails.uniforms, lights, { uSnow: { value: snowTex }, uMacro: { value: macroTex }, uFieldW: { value: fieldW } });
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vWPos;')
      .replace('#include <fog_vertex>', '#include <fog_vertex>\nvWPos = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        varying vec3 vWPos;
        uniform sampler2D uSnow; uniform sampler2D uMacro; uniform sampler2D uTrail; uniform vec4 uTrailMap; uniform float uFieldW; uniform float uTrailTime;
        uniform vec3 uSkyL; uniform vec3 uSunL; uniform vec3 uSunDir;
        vec2 mirrorUV(vec2 p) { return abs(mod(p, 2.0) - 1.0); }`,
      )
      .replace(
        '#include <map_fragment>',
        `vec2 wp = vWPos.xz;
        vec3 s1 = texture2D(uSnow, mirrorUV(wp / 300.0)).rgb;
        #if GF_TEX == 3
        vec3 s2 = texture2D(uSnow, mirrorUV(mat2(0.8, -0.6, 0.6, 0.8) * wp / 820.0 + 0.37)).rgb;
        float macro = texture2D(uMacro, wp / 2300.0).r;
        vec3 snow = mix(s1, s2, 0.4);
        #else
        vec3 snow = s1; float macro = 0.5;
        #endif
        snow = 0.98 - (0.98 - snow) * 0.8;
        snow *= 0.94 + 0.1 * macro;
${OFF_PISTE}
        // most of the ground has no trail: its logic (and the frost glitter) only where there is one
        float tGroove = 0.0, tRim = 0.0, tWet = 0.0, tRelief = 0.0, tSpark = 0.0;
        #if GF_TRAIL
        vec4 tr0 = texture2D(uTrail, vec2((wp.x - uTrailMap.x) / uTrailMap.y, mod(wp.y, uTrailMap.z) / uTrailMap.z));
        if (tr0.r + tr0.g + tr0.b + tr0.a > 0.004) {
${TRAIL_LITE}
        }
        #endif
        // relief of the trails on the flat ground: slope of tRelief along the plane (world x, z)
        // (derivatives outside any branch: tRelief is 0 where there is no trail)
        float lit = uSunDir.y;
        #if GF_RELIEF == 1
        vec2 hx = dFdx(wp), hy = dFdy(wp);
        float det = hx.x * hy.y - hx.y * hy.x;
        float dhx = dFdx(tRelief), dhy = dFdy(tRelief);
        if (abs(dhx) + abs(dhy) > 1e-5 && abs(det) > 1e-6) {
          vec2 g = vec2(dhx * hy.y - dhy * hx.y, dhy * hx.x - dhx * hy.x) / det;   // dh/dx, dh/dz
          vec3 nb = normalize(vec3(-g.x, 1.0, -g.y));
          float lb = dot(nb, uSunDir);
          #if TRACE_MODE == 0
            lit = lb;
          #else
            lit = lb > lit ? lb : dot(normalize(mix(vec3(0.0, 1.0, 0.0), nb, TRACE_SHADE)), uSunDir);
          #endif
        }
        #endif
        diffuseColor.rgb *= snow * (uSkyL + uSunL * max(lit, 0.0)) + vec3(0.85, 0.93, 1.0) * tSpark * 2.2;`,
      );
  };
  mat.customProgramCacheKey = () => 'bonhomme-snow-ground-lite-' + MODE + JSON.stringify(study) + (contrast ? 'c' : '');
  return mat;
}

/** Light colours of the low ground (snowGroundLite), from the scene's hemisphere light and sun:
 *  what three's Lambert would give a flat, upward ground (irradiance × 1/π). */
export function setGroundLights(mat, hemi, sun, gain = 1) {
  const L = mat.userData.lights;
  if (!L) return;
  L.uSkyL.value.copy(hemi.color).multiplyScalar((hemi.intensity * gain) / Math.PI);
  L.uSunL.value.copy(sun.color).multiplyScalar((sun.intensity * gain) / Math.PI);
  L.uSunDir.value.subVectors(sun.position, sun.target.position).normalize();
}
