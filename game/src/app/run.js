/*
 * Bonhomme: a snowman runner. https://github.com/gre/bonhomme
 * Copyright (C) 2014-2026 @greweb
 *
 * This program is free software: you can redistribute it and/or modify it under the terms of the
 * GNU General Public License as published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version. See LICENSE.
 */

// A run on the village of the hour: start, one world tick at a time, pause (the world goes on: the
// snowman is frozen and safe, then a 3-2-1 countdown), the end (melted, or 20 minutes), the result
// kept by the backend (scores of the day or the hour, echo of the best run).
import { Sim, MAX_TICKS, PAUSE, DASH, JUMP, dashMin } from '../sim/sim.js';
import { audio } from '../audio/audio.js';
import { app, ctx, inRunMode } from './state.js';
import { $, banner } from './dom.js';
import { periodWords } from '../local/period.js';
import { setPlaying, showHint, updateHint, renderLoot, coachStart, coachTick, hideCoach, rollHintDue, showRollHint, hideRollHint } from './hud.js';
import { createStuckWatch, pushesUp, tooBigAhead, rollReady } from './stuck.js';
import { feelEvent } from './run-events.js';
import { menuSim } from './menu-bg.js';
import { show, renderDead, renderHome } from './screens.js';
import { t } from '../i18n/i18n.js';
import { STUDY } from '../render3d/study.js';
import { SH, PRE } from './study-hooks.js'; // perf study hooks: each one test when off

const FIGE = STUDY.fige; // ?fige=N (perf study, loop.js): Infinity without it

const RESUME_TICKS = 180; // 3 s countdown after a pause

/** « Play »: a run on the village of the period, as soon as the 3D view is warmed up (at most 8 s). */
export function startRun(warmed = false) {
  audio.unlock();
  if (inRunMode()) return;
  if (!warmed && ctx.renderer.ready === false) return whenReady(() => startRun(true));
  app.village = ctx.backend.village(); // the period may have changed while on the end screen
  beginRun(ctx.backend.startRun(app.village));
}

let readyWait = null;
/** The button pressed stays pushed in (aria-busy, style.css) until the 3D view is ready, then the run starts;
 *  presses meanwhile do nothing. Leaving the screen (Menu on the end screen) drops the wait. */
function whenReady(go) {
  if (readyWait) return;
  const btn = $(app.screen === 'dead' ? 'btn-again' : 'btn-play');
  const mode = app.mode;
  const t0 = performance.now();
  btn.setAttribute('aria-busy', 'true');
  readyWait = setInterval(() => {
    const left = app.mode !== mode;
    if (!left && ctx.renderer.ready === false && performance.now() - t0 < 8000) return;
    clearInterval(readyWait);
    readyWait = null;
    btn.removeAttribute('aria-busy');
    if (!left) go();
  }, 50);
}

function beginRun({ key, seed, epoch, startTick, rules, runId }) {
  // inputs: one per tick, PAUSE included (the server replays them to verify the run)
  app.run = { key, seed, epoch, runId, result: null, recorded: false, village: app.village, inputs: [] };
  app.epoch = epoch;
  app.sim = new Sim(seed, { startTick, rules, track: true });
  app.echo = ctx.backend.echo(key);
  app.bestAtStart = ctx.backend.hourBest(key);
  app.stuckWatch = createStuckWatch();
  Object.assign(app, { milestone: 0, recordShown: false, whooshed: new Set(), face: -Math.PI / 2, deadAt: 0, deathScreen: null, lastHit: null, cause: null });
  ctx.renderer.clearFx();
  app.mode = 'playing';
  show(null);
  setPlaying(true);
  ctx.renderer.follow(app.sim.p, 16, true);
  audio.play('start');
  showHint();
  coachStart();
}

/** One world tick of our run. */
export function stepRun() {
  const { sim, input, pockets } = { sim: app.sim, input: ctx.input, pockets: ctx.pockets };
  const frozen = app.mode === 'paused' || app.mode === 'resuming';
  // read every queued press each tick; frozen (pause, countdown), they are dropped rather than kept for « Go! »
  const dash = input.takeDash();
  const jump = input.takeJump();
  const act = pockets.takeAction(sim);
  const P = SH.pre; // perf study (qx=preSplit): the parts of this tick timed; null when off
  // perf study (?rejoue=): the recorded input of this tick, whatever the player does
  const d = SH.replay !== null ? SH.replay.input(sim) : frozen ? PAUSE : input.dir() | (dash ? DASH : 0) | (jump && sim.rules >= 3 ? JUMP : 0) | act;
  if (P !== null) P.mark(PRE.in);
  sim.step(d);
  if (P !== null) P.mark(PRE.sim);
  app.run.inputs.push(d);
  ctx.backend.onTick(sim, d);
  if (P !== null) P.mark(PRE.net);
  const p = sim.p;
  app.framePath.push(p.x, p.y, p.w, p.life);
  app.frameDash.push(p.dash > 0 ? 1 : 0);
  const hud = SH.noHud < 2; // perf study (qx=noHud:all): the tick's writes on the page left out
  if (hud) {
    if (SH.lean !== null) SH.lean.tick(p, sim); // perf study (qx=domLean): the same classes, written when they change
    else {
      $('btn-dash').classList.toggle('cool', p.dashCd > 0);
      $('btn-dash').classList.toggle('too-small', p.life <= dashMin(sim.rules));
      $('btn-jump').classList.toggle('cool', p.air > 0 || p.jumpCd > 0);
    }
  }
  if (P !== null) P.mark(PRE.dom);
  for (const e of sim.events) {
    pockets.onEvent(e); // purchases, objects used, cars and trains broken on a stone
    feelEvent(e, sim);
    if (e.k === 'pick') {
      renderLoot();
      ctx.objets.picked(e, { flakes: $('hud-flakes'), gold: $('hud-gold'), power: $('hud-power'), size: document.querySelector('.hud-size') });
    }
  }
  if (P !== null) P.mark(PRE.ev);
  ctx.renderer.onEvents(sim.events, sim);
  if (P !== null) P.mark(PRE.fx);
  if (sim.tick >= MAX_TICKS && !p.dead) return finish(false);
  if (p.dead) return onDeath();

  const score = sim.score;
  if (hud) {
    // perf study (qx=domLean): the controls help and the coach every 6th tick (the coach at once on a jump or a roll)
    const six = SH.lean === null || sim.tick % 6 === 0;
    if (six) updateHint(score);
    if (!frozen) {
      if (six || jump || dash) coachTick(jump, dash);
      stuckHint(sim, d);
    }
  }
  if (P !== null) P.mark(PRE.hint);
  const m = Math.floor(score / 100);
  if (m > app.milestone) {
    app.milestone = m;
    if (m % 5 === 0) banner(t('hud.milestone', { dist: m * 100 })); // every 500 m (the chime stays every 100 m)
    audio.play('milestone');
  }
  if (app.bestAtStart >= 10 && score > app.bestAtStart && !app.recordShown) {
    app.recordShown = true;
    banner(t('hud.best', { of: periodWords(app.run.village?.period).of }), 'gold');
    audio.play('record');
  }
  if (P !== null) P.mark(PRE.rest);
}

