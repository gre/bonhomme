/*
 * Bonhomme: a snowman runner. https://github.com/gre/bonhomme
 * Copyright (C) 2014-2026 @greweb
 *
 * This program is free software: you can redistribute it and/or modify it under the terms of the
 * GNU General Public License as published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version. See LICENSE.
 */

// The local scores: kept on this device only, no names, just distances. A key is a period's (local/period.js:
// YYYYMMDD for a day, YYYYMMDDHH for an hour): both live side by side.
//  - bonhomme:v1:scores  { allTime, hours: { [key]: { runs: [{ score, at, x, y }] } } }  (until 48 h after the period)
//  - bonhomme:v1:echo:<period>  { key, score, every, track }: the trace of the best run of the current period
//                        only, one per period (the hourly one is bonhomme:v1:echo), apart from the scores
//                        (≤ ~300 KB each: a full quota only loses an echo).
import { readJSON, writeJSON, remove } from './storage.js';
import { villageOf, periodOf } from './period.js';

const SCORES_KEY = 'bonhomme:v1:scores';
/** The echo's storage key, one per period (the hourly one kept the name it had before the periods). */
const ECHO_KEYS = { hourly: 'bonhomme:v1:echo' };
const echoKey = (key) => ECHO_KEYS[periodOf(key)] ?? `bonhomme:v1:echo:${periodOf(key)}`;
const KEEP_MS = 48 * 3_600_000;
const MAX_RUNS = 40; // per period (the carrots of the period are where these runs ended)

// The scores in memory (read once, every frame uses them), reread when another tab writes them.
let cache = null;
let rev = 0;
function load() {
  if (cache) return cache;
  const d = readJSON(SCORES_KEY, null);
  return (cache = d && typeof d === 'object' && d.hours ? d : { allTime: 0, hours: {} });
}
if (typeof addEventListener === 'function') addEventListener('storage', (e) => e.key === SCORES_KEY && ((cache = null), rev++));

/** Changes whenever the scores do (views rebuild what they show from them). */
export const scoresRev = () => rev;

function prune(d, now) {
  for (const k of Object.keys(d.hours)) if (!periodOf(k) || !(villageOf(k).end > now - KEEP_MS)) delete d.hours[k];
}

/** Runs of the period `key`, best first. */
export function hourRuns(key) {
  const runs = load().hours[key]?.runs || [];
  return runs.slice().sort((a, b) => b.score - a.score);
}

export const hourBest = (key) => hourRuns(key)[0]?.score || 0;
export const allTimeBest = () => load().allTime || 0;

/** Records a finished run. Returns what it was worth: { at, hourBest, allTime, newHourBest, newAllTime }. */
export function recordRun(key, run, now = Date.now()) {
  const d = load();
  prune(d, now);
  const h = (d.hours[key] ||= { runs: [] });
  const prevHour = h.runs.reduce((m, r) => Math.max(m, r.score), 0);
  const prevAll = d.allTime || 0;
  h.runs.push({ score: run.score, at: now, x: Math.round(run.x), y: Math.round(run.y), ...(run.skin ? { skin: run.skin } : {}) });
  while (h.runs.length > MAX_RUNS) {
    // the oldest run goes, never the best of the hour
    const best = h.runs.reduce((b, r) => (r.score > b.score ? r : b));
    h.runs.splice(
      h.runs.findIndex((r) => r !== best),
      1,
    );
  }
  d.allTime = Math.max(prevAll, run.score);
  rev++;
  writeJSON(SCORES_KEY, d); // blocked storage: kept in memory for this page
  return {
    at: now,
    hourBest: Math.max(prevHour, run.score),
    allTime: d.allTime,
    newHourBest: run.score > prevHour && run.score > 0,
    newAllTime: run.score > prevAll && run.score > 0,
  };
}

/** The echo of the best run of the period `key` (null if none). */
export function loadEcho(key) {
  const e = readJSON(echoKey(key), null);
  return e && e.key === key && Array.isArray(e.track) && e.every > 0 ? e : null;
}

/** Keeps this run's trace as the echo of its period when it is the best one (`skin`: the look worn). */
export function saveEcho(key, score, track, every, skin = undefined) {
  const cur = loadEcho(key);
  if (cur && cur.score >= score) return;
  if (!writeJSON(echoKey(key), { key, score, every, track, skin })) remove(echoKey(key)); // quota: no echo rather than an old one
}
