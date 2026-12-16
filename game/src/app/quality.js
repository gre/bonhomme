/*
 * Bonhomme: a snowman runner. https://github.com/gre/bonhomme
 * Copyright (C) 2014-2026 @greweb
 *
 * This program is free software: you can redistribute it and/or modify it under the terms of the
 * GNU General Public License as published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version. See LICENSE.
 */

// Picture quality: the level picked on this device (auto, or by hand), and the adaptive governor
// (render3d/adapt.js): a slow device gets a lighter drawing, a fast one a richer one again, up to the
// level auto started at. Never in the middle of a run (a level change recompiles every program and
// rebuilds the decor): what a run measured is applied on its end screen or in the menu, except a
// device under ~15 fps (adapt.js EMERGENCY_MS).
import { Renderer3D, webglAvailable, defaultQuality, QUALITIES } from '../render3d/renderer.js';
import { Adapt, restoreAuto, autoTopLevel, qualityLabel } from '../render3d/adapt.js';
import { readText, writeText, readJSON, writeJSON } from '../local/storage.js';
import { STUDY } from '../render3d/study.js';
import { host } from './host.js';

const QUALITY_KEY = 'bonhomme:quality';
// what adapt.js settled on, for the next page. « -2 »: the levels saved before were often a load's hitches
// (menu-bg.js bgMeasure) and kept a fast device in « low » until a few runs climbed back: a fresh start
const MEMO_KEY = 'bonhomme:quality-memo-2';
const ORDER = ['auto', 'ultra', 'high', 'medium', 'low']; // « ultra » (MSAA): only by hand, auto never picks it
export const QUALITY_NAMES = { auto: 'auto', ultra: 'ultra', high: 'high', medium: 'medium', low: 'low' };

// ?q=<level> (perf study): this page starts on that level as if picked by hand (?q=auto: auto from the
// device's default), and keeps this device's saved choice and memory as they are
const STUDY_Q = ORDER.includes(STUDY.q) ? STUDY.q : null;
let choice = STUDY_Q || readText(QUALITY_KEY, 'auto');
if (!ORDER.includes(choice)) choice = 'auto';
let memo = null;
let renderer = null;
let adapt = null;
let autoTop = 'high';
let adaptMode = null;
let adaptSim = null;

export const qualityChoice = () => choice;
/** Level picked by hand: it stays, only the resolution adapts. */
export const manualLevel = () => choice !== 'auto';
/** « high » or « ultra » (the same picture, plus MSAA): the composer, its looks and paintings. */
/** Where auto starts and how high it may climb back: the device's default level, never « ultra » (#186). */
const autoDefault = () => autoTopLevel(defaultQuality(), QUALITIES);

export const highish = () => renderer?.quality === 'high' || renderer?.quality === 'ultra';

/** The three.js renderer, or null without WebGL 2. */
export function createRenderer(canvas, lightLook) {
  if (!webglAvailable()) return null;
  try {
    memo = STUDY_Q ? null : restoreAuto(readJSON(MEMO_KEY, null), choice, defaultQuality(), QUALITIES);
    const start = QUALITIES.includes(choice) ? choice : memo?.level || autoDefault();
    renderer = new Renderer3D(canvas, start, lightLook);
    if (memo?.scale) renderer.setPixelScale(memo.scale);
  } catch (e) {
    console.error(e);
    return (renderer = null);
  }
  adapt = new Adapt(performance.now());
  // auto never climbs above its starting level (the default one, even when the page starts lower from memory)
  autoTop = memo?.level ? autoDefault() : renderer.quality;
  document.addEventListener('visibilitychange', () => !document.hidden && adapt.quiet(performance.now())); // back: the first frames catch up
  changed('start');
  return renderer;
}

/** The level or the resolution changed (`why`: start | auto | menu | choice): told to the hosting page
 *  (host.telemetry) and, with ?profil=1, to the console as a `[perf-q]` line. */
