/*
 * Bonhomme: a snowman runner. https://github.com/gre/bonhomme
 * Copyright (C) 2014-2026 @greweb
 *
 * This program is free software: you can redistribute it and/or modify it under the terms of the
 * GNU General Public License as published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version. See LICENSE.
 */

// Adaptive drawing for slow devices (main.js): every 2.5 s of frames, the frame times decide.
//   - auto: one level down (high → medium → low), then the internal resolution down (×0.8 steps), only
//     after 2 slow windows in a row; and back up when frames are fast again: the resolution first, then
//     the level, never above the level auto started at (`canRaiseLevel` false there).
//   - level picked by hand: the level stays, only the resolution goes down (at the first slow window),
//     and back up when frames are fast again.
//   - `noScale` (« Basse »: the user's choice, 6 Dec 2026): the resolution never goes down there. On the
//     Mali tablet ×0.51 (307×461, blurry for the whole run) only gave ~+3 i/s: its GPU has a fixed cost.
// Up steps (both): only well under the « slow » mark (a step up adds ~56 % pixels, or a heavier level),
// after several fast windows in a row, and each up that gets undone soon makes that wait 4 times longer.
// Transients never count: a window's figure is a trimmed mean (the slowest 10 % of its frames left out:
// one-off stalls such as a shader compile), and no window is measured during a warm-up (page load, run
// start, quality change, back from background: `quiet()`).
// Never in the middle of a run (#184, a level change recompiles every program and rebuilds the decor: a
// lag of 1-2 s on a phone): while `st.defer` (a run is going on), a decision is only kept (`pending`, one
// step at most, a step down wins over a step up) and applied between two runs (`takePending`: end screen,
// menu). Except a disaster: frames over EMERGENCY_MS (under 15 i/s) for EMERGENCY_WINDOWS windows in a
// row (5 s): a step down at once, the hitch of the change costs less than a run that stays unplayable.
// The level reached is remembered by main.js on the device (`restoreAuto`) for the next page load.
// Pure logic (no DOM): tested by tests/adapt.mjs.

import { t } from '../i18n/i18n.js';

export const WINDOW_MS = 2500;
export const SLOW_MS = 30; // frame time above which the drawing gets lighter
export const FAST_MS = 18; // frame time under which the drawing gets richer again (~55 i/s)
export const STEP = 0.8;
export const MIN_SCALE = 0.6; // no step down from this scale or below (1 → 0.8 → 0.64 → 0.512)
export const START_QUIET_MS = 5000; // nothing measured in the first seconds of the page
export const QUIET_MS = 3000; // nor this long after a change (quality, run start, back from background)
export const EMERGENCY_MS = 66; // under ~15 i/s: unplayable, a step down even in the middle of a run
const EMERGENCY_WINDOWS = 2; // in a row (5 s)
const TRIM = 0.1; // slowest share of a window's frames left out
const AUTO_SLOW_WINDOWS = 2; // auto: slow windows in a row before a step down
const UP_WINDOWS = 4; // fast windows in a row before a step up (10 s)
const BOUNCE_MS = 15000; // a step down this soon after a step up: the up was too early
const MAX_HOLD = 64; // at most ~10 min between two tries

const round = (s) => Math.round(s * 1000) / 1000;

/** Mean of the frame times without the slowest TRIM share (at least one frame kept). */
export function trimmedMean(times) {
  const s = times.slice().sort((a, b) => a - b);
  const n = Math.max(1, s.length - Math.floor(s.length * TRIM));
  let sum = 0;
  for (let i = 0; i < n; i++) sum += s[i];
  return sum / n;
}

export class Adapt {
  constructor(now = 0) {
    this.times = [];
    this.sum = 0;
    this.slow = 0;
    this.good = 0;
    this.hold = 1; // × UP_WINDOWS before a step up
    this.upAt = -Infinity; // on `clock`
    this.clock = 0; // measured time (ms of frames counted): a step up applied at the end of a run and undone
    // in the next one is a bounce, whatever the time spent on the end screen and the menu in between
    this.quietUntil = now + START_QUIET_MS;
    this.pending = null; // decision kept during a run, for the next pause between two runs
    this.crisis = 0; // windows in a row under 15 i/s during a run
  }

  /** Nothing measured until `ms` from `now` (a warm-up: run start, back from background...). The window
   *  being filled and a pending slow window are dropped; the run of fast windows is kept. */
  quiet(now, ms = QUIET_MS) {
    this.quietUntil = Math.max(this.quietUntil, now + ms);
    this.times.length = 0;
    this.sum = 0;
    this.slow = 0;
  }

  /** One frame. `st` = { manual, canLowerLevel, canRaiseLevel, scale, noScale, slowMs (default SLOW_MS),
   *  defer (a run is going on) }. Returns null, or what to do now: { level: -1 | 1 } (one level down / up),
   *  { scale } (new resolution scale), with the window's `avg` (and `emergency: true` during a run). */
  frame(frameMs, now, st) {
    if (now < this.quietUntil) return null;
    this.clock += frameMs;
    this.times.push(frameMs);
    this.sum += frameMs;
    if (this.sum < WINDOW_MS) return null;
    const avg = trimmedMean(this.times);
    this.times.length = 0;
    this.sum = 0;
    const d = this.#decide(avg, st);
    if (st.defer) {
      this.crisis = avg >= EMERGENCY_MS ? this.crisis + 1 : 0;
      if (!d) return null;
      d.avg = avg;
      if (isDown(d) && this.crisis >= EMERGENCY_WINDOWS) {
        this.crisis = 0;
        this.pending = null; // this step is the one that was waiting
        d.emergency = true;
        return this.#applied(d, now);
      }
      if (!this.pending || !isDown(this.pending) || isDown(d)) this.pending = d;
      return null;
    }
    this.crisis = 0;
    if (d) {
      d.avg = avg;
      this.pending = null;
      this.#applied(d, now);
    }
    return d;
  }

