/*
 * Bonhomme: a snowman runner. https://github.com/gre/bonhomme
 * Copyright (C) 2014-2026 @greweb
 *
 * This program is free software: you can redistribute it and/or modify it under the terms of the
 * GNU General Public License as published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version. See LICENSE.
 */

// Fall markers in one batch (render3d.js #updateCarrots). Each marker (nose planted in a snow mound,
// hat or scarf beside it) used to be its own group: ~7 draw calls, ~5 of them in the shadow pass,
// up to 40 on screen where the family falls again and again. Now each built marker is baked once into
// world-space arrays, sorted by material « look », and the markers on screen are drawn as a few merged
// meshes, one per look; those that cast a shadow still do, a few calls in the shadow pass in all. A look = a standard material without its colour, roughness,
// metalness and emission: those go into the vertices (colour attribute, and two of our own read by a
// small shader patch), so a hat, a scarf, a nose and a snow mound share one draw call; the knitted
// scarves (texture) have theirs. Same picture otherwise: same triangles,
// the same values per pixel as the uniforms they replace, still receiving the scene's shadows.
import * as THREE from '../../vendor/three/three.module.min.js';
import { SF } from './study.js'; // perf study switches (qx=jobSlice)

const PLAIN_COMPILE = THREE.Material.prototype.onBeforeCompile;
const MAPS = ['map', 'normalMap', 'alphaMap', 'bumpMap', 'aoMap', 'envMap'];

/** Batch key of a material: its look without what can go into the vertices (colour, roughness,
 *  metalness, emission), or the material itself when it is not a plain standard one. */
function lookOf(m) {
  const colored =
    m.type === 'MeshStandardMaterial' &&
    !m.vertexColors &&
    m.onBeforeCompile === PLAIN_COMPILE &&
    Boolean(m.color) &&
    !m.roughnessMap &&
    !m.metalnessMap &&
    !m.emissiveMap &&
    !m.lightMap;
  if (!colored) return { key: 'u|' + m.uuid, colored: false };
  const k = [
    m.transparent,
    m.opacity,
    m.depthWrite,
    m.depthTest,
    m.side,
    m.alphaTest,
    m.flatShading,
    m.fog,
    m.toneMapped,
    m.envMapIntensity,
    m.blending,
    m.premultipliedAlpha,
  ];
  for (const t of MAPS) k.push(m[t]?.uuid || '');
  return { key: 'c|' + k.join('|'), colored: true };
}

/** The snow spots on the scarves: their frequency (per world unit). */
const SPOT = 0.32;

/** The shader patch of a batch material: roughness, metalness and emission per vertex (same values as
 *  the uniforms of the markers' own materials), and the snow settled on the scarves lying in it: small
 *  spots (a noise of the world position, so each scarf has its own), on what faces up, as many as the
 *  scarf's amount (aRM.z, 0 elsewhere). */
