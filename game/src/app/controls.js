/*
 * Bonhomme: a snowman runner. https://github.com/gre/bonhomme
 * Copyright (C) 2014-2026 @greweb
 *
 * This program is free software: you can redistribute it and/or modify it under the terms of the
 * GNU General Public License as published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version. See LICENSE.
 */

// Buttons, keys and gamepad: what each one does on each screen. (The run's own steering is read by
// input/input.js; the pockets' keys by input/pockets.js.)
import { gamepad, gamepadUI } from '../input/gamepad.js';
import { audio } from '../audio/audio.js';
import { app, ctx } from './state.js';
import { $, toast } from './dom.js';
import { startRun, pause, resume, toMenu, skipDeath } from './run.js';
import { show, renderSettings, renderQualityBtn } from './screens.js';
import { cycleQuality, qualityText } from './quality.js';
import { writeText } from '../local/storage.js';
import { SCARVES, myScarf, setScarf } from '../local/scarf.js';

export const ECHO_KEY = 'bonhomme:echo-shown';
const SUB_SCREENS = ['help', 'legend', 'credits', 'privacy'];
/** Where the privacy page was opened from: back goes there. */
let privacyFrom = 'help';

function back() {
  if (app.mode === 'paused') return resume();
  if (app.mode === 'dead' && app.screen === 'dead') return toMenu();
  if (app.screen === 'privacy') return show(privacyFrom);
  if (app.screen === 'legend' || app.screen === 'credits') return show('help');
  if (SUB_SCREENS.includes(app.screen)) return show('home');
}

/** While playing, a clicked setting must not keep the focus (Space would toggle it instead of jumping). */
function settingDone() {
  if (app.mode === 'playing' || app.mode === 'resuming') document.activeElement?.blur?.();
}

