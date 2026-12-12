/*
 * Bonhomme: a snowman runner. https://github.com/gre/bonhomme
 * Copyright (C) 2014-2026 @greweb
 *
 * This program is free software: you can redistribute it and/or modify it under the terms of the
 * GNU General Public License as published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version. See LICENSE.
 */

// Light effects ("Effet de lumière", a device setting): one full-screen pass at the end of the
// composer, fed by a cheap blurred copy of the image. Purely cosmetic.
//
//   maquette : tilt-shift (default). Only the very top and the strip below the snowman soften,
//              colours livelier, a light glow: the run looks like a toy model railway.
//   doree    : low warm sun, bluish shadows, warm glow
//   reve     : a soft bright copy screened over the sharp image
//   teal     : teal shadows, orange lights (adventure film)
//
// Cost: 3 passes at quarter resolution (4-tap box down-sample, then a separable 9-tap gaussian
// in 5 bilinear fetches each way) + 1 full-resolution pass of 2-6 fetches. No 32-tap disc.
//
// Input: a display-referred image (high: … → OutputPass → looks → LightPass; medium: the scene drawn
// already tone mapped and sRGB-encoded into the composer's target, see render3d.js #loadPost).
import { RawShaderMaterial, WebGLRenderTarget, HalfFloatType, LinearFilter, Vector2 } from '../../vendor/three/three.module.min.js';
import { Pass, FullScreenQuad } from '../../vendor/three/addons/postprocessing/Pass.js';

const LOOK_IDS = { maquette: 0, doree: 1, reve: 2, teal: 3 };

// Per quality: tilt-shift strength at the top / below the snowman, blur width (fraction of the
// screen height, gaussian sigma), saturation boost, glow (high already has the bloom: less glow).
const LEVELS = {
  full: { top: 0.75, bot: 1, sigma: 0.0085, sat: 0.26, glow: 0.35 },
  mild: { top: 0.5, bot: 0.75, sigma: 0.006, sat: 0.32, glow: 1 },
};

