/*
 * Bonhomme: a snowman runner. https://github.com/gre/bonhomme
 * Copyright (C) 2014-2026 @greweb
 *
 * This program is free software: you can redistribute it and/or modify it under the terms of the
 * GNU General Public License as published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version. See LICENSE.
 */

// The world behind the menus: the village of the hour at the current world tick.
// 'live': the camera climbs the village slowly, from the start up to the best distance of the hour (none
// yet: the first 500 m), then starts again from the bottom; the world is alive around it (cars, cannons)
// and the players of my room in their runs go by (backend.others()). Drawn at 30 fps, and on high quality
// under a live painting (render3d « huile » look, moment 'menu'). 'still': the start line, world frozen,
// drawn at 10 fps (weak GPUs that start in « low », devices too slow for the live one). Too slow (under
// ~26 fps over 4 s): the painting goes, then the level goes down (auto only), then the background
// stands still. Not measured while the shaders compile (page load, a level change: `bgWait`) nor in the
// seconds after, and a window's slowest frames don't count (one-off stalls): drawn at 30 fps, a frame takes
// 33 ms against a 38 ms limit, a few hitches of the load were enough to step a fast device down to « low »,
// and the next page started there. Back from a hidden tab, the world catches up (a new one when far behind).
import { Sim, PAUSE } from '../sim/sim.js';
import { defaultQuality } from '../render3d/renderer.js';
import { app, ctx } from './state.js';
import { manualLevel, highish, stepDown } from './quality.js';
import { trimmedMean } from '../render3d/adapt.js';
import { STUDY } from '../render3d/study.js';

export const BG_FPS = { live: 30, still: 10 };
/** The camera's way: from START_Y (the start line) up, CAM_SPEED world units a second (10 units = 1 m). */
const START_Y = 330;
const CAM_SPEED = 90;
const NO_BEST_M = 500; // no best this hour: the first 500 m
const VEIL_MS = 450; // the snowy veil while the camera goes back down (as at a new village)
const BG_QUIET_MS = 3000; // nothing measured this long after the shaders are ready (the first frames still catch up)
const bg = { times: [], sum: 0, quietUntil: 0, noPaint: false, still: false };

/** The menu's world: rebuilt when forced, at a new hour, or when it fell far behind the world clock. */
export function menuSim(force = false) {
  // force: true (a new world, the camera at the start), or { cam: false }
  const v = app.village;
  if (!v) return;
  const w = Math.floor(ctx.backend.worldTick(v.epoch));
  if (force || !app.sim || app.sim.seed !== v.seed || Math.abs(w - app.sim.w) > 600 || app.mode !== 'menu') {
    // the same village, the menu going on (a world fallen behind the clock): the camera stays where it is
    const keep = app.mode === 'menu' && app.sim?.seed === v.seed && app.cam && (force === false || force?.cam === false);
    app.sim = new Sim(v.seed, { startTick: w });
    app.epoch = v.epoch;
    if (!keep) app.cam = { y: START_Y, at: performance.now(), back: false };
    app.sim.watchY = app.cam.y;
    app.face = -Math.PI / 2;
    ctx.renderer.clearFx?.();
    ctx.renderer.follow(camPoint(), 16, true);
  }
}

/** The kind of background now: 'live', 'still', or null (not in the menu). */
export function menuBg() {
  if (app.mode !== 'menu') return null;
  if (bg.still || (!manualLevel() && defaultQuality() === 'low')) return 'still';
  return 'live';
}

/** The live background on high quality is painted, unless the device proved too slow for it. */
export const bgPaint = (kind) => kind === 'live' && !bg.noPaint && highish();
/** Pause or end screen drawn under the live painting (moments 'pause' / 'fin'). */
export const paintedScreen = () => highish() && !bg.noPaint && (app.mode === 'paused' || (app.mode === 'dead' && app.screen === 'dead'));
/** Too slow for a live painting: pause and end screens get a frozen one. */
export const paintStill = () => bg.noPaint;

/** The renderer is not ready (its shaders compile: page load, a level change): the window starts again, after. */
export function bgWait(now = performance.now()) {
  bg.quietUntil = now + BG_QUIET_MS;
  bg.times.length = 0;
  bg.sum = 0;
}

/** Interval of the drawn live frames over 4 s (trimmed mean); too slow: first the painting goes, then the level,
 *  then the bot. @returns true when the quality changed (settings to redraw) */
export function bgMeasure(ms, kind) {
  if (document.hidden || STUDY.hold) return false; // ?banc= (perf study): the background being measured stays
  const now = performance.now();
  if (ms > 500) return (bgWait(now), false); // a stall (back from a hidden tab...): a warm-up again
  if (now < bg.quietUntil) return false;
  bg.times.push(ms);
  bg.sum += ms;
  if (bg.sum < 4000) return false;
  const avg = trimmedMean(bg.times);
  bg.times.length = 0;
  bg.sum = 0;
  if (avg < 38 || kind !== 'live') return false;
  if (bgPaint(kind)) return (bg.noPaint = true);
  if (stepDown()) return true;
  bg.still = true;
  return false;
}

/** The camera at the start line (the 'still' background stays there). */
export const camAtStart = () => !app.cam || app.cam.y === START_Y;

/** What the renderer follows in the menu: a point on the camera's way (not a snowman). */
export function camPoint() {
  const y = app.cam?.y ?? START_Y;
  return { x: 160, y, h: 40, maxProgress: y, vx: 0, vy: 0 };
}

/** The best distance of the hour (m) the camera climbs to: the ranking's when public scores, else mine. */
function camTop() {
  const key = app.village?.key;
  if (!key) return NO_BEST_M;
  const top = ctx.backend.enabled && ctx.backend.status() === 'online' ? ctx.backend.board(key)?.[0]?.score || 0 : 0;
  const best = Math.max(top, ctx.backend.hourBest(key));
  return best >= 50 ? best : NO_BEST_M;
}

/** The menu's ticks of this frame (the world, nobody playing) and the camera's climb. */
export function stepCamera(target) {
  const sim = app.sim;
  // far behind (a hidden tab, a slow device): a new world at the clock's tick, the camera where it was
  if (target - sim.w > 90) return menuSim({ cam: false });
  let n = 0;
  while (sim.w < target && n++ < 30) sim.step(PAUSE); // he stands frozen at the start (not drawn)
  const cam = app.cam;
  if (cam.back) return;
  // on the clock, not per frame: as fast on a slow device (a big step is a jump, not a slower climb)
  const now = performance.now();
  cam.y -= (CAM_SPEED * Math.min(1000, now - (cam.last ?? now))) / 1000;
  cam.last = now;
  sim.watchY = cam.y;
  if (-cam.y / 10 < camTop()) return;
  // at the top: back to the start under the veil
  cam.back = true;
  document.body.classList.add('village-swap');
  setTimeout(() => {
    if (app.mode === 'menu' && app.cam === cam) {
      cam.y = START_Y;
      cam.last = performance.now();
      sim.watchY = START_Y;
      ctx.renderer.clearFx?.();
      ctx.renderer.follow(camPoint(), 16, true);
    }
    cam.back = false;
    requestAnimationFrame(() => requestAnimationFrame(() => document.body.classList.remove('village-swap')));
  }, VEIL_MS);
}
