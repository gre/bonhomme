/*
 * Bonhomme: a snowman runner. https://github.com/gre/bonhomme
 * Copyright (C) 2014-2026 @greweb
 *
 * This program is free software: you can redistribute it and/or modify it under the terms of the
 * GNU General Public License as published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version. See LICENSE.
 */

// The « high » picture, from the scene to the display, in one full-resolution pass: bloom added, colour
// grade, tone mapping, sRGB, contact shadows. The same maths as one pass each (additive blend, GradeShader,
// OutputPass, the « ao » look and its copy of the depth), without writing and reading back the whole screen
// between them: on a retina screen the GPU's time goes there. What follows (looks, light effect) works on the
// finished picture, in two light targets (10 bits a colour, no depth): half the bytes of the composer's own.
import * as THREE from '../../vendor/three/three.module.min.js';
import { Pass, FullScreenQuad } from '../../vendor/three/addons/postprocessing/Pass.js';
import { UnrealBloomPass } from '../../vendor/three/addons/postprocessing/UnrealBloomPass.js';
import { createLook } from './looks.js';
import { GradeShader } from './models.js';

/** UnrealBloomPass without its last step: the bloom stays in `texture` (half resolution), FinishPass adds it. */
export class BloomPass extends UnrealBloomPass {
  get texture() {
    return this.renderTargetsHorizontal[0].texture;
  }

  #draw(renderer, material, target) {
    this._fsQuad.material = material;
    renderer.setRenderTarget(target);
    this._fsQuad.render(renderer);
  }

  render(renderer, writeBuffer, readBuffer) {
    const u = this.highPassUniforms;
    u.tDiffuse.value = readBuffer.texture;
    u.luminosityThreshold.value = this.threshold;
    this.#draw(renderer, this.materialHighPassFilter, this.renderTargetBright);
    let from = this.renderTargetBright;
    for (let i = 0; i < this.nMips; i++) {
      const blur = this.separableBlurMaterials[i];
      const h = this.renderTargetsHorizontal[i];
      const v = this.renderTargetsVertical[i];
      blur.uniforms.colorTexture.value = from.texture;
      blur.uniforms.direction.value = UnrealBloomPass.BlurDirectionX;
      this.#draw(renderer, blur, h);
      blur.uniforms.colorTexture.value = h.texture;
      blur.uniforms.direction.value = UnrealBloomPass.BlurDirectionY;
      this.#draw(renderer, blur, v);
      from = v;
    }
    const c = this.compositeMaterial.uniforms;
    c.bloomStrength.value = this.strength;
    c.bloomRadius.value = this.radius;
    c.bloomTintColors.value = this.bloomTintColors;
    this.#draw(renderer, this.compositeMaterial, this.renderTargetsHorizontal[0]);
  }
}

const FINISH = /* glsl */ `
uniform sampler2D tBloom;
uniform float uBloom, uVig, uSat;
#include <tonemapping_pars_fragment>
vec3 finish(vec2 uv) {
  vec3 c = tex(uv);
  if (uBloom > 0.0) c += texture2D(tBloom, uv).rgb;
#ifdef GRADE
  float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
  c = mix(vec3(l), c, uSat);
  // cool shadows, warm highlights
  c *= mix(vec3(0.9, 0.96, 1.12), vec3(1.05, 1.0, 0.94), smoothstep(0.05, 0.9, l));
  vec2 d = uv - 0.5;
  c *= 1.0 - uVig * smoothstep(0.25, 0.85, dot(d, d) * 2.2);
#endif
  return sRGBTransferOETF(vec4(NeutralToneMapping(c), 1.0)).rgb;
}
void main() { gl_FragColor = vec4(clamp(finish(vUv) * contact(vUv), 0.0, 1.0), 1.0); }
`;

export class FinishPass extends Pass {
  /** { scene, camera, bloom: BloomPass, grade: boolean, ao: options of the « ao » look } */
  constructor(composer, { scene, camera, bloom, grade, ao }) {
    super();
    this.composer = composer;
    this.needsSwap = false; // render() hands its own targets to the next passes; the next frame starts from the scene's
    const drawn = composer.readBuffer;
    const run = composer.render;
    composer.render = (dt) => {
      composer.readBuffer = drawn;
      run.call(composer, dt);
    };
    // (three has no constant for this type: it takes WebGL's own name)
    this.targets = [0, 1].map(() => new THREE.WebGLRenderTarget(1, 1, { type: 'UNSIGNED_INT_2_10_10_10_REV', internalFormat: 'RGB10_A2', depthBuffer: false }));
    this.scene3d = scene; // not `scene`: the composer's RenderPass is the one with that field
    this.camera3d = camera;
    this.bloom = bloom;
    this.ao = createLook(THREE, composer.renderer, 'ao', ao);
    this.last = performance.now();
    this.uniforms = Object.assign(this.ao.uniforms, {
      tBloom: { value: null },
      uBloom: { value: 0 },
      toneMappingExposure: { value: 1 },
      uVig: { value: GradeShader.uniforms.uVig.value },
      uSat: { value: GradeShader.uniforms.uSat.value },
    });
    this.material = new THREE.ShaderMaterial({
      name: 'finish',
      vertexShader: this.ao.material.vertexShader,
      fragmentShader: this.ao.body + FINISH,
      uniforms: this.uniforms,
      defines: grade ? { GRADE: '' } : {},
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
    });
    this.quad = new FullScreenQuad(this.material);
  }

  setSize(width, height) {
    for (const t of this.targets) t.setSize(width, height);
  }

  render(renderer, writeBuffer, readBuffer) {
    const now = performance.now();
    const dt = Math.min(0.1, (now - this.last) / 1000);
    this.last = now;
    // the scene's buffer is not written again before the end of this pass: its depth is read in place
    const { texture: src, depthTexture: depth, width, height } = readBuffer;
    this.ao.update({ src, depth, camera: this.camera3d, scene: this.scene3d, dt, width, height });
    this.ao.drawPre();
    const u = this.uniforms;
    u.uBloom.value = this.bloom.enabled ? 1 : 0;
    u.tBloom.value = this.bloom.texture;
    u.toneMappingExposure.value = renderer.toneMappingExposure;
    this.quad.material = this.material;
    renderer.setRenderTarget(this.renderToScreen ? null : this.targets[0]);
    this.quad.render(renderer);
    [this.composer.readBuffer, this.composer.writeBuffer] = this.targets;
  }

  dispose() {
    for (const t of this.targets) t.dispose();
    this.ao.dispose();
    this.material.dispose();
    this.quad.dispose();
  }
}
