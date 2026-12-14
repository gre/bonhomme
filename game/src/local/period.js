/*
 * Bonhomme: a snowman runner. https://github.com/gre/bonhomme
 * Copyright (C) 2014-2026 @greweb
 *
 * This program is free software: you can redistribute it and/or modify it under the terms of the
 * GNU General Public License as published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version. See LICENSE.
 */

// The village of the period, the same for everybody during it. The player picks the period in the menu;
// each one is an entry of PERIODS, and nothing elsewhere tests which one it is: a new period is a new entry.
//  - daily (the default): a new village every day (UTC). Key YYYYMMDD, seed 'jour:YYYY-MM-DD' (the daily
//    village of the 2014 game and of upstream);
//  - hourly: a new village every hour (UTC). Key YYYYMMDDHH, seed 'jour:' + key.
// The 'jour:' prefix is what sim.js recognises as « the shared village » (the start slate, startSolids).
// The key names everything of the period: its scores, its echo, its rooms and its Hour on the server. Keys
// of different periods never look alike (each period has its own pattern).
import { villageName } from '../sim/sim.js';
import { END_GRACE_MS } from '../backend/protocol.js';
import { t } from '../i18n/i18n.js';

const MIN_MS = 60_000;
const HOUR_MS = 60 * MIN_MS;
const DAY_MS = 24 * HOUR_MS;
/** The world (cars, cannons) is already running when the period starts, as upstream's daily world was. */
const WORLD_LEAD_MS = 22 * HOUR_MS;

const pad = (n, w = 2) => String(n).padStart(w, '0');
/** YYYYMMDDHH of `ms` (UTC): the periods below cut it. */
function utcDigits(ms) {
  const d = new Date(ms);
  return `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}${pad(d.getUTCHours())}`;
}
/** The time (UTC) of YYYYMMDD[HH]. */
const utcOf = (k) => Date.UTC(+k.slice(0, 4), +k.slice(4, 6) - 1, +k.slice(6, 8), +(k.slice(8, 10) || 0));

/**
 * The periods. Each one:
 *   re        the shape of its keys
 *   key(ms)   the key of the period containing `ms`;  start(key), end(start): its bounds (ms)
 *   seed(key) its village's seed
 *   joinEarly, joinLate: how long before its start / after its end the server lets a player join its rooms
 *             (/api/join and the Room: a clock a little off; a run started just before the end, back after a
 *             dropped connection)
 * What the screens say of a period (« Best of the day », « No run yet this hour »…) is in i18n/en.js, under
 * period.<name>.
 */
export const PERIODS = {
  daily: {
    re: /^\d{8}$/,
    key: (ms) => utcDigits(ms).slice(0, 8),
    start: utcOf,
    end: (start) => start + DAY_MS,
    seed: (key) => `jour:${key.slice(0, 4)}-${key.slice(4, 6)}-${key.slice(6, 8)}`,
    joinEarly: MIN_MS,
    joinLate: END_GRACE_MS,
  },
  hourly: {
    re: /^\d{10}$/,
    key: (ms) => utcDigits(ms),
    start: utcOf,
    end: (start) => start + HOUR_MS,
    seed: (key) => 'jour:' + key,
    joinEarly: MIN_MS,
    joinLate: END_GRACE_MS,
  },
};
export const PERIOD_NAMES = Object.keys(PERIODS);
export const DEFAULT_PERIOD = 'daily';
export const isPeriod = (p) => Object.hasOwn(PERIODS, p);
const WORDS = ['label', 'title', 'of', 'this', 'This', 'localScore', 'board1', 'board2', 'local1', 'local2', 'prev1', 'prev2', 'localPrev1', 'localPrev2'];
/** The words of a period in the page's language (the default's for an unknown one): label, title, of, this,
 *  This, the chalkboard's titles…; unitBest(dist): « Day best 1,371 m ». */
export function periodWords(period) {
  const p = isPeriod(period) ? period : DEFAULT_PERIOD;
  const w = Object.fromEntries(WORDS.map((k) => [k, t(`period.${p}.${k}`)]));
  w.unitBest = (dist) => t(`period.${p}.unitBest`, { dist });
  return w;
}

/** Key of the period containing `ms`. */
export const periodKey = (ms, period = DEFAULT_PERIOD) => PERIODS[period].key(ms);

/** The period of a key, or null. */
export const periodOf = (key) => PERIOD_NAMES.find((p) => PERIODS[p].re.test(String(key ?? ''))) || null;

/** Start of the period of `key` (ms; NaN for a key that is not one). */
export function keyStart(key) {
  const p = periodOf(key);
  return p ? PERIODS[p].start(key) : NaN;
}

/** The key of the period just before `key`, of the same kind (yesterday, the hour before), or null. */
export function previousKey(key) {
  const p = periodOf(key);
  return p ? PERIODS[p].key(PERIODS[p].start(key) - 1) : null;
}

/** A key that names a real period (2026121424 or 20261332 are not). */
export function validKey(key) {
  const p = periodOf(key);
  return Boolean(p) && PERIODS[p].key(PERIODS[p].start(key)) === key;
}

/** Everything about the village of the period `key`: { key, period, seed, name, start, end, epoch }. */
export function villageOf(key) {
  const period = periodOf(key);
  const P = PERIODS[period];
  const start = P.start(key);
  const seed = P.seed(key);
  return { key, period, seed, name: villageName(seed), start, end: P.end(start), epoch: start - WORLD_LEAD_MS };
}

/** The village of the period containing `ms`. */
export const villageAt = (ms, period = DEFAULT_PERIOD) => villageOf(periodKey(ms, period));

/** Its rooms can be joined at `now` (see joinEarly, joinLate). */
export function joinable(key, now) {
  if (!validKey(key)) return false;
  const v = villageOf(key);
  const P = PERIODS[v.period];
  return now >= v.start - P.joinEarly && now <= v.end + P.joinLate;
}

// the hourly names, kept for the tests
export const hourKey = (ms) => periodKey(ms, 'hourly');
export const hourStart = keyStart;
