/*
 * Bonhomme: a snowman runner. https://github.com/gre/bonhomme
 * Copyright (C) 2014-2026 @greweb
 *
 * This program is free software: you can redistribute it and/or modify it under the terms of the
 * GNU General Public License as published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version. See LICENSE.
 */

// 3D look of the grizzly of the pine forests (rules ≥ 52, sim.js #grizzly, grizzlyDen): a low-poly bear and
// his den of snowy boulders at the edge of the field. Asleep, half sunk in the snow; he stands up and roars
// (the tell), gallops, swipes with a front paw, walks back home. Every pose is a transform of a few groups,
// read from the sim's bear ({ x, y, mode, since, mauls, fx, fy }). His paw prints go into the trails texture
// (trails.js #prints, the wardrobe's « pattes », stamped with the 2014 footprint brushes).
// Render only: the simulation never reads any of it.
import * as THREE from '../../vendor/three/three.module.min.js';
import { GRIZ_REAR } from '../sim/sim.js';
import { mergePivot } from './models.js';

const SWIPE_MS = 380; // the swipe of the front paw after a maul
const REAR_ANGLE = 1.12; // standing up on his hind legs (radians of the body around the hips)
const PRINT_R = 22; // paw prints: trails.trace radius (pads r × 0.3, strides r × 1.5)
const BACK = 22; // the bear is drawn this far behind the sim's point (his chest)
const SIZE = 1.45; // the model is built at about a dog's unit; a grizzly is as big as a snowman

function mats(kit) {
  const std = (color, o = {}) => new THREE.MeshStandardMaterial({ color, roughness: 0.9, flatShading: true, ...o });
  return (kit.grizMat ||= {
    fur: std('#6f4a2b'),
    furDark: std('#4a2f1a'),
    muzzle: std('#a27b55'),
    claw: std('#efe6d2', { roughness: 0.5 }),
    coal: std('#14161b', { roughness: 0.4, flatShading: false }),
    mouth: std('#8c1c25', { roughness: 0.6 }),
    rock: std('#5d5a5c', { roughness: 0.95 }),
    snow: std('#eef3f8', { roughness: 0.8 }),
    dark: new THREE.MeshBasicMaterial({ color: 0x15120f }),
  });
}

function geos(kit) {
  return (kit.grizGeo ||= {
    ball: new THREE.IcosahedronGeometry(1, 1), // low-poly, faceted
    ballLo: new THREE.IcosahedronGeometry(1, 0),
    leg: new THREE.CylinderGeometry(1, 0.85, 1, 7).translate(0, -0.5, 0), // hangs from its top
    claw: new THREE.ConeGeometry(1, 1, 5).rotateZ(-Math.PI / 2), // points along +x
  });
}

/** A leg hanging from its pivot: fur, a paw, three claws. */
function leg(G, M, len, thick) {
  const pivot = new THREE.Group();
  const m = new THREE.Mesh(G.leg, M.fur);
  m.scale.set(thick, len, thick);
  const paw = new THREE.Mesh(G.ball, M.furDark);
  paw.scale.set(thick * 1.35, thick * 0.7, thick * 1.2);
  paw.position.set(thick * 0.35, -len, 0);
  pivot.add(m, paw);
  for (const dz of [-1, 0, 1]) {
    const c = new THREE.Mesh(G.claw, M.claw);
    c.scale.set(thick * 0.55, thick * 0.22, thick * 0.22);
    c.position.set(thick * 1.6, -len - thick * 0.2, dz * thick * 0.55);
    pivot.add(c);
  }
  return pivot;
}