const VERT = /* glsl */ `
precision highp float;
uniform mat4 modelViewMatrix, projectionMatrix;
attribute vec3 position;
attribute vec2 uv;
varying vec2 vUv;
void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;

const HEAD = /* glsl */ `
precision highp float;
uniform sampler2D tDiffuse;
varying vec2 vUv;
vec3 toDisplay(vec3 c) { return clamp(c, 0.0, 1.0); }
float luma(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
float satOf(vec3 c) { float a = max(c.r, max(c.g, c.b)), b = min(c.r, min(c.g, c.b)); return a > 0.0 ? (a - b) / a : 0.0; }
`;

// quarter resolution: rgb = 4×4 box average, a = what shines (bright and colourful counts more than white snow)
const DOWN =
  HEAD +
  /* glsl */ `
uniform vec2 uTexel;
float shine(vec3 c) { return luma(c) * smoothstep(0.55, 1.0, max(c.r, max(c.g, c.b))) * mix(0.03, 1.0, satOf(c)); }
void main() {
  vec3 a = toDisplay(texture2D(tDiffuse, vUv + uTexel * vec2(-1.0, -1.0)).rgb);
  vec3 b = toDisplay(texture2D(tDiffuse, vUv + uTexel * vec2(1.0, -1.0)).rgb);
  vec3 c = toDisplay(texture2D(tDiffuse, vUv + uTexel * vec2(-1.0, 1.0)).rgb);
  vec3 d = toDisplay(texture2D(tDiffuse, vUv + uTexel * vec2(1.0, 1.0)).rgb);
  gl_FragColor = vec4((a + b + c + d) * 0.25, (shine(a) + shine(b) + shine(c) + shine(d)) * 0.25);
}`;

// separable 9-tap gaussian in 5 bilinear fetches
const BLUR = /* glsl */ `
precision highp float;
uniform sampler2D tDiffuse;
uniform vec2 uDir;
varying vec2 vUv;
void main() {
  vec4 s = texture2D(tDiffuse, vUv) * 0.2270270270;
  s += (texture2D(tDiffuse, vUv + uDir * 1.3846153846) + texture2D(tDiffuse, vUv - uDir * 1.3846153846)) * 0.3162162162;
  s += (texture2D(tDiffuse, vUv + uDir * 3.2307692308) + texture2D(tDiffuse, vUv - uDir * 3.2307692308)) * 0.0702702703;
  gl_FragColor = s;
}`;

const FINAL =
  HEAD +
  /* glsl */ `
uniform sampler2D tBlur;
uniform vec2 uBlurTexel;
uniform float uMix, uFocusY, uTop, uBot, uSat, uGlow;
vec3 satur(vec3 c, float k) { return max(mix(vec3(luma(c)), c, k), 0.0); }
void main() {
  vec3 o = toDisplay(texture2D(tDiffuse, vUv).rgb);
  vec4 b4 = texture2D(tBlur, vUv);
  vec3 b = b4.rgb;
  // glow: energy of what shines around, with the hue of the surroundings
  vec3 glow = b4.a * b / max(luma(b), 0.08);
  vec3 c;
#if LOOK == 0
  // tilt-shift. Gameplay first: everything from just below the snowman up to 82 % of the screen
  // stays sharp (what comes next is up the screen); only the far top edge softens a little, and
  // the strip behind him (below) a little more.
  float kTop = smoothstep(0.82, 1.02, vUv.y) * uTop;
  float kBot = (1.0 - smoothstep(uFocusY - 0.26, uFocusY - 0.05, vUv.y)) * uBot;
  c = mix(o, b, max(kTop, kBot));
  c = satur(c, 1.0 + uSat);
  c += glow * 0.6 * uGlow;
#elif LOOK == 1
  // golden hour: warm light, blue shadows
  float l = luma(o);
  vec3 w = mix(vec3(0.18, 0.22, 0.42), vec3(1.08, 0.9, 0.72), smoothstep(0.15, 0.95, l));
  c = o * mix(vec3(1.0), w, 0.5);
  c += glow * vec3(1.2, 0.95, 0.7) * 1.3 * uGlow;
#elif LOOK == 2
  // dreamy: a wider soft copy (4 more fetches of the small blurred image) screened over the sharp one
  vec2 t = uBlurTexel * 2.5;
  vec3 w = (texture2D(tBlur, vUv + vec2(t.x, t.y)).rgb + texture2D(tBlur, vUv - vec2(t.x, t.y)).rgb
          + texture2D(tBlur, vUv + vec2(t.x, -t.y)).rgb + texture2D(tBlur, vUv - vec2(t.x, -t.y)).rgb + b) * 0.2;
  vec3 s = 1.0 - (1.0 - o) * (1.0 - w * w);
  c = mix(o, s * 0.96, 0.7);
#else
  // teal & orange
  float l = luma(o);
  vec3 t = mix(vec3(0.0, 0.32, 0.4), vec3(1.0, 0.62, 0.32), smoothstep(0.2, 0.8, l));
  c = mix(o, o * 0.55 + t * 0.5 * l * 1.4, 0.5);
  c = mix(c, c * c * (3.0 - 2.0 * c), 0.35);
  c += glow * vec3(1.2, 0.8, 0.5) * uGlow;
#endif
  gl_FragColor = vec4(clamp(mix(o, c, uMix), 0.0, 1.0), 1.0);
}`;

export class LightPass extends Pass {
  /** { look: 'maquette'|'doree'|'reve'|'teal', level: 'full'|'mild' } */
  constructor({ look = 'maquette', level = 'full' } = {}) {
    super();
    this.look = look in LOOK_IDS ? look : 'maquette';
    this.level = LEVELS[level] || LEVELS.full;
    this.mix = 1;
    this.focusY = 0.2; // snowman's feet on screen (0 = bottom), smoothed by the renderer
    const mk = (frag, uniforms) => new RawShaderMaterial({ vertexShader: VERT, fragmentShader: frag, uniforms, depthTest: false, depthWrite: false });
    this.down = mk(DOWN, { tDiffuse: { value: null }, uTexel: { value: new Vector2() } });
    this.blur = mk(BLUR, { tDiffuse: { value: null }, uDir: { value: new Vector2() } });
    this.final = mk(FINAL, {
      tDiffuse: { value: null },
      tBlur: { value: null },
      uBlurTexel: { value: new Vector2() },
      uMix: { value: 1 },
      uFocusY: { value: 0.2 },
      uTop: { value: 0 },
      uBot: { value: 0 },
      uSat: { value: 0 },
      uGlow: { value: 0 },
    });
    this.quad = new FullScreenQuad(null);
    this.rtA = this.rtB = null;
    this.built = null;
  }

  setLook(look) {
    if (!(look in LOOK_IDS) || look === this.look) return;
    this.look = look;
    this.built = null; // rebuild the shader
  }

  setSize(width, height) {
    const w = Math.max(1, Math.ceil(width / 4)),
      h = Math.max(1, Math.ceil(height / 4));
    if (this.rtA && this.rtA.width === w && this.rtA.height === h) return;
    this.rtA?.dispose();
    this.rtB?.dispose();
    const mk = () => {
      const rt = new WebGLRenderTarget(w, h, { type: HalfFloatType, depthBuffer: false });
      rt.texture.minFilter = rt.texture.magFilter = LinearFilter;
      return rt;
    };
    this.rtA = mk();
    this.rtB = mk();
  }

  #draw(renderer, mat, target) {
    this.quad.material = mat;
    renderer.setRenderTarget(target);
    this.quad.render(renderer);
  }

  render(renderer, writeBuffer, readBuffer) {
    if (this.built !== this.look) {
      this.built = this.look;
      this.final.defines = { LOOK: LOOK_IDS[this.look] };
      this.final.needsUpdate = true;
    }
    if (!this.rtA) this.setSize(readBuffer.width, readBuffer.height);
    const lv = this.level;
    // 1. quarter resolution box
    this.down.uniforms.tDiffuse.value = readBuffer.texture;
    this.down.uniforms.uTexel.value.set(1 / readBuffer.width, 1 / readBuffer.height);
    this.#draw(renderer, this.down, this.rtA);
    // 2-3. gaussian (step in quarter-res texels so the blur is the same fraction of the screen everywhere)
    const step = Math.min(2.5, Math.max(1, (lv.sigma * this.rtA.height) / 1.73));
    this.blur.uniforms.tDiffuse.value = this.rtA.texture;
    this.blur.uniforms.uDir.value.set(step / this.rtA.width, 0);
    this.#draw(renderer, this.blur, this.rtB);
    this.blur.uniforms.tDiffuse.value = this.rtB.texture;
    this.blur.uniforms.uDir.value.set(0, step / this.rtA.height);
    this.#draw(renderer, this.blur, this.rtA);
    // 4. the look, full resolution
    const u = this.final.uniforms;
    u.tDiffuse.value = readBuffer.texture;
    u.tBlur.value = this.rtA.texture;
    u.uBlurTexel.value.set(step / this.rtA.width, step / this.rtA.height);
    u.uMix.value = this.mix;
    u.uFocusY.value = this.focusY;
    u.uTop.value = lv.top;
    u.uBot.value = lv.bot;
    u.uSat.value = lv.sat;
    u.uGlow.value = lv.glow;
    this.#draw(renderer, this.final, this.renderToScreen ? null : writeBuffer);
  }

  dispose() {
    this.down.dispose();
    this.blur.dispose();
    this.final.dispose();
    this.quad.dispose();
    this.rtA?.dispose();
    this.rtB?.dispose();
  }
}
