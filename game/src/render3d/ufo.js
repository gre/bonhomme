/*
 * Bonhomme: a snowman runner. https://github.com/gre/bonhomme
 * Copyright (C) 2014-2026 @greweb
 *
 * This program is free software: you can redistribute it and/or modify it under the terms of the
 * GNU General Public License as published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version. See LICENSE.
 */

// 3D look of the UFO flamethrower (rules ≥ 38, sim.js ufoAt / ufoFires), Kanban #95 & #121:
//  - Sentinelle robotic drone (octagonal turret with red lens and rotating armour petals), hovering high
//    above the burning ground zone;
//  - a hover that bobs and leans into its motion, computed from the world time (same on every screen);
//  - the flame beam: a shader cone (gradient, scrolling bands, flicker), a hot core, rings running down,
//    and a continuous fire blaze on the ground (scorch, warm glow, dancing flame tongues, embers — no red ring);
//  - rules ≥ 40: the fire it leaves on the ground (molotov), instanced (3 draw calls whatever its length).
// Render only: the simulation never reads any of it. Shared geometries and materials live in the kit
// (built once); a UFO only owns its small instance buffers (dispose() when it goes away).
import * as THREE from '../../vendor/three/three.module.min.js';
import { InstancedMesh } from './instanced.js';
import { ufoAt, ufoFires, UFO_FIRE_RULES, UFO_FIRE_LIFE } from '../sim/sim.js';
import { mergeStatic } from './models.js';

export const UFO_STYLES = ['sentinelle'];
export const UFO_NAMES = ['Sentinelle'];
const HOVER = 135; // flying height well above the ground impact zone (Kanban #121)
const NOZZLE = 19; // from the body's centre down to where the flame comes out
const ZONE_FLAMES = 7; // continuous blaze on the ground (1 centre + 6 around the hit radius)
const FIRE_MAX = 16; // patches at most (UFO_FIRE_LIFE / UFO_DROP + 1)

/** Body style of a UFO: always 0 (Sentinelle, Kanban #121). */
export function ufoStyle() {
  return 0;
}

/** Hover of a UFO at world time t (ms): height offset, lean (pitch, roll) into its motion, velocity. */
export function ufoHover(h, t) {
  const a = ufoAt(h, t);
  const b = ufoAt(h, t + 120);
  const vx = (b.x - a.x) / 120;
  const vz = (b.y - a.y) / 120;
  const ph = (h.id % 97) * 0.37;
  const bob = 3.2 * Math.sin(t * 0.0019 + ph) + 1.3 * Math.sin(t * 0.0047 + ph * 2);
  const pitch = Math.max(-0.42, Math.min(0.42, vz * 3.4 + 0.05 * Math.sin(t * 0.0031 + ph)));
  const roll = Math.max(-0.42, Math.min(0.42, -vx * 3.4 + 0.06 * Math.sin(t * 0.0023 + ph)));
  return { bob, pitch, roll, vx, vz };
}

