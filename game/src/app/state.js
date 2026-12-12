/*
 * Bonhomme: a snowman runner. https://github.com/gre/bonhomme
 * Copyright (C) 2014-2026 @greweb
 *
 * This program is free software: you can redistribute it and/or modify it under the terms of the
 * GNU General Public License as published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version. See LICENSE.
 */

// The app's shared state: what the screens, the run and the frame loop read and change.
// `ctx` holds the long-lived services, set once at boot (main.js).

export const ctx = {
  renderer: null, // render3d/renderer.js Renderer3D
  backend: null, // backend/index.js
  input: null, // input/input.js
  pockets: null, // input/pockets.js
  objets: null, // ui/objects.js
  setPadUI: null, // app/controls.js: the gamepad drives the menus (not while playing)
};

export const RUN_MODES = ['playing', 'paused', 'resuming'];

export const app = {
  mode: 'menu', // menu | playing | paused | resuming | dead
  screen: 'home',
  village: null, // the village of the hour shown in the menu (backend.village())
  run: null, // the current / last run: { key, seed, epoch, village, result }
  sim: null, // the simulation drawn: the menu's bot, or our run
  epoch: 0,
  echo: null, // { track, every, score } of the hour's best run, replayed as a translucent echo
  showEcho: true,
  resumeAt: 0,
  lastCount: 0,
  lastInputKind: matchMedia('(pointer: coarse)').matches ? 'touch' : 'keys',
  // cosmetics of our snowman
  face: -Math.PI / 2,
  walk: 0,
  squash: 0,
  stepAcc: 0,
  footAcc: 0,
  footSide: 1,
  framePath: [],
  frameDash: [],
  // run feedback
  milestone: 0,
  recordShown: false,
  bestAtStart: 0,
  whooshed: new Set(),
  lastHit: null,
  cause: null,
  deadAt: 0,
  deathScreen: null,
  danger: 0,
};

export const inRunMode = () => RUN_MODES.includes(app.mode);