function perVertexPbr(shader) {
  shader.vertexShader = shader.vertexShader
    .replace(
      '#include <common>',
      '#include <common>\nattribute vec3 aRM;\nattribute vec3 aEmi;\nvarying vec3 vRM;\nvarying vec3 vEmi;\nvarying vec3 vFallWPos;\nvarying vec2 vFallSpot;\nvarying float vFallUp;',
    )
    .replace(
      '#include <begin_vertex>',
      '#include <begin_vertex>\nvRM = aRM;\nvEmi = aEmi;\nvFallWPos = (modelMatrix * vec4(transformed, 1.0)).xyz;\nvFallSpot = vec2(vFallWPos.x, mod(vFallWPos.z, 1000.0));\nvFallUp = normalize(mat3(modelMatrix) * objectNormal).y;',
    );
  shader.fragmentShader = shader.fragmentShader
    .replace(
      '#include <common>',
      `#include <common>
      varying vec3 vRM;
      varying vec3 vEmi;
      varying vec3 vFallWPos;
      varying vec2 vFallSpot; // (z wrapped in the vertex shader: small numbers, even at mediump)
      varying float vFallUp;
      // (no sin: far down the run, its argument loses its precision)
      float fallHash(vec2 p) {
        vec3 q = fract(p.xyx * 0.1031);
        q += dot(q, q.yzx + 33.33);
        return fract((q.x + q.y) * q.z);
      }
      float fallNoise(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        f = f * f * (3.0 - 2.0 * f);
        return mix(mix(fallHash(i), fallHash(i + vec2(1.0, 0.0)), f.x), mix(fallHash(i + vec2(0.0, 1.0)), fallHash(i + vec2(1.0, 1.0)), f.x), f.y);
      }`,
    )
    .replace('vec3 totalEmissiveRadiance = emissive;', 'vec3 totalEmissiveRadiance = vEmi;')
    .replace(
      '#include <color_fragment>',
      `float fallSnow = 0.0; // how much snow covers it here (spots, trails): matte, no glow
      #include <color_fragment>
      if (vRM.z > 0.0) {
        float n = fallNoise(vFallSpot * ${SPOT.toFixed(2)}) * 0.7 + fallNoise(vFallSpot * ${(SPOT * 3).toFixed(2)} + 17.0) * 0.3;
        float th = 0.72 - 0.16 * vRM.z;
        float spot = smoothstep(th, th + 0.06, n) * smoothstep(0.15, 0.6, vFallUp);
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.93, 0.95, 0.98), spot);
        fallSnow = max(fallSnow, spot);
      }`,
    )
    .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = mix(vRM.x, 0.9, fallSnow);\ntotalEmissiveRadiance *= 1.0 - fallSnow;')
    .replace('#include <metalnessmap_fragment>', 'float metalnessFactor = vRM.y * (1.0 - fallSnow);');
}

/** What lies flat on the snow (the scarves, below FLAT_Y) goes under the snowmen's trails: where one went
 *  by, it is covered with the same packed snow as the ground (trails.js: the same texture, read the same way). */
const FLAT_Y = 2.6;
function underTrails(shader, trails) {
  Object.assign(shader.uniforms, { uTrail: trails.uniforms.uTrail, uTrailMap: trails.uniforms.uTrailMap });
  // (vFallWPos: perVertexPbr's, applied first)
  shader.fragmentShader = shader.fragmentShader.replace('#include <common>', '#include <common>\nuniform sampler2D uTrail; uniform vec4 uTrailMap;').replace(
    '#include <color_fragment>',
    `#include <color_fragment>
      if (vFallWPos.y < ${FLAT_Y.toFixed(1)}) {
        float tu = (vFallWPos.x - uTrailMap.x) / uTrailMap.y;
        vec4 tr = texture2D(uTrail, vec2(tu, mod(vFallWPos.z, uTrailMap.z) / uTrailMap.z));
        tr *= smoothstep(0.0, 0.02, tu) * (1.0 - smoothstep(0.98, 1.0, tu));
        float packed = clamp(tr.r * 1.2 + tr.g * (1.0 - tr.r) * 0.5, 0.0, 1.0);
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.93, 0.95, 0.98), packed);
        fallSnow = max(fallSnow, packed);
      }`,
  );
}

const nm = new THREE.Matrix3();

/** Bakes a built marker (`g` at its world position, no parent) into world-space parts, one per look,
 *  and removes its meshes from `g` (what stays, the label, is drawn as before). The merged geometries
 *  that belonged to the marker are disposed. */
export function bakeMarker(g) {
  const snow = g.userData.snow ?? 0; // the snow on its scarf (renderer.js buildFallMarker)
  g.updateMatrixWorld(true);
  const parts = new Map();
  const meshes = [];
  g.traverse((o) => o.isMesh && !o.isInstancedMesh && o.visible && !Array.isArray(o.material) && meshes.push(o));
  for (const o of meshes) {
    const m = o.material;
    const { key, colored } = lookOf(m);
    let p = parts.get(key);
    if (!p) parts.set(key, (p = { key, mat: m, colored, recv: o.receiveShadow, cast: o.castShadow, chunks: [] }));
    p.recv ||= o.receiveShadow;
    p.cast ||= o.castShadow;
    p.chunks.push(bakeGeometry(o.geometry, o.matrixWorld, colored ? m : null, m.userData.groundSnow ? snow : 0));
  }
  for (const o of meshes) {
    o.parent.remove(o);
    if (o.userData.ownGeo) o.geometry.dispose();
  }
  // one chunk per look
  return [...parts.values()].map((p) => ({ key: p.key, mat: p.mat, colored: p.colored, recv: p.recv, cast: p.cast, ...concat(p.chunks) }));
}

