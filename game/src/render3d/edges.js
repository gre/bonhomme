/*
 * Bonhomme: a snowman runner. https://github.com/gre/bonhomme
 * Copyright (C) 2014-2026 @greweb
 *
 * This program is free software: you can redistribute it and/or modify it under the terms of the
 * GNU General Public License as published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version. See LICENSE.
 */

// the posts along both edges of the track (retour #45): each post leans a little, in its
// own direction, stands a bit off the line and has its own height (seeded per post: the same for
// everybody, every frame); the rope sags between the real posts, one instanced curved piece per span.
// Purely visual: the simulation knows nothing about these posts.
import * as THREE from '../../vendor/three/three.module.min.js';
import { InstancedMesh } from './instanced.js';

const hash = (a, b, k) => {
  let h = Math.imul(a | 0, 374761393) ^ Math.imul(b | 0, 668265263) ^ Math.imul(k, 2246822519);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
};

const poses = new Map();
const tmpV = new THREE.Vector3();
const AX = new THREE.Vector3();

/** Pose of the edge post planted near (x, z): its centre, rotation, height, top and where the rope is tied. */
export function postPose(x, z) {
  const key = x * 100003 + z;
  let p = poses.get(key);
  if (p) return p;
  if (poses.size > 3000) poses.clear();
  const tilt = 0.035 + 0.075 * hash(x, z, 1); // 2 to 6 degrees
  const az = hash(x, z, 2) * Math.PI * 2; // in any direction
  const h = 14.6 + 3.4 * hash(x, z, 5);
  const bx = x + (hash(x, z, 3) - 0.5) * 2.6;
  const bz = z + (hash(x, z, 4) - 0.5) * 6;
  const q = new THREE.Quaternion().setFromAxisAngle(AX.set(Math.cos(az), 0, Math.sin(az)), tilt);
  const at = (y) => (tmpV.set(0, y, 0).applyQuaternion(q), [bx + tmpV.x, tmpV.y, bz + tmpV.z]);
  p = { q, h, centre: at(h / 2), top: at(h + 0.5), tie: at(h * 0.69) };
  poses.set(key, p);
  return p;
}

/** A rope piece from (0,0,0) to (0,0,1), sagging by `sag` in the middle (rings kept in the x-y plane,
 *  so stretching it along z keeps it round). */
function sagGeo(sag = 1.8, r = 0.6, seg = 10, rad = 6) {
  const pos = [];
  const nor = [];
  const idx = [];
  for (let i = 0; i <= seg; i++) {
    const s = i / seg;
    const y = -4 * sag * s * (1 - s);
    for (let j = 0; j < rad; j++) {
      const a = (j / rad) * Math.PI * 2;
      pos.push(Math.cos(a) * r, y + Math.sin(a) * r, s);
      nor.push(Math.cos(a), Math.sin(a), 0);
    }
  }
  for (let i = 0; i < seg; i++) {
    for (let j = 0; j < rad; j++) {
      const a = i * rad + j;
      const b = i * rad + ((j + 1) % rad);
      idx.push(a, a + rad, b, b, a + rad, b + rad);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setIndex(idx);
  return g;
}

/** The ropes between the edge posts: one instance per span. */
export class EdgeRopes {
  constructor(mat, scene, max = 120) {
    this.mesh = new InstancedMesh(sagGeo(), mat, max);
    this.mesh.castShadow = true;
    this.mesh.frustumCulled = false;
    this.mesh.count = 0;
    this.max = max;
    this.m = new THREE.Matrix4();
    this.ex = new THREE.Vector3(1, 0, 0);
    this.ey = new THREE.Vector3(0, 1, 0);
    this.ez = new THREE.Vector3();
    scene.add(this.mesh);
  }
  /** Spans: pairs of post poses, in order; `n` of them. */
  set(spans, n) {
    let k = 0;
    for (let i = 0; i < n && k < this.max; i++) {
      const [a, b] = spans[i];
      const A = a.tie;
      const B = b.tie;
      this.ez.set(B[0] - A[0], B[1] - A[1], B[2] - A[2]);
      this.m.makeBasis(this.ex, this.ey, this.ez).setPosition(A[0], A[1], A[2]);
      this.mesh.setMatrixAt(k++, this.m);
    }
    this.mesh.count = k;
    this.mesh.instanceMatrix.needsUpdate = true;
  }
}
