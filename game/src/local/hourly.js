/*
 * Bonhomme: a snowman runner. https://github.com/gre/bonhomme
 * Copyright (C) 2014-2026 @greweb
 *
 * This program is free software: you can redistribute it and/or modify it under the terms of the
 * GNU General Public License as published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version. See LICENSE.
 */

// The village of the hour: a new map every hour, the same for everybody during that hour.
// Key: the UTC hour as YYYYMMDDHH (e.g. 2026121214). Seed: 'jour:' + key: the 'jour:' prefix is what
// sim.js recognises as « the shared village » (the start slate, startSolids).
import { villageName } from '../sim/sim.js';

const HOUR_MS = 3_600_000;
/** The world (cars, cannons) is already running when the hour starts, as upstream's daily world was. */
const WORLD_LEAD_MS = 22 * HOUR_MS;

const pad = (n, w = 2) => String(n).padStart(w, '0');

/** Key of the UTC hour containing `ms`. */
export function hourKey(ms) {
  const d = new Date(ms);
  return `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}${pad(d.getUTCHours())}`;
}

/** Start of the hour of `key` (ms). */
export function hourStart(key) {
  const y = +key.slice(0, 4);
  const m = +key.slice(4, 6) - 1;
  const d = +key.slice(6, 8);
  const h = +key.slice(8, 10);
  return Date.UTC(y, m, d, h);
}

/** Everything about the village of the hour containing `ms`. */
export function villageAt(ms) {
  const key = hourKey(ms);
  const start = hourStart(key);
  const seed = 'jour:' + key;
  return { key, seed, name: villageName(seed), start, end: start + HOUR_MS, epoch: start - WORLD_LEAD_MS };
}