const emi = new THREE.Color();
function bakeGeometry(geo, mw, m, snow) {
  const P = geo.attributes.position;
  const N = geo.attributes.normal;
  const U = geo.attributes.uv;
  const n = P.count;
  const pos = new Float32Array(n * 3);
  const nor = new Float32Array(n * 3);
  const uv = new Float32Array(n * 2);
  const col = new Float32Array(n * 3);
  const rm = new Float32Array(n * 3); // roughness, metalness, snow
  const em = new Float32Array(n * 3);
  const color = m?.color;
  if (m) emi.copy(m.emissive).multiplyScalar(m.emissiveIntensity); // (what three gives the uniform)
  nm.getNormalMatrix(mw);
  const v = new THREE.Vector3();
  for (let i = 0; i < n; i++) {
    v.fromBufferAttribute(P, i).applyMatrix4(mw);
    pos[i * 3] = v.x;
    pos[i * 3 + 1] = v.y;
    pos[i * 3 + 2] = v.z;
    if (N) {
      v.fromBufferAttribute(N, i).applyNormalMatrix(nm);
      nor[i * 3] = v.x;
      nor[i * 3 + 1] = v.y;
      nor[i * 3 + 2] = v.z;
    }
    if (U) {
      uv[i * 2] = U.getX(i);
      uv[i * 2 + 1] = U.getY(i);
    }
    col[i * 3] = color ? color.r : 1;
    col[i * 3 + 1] = color ? color.g : 1;
    col[i * 3 + 2] = color ? color.b : 1;
    if (m) {
      rm[i * 3] = m.roughness;
      rm[i * 3 + 1] = m.metalness;
      rm[i * 3 + 2] = snow;
      em[i * 3] = emi.r;
      em[i * 3 + 1] = emi.g;
      em[i * 3 + 2] = emi.b;
    }
  }
  let idx;
  if (geo.index) idx = Uint32Array.from(geo.index.array);
  else idx = Uint32Array.from({ length: n }, (_, i) => i);
  return { pos, nor, uv, col, rm, em, idx, n };
}

function concat(chunks) {
  if (chunks.length === 1) return chunks[0];
  let n = 0;
  let ni = 0;
  for (const c of chunks) ((n += c.n), (ni += c.idx.length));
  const out = {
    pos: new Float32Array(n * 3),
    nor: new Float32Array(n * 3),
    uv: new Float32Array(n * 2),
    col: new Float32Array(n * 3),
    rm: new Float32Array(n * 3),
    em: new Float32Array(n * 3),
    idx: new Uint32Array(ni),
    n,
  };
  let o = 0;
  let oi = 0;
  for (const c of chunks) {
    out.pos.set(c.pos, o * 3);
    out.nor.set(c.nor, o * 3);
    out.uv.set(c.uv, o * 2);
    out.col.set(c.col, o * 3);
    out.rm.set(c.rm, o * 3);
    out.em.set(c.em, o * 3);
    for (let i = 0; i < c.idx.length; i++) out.idx[oi + i] = c.idx[i] + o;
    o += c.n;
    oi += c.idx.length;
  }
  return out;
}

function withPbr(geo, c) {
  geo.setAttribute('color', new THREE.BufferAttribute(c.col, 3));
  geo.setAttribute('aRM', new THREE.BufferAttribute(c.rm, 3));
  geo.setAttribute('aEmi', new THREE.BufferAttribute(c.em, 3));
}