  /** Between two runs: the decision kept during the last run (null if none), to apply now. */
  takePending(now) {
    const d = this.pending;
    this.pending = null;
    this.crisis = 0;
    return d ? this.#applied(d, now) : null;
  }

  #applied(d, now) {
    if (!isDown(d)) this.upAt = this.clock;
    this.quiet(now); // the change itself costs (programs, buffers): measure what comes after
    return d;
  }

  #decide(avg, st) {
    const scale = st.scale || 1;
    if (avg >= (st.slowMs || SLOW_MS)) {
      this.good = 0;
      if (!st.manual && ++this.slow < AUTO_SLOW_WINDOWS) return null;
      this.slow = 0;
      const lower = !st.manual && st.canLowerLevel;
      if (!lower && (scale <= MIN_SCALE || st.noScale)) return null;
      if (this.clock - this.upAt < BOUNCE_MS) this.hold = Math.min(MAX_HOLD, this.hold * 4);
      return lower ? { level: -1, dir: -1 } : { scale: round(scale * STEP), dir: -1 };
    }
    this.slow = 0;
    const canUp = scale < 1 || (!st.manual && st.canRaiseLevel);
    if (!canUp || avg >= FAST_MS) return ((this.good = 0), null);
    if (++this.good < UP_WINDOWS * this.hold) return null;
    this.good = 0;
    return scale < 1 ? { scale: Math.min(1, round(scale / STEP)), dir: 1 } : { level: 1, dir: 1 };
  }
}

const isDown = (d) => d.dir < 0;

// Auto never goes above « high » (#186): « ultra » (MSAA 4×) costs about twice a « high » frame on
// an M1 and its sessions stutter in the telemetry (A18: 14.8 i/s; M1: 22 hitches over 100 ms a minute):
// only by hand. Also the cap of what the device remembers for auto (`restoreAuto`).
export const AUTO_MAX = 'high';
/** The highest level auto may reach on this device: its default level, never above AUTO_MAX. */
export function autoTopLevel(def, levels) {
  const m = levels.indexOf(AUTO_MAX);
  const i = levels.indexOf(def);
  return levels[i < 0 ? m : Math.min(i, m)];
}

/** Where this page starts, from what the device remembers (`memo` = { choice, level, scale }, saved by
 *  main.js after each change): only for the same choice (auto or a level picked by hand); an auto level
 *  never above `top` (the default level of this device, it can climb back there) nor AUTO_MAX. Null: nothing
 *  to restore. */
export function restoreAuto(memo, choice, top, levels) {
  if (!memo || typeof memo !== 'object' || memo.choice !== choice) return null;
  const out = {};
  const i = levels.indexOf(memo.level);
  if (choice === 'auto' && i >= 0 && i <= levels.indexOf(autoTopLevel(top, levels))) out.level = memo.level;
  const s = Number(memo.scale);
  if (s >= MIN_SCALE * STEP - 0.01 && s < 1) out.scale = round(s);
  return out.level || out.scale ? out : null;
}

/** The name of a level in the page's language (« high », « haute »). */
const levelName = (level) => (level ? t(`quality.${level}`) : '');

/** What the « Image » button says (#186): automatic or not, the level really drawn, the height of the
 *  picture in pixels (the short side of the drawing buffer, as « 1080p »: always in auto, by hand only when
 *  lowered) and the change waiting for the next run (`pending` from Adapt). `w`/`h`: drawing buffer.
 *  Returns { main: 'Auto · high', res: '900p' | '', next: 'medium' | '900p' | '', title }. */
export function qualityLabel({ auto, level, scale = 1, w, h, pending = null, levels }) {
  const name = levelName(level);
  const px = Math.round(Math.min(w, h)) || 0;
  const res = px && (auto || scale < 0.99) ? `${px}p` : '';
  let next = '';
  let nextLong = '';
  if (pending?.level) {
    next = levelName(levels[levels.indexOf(level) + pending.level]);
    if (next) nextLong = t('quality.nextRun', { next });
  } else if (pending?.scale && px) {
    next = `${Math.round((px * pending.scale) / (scale || 1))}p`;
    nextLong = t('quality.nextRun', { next });
  }
  const main = auto ? t('quality.auto', { name }) : name[0].toUpperCase() + name.slice(1);
  const how = t(auto ? 'quality.howAuto' : 'quality.howManual', { name });
  const size = w && h ? t('quality.size', { w: Math.round(w), h: Math.round(h) }) + (scale < 0.99 ? t('quality.lowered') : '') : '';
  const title = t('quality.title', { how, size, next: nextLong ? t('quality.sep', { next: nextLong }) : '' });
  return { main, res, next, nextLong, title };
}
