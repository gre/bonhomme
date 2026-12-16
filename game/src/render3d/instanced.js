/*
 * Bonhomme: a snowman runner. https://github.com/gre/bonhomme
 * Copyright (C) 2014-2026 @greweb
 *
 * This program is free software: you can redistribute it and/or modify it under the terms of the
 * GNU General Public License as published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version. See LICENSE.
 */

// Instanced meshes that never make three re-select a shader program. three r187 keeps one program per
// material and checks it against each object it draws: a material drawn by a plain mesh, then by an
// instanced one (or an instanced one with instance colours), gets its program looked up again (all its
// parameters and its cache key rebuilt, garbage included), and back on the next frame. Same in the shadow
// pass, where every caster without its own depth material shares three's single one.
//   - a material used by both plain and instanced meshes is made with withTwin(): its twin, an exact copy
//     made right after it, is the one every InstancedMesh below draws with. Its id follows the material's,
//     so three's opaque order (material id, then plain meshes before instanced ones) stays the same.
//   - the instanced casters draw their shadow with one of two shared depth materials (with and without
//     instance colours), the same as three's own, unless their material needs three's special depth copy.
import * as THREE from '../../vendor/three/three.module.min.js';

const TWINS = new WeakMap();

/** `mat`, with its twin for the instanced meshes (made now). A twinned material changed after it is made
 *  must have its twin changed the same way (twinOf). */
export function withTwin(mat) {
  TWINS.set(mat, mat.clone());
  return mat;
}

/** The material instanced meshes draw for `mat`: its twin, or itself. */
export const twinOf = (mat) => TWINS.get(mat) || mat;

const DEPTH = [];
/** The shared depth material of an instanced caster, or undefined where three makes its own depth copy
 *  of the material (alpha test, displacement, clipping: renderer's shadow map, getDepthMaterial). */
function depthOf(o) {
  const m = o.material;
  if (!m || Array.isArray(m) || m.alphaTest > 0 || m.alphaToCoverage || (m.displacementMap && m.displacementScale !== 0) || m.clipShadows) return undefined;
  const k = o.instanceColor ? 1 : 0;
  return (DEPTH[k] ||= new THREE.MeshDepthMaterial()); // as three's own (no options)
}
const isAuto = (m) => m !== undefined && DEPTH.includes(m);

/** THREE.InstancedMesh drawing with the material's twin, and with a shared depth material in the shadow
 *  pass (unless given its own customDepthMaterial). */
export class InstancedMesh extends THREE.InstancedMesh {
  constructor(geometry, material, count) {
    super(geometry, twinOf(material), count);
  }
  get customDepthMaterial() {
    return this._depth ?? depthOf(this);
  }
  set customDepthMaterial(m) {
    this._depth = isAuto(m) ? undefined : m;
  }
}