/** The markers to draw, merged per look. `sync()` every frame with the wanted markers; the batch is
 *  rebuilt at once when a marker on screen is missing from it (or none is wanted any more), otherwise
 *  at most every `lazyFrames` frames (markers coming in ahead of the view, or gone out of it). */
export class FallBatch {
  constructor(scene, lazyFrames = 30, trails = null) {
    this.scene = scene;
    this.trails = trails; // the snow trails (trails.js): drawn over what lies flat on the ground (the scarves)
    this.lazy = lazyFrames;
    this.mats = new Map(); // look key → material of the batch (shared: one program per look)
    this.meshes = [];
    this.ids = new Set();
    this.sig = '';
    this.built = -Infinity;
    this.frame = 0;
    this.visible = true;
  }

  /** `list`: [{ id, parts, seen }] in a stable order. When `jobs` is passed, non-urgent rebuilds
   *  (markers coming ahead of the screen) run inside the frame job budget before they become visible. */
  sync(list, jobs = null, zHint = 0) {
    this.frame++;
    const sig = list.map((v) => v.id).join('\n');
    if (sig === this.sig) return;
    const urgent = !list.length || list.some((v) => v.seen && !this.ids.has(v.id));
    if (!urgent) {
      if (this.frame - this.built < this.lazy) return;
      if (jobs) {
        const self = this;
        const snap = list.slice();
        jobs.want('fallbatch|' + sig, zHint, 'chute-lot', function* () {
          if (SF.jobSlice) yield* self.buildSteps(snap, sig); // perf study (qx=jobSlice:1)
          else self.build(snap, sig);
        });
        return;
      }
    }
    this.build(list, sig);
  }

  /** Material of a look: the marker's own (not a plain standard material), or a copy taking its colour,
   *  roughness, metalness and emission from the vertices. */
  materialOf(p) {
    let m = this.mats.get(p.key);
    if (!m) {
      if (p.colored) {
        m = p.mat.clone();
        m.color.set(0xffffff);
        m.vertexColors = true;
        const trails = this.trails;
        m.onBeforeCompile = trails ? (shader) => (perVertexPbr(shader), underTrails(shader, trails)) : perVertexPbr;
        m.customProgramCacheKey = () => (trails ? 'fallbatch-trails' : 'fallbatch');
      } else m = p.mat;
      this.mats.set(p.key, m);
    }
    return m;
  }

  build(list, sig = list.map((v) => v.id).join('\n')) {
    this.clear();
    this.sig = sig;
    this.built = this.frame;
    this.ids = new Set(list.map((v) => v.id));
    const groups = new Map();
    for (const v of list)
      for (const p of v.parts) {
        let gr = groups.get(p.key);
        if (!gr) groups.set(p.key, (gr = { p, recv: false, cast: false, chunks: [] }));
        gr.recv ||= p.recv;
        gr.cast ||= p.cast;
        gr.chunks.push(p);
      }
    for (const { p, recv, cast, chunks } of groups.values()) {
      const c = concat(chunks);
      // vertices around the mesh's own origin, at the centre of the batch: transparent looks (the
      // puddles) are sorted from there, not from the world origin
      const box = new THREE.Box3();
      for (let i = 0; i < c.n; i++) box.expandByPoint(new THREE.Vector3(c.pos[i * 3], c.pos[i * 3 + 1], c.pos[i * 3 + 2]));
      const ctr = box.getCenter(new THREE.Vector3());
      const pos = c.pos === p.pos ? new Float32Array(c.pos) : c.pos; // a single chunk: keep the marker's own arrays intact
      for (let i = 0; i < c.n; i++) ((pos[i * 3] -= ctr.x), (pos[i * 3 + 1] -= ctr.y), (pos[i * 3 + 2] -= ctr.z));
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      geo.setAttribute('normal', new THREE.BufferAttribute(c.nor, 3));
      geo.setAttribute('uv', new THREE.BufferAttribute(c.uv, 2));
      if (p.colored) withPbr(geo, c);
      geo.setIndex(new THREE.BufferAttribute(c.n > 65535 ? c.idx : Uint16Array.from(c.idx), 1));
      geo.computeBoundingSphere();
      const mesh = new THREE.Mesh(geo, this.materialOf(p));
      mesh.position.copy(ctr);
      mesh.castShadow = cast; // (one call per look in the shadow pass, instead of ~5 per marker)
      mesh.receiveShadow = recv;
      // the puddles (transparent) under every other translucent thing, as before for the snowman's own
      // puddle (one merged mesh can no longer be sorted puddle by puddle)
      if (mesh.material.transparent) mesh.renderOrder = -1;
      mesh.visible = this.visible;
      mesh.userData.cat = 'chute';
      this.scene.add(mesh);
      this.meshes.push(mesh);
    }
  }