/** The bear (forward +x, like the dog) and his den: { root, update(sim, time, trails, zTop, zBot) }. */
export function buildGrizzly(kit, h) {
  const G = geos(kit);
  const M = mats(kit);
  const root = new THREE.Group();
  const side = h.x < 160 ? -1 : 1; // the den is on the field's edge, the bear in front of it
  // the den: snowy boulders around a dark hollow, just past the edge of the field
  const den = new THREE.Group();
  den.position.set(h.x + side * 66, 0, h.y - 4);
  for (const [dx, dz, s, sy] of [
    [0, -14, 15, 12],
    [side * 10, 4, 17, 14],
    [-side * 2, 18, 12, 9],
    [side * 22, -6, 13, 16],
  ]) {
    const rock = new THREE.Mesh(G.ballLo, M.rock);
    rock.scale.set(s, sy, s * 0.9);
    rock.position.set(dx, sy * 0.45, dz);
    rock.rotation.y = dx + dz;
    const cap = new THREE.Mesh(G.ballLo, M.snow);
    cap.scale.set(s * 0.85, sy * 0.35, s * 0.8);
    cap.position.set(dx, sy * 0.95, dz);
    cap.rotation.y = dz;
    den.add(rock, cap);
  }
  const hollow = new THREE.Mesh(G.ball, M.dark);
  hollow.scale.set(3, 9, 10);
  hollow.position.set(-side * 4, 6, 2);
  den.add(hollow);
  den.traverse((o) => o.isMesh && (o.castShadow = o.receiveShadow = true));

  const bear = new THREE.Group();
  const hips = new THREE.Group(); // rears up around the hips
  hips.position.set(-12, 17, 0);
  const torso = new THREE.Mesh(G.ball, M.fur);
  torso.scale.set(23, 13, 13.5);
  torso.position.set(13, 1, 0);
  const rump = new THREE.Mesh(G.ball, M.fur);
  rump.scale.set(12, 12, 12.5);
  rump.position.set(2, 0, 0);
  const hump = new THREE.Mesh(G.ball, M.furDark);
  hump.scale.set(10, 8, 10);
  hump.position.set(22, 8, 0);
  hips.add(torso, rump, hump);
  // the head (neck at the front of the torso)
  const head = new THREE.Group();
  head.position.set(34, 5, 0);
  const skull = new THREE.Mesh(G.ball, M.fur);
  skull.scale.set(9, 8, 8.5);
  const snout = new THREE.Mesh(G.ball, M.muzzle);
  snout.scale.set(6, 4, 4.5);
  snout.position.set(7, -2, 0);
  const nose = new THREE.Mesh(G.ballLo, M.coal);
  nose.scale.set(1.8, 1.4, 2);
  nose.position.set(12.6, -0.8, 0);
  const jaw = new THREE.Group(); // opens to roar
  jaw.position.set(4, -4, 0);
  const jawM = new THREE.Mesh(G.ball, M.muzzle);
  jawM.scale.set(6, 1.8, 3.8);
  jawM.position.set(4, -0.5, 0);
  const mouth = new THREE.Mesh(G.ball, M.mouth);
  mouth.scale.set(4.5, 1.2, 3);
  mouth.position.set(4.5, 0.9, 0);
  jaw.add(jawM, mouth);
  head.add(skull, snout, nose, jaw);
  for (const ez of [-1, 1]) {
    const ear = new THREE.Mesh(G.ballLo, M.furDark);
    ear.scale.set(2.2, 3, 2.4);
    ear.position.set(-2, 7.5, ez * 5);
    const eye = new THREE.Mesh(G.ballLo, M.coal);
    eye.scale.setScalar(1.15);
    eye.position.set(6.2, 2.4, ez * 3.6);
    head.add(ear, eye);
  }
  hips.add(head);
  // front legs ride with the body (they swipe), hind legs stay planted on the ground
  const front = [-1, 1].map((ez) => {
    const l = leg(G, M, 14, 4.2);
    l.position.set(26, -3, ez * 8);
    hips.add(l);
    return l;
  });
  const hind = [-1, 1].map((ez) => {
    const l = leg(G, M, 15, 4.6);
    l.position.set(-10, 15, ez * 8);
    bear.add(l);
    return l;
  });
  bear.add(hips);
  bear.traverse((o) => o.isMesh && (o.castShadow = true));
  // inside each part that moves as one (the den, the body, the head, the jaw, each leg), one mesh per
  // material: 23 draw calls instead of 41, the same picture (merged once, shared by the next grizzlies)
  const merged = (kit.grizMerged ||= new Map());
  for (const p of [den, hips, head, jaw, ...front, ...hind]) mergePivot(p, 'ownGeo', merged);
  bear.scale.setScalar(SIZE);
  bear.position.set(h.x + side * BACK, 0, h.y);
  bear.rotation.y = side < 0 ? 0 : Math.PI; // asleep, his back to the den
  root.add(den, bear);

  const v = { root, bear, hips, head, jaw, front, hind, side, swipeAt: -1e9, mauls: null, phase: 0, lastX: null, lastZ: null };
  v.update = (sim, time, trails, zTop, zBot) => update(v, h, sim, time, trails, zTop, zBot);
  return v;
}

