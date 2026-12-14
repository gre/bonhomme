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
import { writeText, readChoice } from '../local/storage.js';
import { SCARVES, HATS, HANDS, myPiece, wear, mySkin } from '../local/outfit.js';
import { icon } from '../ui/icons.js';
import { drawMe } from '../render3d/renderer.js';
import { t, lang, LANGS, setLang } from '../i18n/i18n.js';

export const ECHO_KEY = 'bonhomme:echo-shown';
export const HAND_KEY = 'bonhomme:hand';
export const BTN_SIZE_KEY = 'bonhomme:btn-size';
const SUB_SCREENS = ['help', 'legend', 'credits', 'privacy', 'scores'];

function back() {
  if (app.mode === 'paused') return resume();
  if (app.mode === 'dead' && app.screen === 'dead') return toMenu();
  if (app.screen === 'privacy') return show('help');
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
  // what my snowman wears: the scarf (four colours), the hat and the hands (small pictures). On my snowman, my
  // carrots, my echo and what the others see of me
  const pieces = [];
  const picker = (row, slot, list, dress) =>
    list.forEach((id) => {
      const b = document.createElement('button');
      b.setAttribute('role', 'radio');
      b.setAttribute('aria-label', t(`${slot}.${id}`));
      b.title = t(`${slot}.${id}`);
      dress(b, id);
      b.addEventListener('click', () => (wear(slot, id), showOutfit()));
      $(row).append(b);
      pieces.push([b, slot, id]);
    });
  picker(
    'home-scarf',
    'scarf',
    SCARVES.map((s) => s.id),
    (b, id) => {
      b.className = 'swatch';
      b.style.setProperty('--c', SCARVES.find((s) => s.id === id).color);
    },
  );
  const PICTURE = {
    classique: 'head',
    noel: 'santa',
    chapka: 'chapka',
    renne: 'antlers',
    lutin: 'elf',
    roi: 'crown',
    branches: 'twig',
    moufles: 'mitten',
    lanterne: 'lantern',
  };
  const pictured = (b, id) => {
    b.className = 'wear';
    b.innerHTML = icon(PICTURE[id], { size: 18 });
  };
  picker('home-hat', 'hat', HATS, pictured);
  picker('home-hands', 'arms', HANDS, pictured);
  const showOutfit = () => {
    for (const [b, slot, id] of pieces) b.setAttribute('aria-checked', String(myPiece(slot) === id));
    $('btn-me').style.setProperty('--scarf', SCARVES.find((s) => s.id === myPiece('scarf')).color);
  };
  showOutfit();
  // my snowman as I dress him, by the choices: drawn only while the panel is open (30 frames a second, small)
  const drawer = $('home-drawer');
  const me = $('me-preview');
  let meOn = false;
  let meSeen = false; // on screen (not scrolled away in the drawer, home screen shown)
  let meAt = 0;
  const meFrame = (now) => {
    if (drawer.hidden || !meSeen || me.hidden) return void (meOn = false);
    requestAnimationFrame(meFrame);
    if (now - meAt < 30) return;
    meAt = now;
    try {
      drawMe(me, mySkin(), now);
    } catch {
      meOn = false; // no picture (no WebGL, context lost): the panel without him
      me.hidden = true;
    }
  };
  const meStart = () => {
    if (meOn || drawer.hidden || !meSeen || me.hidden) return;
    meOn = true;
    requestAnimationFrame(meFrame);
  };
  new MutationObserver(meStart).observe(drawer, { attributes: true, attributeFilter: ['hidden'] });
  new IntersectionObserver(([e]) => ((meSeen = e.isIntersecting), meStart())).observe(me);
  // the language: EN | FR, the page reloads in the one picked
  for (const l of LANGS) {
    const b = document.createElement('button');
    b.className = 'seg-btn';
    b.setAttribute('role', 'radio');
    b.setAttribute('aria-checked', String(l === lang));
    b.lang = l;
    b.textContent = t(`lang.${l}`);
    b.title = t(`lang.${l}.title`);
    b.addEventListener('click', () => setLang(l));
    $('lang').append(b);
  }
  // touch comfort (touch screens only, styles/style.css): the hand of the run's buttons and pockets, their size
  const touchSeg = (id, key, values, fallback, label) => {
    const btns = values.map((v) => {
      const b = document.createElement('button');
      b.className = 'seg-btn';
      b.setAttribute('role', 'radio');
      b.textContent = t(`${label}.${v}`);
      if (label === 'touch.size') b.title = t(`touch.size.${v}.title`);
      b.addEventListener('click', () => (writeText(key, v), showTouch()));
      $(id).append(b);
      return b;
    });
    return () => {
      const cur = readChoice(key, values, fallback);
      values.forEach((v, i) => btns[i].setAttribute('aria-checked', String(v === cur)));
      return cur;
    };
  };
  const showHand = touchSeg('hand', HAND_KEY, ['left', 'right'], 'right', 'touch.hand');
  const showSize = touchSeg('btn-size', BTN_SIZE_KEY, ['s', 'm', 'l'], 'm', 'touch.size');
  const showTouch = () => {
    const left = showHand() === 'left';
    const size = showSize();
    document.body.classList.toggle('hand-left', left);
    for (const s of ['s', 'l']) document.body.classList.toggle(`btn-${s}`, s === size);
    const where = document.querySelector('[data-i18n="touch.where"]');
    if (where) where.textContent = t(left ? 'touch.whereLeft' : 'touch.where');
  };
  showTouch();
  // the home panel (me, how I play, the scores): the Customize button or the mini snowman left of the title
  const panel = () => {
    const d = $('home-drawer');
    d.hidden = !d.hidden;
    for (const id of ['btn-scores', 'btn-me']) $(id).setAttribute('aria-expanded', String(!d.hidden));
  };
  click('btn-me', panel);
  click('btn-scores', panel);
  click('btn-privacy', () => show('privacy'));
  click('btn-scores-all', () => show('scores'));
  click('btn-legend', () => show('legend'));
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
    toast(t(app.showEcho ? 'settings.echoShown' : 'settings.echoHidden'));
    settingDone();
  });
  click('btn-quality', () => {
    cycleQuality();
    const l = qualityText();
    toast(t('quality.toast', { main: l.main.toLowerCase(), res: l.res ? ` · ${l.res}` : '' }));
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
