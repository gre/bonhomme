/*
 * Bonhomme: a snowman runner. https://github.com/gre/bonhomme
 * Copyright (C) 2014-2026 @greweb
 *
 * This program is free software: you can redistribute it and/or modify it under the terms of the
 * GNU General Public License as published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version. See LICENSE.
 */

// The low wooden fence closing the start area at the bottom (sim.js START_GATE: a rail he cannot cross).
// Built once, the first time the bottom of the start area comes near the view.
import * as THREE from '../../vendor/three/three.module.min.js';
import { W, START_GATE } from '../sim/sim.js';
import { mergePivot } from './models.js';

const add = (parent, geo, mat, x, y, z, sx, sy = sx, sz = sx, shadow = true) => {
  const m = new THREE.Mesh(geo, mat);
  m.position.set(x, y, z);
  m.scale.set(sx, sy, sz);
  m.castShadow = shadow;
  m.receiveShadow = true;
  parent.add(m);
  return m;
};

/** A low wooden fence across the field from x0 to x1 at height z (posts, two rails, snow on top). */
function lowFence(kit, root, x0, x1, z) {
  const g = kit.geo;
  const n = Math.max(1, Math.round((x1 - x0) / 26));
  for (let k = 0; k <= n; k++) {
    const x = x0 + ((x1 - x0) * k) / n;
    add(root, g.cyl, kit.wood, x, 7, z, 1.8, 14, 1.8);
    add(root, g.sphereLo, kit.snowSmooth, x, 14.4, z, 2.4, 1.4, 2.4, false);
  }
  for (const y of [5, 11]) add(root, g.box, kit.wood, (x0 + x1) / 2, y, z, x1 - x0, 1.8, 1.2);
  add(root, g.box, kit.snowSmooth, (x0 + x1) / 2, 12.3, z, x1 - x0, 1, 2, false);
  add(root, g.sphereLo, kit.snowMat, (x0 + x1) / 2, 0, z + 2, (x1 - x0) / 2 + 4, 3, 6, false); // drift at its foot
}

export class StartFence {
  constructor(kit, scene) {
    this.kit = kit;
    this.scene = scene;
    this.root = null;
  }

  /** Shown while the bottom of the start area is near the view (rules ≥ START_GATE.rules). */
  update(rules, zTop, zBot) {
    const near = rules >= START_GATE.rules && START_GATE.y > zTop - 200 && START_GATE.y - 40 < zBot + 200;
    if (near && !this.root) {
      this.root = new THREE.Group();
      lowFence(this.kit, this.root, -9, W + 9, START_GATE.y);
      mergePivot(this.root); // one mesh per material: 3 draw calls instead of 32
      this.scene.add(this.root);
    }
    if (this.root) this.root.visible = near;
  }
}
