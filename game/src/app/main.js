/*
 * Bonhomme: a snowman runner. https://github.com/gre/bonhomme
 * Copyright (C) 2014-2026 @greweb
 *
 * This program is free software: you can redistribute it and/or modify it under the terms of the
 * GNU General Public License as published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version. See LICENSE.
 */

// Boot: the page's texts in the player's language, the renderer (WebGL 2, else a message), the backend (local or online), the inputs, then the home
// screen over the village of the day (or of the hour, the player's choice) and the frame loop.
import { Input } from '../input/input.js';
import { Pockets } from '../input/pockets.js';
import { applyI18n } from '../i18n/i18n.js';
import { mountIcons } from '../ui/icons.js';
import { createObjets } from '../ui/objects.js';
import { drawObjet3D } from '../render3d/renderer.js';
import { audio } from '../audio/audio.js';
import { createBackend } from '../backend/index.js';
import { host } from './host.js';
import { readText } from '../local/storage.js';
import { app, ctx } from './state.js';
import { $ } from './dom.js';
import { createRenderer } from './quality.js';
import { setPlaying } from './hud.js';
import { show, renderHome, renderDead, addScreens } from './screens.js';
import { bindOnlineUI } from './online-ui.js';
import { menuSim } from './menu-bg.js';
import { bindControls, ECHO_KEY } from './controls.js';
import { bindEmotes } from './emotes.js';
import { startLoop, villageChanged } from './loop.js';
import { STUDY } from '../render3d/study.js';

// perf study hooks (study branch only, docs/PERF.md « Study branch only »): nothing loaded without the flags
// ?rejoue=A|B: the page plays a recorded run by itself, on a backend that keeps nothing (study-replay.js)
const replay = STUDY.rejoue ? await import('./study-replay.js') : null;

const LIGHT_LOOK = 'reve'; // the game's fixed light look (render3d/light.js)

/** The pictures of the collectibles (the legend, the flight to the counters) come from a second WebGL
 *  context: drawn ahead, one per idle moment while no run is on (they are cached). */
function warmPictures() {
  const kinds = ['gold', 'scarf', 'magnet', 'cocoa', 'flake', 'mound'];
  const idle = (f) => (window.requestIdleCallback ? requestIdleCallback(f, { timeout: 3000 }) : setTimeout(f, 300));
  const next = () => {
    if (!kinds.length) return;
    if (app.mode !== 'menu') return void setTimeout(() => idle(next), 1500);
    try {
      drawObjet3D(kinds[0]);
    } catch {} // no picture (WebGL lost…): the icon disc instead
    kinds.shift();
    idle(next);
  };
  setTimeout(() => idle(next), 1200);
}

function boot() {
  applyI18n(); // the page's static texts in the player's language
  mountIcons();
  const canvas = $('game');
  const renderer = createRenderer(canvas, LIGHT_LOOK);
  if (!renderer) {
    $('screen-home').hidden = true;
    $('settings').hidden = true;
    $('no-webgl').hidden = false;
    return;
  }
  ctx.renderer = renderer;
  ctx.backend = replay ? replay.replayBackend() : createBackend(undefined, undefined, host);
  ctx.input = new Input(canvas);
  ctx.pockets = new Pockets({ hud: $('hud'), audio, kind: () => app.lastInputKind });
  ctx.objets = createObjets({ renderer, picture: drawObjet3D });
  app.showEcho = readText(ECHO_KEY, '1') !== '0';
  app.village = ctx.backend.village();
  addScreens(host.screens); // before the controls: their Back buttons are bound with the others
  bindControls();
  bindEmotes();
  bindOnlineUI({ renderHome, renderDead, onPeriod: villageChanged });
  setPlaying(false);
  menuSim(true);
  show('home');
  warmPictures();
  startLoop();
  replay?.installReplay();
  // ?qx=: the run-side toggles and lines (study-run.js: noHud, preSplit, hitch)
  if (STUDY.qx)
    import('./study-run.js')
      .then((m) => m.installRunStudy(renderer, STUDY, { mode: () => app.mode, sim: () => app.sim }))
      .catch((e) => console.warn('study', e));
}

boot();