const std = (color, o = {}) => new THREE.MeshStandardMaterial({ color, roughness: 0.6, ...o });
function mats(kit) {
  return (kit.ufoMats ||= {
    dark: std('#2b3240', { roughness: 0.55, metalness: 0.6 }),
    plate: std('#d8d1c0', { roughness: 0.62, metalness: 0.25 }), // worn off-white armour
    steel: std('#5b636f', { roughness: 0.45, metalness: 0.65 }),
    orange: std('#e8641c', { roughness: 0.5, metalness: 0.15 }),
    black: std('#17191e', { roughness: 0.55, metalness: 0.45 }),
    eyeRed: new THREE.MeshStandardMaterial({ color: 0xff2a1a, emissive: 0xff1a0a, emissiveIntensity: 3.2 }),
    eyeAmber: new THREE.MeshStandardMaterial({ color: 0xffb030, emissive: 0xff9a10, emissiveIntensity: 2.6 }),
  });
}
function geos(kit) {
  return (kit.ufoGeo ||= {
    cyl8: new THREE.CylinderGeometry(1, 1, 1, 8),
    torus: new THREE.TorusGeometry(1, 0.12, 6, 24).rotateX(Math.PI / 2),
    beam: new THREE.CylinderGeometry(0.12, 1, 1, 20, 1, true).translate(0, -0.5, 0),
    thin: new THREE.RingGeometry(0.93, 1, 32).rotateX(-Math.PI / 2),
    flame: flameGeometry(),
  });
}
/** Three crossed vertical quads, 1 wide, from y 0 to 1 (a flame tongue seen from any side). */
function flameGeometry() {
  const pos = [];
  const uv = [];
  const idx = [];
  for (let k = 0; k < 3; k++) {
    const a = (k * Math.PI) / 3;
    const cx = Math.cos(a) * 0.5;
    const cz = Math.sin(a) * 0.5;
    const o = k * 4;
    pos.push(-cx, 0, -cz, cx, 0, cz, cx, 1, cz, -cx, 1, -cz);
    uv.push(0, 0, 1, 0, 1, 1, 0, 1);
    idx.push(o, o + 1, o + 2, o, o + 2, o + 3);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  return g;
}

// ── shaders: the beam and the flames on the ground (additive, no texture, a few ALU ops) ──
const COLORSPACE = '#include <colorspace_fragment>';
// Normal blending for what must read on white snow (additive light vanishes there), additive for the hot core.
function beamMaterial(colA, colB, alpha, speed, additive = false) {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
    uniforms: {
      uTime: { value: 0 },
      uA: { value: new THREE.Color(colA) },
      uB: { value: new THREE.Color(colB) },
      uAlpha: { value: alpha },
      uSpeed: { value: speed },
    },
    vertexShader: `
      varying vec2 vUv; varying float vF;
      void main(){
        vUv = uv;
        vF = abs(normalize(normalMatrix * normal).z);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: `
      uniform float uTime; uniform vec3 uA; uniform vec3 uB; uniform float uAlpha; uniform float uSpeed;
      varying vec2 vUv; varying float vF;
      void main(){
        float y = vUv.y; // 1 at the nozzle, 0 on the ground
        float a = vUv.x * 6.2831853;
        float b1 = 0.5 + 0.5 * sin(y * 24.0 + uTime * uSpeed + sin(a * 3.0 + uTime * 2.3) * 1.7);
        float b2 = 0.5 + 0.5 * sin(y * 9.0 - uTime * uSpeed * 0.55 + a * 2.0);
        float core = pow(vF, 1.4);
        float flick = 0.86 + 0.14 * sin(uTime * 29.0 + a * 5.0 + y * 7.0);
        vec3 c = mix(uB, uA, clamp(y * 0.75 + core * 0.55, 0.0, 1.0));
        float al = uAlpha * (0.22 + 0.78 * core) * (0.5 + 0.35 * b1 * b2 + 0.3 * b1) * flick;
        al *= 0.55 + 0.45 * smoothstep(0.0, 0.12, y); // softer where it splashes on the snow
        gl_FragColor = vec4(c, clamp(al, 0.0, 1.0));
        ${COLORSPACE}
      }`,
  });
}
function flameMaterial() {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    uniforms: { uTime: { value: 0 } },
    vertexShader: `
      varying vec2 vUv; varying float vPh;
      void main(){
        vUv = uv;
        vec4 p = vec4(position, 1.0);
        #ifdef USE_INSTANCING
          p = instanceMatrix * p;
          vPh = fract(instanceMatrix[3].x * 0.137 + instanceMatrix[3].z * 0.071);
        #else
          vPh = 0.0;
        #endif
        gl_Position = projectionMatrix * modelViewMatrix * p;
      }`,
    fragmentShader: `
      uniform float uTime; varying vec2 vUv; varying float vPh;
      void main(){
        float y = vUv.y;
        float sway = 0.09 * sin(y * 6.0 + uTime * 7.0 + vPh * 11.0) * y;
        float d = abs(vUv.x - 0.5 + sway) * 2.0; // 0 in the middle, 1 at the edge
        float w = (1.0 - y) * (0.85 + 0.15 * sin(y * 9.0 - uTime * 10.0 + vPh * 23.0));
        float shape = 1.0 - smoothstep(w * 0.45, w, d);
        float n = 0.5 + 0.5 * sin(y * 13.0 - uTime * 12.0 + vUv.x * 7.0 + vPh * 31.0);
        shape *= 1.0 - smoothstep(0.45, 1.0, y + n * 0.22);
        vec3 c = mix(vec3(0.85, 0.12, 0.02), vec3(1.0, 0.55, 0.08), clamp((1.0 - y) * 1.4 - d * 0.4, 0.0, 1.0));
        c = mix(c, vec3(1.0, 0.92, 0.5), clamp((1.0 - y) * (1.0 - d) * 1.6 - 0.75, 0.0, 1.0));
        gl_FragColor = vec4(c, shape * 0.92);
        ${COLORSPACE}
      }`,
  });
}
function fxMats(kit) {
  return (kit.ufoFx ||= {
    outer: beamMaterial('#ffb020', '#e8300a', 0.62, 7.5),
    core: beamMaterial('#fff6d8', '#ffb347', 0.9, 11, true),
    flame: flameMaterial(),
    rings: [0, 1, 2].map(() => new THREE.MeshBasicMaterial({ color: '#ff9a1a', transparent: true, opacity: 0.7, depthWrite: false, side: THREE.DoubleSide })),
    glow: new THREE.MeshBasicMaterial({
      map: kit.glowTex,
      color: '#ff6a1a',
      transparent: true,
      opacity: 0.85,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    }),
    fireGlow: new THREE.MeshBasicMaterial({ map: kit.glowTex, color: '#ff6a10', transparent: true, opacity: 0.58, depthWrite: false }),
    scorch: new THREE.MeshBasicMaterial({
      map: kit.glowTex,
      color: '#140802',
      transparent: true,
      opacity: 0.62,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
    }),
  });
}

// ── Sentinelle body (unit: px of the sim; front = +z) ───────────────────────
function add(parent, geo, mat, x, y, z, sx, sy = sx, sz = sx, cast = true) {
  const m = new THREE.Mesh(geo, mat);
  m.position.set(x, y, z);
  m.scale.set(sx, sy, sz);
  m.castShadow = cast;
  parent.add(m);
  return m;
}
/** « Sentinelle »: an octagonal turret with a big red lens and a skirt of armour petals turning slowly. */
function sentinelle(kit, M, G) {
  const g = kit.geo;
  const root = new THREE.Group();
  add(root, G.cyl8, M.steel, 0, 0, 0, 8, 16, 8);
  add(root, G.cyl8, M.plate, 0, 5.5, 0, 8.4, 4, 8.4);
  add(root, g.cone7, M.dark, 0, 10.5, 0, 8, 5, 8);
  add(root, g.cone7, M.dark, 0, -10.5, 0, 8, 5, 8).rotation.x = Math.PI;
  add(root, g.cyl, M.black, 0, -14, 0, 2.6, 4, 2.6); // nozzle
  add(root, g.cyl, M.black, -2.5, 15, 0, 0.35, 9, 0.35);
  add(root, g.sphereLo, M.eyeRed, -2.5, 19.6, 0, 0.9, 0.9, 0.9, false);
  const lens = add(root, g.cyl, M.black, 0, 1.5, 8.6, 5.4, 4.4, 5.4);
  lens.rotation.x = Math.PI / 2;
  const rim = add(root, G.torus, M.orange, 0, 1.5, 10.8, 5.6, 5.6, 5.6);
  rim.rotation.x = Math.PI / 2;
  add(root, g.sphere, M.eyeRed, 0, 1.5, 10.6, 3.8, 3.8, 2.4, false);
  for (const sx of [-1, 1]) {
    add(root, g.box, M.dark, sx * 9, 1.5, 1, 3, 7, 6);
    add(root, g.sphereLo, M.eyeAmber, sx * 10.6, 3, 3.2, 0.8, 0.8, 0.8, false);
  }
  const skirt = new THREE.Group();
  skirt.name = 'skirt';
  skirt.position.y = -5.5;
  for (let k = 0; k < 8; k++) {
    const a = (k * Math.PI) / 4 + Math.PI / 8;
    const p = new THREE.Group();
    p.rotation.y = a;
    skirt.add(p);
    const plate = add(p, g.box, k % 2 ? M.orange : M.plate, 0, 0, 10.5, 6.4, 8, 1.2);
    plate.rotation.x = 0.5;
  }
  mergeStatic(skirt);
  mergeStatic(root, new Set([skirt]));
  root.add(skirt);
  return root;
}

/** One Sentinelle body (a clone of the kit's template: shared geometries and materials). */
function body(kit) {
  const tpl = (kit.ufoTpl ||= sentinelle(kit, mats(kit), geos(kit)));
  const b = tpl.clone(true);
  b.userData.size = 1.2;
  b.scale.setScalar(1.2);
  return { root: b, skirt: b.getObjectByName('skirt') };
}

/** The 3D view of a UFO hazard: { root, update, dispose } (root holds everything, in world space). */
export function buildUfo(kit, h) {
  const G = geos(kit);
  const F = fxMats(kit);
  const g = kit.geo;
  const root = new THREE.Group();
  const v = { root, body: body(kit) };
  v.fly = new THREE.Group(); // position + lean
  v.fly.add(v.body.root);
  root.add(v.fly);
  // the beam: a soft wide cone, a hot core, rings running down
  v.beam = new THREE.Group();
  v.outer = new THREE.Mesh(G.beam, F.outer);
  v.core = new THREE.Mesh(G.beam, F.core);
  v.rings = F.rings.map((m) => new THREE.Mesh(G.thin, m));
  v.beam.add(v.outer, v.core, ...v.rings);
  root.add(v.beam);
  // where it hits: scorch, warm glow, and a continuous ring of dancing flames (no red circle, Kanban #121)
  v.ground = new THREE.Group();
  const scorch = new THREE.Mesh(g.plane, F.scorch);
  scorch.scale.set(h.r * 2.5, 1, h.r * 2.5);
  v.glow = new THREE.Mesh(g.plane, F.glow);
  v.glow.position.y = 0.3;
  v.ground.add(scorch, v.glow);
  root.add(v.ground);
  const inst = (geo, mat, max) => {
    const m = new InstancedMesh(geo, mat, max);
    m.count = 0;
    m.frustumCulled = false;
    m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    root.add(m);
    return m;
  };
  v.zoneFlames = inst(G.flame, F.flame, ZONE_FLAMES);
  // rules ≥ 40: the fire left on the ground, instanced
  v.fireScorch = inst(g.plane, F.scorch, FIRE_MAX);
  v.fireGlow = inst(g.plane, F.fireGlow, FIRE_MAX);
  v.fireFlame = inst(G.flame, F.flame, FIRE_MAX);
  v.dispose = () => {
    for (const m of [v.zoneFlames, v.fireScorch, v.fireGlow, v.fireFlame]) m.dispose();
  };
  v.update = (sim, time, fx, low) => updateUfo(kit, v, h, sim, time, fx, low);
  return v;
}

const M4 = new THREE.Matrix4();
const Q = new THREE.Quaternion();
const E = new THREE.Euler();
const P3 = new THREE.Vector3();
const S3 = new THREE.Vector3();

// colours shared by its particles (every frame: only read, by Renderer3D's particles)
const UFO_COL = {
  flame: [Object.freeze([1, 0.45, 0.08]), Object.freeze([1, 0.88, 0.32])],
  smoke: Object.freeze([0.3, 0.28, 0.28]),
  fire: [Object.freeze([1, 0.5, 0.08]), Object.freeze([1, 0.8, 0.25])],
  ash: Object.freeze([0.32, 0.3, 0.3]),
  dust: [Object.freeze([0.28, 0.27, 0.29]), Object.freeze([0.75, 0.78, 0.84])],
};
function updateUfo(kit, v, h, sim, time, fx, low) {
  const t = sim.t;
  const u = ufoAt(h, t);
  const hv = ufoHover(h, t);
  const hover = HOVER + hv.bob;
  v.fly.position.set(u.x, hover, u.y);
  v.fly.rotation.set(hv.pitch, 0, hv.roll);
  // Sentinelle keeps its red eye trained on the snowman
  const p = sim.p;
  const want = Math.atan2(p.x - u.x, p.y - u.y);
  let d = want - (v.yaw ?? want);
  d = Math.atan2(Math.sin(d), Math.cos(d));
  v.yaw = (v.yaw ?? want) + d * 0.08;
  v.body.root.rotation.y = v.yaw;
  if (v.body.skirt) v.body.skirt.rotation.y = time * 0.0011;
  // the beam, from the nozzle high above down to the burning zone
  const top = Math.max(40, hover - NOZZLE);
  const flick = 0.93 + Math.sin(time * 0.032 + h.id) * 0.06 + Math.cos(time * 0.051) * 0.04;
  v.beam.position.set(u.x, top, u.y);
  v.outer.scale.set(u.r * 1.02 * flick, top, u.r * 1.02 * flick);
  v.core.scale.set(u.r * 0.46 * flick, top, u.r * 0.46 * flick);
  v.outer.rotation.y = time * 0.004;
  v.core.rotation.y = -time * 0.006;
  const sec = time / 1000;
  F_TIME(kit, sec);
  v.rings.forEach((m, k) => {
    m.visible = !low;
    if (low) return;
    const ph = (sec * 1.35 + k / 3) % 1;
    const rr = u.r * (0.14 + 0.88 * ph);
    m.position.y = -top * ph;
    m.scale.set(rr, 1, rr);
    m.material.opacity = Math.sin(ph * Math.PI) * 0.72;
  });
  v.ground.position.set(u.x, 0.6, u.y);
  const gl = u.r * 2.8 * (0.92 + 0.1 * Math.sin(time * 0.021));
  v.glow.scale.set(gl, 1, gl);
  // continuous blaze covering the hit zone on the ground (centre + 6 perimeter flame tongues)
  const zn = low ? 4 : ZONE_FLAMES;
  for (let k = 0; k < zn; k++) {
    const centre = k === 0;
    const a = centre ? 0 : ((k - 1) / (zn - 1)) * Math.PI * 2 + sec * 0.45 + h.id;
    const rr = centre ? 0 : u.r * (0.64 + 0.12 * Math.sin(sec * 3.1 + k * 2.1));
    const flk = 0.84 + 0.18 * Math.sin(time * 0.022 + k * 2.3 + h.id);
    const w = (centre ? u.r * 1.25 : u.r * 0.85) * flk;
    const ht = (centre ? 26 : 16 + 5 * Math.sin(sec * 4.2 + k * 1.7)) * flk;
    Q.setFromEuler(E.set(0, a + k * 1.1, 0));
    M4.compose(P3.set(u.x + Math.cos(a) * rr, 0, u.y + Math.sin(a) * rr), Q, S3.set(w, ht, w));
    v.zoneFlames.setMatrixAt(k, M4);
  }
  v.zoneFlames.count = zn;
  v.zoneFlames.visible = true;
  v.zoneFlames.instanceMatrix.needsUpdate = true;
  // continuous embers, sparks and wisps of smoke rising from the burning zone
  if (fx.length < 1300) {
    if (Math.random() < (low ? 0.5 : 0.9)) {
      const a = Math.random() * Math.PI * 2;
      const rr = Math.random() * u.r * 0.85;
      fx.push({
        x: u.x + Math.cos(a) * rr,
        y: 2 + Math.random() * 8,
        z: u.y + Math.sin(a) * rr,
        vx: Math.cos(a) * (0.04 + Math.random() * 0.07),
        vy: 0.07 + Math.random() * 0.1,
        vz: Math.sin(a) * (0.04 + Math.random() * 0.07),
        age: 0,
        life: 340 + Math.random() * 320,
        size: 2.6 + Math.random() * 2.6,
        color: UFO_COL.flame[Math.random() < 0.5 ? 0 : 1],
        add: true,
        drag: 0.95,
        grow: 0.15,
        alpha: 0.95,
      });
    }
    if (!low && Math.random() < 0.28) {
      const a = Math.random() * Math.PI * 2;
      const rr = Math.random() * u.r * 0.6;
      fx.push({
        x: u.x + Math.cos(a) * rr,
        y: 14 + Math.random() * 6,
        z: u.y + Math.sin(a) * rr,
        vx: (Math.random() - 0.5) * 0.02,
        vy: 0.045 + Math.random() * 0.03,
        vz: -0.01,
        age: 0,
        life: 950,
        size: 6 + Math.random() * 4,
        color: UFO_COL.smoke,
        add: false,
        drag: 0.98,
        grow: 1.15,
        alpha: 0.36,
      });
    }
  }
  const fires = sim.rules >= UFO_FIRE_RULES ? ufoFires(h, t) : [];
  let n = 0;
  for (const f of fires) {
    if (n >= FIRE_MAX) break;
    const q = f.age / UFO_FIRE_LIFE;
    const e = Math.min(1, q / 0.06) * (1 - Math.max(0, (q - 0.72) / 0.28) ** 2);
    const flk = 0.85 + 0.15 * Math.sin(time * 0.019 + f.k * 1.9);
    // scorch (stays dark to the end), glow, flame tongues
    M4.compose(P3.set(f.x, 0.5, f.y), Q.identity(), S3.set(f.r * 2.4, 1, f.r * 2.4));
    v.fireScorch.setMatrixAt(n, M4);
    const gs = f.r * 2.9 * e * flk;
    M4.compose(P3.set(f.x, 0.7, f.y), Q, S3.set(gs, 1, gs));
    v.fireGlow.setMatrixAt(n, M4);
    Q.setFromEuler(E.set(0, f.k * 1.7, 0));
    M4.compose(P3.set(f.x, 0, f.y), Q, S3.set(f.r * 1.55 * (0.6 + 0.4 * e), (12 + 14 * e) * flk * e, f.r * 1.55 * (0.6 + 0.4 * e)));
    v.fireFlame.setMatrixAt(n, M4);
    n++;
  }
  for (const m of [v.fireScorch, v.fireGlow, v.fireFlame]) {
    m.count = n;
    m.visible = n > 0;
    if (n) m.instanceMatrix.needsUpdate = true;
  }
  if (n && fx.length < 1300) {
    if (Math.random() < (low ? 0.25 : 0.55)) {
      const f = fires[Math.floor(Math.random() * n)];
      fx.push({
        x: f.x + (Math.random() - 0.5) * f.r,
        y: 3 + Math.random() * 8,
        z: f.y + (Math.random() - 0.5) * f.r,
        vx: (Math.random() - 0.5) * 0.03,
        vy: 0.05 + Math.random() * 0.06,
        vz: (Math.random() - 0.5) * 0.03,
        age: 0,
        life: 500 + Math.random() * 400,
        size: 1.4 + Math.random() * 1.6,
        color: UFO_COL.fire[Math.random() < 0.5 ? 0 : 1],
        add: true,
        drag: 0.97,
        grow: 0,
        alpha: 1,
      });
    }
    if (!low && Math.random() < 0.18) {
      const f = fires[Math.floor(Math.random() * n)];
      fx.push({
        x: f.x,
        y: 12 + Math.random() * 6,
        z: f.y,
        vx: (Math.random() - 0.5) * 0.02,
        vy: 0.04 + Math.random() * 0.03,
        vz: -0.01,
        age: 0,
        life: 900,
        size: 5 + Math.random() * 4,
        color: UFO_COL.ash,
        add: false,
        drag: 0.98,
        grow: 1.1,
        alpha: 0.35,
      });
    }
  }
  // Kanban #121 (fb #86): visible smoke plume on the snowman when touching the burning zone (lightweight in low too)
  if ((p.ufo === 1 || p.ufo === 2) && !p.dead && fx.length < 1300) {
    if (Math.random() < (low ? 0.35 : 0.75)) {
      fx.push({
        x: p.x + (Math.random() - 0.5) * 14,
        y: 12 + Math.random() * 10,
        z: p.y + (Math.random() - 0.5) * 14,
        vx: (Math.random() - 0.5) * 0.03,
        vy: 0.06 + Math.random() * 0.05,
        vz: (Math.random() - 0.5) * 0.02,
        age: 0,
        life: 850 + Math.random() * 350,
        size: 6 + Math.random() * 5,
        color: UFO_COL.dust[Math.random() < 0.65 ? 0 : 1],
        add: false,
        drag: 0.98,
        grow: 1.25,
        alpha: 0.55,
      });
    }
  }
}
function F_TIME(kit, sec) {
  const F = kit.ufoFx;
  F.outer.uniforms.uTime.value = F.core.uniforms.uTime.value = F.flame.uniforms.uTime.value = sec;
}