export function bindControls() {
  const { input, renderer } = ctx;
  const click = (id, fn) => $(id).addEventListener('click', fn);
  click('btn-play', () => startRun());
  click('btn-help', () => show('help'));
  click('btn-credits', () => show('credits'));
  // the scarf: four colours, on my snowman, my carrots and what the others see of me
  const scarves = SCARVES.map((s) => {
    const b = document.createElement('button');
    b.className = 'swatch';
    b.style.setProperty('--c', s.color);
    b.setAttribute('role', 'radio');
    b.setAttribute('aria-label', s.name);
    b.title = s.name;
    b.addEventListener('click', () => (setScarf(s.id), showScarf()));
    $('home-scarf').append(b);
    return b;
  });
  const showScarf = () => {
    SCARVES.forEach((s, i) => scarves[i].setAttribute('aria-checked', String(s.id === myScarf())));
    $('btn-me').style.setProperty('--scarf', SCARVES.find((s) => s.id === myScarf()).color);
  };
  showScarf();
  // the mini snowman left of the title: its drawer (one drawer open at a time)
  const drawer = (id, btn, other, otherBtn) => () => {
    const d = $(id);
    d.hidden = !d.hidden;
    $(btn).setAttribute('aria-expanded', String(!d.hidden));
    if (!d.hidden) (($(other).hidden = true), $(otherBtn).setAttribute('aria-expanded', 'false'));
  };
  click('btn-me', drawer('me-drawer', 'btn-me', 'home-drawer', 'btn-scores'));
  click('btn-privacy', () => ((privacyFrom = 'help'), show('privacy')));
  click('btn-privacy-scores', () => ((privacyFrom = 'home'), show('privacy')));
  click('btn-legend', () => show('legend'));
  click('btn-scores', () => {
    const d = $('home-drawer');
    d.hidden = !d.hidden;
    $('btn-scores').setAttribute('aria-expanded', String(!d.hidden));
    if (!d.hidden) (($('me-drawer').hidden = true), $('btn-me').setAttribute('aria-expanded', 'false'));
  });
  click('btn-pause', () => pause());
  click('btn-resume', () => resume());
  click('btn-quit', () => toMenu());
  click('btn-again', () => startRun());
  click('btn-menu', () => toMenu());
  for (const b of document.querySelectorAll('[data-back]')) b.addEventListener('click', back);
  click('btn-mute', () => {
    audio.unlock();
    audio.setMuted(!audio.muted);
    renderSettings();
    settingDone();
  });
  click('btn-echo', () => {
    app.showEcho = !app.showEcho;
    writeText(ECHO_KEY, app.showEcho ? '1' : '0');
    renderSettings();
    toast(app.showEcho ? 'Echo of my best run: shown' : 'Echo of my best run: hidden');
    settingDone();
  });
  click('btn-quality', () => {
    cycleQuality();
    const l = qualityText();
    toast(`Picture quality: ${l.main.toLowerCase()}${l.res ? ` · ${l.res}` : ''}`);
    renderSettings();
    settingDone();
  });
  document.addEventListener('click', (e) => {
    if (!e.target.closest('button')) return;
    audio.unlock();
    audio.play('click');
  });

  // touch buttons of the run
  const press = (id, fn) =>
    $(id).addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      fn();
    });
  press('btn-jump', () => input.queueJump());
  press('btn-dash', () => input.queueDash());

  // keyboard. Escape pauses but is never preventDefault-ed (it must still leave fullscreen, an iframe…)
  addEventListener('keydown', (e) => {
    if (e.target.closest?.('input, textarea')) return; // typing a name: keys are letters, not commands
    if (e.code.startsWith('Arrow') || ['KeyW', 'KeyA', 'KeyS', 'KeyD'].includes(e.code)) app.lastInputKind = 'keys';
    if (e.repeat) return;
    skipDeath();
    if (e.code === 'Escape' || e.code === 'KeyP') {
      if (app.mode === 'playing') return pause();
      if (app.mode === 'paused') return resume();
      if (SUB_SCREENS.includes(app.screen)) return back();
    }
    const free = !document.activeElement || document.activeElement === document.body;
    if ((e.code === 'Enter' || e.code === 'Space') && free) {
      if (app.mode === 'menu' && app.screen === 'home') return startRun();
      if (app.mode === 'dead' && app.screen === 'dead') return startRun();
    }
    if (e.code === 'KeyR' && app.mode === 'dead' && app.screen === 'dead') startRun();
  });
  addEventListener('pointerdown', () => skipDeath());
  renderer.canvas.addEventListener('pointerdown', (e) => {
    app.lastInputKind = e.pointerType === 'mouse' ? 'mouse' : 'touch';
    audio.unlock();
  });

  // gamepad: A = jump, B / X = roll in the run; in menus the focused button (gamepadUI, off while playing)
  let padOff = gamepadUI({ onBack: back });
  ctx.setPadUI = (on) => {
    if (on && !padOff) padOff = gamepadUI({ onBack: back });
    if (!on && padOff) (padOff(), (padOff = null));
  };
  gamepad.on('A', () => {
    if (app.mode !== 'playing') return;
    app.lastInputKind = 'pad';
    input.queueJump();
  });
  for (const b of ['B', 'X'])
    gamepad.on(b, () => {
      if (app.mode !== 'playing') return;
      app.lastInputKind = 'pad';
      input.queueDash();
    });
  for (const b of ['A', 'B', 'X', 'Y', 'Start']) gamepad.on(b, () => skipDeath());
  gamepad.on('Start', () => {
    app.lastInputKind = 'pad';
    if (app.mode === 'playing') pause();
    else if (app.mode === 'paused') resume();
    else if (app.mode === 'menu' && app.screen === 'home') startRun();
  });
  gamepad.on('connect', () => {
    app.lastInputKind = 'pad';
    if (app.screen) show(app.screen);
  });
  gamepad.on('frame', () => {
    if (app.mode !== 'playing') return;
    const st = gamepad.stick('left');
    if (st.x || st.y) app.lastInputKind = 'pad';
  });

  addEventListener('resize', () => (renderer.resize(), renderQualityBtn()));
  document.addEventListener('visibilitychange', () => {
    audio.setHidden(document.hidden); // another tab / app: the game goes silent
    if (document.hidden) pause(); // playing, or in the 3-2-1 after a pause
  });
}