  /** Perf study (qx=jobSlice:1): build() in steps, one look per step (its concat, then its geometry); the old
   *  batch stays drawn until the new one is whole, then they are swapped. Same meshes as build(). */
  *buildSteps(list, sig) {
    const groups = new Map();
    for (const v of list)
      for (const p of v.parts) {
        let gr = groups.get(p.key);
        if (!gr) groups.set(p.key, (gr = { p, recv: false, cast: false, chunks: [] }));
        gr.recv ||= p.recv;
        gr.cast ||= p.cast;
        gr.chunks.push(p);
      }
    const made = [];
    for (const { p, recv, cast, chunks } of groups.values()) {
      yield 'look';
      const c = concat(chunks);
      yield 'concat';
      const box = new THREE.Box3();
      const v3 = new THREE.Vector3();
      for (let i = 0; i < c.n; i++) box.expandByPoint(v3.set(c.pos[i * 3], c.pos[i * 3 + 1], c.pos[i * 3 + 2]));
      const ctr = box.getCenter(new THREE.Vector3());
      const pos = c.pos === p.pos ? new Float32Array(c.pos) : c.pos;
      for (let i = 0; i < c.n; i++) ((pos[i * 3] -= ctr.x), (pos[i * 3 + 1] -= ctr.y), (pos[i * 3 + 2] -= ctr.z));
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      geo.setAttribute('normal', new THREE.BufferAttribute(c.nor, 3));
      geo.setAttribute('uv', new THREE.BufferAttribute(c.uv, 2));
      if (p.colored) withPbr(geo, c);
      geo.setIndex(new THREE.BufferAttribute(c.n > 65535 ? c.idx : Uint16Array.from(c.idx), 1));
      geo.computeBoundingSphere();
      const mesh = new THREE.Mesh(geo, this.materialOf(p));
      mesh.position.copy(ctr);
      mesh.castShadow = cast;
      mesh.receiveShadow = recv;
      if (mesh.material.transparent) mesh.renderOrder = -1;
      mesh.userData.cat = 'chute';
      made.push(mesh);
    }
    yield 'swap';
    this.clear();
    this.sig = sig;
    this.built = this.frame;
    this.ids = new Set(list.map((v) => v.id));
    for (const mesh of made) {
      mesh.visible = this.visible;
      this.scene.add(mesh);
      this.meshes.push(mesh);
    }
  }

  clear() {
    for (const m of this.meshes) {
      this.scene.remove(m);
      m.geometry.dispose();
    }
    this.meshes = [];
    this.ids = new Set();
    this.sig = '';
  }

  /** For the shader warm-up: a group drawing these parts with the batch's materials (same programs). */
  sample(parts) {
    const g = new THREE.Group();
    for (const p of parts) {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(p.pos, 3));
      geo.setAttribute('normal', new THREE.BufferAttribute(p.nor, 3));
      geo.setAttribute('uv', new THREE.BufferAttribute(p.uv, 2));
      if (p.colored) withPbr(geo, p);
      geo.setIndex(new THREE.BufferAttribute(p.idx, 1));
      const m = new THREE.Mesh(geo, this.materialOf(p));
      m.receiveShadow = p.recv;
      m.castShadow = p.cast; // (the shadow-depth programs too)
      m.userData.ownGeo = true;
      g.add(m);
    }
    return g;
  }
}
