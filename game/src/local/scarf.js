/*
 * Bonhomme: a snowman runner. https://github.com/gre/bonhomme
 * Copyright (C) 2014-2026 @greweb
 *
 * This program is free software: you can redistribute it and/or modify it under the terms of the
 * GNU General Public License as published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version. See LICENSE.
 */

// The scarf the player chose (the only piece of the wardrobe offered in this edition): on his snowman, on
// his carrots, and what the others see of him. Kept on this device.
import { ITEMS, DEFAULT_OUTFIT, encodeOutfit } from '../sim/look.js';
import { readText, writeText } from './storage.js';

const KEY = 'bonhomme:v1:scarf';
const NAMES = { classique: 'Red', bleue: 'Blue', sapin: 'Green', or: 'Gold' };

/** The scarves to choose from: { id, color, name }. */
export const SCARVES = ITEMS.scarf.map((s) => ({ id: s.id, color: s.color, name: NAMES[s.id] || s.id }));

const valid = (id) => SCARVES.some((s) => s.id === id);
// the first time: a colour at random, kept (the carrots of one player look alike, those of two players
// differ more often than not)
let scarf = readText(KEY, '');
if (!valid(scarf)) writeText(KEY, (scarf = SCARVES[Math.floor(Math.random() * SCARVES.length)].id));
const subs = new Set();

export const myScarf = () => scarf;
/** The look string of my snowman (« o:hat.scarf.… », sim/look.js). */
export const mySkin = () => encodeOutfit({ ...DEFAULT_OUTFIT, scarf });

export function setScarf(id) {
  if (!valid(id) || id === scarf) return;
  scarf = id;
  writeText(KEY, id);
  for (const f of subs) f();
}

/** f() after each change. */
export function onScarf(f) {
  subs.add(f);
}
