/*
 * Bonhomme: a snowman runner. https://github.com/gre/bonhomme
 * Copyright (C) 2014-2026 @greweb
 *
 * This program is free software: you can redistribute it and/or modify it under the terms of the
 * GNU General Public License as published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version. See LICENSE.
 */

// What our snowman's sim events feel like: sounds, gamepad rumble, phone vibration, the squash of his
// body, and the last hit (for « Squashed! » / « Burnt! » / « Melted! »).
import { gamepad } from '../input/gamepad.js';
import { audio } from '../audio/audio.js';
import { app } from './state.js';

const vibrate = (pattern) => app.lastInputKind === 'touch' && navigator.vibrate?.(pattern);
const squash = (v) => (app.squash = Math.min(1, app.squash + v));
const hit = (k, tick) => (app.lastHit = { k, tick });

/** One event of this tick (sim.events). Pickups are handled by the run (HUD counters). */
export function feelEvent(e, sim) {
  const p = sim.p;
  switch (e.k) {
    case 'snow':
      audio.play('snow');
      squash(0.5);
      break;
    case 'fire':
      hit('fire', sim.tick);
      audio.play('fire');
      squash(0.7);
      gamepad.rumble(80, 0.3);
      break;
    case 'pop': {
      // a ball smashed on a car: louder the closer it is, silent far off screen
      const near = 1 - Math.min(1, Math.hypot(e.x - p.x, e.y - p.y) / 420);
      if (near > 0) audio.play(e.kind === 1 ? 'fireOut' : 'pop', 0.25 + 0.75 * near);
      break;
    }
    case 'dash':
      audio.play('dash');
      gamepad.rumble(60, 0.25);
      break;
    case 'rollSmash':
      audio.play('snow');
      if (['car', 'train', 'plow', 'house'].includes(e.what)) audio.play('break', 0.6);
      squash(0.45);
      gamepad.rumble(70, 0.35);
      break;
    case 'splash':
      audio.play('splash');
      break;
    case 'lava':
      audio.play('sizzle');
      gamepad.rumble(70, 0.3);
      break;
    case 'belt':
      audio.play('belt', 0.8);
      break;
    case 'wave':
    case 'pile':
      audio.play('snow');
      break;
    case 'plow':
    case 'truck':
      hit('car', sim.tick);
      audio.play('car');
      app.squash = 1;
      gamepad.rumble(e.k === 'plow' ? 260 : 140, e.k === 'plow' ? 1 : 0.6);
      break;
    case 'woof':
      audio.play('woof');
      break;
    case 'dog': // rules ≥ 51 he keeps biting (e.n: which bite): the bark on the first and every third
      if (!(e.n > 1) || e.n % 3 === 1) audio.play('woof');
      audio.play('fire', e.n > 1 ? 0.3 : 0.5);
      gamepad.rumble(e.n > 1 ? 50 : 90, e.n > 1 ? 0.25 : 0.4);
      break;
    case 'roar': // rules ≥ 52: the grizzly stands up (the tell)
      audio.play('roar');
      gamepad.rumble(120, 0.25);
      break;
    case 'maul':
      hit('grizzly', sim.tick);
      audio.play('maul');
      app.squash = 1;
      gamepad.rumble(220, 0.9);
      vibrate(60);
      break;
    case 'salt':
    case 'sun':
      audio.play('fire', 0.4);
      break;
    case 'ufoFire':
      hit('fire', sim.tick);
      audio.play('fire', 0.85);
      audio.play('sizzle', 0.7);
      gamepad.rumble(110, 0.45);
      break;
    case 'ufoGround': // walking into the fire the UFO left on the ground
      hit('fire', sim.tick);
      audio.play('sizzle', 0.6);
      gamepad.rumble(70, 0.3);
      break;
    case 'gate':
    case 'treeSnow':
    case 'summit':
      audio.play('snow');
      audio.play('coin', 0.7);
      if (e.boost) gamepad.rumble(80, 0.4);
      break;
    case 'sledOn':
    case 'sledOff':
      audio.play('snow');
      break;
    case 'train':
      hit('car', sim.tick);
      audio.play('car');
      app.squash = 1;
      gamepad.rumble(300, 1);
      vibrate(160);
      break;
    case 'jump':
      audio.play('jump');
      break;
    case 'land':
      audio.play('land');
      squash(0.6);
      break;
    case 'bump':
      audio.play('bump');
      squash(0.4);
      break;
    case 'refill':
      audio.play('power');
      app.squash = 1;
      break;
    case 'deflect':
      audio.play('pop', 1);
      break;
    case 'collapse': // a house / chalet collapses under the roll
      audio.play('break');
      audio.play('snow', 0.8);
      gamepad.rumble(220, 0.9);
      vibrate(80);
      break;
    case 'bale': // a hay bale starts rolling
      audio.play('bump', 0.5);
      break;
    case 'baleHit':
      audio.play('bump', 0.25);
      break;
    case 'baleFlat': // rules ≥ 49: a vehicle bursts a hay bale
      audio.play('bump', 0.8);
      audio.play('snow', 0.5);
      break;
    case 'break':
      audio.play('break');
      gamepad.rumble(160, 0.7);
      vibrate(60);
      break;
    case 'car':
      hit('car', sim.tick);
      audio.play('car');
      app.squash = 1;
      gamepad.rumble(220, 0.9);
      vibrate(120);
      break;
    case 'die':
      audio.play('die');
      gamepad.rumble(400, 1);
      vibrate([80, 40, 200]);
      break;
    case 'pick':
      if (e.kind === 'flake') audio.play('coin');
      else if (e.kind === 'mound') {
        audio.play('snow');
        audio.play('coin', 0.5);
        squash(0.5);
      } else if (e.kind === 'gold') {
        audio.play('record');
        gamepad.rumble(120, 0.5);
      } else {
        audio.play('power'); // the HUD shows the power and its time left
        gamepad.rumble(90, 0.4);
      }
      break;
  }
}
