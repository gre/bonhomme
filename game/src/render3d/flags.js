/*
 * Bonhomme: a snowman runner. https://github.com/gre/bonhomme
 * Copyright (C) 2014-2026 @greweb
 *
 * This program is free software: you can redistribute it and/or modify it under the terms of the
 * GNU General Public License as published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version. See LICENSE.
 */

// The look picked for each family of models (upstream chose them on a study page, Dec 2026): the
// letter of the variant, '' for the first look. Render only: the simulation never reads this.
//   rail a: steam train · house a: winter village · car, cannon, ball, barrier, pickup a: v2 objects
//   man a: sparkly snowman · post a: grade + vignette (high quality) · trees, water, sled run, sky: v1
const GFX = { rail: 'a', house: 'a', car: 'a', cannon: 'a', ball: 'a', barrier: 'a', pickup: 'a', man: 'a', post: 'a' };

/** Variant letter of a family ('' = the first look). */
export const gfx = (family) => GFX[family] || '';

/** Look of the trail behind the snowman (A to F; F: the chosen one). */
export const TRACE = 'F';