function changed(why) {
  if (!host.telemetry && !STUDY.profil) return;
  const c = renderer.gl.domElement;
  const e = { why, level: renderer.quality, auto: !manualLevel(), scale: renderer.pixelScale || 1, bufferW: c.width, bufferH: c.height };
  if (STUDY.profil) {
    renderer.studyAuto = e.auto ? 1 : 0; // for the profiler's lines
    console.log(`[perf-q] ${JSON.stringify({ t: Math.round(performance.now() / 100) / 10, ...e })}`);
  }
  try {
    host.telemetry?.('quality', e);
  } catch {} // the host's business: never the game's
}

function remember(why) {
  changed(why);
  if (STUDY_Q) return; // a study page leaves this device's memory as it was
  writeJSON(MEMO_KEY, { choice, level: renderer.quality, scale: renderer.pixelScale || 1 });
}

/** The settings button: the next level in ORDER. Returns its name. */
export function cycleQuality() {
  choice = ORDER[(ORDER.indexOf(choice) + 1) % ORDER.length];
  if (!STUDY_Q) writeText(QUALITY_KEY, choice); // ?q= (perf study): this device's saved choice stays as it was
  renderer.setPixelScale?.(1);
  renderer.setQuality(choice === 'auto' ? autoDefault() : choice);
  autoTop = renderer.quality;
  adapt.quiet(performance.now());
  adapt.pending = null; // a choice by hand: what was measured before no longer applies
  remember('choice');
  return QUALITY_NAMES[choice];
}

/** One level down (the menu background was too slow), auto only. @returns true when it went down */
export function stepDown() {
  const i = QUALITIES.indexOf(renderer.quality);
  if (manualLevel() || i <= 0) return false;
  renderer.setQuality(QUALITIES[i - 1]);
  remember('menu');
  return true;
}

function apply(d) {
  if (!d) return false;
  if (d.level) renderer.setQuality(QUALITIES[QUALITIES.indexOf(renderer.quality) + d.level]);
  else renderer.setPixelScale(d.scale);
  remember('auto');
  return true;
}

/**
 * Called on every uncapped frame.
 * @param inRun  a run is going on: decisions wait for the next moment between two runs
 * @param mode   app mode / sim: a change of either is a warm-up, not measured
 * @returns true when the level or the scale changed
 */
export function adaptFrame(frameMs, { inRun, mode, sim }) {
  if (STUDY.hold) return false; // ?banc= (perf study): the level and the resolution being measured stay
  const now = performance.now();
  if (document.hidden) return false;
  if (mode !== adaptMode || sim !== adaptSim) {
    adaptMode = mode;
    adaptSim = sim;
    adapt.quiet(now);
  }
  if (frameMs > 1000) return false;
  // shaders compiling (page load, a level change): such frames say nothing of the device, measured after
  if (renderer.ready === false) return (adapt.quiet(now), false);
  const i = QUALITIES.indexOf(renderer.quality);
  // « low »: never a lower resolution (adapt.js noScale), it stays sharp
  return apply(
    adapt.frame(frameMs, now, {
      manual: manualLevel(),
      canLowerLevel: i > 0,
      canRaiseLevel: i < QUALITIES.indexOf(autoTop),
      scale: renderer.pixelScale || 1,
      noScale: renderer.quality === 'low',
      defer: inRun,
    }),
  );
}

/** What the quality button says (#186): « Auto · high » + the picture height (« 900p »), or the level picked
 *  by hand; during a run, the change waiting for its end. See adapt.js qualityLabel. */
export function qualityText() {
  const c = renderer.gl.domElement;
  return qualityLabel({
    auto: !manualLevel(),
    level: renderer.quality,
    scale: renderer.pixelScale || 1,
    w: c.width,
    h: c.height,
    pending: adapt.pending,
    levels: QUALITIES,
  });
}
/** Changes when the button's text may have changed (a step now waits for the end of the run, or not anymore). */
export const qualityPending = () => adapt.pending;

/** Between two runs (end screen, menu): the change the last run asked for, if any. */
export function applyPending(inRun) {
  if (!adapt.pending || inRun || document.hidden) return false;
  return apply(adapt.takePending(performance.now()));
}
