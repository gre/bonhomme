/*
 * Bonhomme: a snowman runner. https://github.com/gre/bonhomme
 * Copyright (C) 2014-2026 @greweb
 *
 * This program is free software: you can redistribute it and/or modify it under the terms of the
 * GNU General Public License as published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version. See LICENSE.
 */

// What the player wears (the pieces of the wardrobe offered in this edition, all free): his scarf, his hat
// and what his hands hold. On his snowman, his carrots and his echo, and what the others see of him. Kept
// on this device.
import { ITEMS, DEFAULT_OUTFIT, encodeOutfit } from '../sim/look.js';
import { readText, writeText } from './storage.js';

/** The scarves to choose from: { id, color } (their names: i18n scarf.<id>). */
export const SCARVES = ITEMS.scarf.map((s) => ({ id: s.id, color: s.color }));
/** The hats (i18n hat.<id>) and what the hands hold (i18n arms.<id>): ids of sim/look.js, the first one bare. */
export const HATS = ['classique', 'noel', 'chapka', 'renne', 'lutin', 'roi'];
export const HANDS = ['branches', 'moufles', 'lanterne'];

const SLOTS = {
  scarf: { key: 'bonhomme:v1:scarf', ids: SCARVES.map((s) => s.id) },
  hat: { key: 'bonhomme:v1:hat', ids: HATS },
  arms: { key: 'bonhomme:v1:hands', ids: HANDS },
};

const worn = {};
for (const [slot, { key, ids }] of Object.entries(SLOTS)) {
  const id = readText(key, '');
  if (ids.includes(id)) worn[slot] = id;
  else if (slot === 'scarf') {
    // the first time: a colour at random, kept (the carrots of one player look alike, those of two players
    // differ more often than not)
    writeText(key, (worn.scarf = ids[Math.floor(Math.random() * ids.length)]));
  } else worn[slot] = DEFAULT_OUTFIT[slot]; // bare, as before
}
const subs = new Set();

/** The piece worn in this slot ('scarf', 'hat', 'arms'). */
export const myPiece = (slot) => worn[slot];
/** The look string of my snowman (« o:hat.scarf.… », sim/look.js). */
export const mySkin = () => encodeOutfit({ ...DEFAULT_OUTFIT, ...worn });

export function wear(slot, id) {
  const s = SLOTS[slot];
  if (!s || !s.ids.includes(id) || id === worn[slot]) return;
  worn[slot] = id;
  writeText(s.key, id);
  for (const f of subs) f();
}

/** f() after each change. */
export function onOutfit(f) {
  subs.add(f);
}
