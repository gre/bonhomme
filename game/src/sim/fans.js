/*
 * Bonhomme: a snowman runner. https://github.com/gre/bonhomme
 * Copyright (C) 2014-2026 @greweb
 *
 * This program is free software: you can redistribute it and/or modify it under the terms of the
 * GNU General Public License as published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version. See LICENSE.
 */

// who the crowd at the start cheers, on which placards, where (shared by the server and the
// clients; no DOM, no three.js).
// The server draws it (fansDraw) at each 5-minute slot from its own list of names (players connected to
// the room + today's ranking) and puts it in the room state: every client of the room sees exactly the
// same placards, renewed together. Pure function of (seed, names): same input, same draw.
import { rngInt, hashStr } from './sim.js';

export const FAN_SLOT_MS = 5 * 60 * 1000;
export const FAN_STYLES = 7; // 1 big panel (two holders), 2 card on a stick, 3 one letter each (ola),
// 4 cloth banner on two sticks, 5 chalk slate, 6 heart / star cut-out, 7 giant foam hand « N°1 »
export const FAN_MAX = 5;
/** Where placards can stand in the crowd (centre of the group; side -1 left of the track, 1 right). */
export const FAN_SPOTS = [
  { side: -1, z: 236 },
  { side: 1, z: 236 },
  { side: -1, z: 326 },
  { side: 1, z: 326 },
  { side: -1, z: 420 },
  { side: 1, z: 420 },
];

/** Names as written on the placards: upper case, short. */
export const fanName = (n) =>
  String(n || '')
    .trim()
    .toUpperCase()
    .slice(0, 10);

/** The candidate names: connected players first, then today's ranking; no duplicates, at most 12. */
export function fanPool(connected = [], ranking = []) {
  const out = [];
  for (const n of [...connected, ...ranking]) {
    const s = fanName(n);
    if (s && !out.includes(s)) out.push(s);
  }
  return out.slice(0, 12);
}

const shuffle = (r, a) => {
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(r() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
};

/** The placards of a slot: [{ style 1..7, name ('' = « ALLEZ ! »), spot index }], 0 to FAN_MAX of them,
 *  each style at most once, each spot at most once, names spread (a name twice only when there are more
 *  placards than names). Nobody known: nothing, or a single « ALLEZ ! ». `force` (visual study): these
 *  styles, in this order, one per name. */
export function fansDraw(seed, names, force = null) {
  const r = rngInt(hashStr('fans|' + seed));
  const pool = names.map(fanName).filter(Boolean);
  const spots = shuffle(
    r,
    FAN_SPOTS.map((_, i) => i),
  );
  if (force) return force.slice(0, FAN_MAX).map((style, k) => ({ style, name: pool.length ? pool[k % pool.length] : '', spot: spots[k] }));
  if (!pool.length) return r() < 0.25 ? [] : [{ style: 1, name: '', spot: spots[0] }];
  // how many: sometimes none, mostly 2 to 4, never more than the names allow by much
  const top = Math.min(FAN_MAX, pool.length + 2);
  const x = r();
  const n = x < 0.1 ? 0 : Math.min(top, x < 0.25 ? 1 : x < 0.5 ? 2 : x < 0.75 ? 3 : x < 0.92 ? 4 : 5);
  const styles = shuffle(
    r,
    Array.from({ length: FAN_STYLES }, (_, i) => i + 1),
  );
  const who = shuffle(r, pool.slice());
  return Array.from({ length: n }, (_, k) => ({ style: styles[k], name: who[k % who.length], spot: spots[k] }));
}

/** Slot number of a time (ms): the draw changes when it does. */
export const fanSlot = (ms) => Math.floor(ms / FAN_SLOT_MS);
