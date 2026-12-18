/*
 * Bonhomme: a snowman runner. https://github.com/gre/bonhomme
 * Copyright (C) 2014-2026 @greweb
 *
 * This program is free software: you can redistribute it and/or modify it under the terms of the
 * GNU General Public License as published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version. See LICENSE.
 */

// Perf study (study branch only, docs/PERF.md « Study branch only »): ?rejoue=A|B. The page plays by itself
// one of the render bench's recorded runs (study-replay-data.js, generated from test/lib/bench-runs.js: the
// same seed, start tick and inputs, the simulation is deterministic), so that a device draws the frames the
// bench counts, again and again, with nobody at the controls. Loaded by main.js only with that flag.
//  - the home screen shows the run's village; once the 3D view is ready the run starts by itself after 3 s;
//  - each tick of the run takes its recorded input (run.js stepRun), whatever the player or the page does;
//  - when the snowman melts (A: tick 3368, 56 s; B: tick 5738, 96 s) the same run starts again 2 s later
//    (no end screen in between);
//  - ?rejoue=A:<from>-<to>: only these ticks, in a loop (the ticks before <from> are stepped at once, not
//    drawn, as the bench does: A:2200-2380 is its « grizzly » situation, B:1800-1960 its « merchant »). The
//    next pass's simulation is stepped to <from> ahead, between two frames early in the pass, not inside a
//    frame callback: a pause of the page (the `ms` of its [perf-rejoue] line), kept out of [perf].js;
//  - with ?fige=N the run freezes at tick N as always, and starts 120 ticks before it unless <from> is given
//    (rejoue=A&fige=2300: the village and its grizzly; rejoue=B&fige=1900: the merchant's stall);
//  - what the world shows besides the run is the bench's: no other player, no echo, no board, no line, no
//    crowd placards, the bare snowman; qx=falls:<n> (a toggle: qx=ab:falls) adds the bench's fall markers
//    (it draws 60);
//  - nothing is kept nor sent: the backend is the local one whatever the page's host says, it records no run
//    and no choice (replayBackend), and local/storage.js writes nothing on such a page.
// One `[perf-rejoue]` console line at each start: { t, run, pass, from, to, tick, ms, ahead, snd } (ms: the
// ticks before <from>, stepped at once; ahead: 1 when that was done between two frames of the pass before; snd:
// 1 when the sounds play, which the page that hosts the game decides: an iframe has them only once its parent
// page was touched; pages compare only with the same snd), and one at each end: { t, run, pass, end: 'dead' |
// 'to', tick }.
import { Sim, TICK_MS, RULES, decodeRle } from '../sim/sim.js';
import { createLocalBackend } from '../backend/local.js';
import { villageOf } from '../local/period.js';
import { registerToggle } from '../render3d/study-ab.js';
import { STUDY } from '../render3d/study.js';
import { audio } from '../audio/audio.js';
import { app, ctx, inRunMode } from './state.js';
import { startRun } from './run.js';
import { SH, onFrame } from './study-hooks.js';
import { RUNS } from './study-replay-data.js';

const START_MS = 3000; // the home screen ready → the run
const START_ANYWAY_MS = 12000; // the home screen shown this long, the 3D view still warming up → the run (run.js waits 8 s)
const AHEAD_TICKS = 20; // a pass of <from>-<to> this far: the next pass's simulation is made ready
const AGAIN_MS = 2000; // the snowman melted → the same run again
const LEAD_TICKS = 6; // a run starts a few ticks ahead of the world clock (backend/local.js)
const MENU_TICKS = 600; // the world behind the home screen: this long before the run's start
const FIGE_LEAD = 120; // ?fige=N without <from>: the run is drawn from N − this

const SPEC = STUDY.rejoue;
const RUN = SPEC ? RUNS[SPEC.run] : null;
const INPUTS = RUN ? decodeRle(RUN.rle, [], RUN.ticks) : [];
const FROM = !SPEC ? 0 : Math.min(INPUTS.length, SPEC.from ?? (Number.isFinite(STUDY.fige) ? Math.max(0, STUDY.fige - FIGE_LEAD) : 0));
const TO = SPEC?.to ?? null;

/** The bench's fall markers of other players along the way (test/lib/render-bench.js FALLS). */
const fallsOf = (n) =>
  Array.from({ length: Math.max(0, Math.min(200, Math.floor(n) || 0)) }, (_, i) => ({
    x: 40 + ((i * 97) % 240),
    y: -300 - i * 70,
    skin: i % 3 ? 'classique' : 'o:roi.or.carotte.lanterne.charbon.neige',
    score: 30 + i * 7,
    u: 'u' + i,
    name: 'n' + i,
  }));
const NONE = Object.freeze([]);
let falls = NONE;

const line = (o) => console.log(`[perf-rejoue] ${JSON.stringify({ t: Math.round(performance.now() / 100) / 10, run: SPEC.run, ...o })}`);

/** The backend of a replay page: the local one (no server, whatever the hosting page says), on the run's
 *  village, that keeps nothing: no run, no score, no echo, no choice. */
