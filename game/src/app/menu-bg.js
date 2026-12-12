/*
 * Bonhomme: a snowman runner. https://github.com/gre/bonhomme
 * Copyright (C) 2014-2026 @greweb
 *
 * This program is free software: you can redistribute it and/or modify it under the terms of the
 * GNU General Public License as published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version. See LICENSE.
 */

// The world behind the menus: the village of the hour at the current world tick.
// 'live': a bot snowman runs the course by itself (sim/attract.js), drawn at 30 fps, and on high quality
// under a live painting (render3d « huile » look, moment 'menu'). 'still': the start line, world frozen,
// drawn at 10 fps (weak GPUs that start in « low », devices too slow for the live one). Too slow (under
// ~26 fps over 4 s): the painting goes, then the level goes down (auto only), then the background
// stands still. Back from a hidden tab, the bot starts a new run instead of catching up.
import { Sim } from '../sim/sim.js';
import { newBot, botInput } from '../sim/attract.js';
import { defaultQuality } from '../render3d/renderer.js';
import { app, ctx } from './state.js';
import { manualLevel, highish, stepDown } from './quality.js';

export const BG_FPS = { live: 30, still: 10 };
const BOT_RUN_MS = 75_000; // a new run after this long (or 2.5 s after he melts)
const bg = { sum: 0, n: 0, noPaint: false, still: false };

/** The menu's world: rebuilt when forced, at a new hour, or when it fell far behind the world clock. */
export function menuSim(force = false) {
  const v = app.village;
  if (!v) return;
  const w = Math.floor(ctx.backend.worldTick(v.epoch));
  if (force || !app.sim || app.sim.seed !== v.seed || Math.abs(w - app.sim.w) > 600 || app.mode !== 'menu') {
    app.sim = new Sim(v.seed, { startTick: w });
    app.epoch = v.epoch;
    app.bot = newBot(w);
    app.botAt = performance.now();
    app.face = -Math.PI / 2;
    ctx.renderer.clearFx?.();
    ctx.renderer.follow(app.sim.p, 16, true);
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

/** Mean interval of the drawn live frames over 4 s; too slow: first the painting goes, then the level, then the bot.
 *  @returns true when the quality changed (settings to redraw) */
export function bgMeasure(ms, kind) {
  if (ms > 500 || document.hidden) return false;
  bg.sum += ms;
  bg.n++;
  if (bg.sum < 4000) return false;
  const avg = bg.sum / bg.n;
  bg.sum = bg.n = 0;
  if (avg < 38 || kind !== 'live') return false;
  if (bgPaint(kind)) return (bg.noPaint = true);
  if (stepDown()) return true;
  bg.still = true;
  return false;
}

/** The bot's ticks of this frame (a few at most: far behind = a new run). */
export function stepBot(target) {
  const sim = app.sim;
  const now = performance.now();
  if (target - sim.w > 90 || (sim.p.dead && now - (app.bot.deadAt ||= now) > 2500) || now - app.botAt > BOT_RUN_MS) return menuSim(true);
  let n = 0;
  while (sim.w < target && n++ < 8) {
    sim.step(botInput(sim, app.bot));
    const p = sim.p;
    app.framePath.push(p.x, p.y, p.w, p.life);
    app.frameDash.push(p.dash > 0 ? 1 : 0);
  }
}