/** « Too big to pass? Roll », once per browser session: when his size has held him back for 2.5 s. */
function stuckHint(sim, d) {
  const p = sim.p;
  if (p.dash > 0) return hideRollHint(true); // he rolls: read
  if (!rollHintDue()) return;
  const up = pushesUp(d);
  const bump = !!p.bump;
  const held = app.stuckWatch({ progress: p.maxProgress, up, bump, tooBig: up && bump && tooBigAhead(sim), ready: rollReady(sim) });
  if (held) showRollHint();
}

/** The run is over: kept by the backend (once). */
function record() {
  const r = app.run;
  if (!r || r.recorded) return r?.result;
  r.recorded = true;
  const sim = app.sim;
  r.score = sim.score;
  r.stats = sim.runStats;
  r.result = ctx.backend.endRun({ key: r.key, score: sim.score, x: sim.p.x, y: sim.p.y, track: sim.track, inputs: r.inputs });
  return r.result;
}

function onDeath() {
  app.mode = 'dead';
  app.deadAt = performance.now();
  record();
  $('hint').hidden = true;
  hideCoach();
  hideRollHint();
  const sim = app.sim;
  const h = app.lastHit && sim.tick - app.lastHit.tick < 40 ? app.lastHit.k : 'melt';
  app.cause = t(h === 'car' ? 'end.squashed' : h === 'fire' ? 'end.burnt' : h === 'grizzly' ? 'end.mauled' : 'end.melted');
  ctx.renderer.text(sim.p.x, sim.p.y - 30, app.cause, '#2f6fdf', 1.6);
  // the end screen waits for the death animation; any key, tap or button after 0.5 s shows it at once
  const cause = sim.lastCause?.cause;
  const wait = cause === 'car' || cause === 'train' || cause === 'plow' ? 2000 : cause === 'fire' ? 2300 : 2400;
  const run = app.run;
  app.deathScreen = () => {
    app.deathScreen = null;
    if (app.mode !== 'dead' || app.run !== run || app.screen === 'dead') return;
    setPlaying(false);
    show('dead');
    renderDead();
  };
  setTimeout(() => app.deathScreen?.(), wait);
}

/** Skip the rest of the death animation (key, tap, gamepad button), not in the first 0.5 s. */
export function skipDeath() {
  if (app.deathScreen && performance.now() - app.deadAt > 500) app.deathScreen();
}

/** The end without melting: 20 minutes on the clock. */
function finish() {
  app.mode = 'dead';
  app.cause = t('end.timeUp');
  record();
  $('hint').hidden = true;
  setPlaying(false);
  show('dead');
  renderDead();
}

export function pause() {
  if (app.mode !== 'playing' && app.mode !== 'resuming') return;
  if (SH.replay !== null) return; // perf study (?rejoue=): a replayed run goes on (its inputs are per tick of the run)
  app.mode = 'paused';
  setPlaying(false);
  show('pause');
}

export function resume() {
  if (app.mode !== 'paused') return;
  app.mode = 'resuming';
  app.resumeAt = Math.max(app.sim.w, Math.floor(ctx.backend.worldTick(app.epoch))) + RESUME_TICKS; // on the world clock: the sim may be catching up
  app.lastCount = 0;
  show(null);
  setPlaying(true);
}

/** The 3-2-1 after a pause (called each frame while resuming). */
export function resumeCountdown() {
  if (app.mode !== 'resuming') return;
  if (app.sim.w >= app.resumeAt) {
    app.mode = 'playing';
    banner(t('hud.go'), 'gold');
    return;
  }
  const c = Math.ceil((app.resumeAt - app.sim.w) / 60);
  if (c !== app.lastCount && c > 0 && c <= 3) {
    app.lastCount = c;
    banner(String(c), 'count');
    audio.play('count', 1);
  }
}

/** Back to the home screen (a run left halfway still counts, as far as he went). */
export function toMenu() {
  if (inRunMode() && app.sim.tick < FIGE) record(); // (a run frozen by ?fige=, perf study: never kept nor sent)
  app.mode = 'menu';
  app.village = ctx.backend.village();
  setPlaying(false);
  $('hint').hidden = true;
  menuSim(true);
  ctx.renderer.clearFx();
  show('home');
  renderHome();
}