export function replayBackend() {
  const be = createLocalBackend({ period: 'hourly' });
  const key = RUN.seed.slice('jour:'.length); // the hourly village of that seed (local/period.js)
  const now = be.now;
  // the world behind the home screen is a little before the run's start tick
  const village = { ...villageOf(key), epoch: now() - (RUN.startTick - MENU_TICKS) * TICK_MS };
  if (village.seed !== RUN.seed) throw new Error(`rejoue: ${RUN.seed} is not an hourly village`);
  const nothing = { at: 0, hourBest: 0, allTime: 0, newHourBest: false, newAllTime: false };
  return Object.assign(be, {
    period: () => 'hourly',
    setPeriod: () => 'hourly',
    village: () => village,
    startRun: () => ({ mode: 'daily', key, seed: RUN.seed, epoch: now() - (RUN.startTick - LEAD_TICKS) * TICK_MS, startTick: RUN.startTick, rules: RUN.rules }),
    endRun: () => nothing,
    hourRuns: () => [],
    hourBest: () => 0,
    allTimeBest: () => 0,
    scoresRev: () => 0,
    echo: () => null,
    carrots: () => falls,
  });
}

let pass = 0;
let homeAt = 0;
let readyAt = 0;
let ended = false; // the pass in progress said its end
let next = null; // { sim, ms }: the next pass's simulation, already at <from> (a loop <from>-<to>)
let preparing = false;

/** The run's simulation at tick <from>: as run.js makes it, then the ticks before <from> at once. */
function simAtFrom(sim = new Sim(RUN.seed, { startTick: RUN.startTick, rules: RUN.rules, track: true })) {
  const t0 = performance.now();
  while (sim.tick < FROM && !sim.p.dead) sim.step(INPUTS[sim.tick]);
  return { sim, ms: Math.round(performance.now() - t0) };
}

/** A pass of the run starts now: the app's own start, then the ticks before <from> at once. */
function start() {
  if (inRunMode()) app.mode = 'dead'; // the end of <from>-<to>: the next pass (nothing was recorded, nothing is)
  startRun(true);
  if (!inRunMode()) return;
  const ahead = next !== null;
  const { sim, ms } = next || simAtFrom(app.sim);
  next = null;
  app.sim = sim;
  if (FROM) {
    // as the bench: the view starts on that tick
    ctx.renderer.clearFx();
    ctx.renderer.follow(sim.p, 16, true);
  }
  // the world clock is where this run is: its next tick comes LEAD_TICKS from now
  app.epoch = app.run.epoch = ctx.backend.now() - (sim.w - LEAD_TICKS) * TICK_MS;
  pass++;
  ended = false;
  homeAt = readyAt = 0;
  SH.note?.('start');
  line({ pass, from: FROM, to: TO, tick: sim.tick, ms, ahead: ahead ? 1 : undefined, snd: audio.ctx?.state === 'running' && !audio.muted ? 1 : 0 });
}

const end = (why) => ended || ((ended = true), line({ pass, end: why, tick: app.sim.tick }));

/** Each frame callback (loop.js): the home screen ready for 3 s, a run ended for 2 s, or <to> reached. */
function frame(now) {
  if (app.mode === 'menu') {
    if (app.screen !== 'home') return void (homeAt = readyAt = 0);
    if (!homeAt) homeAt = now;
    if (ctx.renderer.ready === false) readyAt = 0;
    else if (!readyAt) readyAt = now;
    if ((readyAt && now - readyAt >= START_MS) || now - homeAt >= START_ANYWAY_MS) start();
  } else if (app.mode === 'dead') {
    app.deathScreen = null; // no end screen: the same run again
    end('dead');
    if (performance.now() - app.deadAt >= AGAIN_MS) start();
  } else if (TO !== null && app.sim.tick >= TO) {
    end('to');
    start();
  } else if (TO !== null && FROM > 0 && next === null && !preparing && !(STUDY.fige < TO) && app.sim.tick >= FROM + AHEAD_TICKS) {
    // the next pass's simulation, between two frames (a pause of the page, not a long frame callback)
    preparing = true;
    setTimeout(() => {
      preparing = false;
      next = simAtFrom();
      SH.note?.('ahead', false);
    }, 0);
  }
}

/** Starts the replay (main.js, once the app is up): the hooks of the frame loop and of the run, and the
 *  draw's view as the bench gives it. */
export function installReplay() {
  if (RUN.rules !== RULES) console.warn(`[perf-rejoue] recorded under rules ${RUN.rules}, the game has ${RULES}: node test/study/gen-replay.mjs`);
  SH.replay = { input: (sim) => INPUTS[sim.tick] ?? 0, run: SPEC.run, from: FROM, to: TO, ticks: INPUTS.length };
  onFrame(frame);
  const r = ctx.renderer;
  const draw = r.draw;
  r.draw = function (view) {
    view.fans = null;
    view.others = NONE;
    view.carrots = falls;
    view.lines = NONE;
    view.board = null;
    view.monthBest = 0;
    if (view.me) view.me.skin = 'classique';
    return draw.call(this, view);
  };
  registerToggle({ name: 'falls', set: (v) => void (falls = v === false ? NONE : fallsOf(v === true ? 60 : Number(v))) }, STUDY.qx);
}