const smooth = (a, b, x) => {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

function update(v, h, sim, time, trails, zTop, zBot) {
  const b = sim.bears?.get(h.id);
  const mode = b?.mode || 'home';
  const asleep = mode === 'home' || mode === 'done';
  const x = b ? b.x : h.x;
  const z = b ? b.y : h.y;
  // the sim's point is his chest: the body is drawn behind it, the front paws reach the snowman
  // (back home, 'done': he keeps the way he walked in, head into his den: no turn on arrival)
  const fx = b && mode !== 'home' ? b.fx : -v.side;
  const fz = b && mode !== 'home' ? b.fy : 0;
  const pos = [x - fx * BACK, z - fz * BACK];
  // the stride follows the distance he moved (a gallop that matches his speed)
  const moved = v.lastX == null ? 0 : Math.hypot(pos[0] - v.lastX, pos[1] - v.lastZ);
  v.lastX = pos[0];
  v.lastZ = pos[1];
  if (moved < 40) v.phase += moved * (mode === 'charge' ? 0.16 : 0.2);
  v.bear.position.set(pos[0], 0, pos[1]);
  if (b && mode !== 'home') v.bear.rotation.y = Math.atan2(-b.fy, b.fx);
  if (b && v.mauls != null && b.mauls > v.mauls) v.swipeAt = sim.t; // (not when the view is rebuilt)
  v.mauls = b ? b.mauls : 0;

  // default pose: on all fours
  let pitch = 0;
  let lift = 0;
  let headPitch = 0;
  let jaw = 0;
  let sink = 0;
  let headTurn = 0;
  const fl = [0, 0];
  const hl = [0, 0];
  let reach = 0; // the swiping paw
  if (asleep) {
    // lying in the snow, head down, breathing
    sink = -7;
    pitch = -0.08;
    headPitch = -0.35 + Math.sin(time * 0.0016) * 0.04;
    headTurn = 0.35 * -v.side;
    v.hips.scale.y = 1 + Math.sin(time * 0.0016) * 0.03;
  } else {
    v.hips.scale.y = 1;
  }
  if (mode === 'rear') {
    // stands up and roars: the tell
    const k = (sim.t - b.since) / GRIZ_REAR;
    const up = smooth(0, 0.3, k) * (1 - smooth(0.82, 1, k));
    pitch = REAR_ANGLE * up;
    headPitch = -0.85 * up + 0.25 * up * smooth(0.25, 0.5, k);
    jaw = up * smooth(0.2, 0.4, k) * (1 + Math.sin(time * 0.09) * 0.15);
    headTurn = Math.sin(time * 0.05) * 0.12 * up;
    fl[0] = fl[1] = 0.5 * up; // arms out in front
    lift = 1.5 * up;
  } else if (mode === 'charge' || mode === 'back') {
    const run = mode === 'charge';
    const s = Math.sin(v.phase);
    const amp = run ? 0.75 : 0.4;
    fl[0] = s * amp;
    fl[1] = Math.sin(v.phase + (run ? 0.5 : Math.PI)) * amp;
    hl[0] = Math.sin(v.phase + Math.PI) * amp;
    hl[1] = Math.sin(v.phase + Math.PI + (run ? 0.5 : Math.PI)) * amp;
    pitch = (run ? 0.1 : 0.04) * Math.cos(v.phase);
    lift = run ? Math.abs(Math.cos(v.phase)) * 3 : 0;
    headPitch = run ? -0.12 : -0.2;
    jaw = run ? 0.25 : 0;
  }
  // the swipe: the right front paw comes up and across, the body leans into it
  const ks = (sim.t - v.swipeAt) / SWIPE_MS;
  if (ks >= 0 && ks < 1.6) {
    const a = ks < 1 ? Math.sin(Math.PI * Math.min(1, ks * 1.4)) : 0;
    reach = a;
    pitch = Math.max(pitch, 0.35 * a);
    jaw = Math.max(jaw, 0.8 * a);
    headPitch = Math.min(headPitch, -0.2 * a);
  }
  v.bear.position.y = (sink + lift) * SIZE;
  v.hips.rotation.z = pitch;
  v.head.rotation.z = headPitch;
  v.head.rotation.y = headTurn;
  v.jaw.rotation.z = -0.5 * jaw;
  v.front[0].rotation.z = fl[0];
  v.front[1].rotation.z = fl[1] + 2.1 * reach;
  v.front[1].rotation.x = 0.7 * reach;
  v.hind[0].rotation.z = hl[0];
  v.hind[1].rotation.z = hl[1];

  // paw prints where he walks (in view only: the trail ring holds what is around the screen)
  if (trails && !asleep && z > zTop - 40 && z < zBot + 40) trails.trace('griz:' + h.id, x, z, PRINT_R, 1, 1, 0, 'pattes');
}
