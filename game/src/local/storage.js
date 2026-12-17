/*
 * Bonhomme: a snowman runner. https://github.com/gre/bonhomme
 * Copyright (C) 2014-2026 @greweb
 *
 * This program is free software: you can redistribute it and/or modify it under the terms of the
 * GNU General Public License as published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version. See LICENSE.
 */

// localStorage that never throws: blocked storage (private mode, third-party iframe) or a full quota
// only means that nothing is kept; the game goes on.
import { STUDY } from '../render3d/study.js';

// perf study (?rejoue=, app/study-replay.js): a page that plays a recorded run by itself keeps nothing on the
// device, as if its storage were blocked. False on every other page.
const KEEP_NOTHING = Boolean(STUDY.rejoue);

export function readText(key, fallback = null) {
  try {
    return localStorage.getItem(key) ?? fallback;
  } catch {
    return fallback;
  }
}

/** @returns true when written */
export function writeText(key, value) {
  if (KEEP_NOTHING) return false;
  try {
    localStorage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

/** One of a few allowed values (a saved choice), else the fallback. */
export function readChoice(key, allowed, fallback) {
  const v = readText(key);
  return allowed.includes(v) ? v : fallback;
}

export function readJSON(key, fallback = null) {
  try {
    const raw = localStorage.getItem(key);
    return raw == null ? fallback : JSON.parse(raw);
  } catch {
    return fallback;
  }
}

export const writeJSON = (key, value) => writeText(key, JSON.stringify(value));

export function remove(key) {
  if (KEEP_NOTHING) return;
  try {
    localStorage.removeItem(key);
  } catch {}
}
