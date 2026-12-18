/*
 * Bonhomme: a snowman runner. https://github.com/gre/bonhomme
 * Copyright (C) 2014-2026 @greweb
 *
 * This program is free software: you can redistribute it and/or modify it under the terms of the
 * GNU General Public License as published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version. See LICENSE.
 */

// Gamepad helpers (standard mapping = Xbox layout); from the upstream jeux SDK.
//
//   import { gamepad, gamepadUI } from './gamepad.js';
//   gamepad.on('A', () => jump());            // edge-triggered button press
//   gamepad.on('connect', (pad) => ...);       // also 'disconnect'
//   const { x, y } = gamepad.stick('left');    // -1..1, dead zone applied
//   gamepad.held('RT')                         // true while held (analog > 0.5)
//   gamepadUI();                               // D-pad / stick moves focus between buttons, A clicks, B goes back
//
// One requestAnimationFrame poll loop is shared by everything; it only runs while a pad is connected.

import { SH } from '../app/study-hooks.js'; // perf study hook (qx=domLean): one test when off

export const BUTTONS = ['A', 'B', 'X', 'Y', 'LB', 'RB', 'LT', 'RT', 'Back', 'Start', 'L3', 'R3', 'Up', 'Down', 'Left', 'Right', 'Home'];
const DEAD_ZONE = 0.25;
const REPEAT_DELAY = 400;
const REPEAT_RATE = 120;

const handlers = new Map();
let prev = new Set();
let pressed = new Set();
let pads = [];
let raf = 0;
let lastActivitySignal = 0;

function emit(type, arg) {
  for (const fn of [...(handlers.get(type) || [])]) {
    // a copy: a handler added meanwhile waits for the next press
    try {
      fn(arg);
    } catch (err) {
      console.warn('[gamepad] handler threw', err);
    }
  }
}

function readPads() {
  try {
    return Array.from(navigator.getGamepads?.() || []).filter((p) => p && p.connected);
  } catch {
    return []; // blocked by permissions policy
  }
}

/** Perf study (qx=domLean): poll() without a new array, set or closure per frame. Same events. */
const leanPads = [];
function pollLean() {
  raf = 0;
  leanPads.length = 0;
  try {
    const list = navigator.getGamepads?.();
    if (list) for (let i = 0; i < list.length; i++) if (list[i] && list[i].connected) leanPads.push(list[i]);
  } catch {} // blocked by permissions policy
  pads = leanPads;
  const was = prev;
  prev = pressed;
  pressed = was;
  pressed.clear();
  let active = false;
  for (let k = 0; k < pads.length; k++) {
    const pad = pads[k];
    const bs = pad.buttons;
    for (let i = 0; i < bs.length; i++) if (BUTTONS[i] && (bs[i].pressed || bs[i].value > 0.5)) pressed.add(BUTTONS[i]);
    const ax = pad.axes;
    const x = ax[0] ?? 0;
    const y = ax[1] ?? 0;
    if (x < -0.6) pressed.add('StickLeft');
    if (x > 0.6) pressed.add('StickRight');
    if (y < -0.6) pressed.add('StickUp');
    if (y > 0.6) pressed.add('StickDown');
    for (let i = 0; i < ax.length && !active; i++) active = Math.abs(ax[i]) > DEAD_ZONE;
  }
  for (const name of pressed) if (!prev.has(name)) emit(name, name);
  if (pressed.size || active) {
    const now = Date.now();
    if (now - lastActivitySignal > 1000) ((lastActivitySignal = now), dispatchEvent(new Event('jeux:activity')));
  }
  for (const name of prev) if (!pressed.has(name)) emit(`${name}:up`, name);
  emit('frame');
  if (pads.length) raf = requestAnimationFrame(poll);
}

function poll() {
  if (SH.lean !== null) return pollLean();
  raf = 0;
  pads = readPads();
  prev = pressed;
  pressed = new Set();
  for (const pad of pads) {
    pad.buttons.forEach((b, i) => {
      if (BUTTONS[i] && (b.pressed || b.value > 0.5)) pressed.add(BUTTONS[i]);
    });
    // Left stick doubles as a D-pad for navigation purposes
    const [x = 0, y = 0] = pad.axes;
    if (x < -0.6) pressed.add('StickLeft');
    if (x > 0.6) pressed.add('StickRight');
    if (y < -0.6) pressed.add('StickUp');
    if (y > 0.6) pressed.add('StickDown');
  }
  for (const name of pressed) if (!prev.has(name)) emit(name, name);
  // Tell the SDK the player is active (play time), at most once per second
  if (pressed.size || pads.some((p) => p.axes.some((v) => Math.abs(v) > DEAD_ZONE))) {
    const now = Date.now();
    if (now - lastActivitySignal > 1000) ((lastActivitySignal = now), dispatchEvent(new Event('jeux:activity')));
  }
  for (const name of prev) if (!pressed.has(name)) emit(`${name}:up`, name);
  emit('frame');
  if (pads.length) raf = requestAnimationFrame(poll);
}

function start() {
  if (!raf && typeof requestAnimationFrame === 'function') raf = requestAnimationFrame(poll);
}

if (typeof window !== 'undefined') {
  addEventListener('gamepadconnected', (e) => {
    emit('connect', e.gamepad);
    start();
  });
  addEventListener('gamepaddisconnected', (e) => emit('disconnect', e.gamepad));
  if (readPads().length) start(); // already connected (page reload)
}

export const gamepad = {
  /** Subscribe to a button press ('A', 'Up'…), its release ('A:up'), 'connect', 'disconnect' or 'frame'. Returns an unsubscribe function. */
  on(type, fn) {
    if (!handlers.has(type)) handlers.set(type, new Set());
    handlers.get(type).add(fn);
    return () => handlers.get(type).delete(fn);
  },
  held(name) {
    return pressed.has(name);
  },
  /** 'left' | 'right' → { x, y } in -1..1 with dead zone. */
  stick(which = 'left') {
    const pad = pads[0];
    if (!pad) return { x: 0, y: 0 };
    const i = which === 'right' ? 2 : 0;
    const dz = (v = 0) => (Math.abs(v) < DEAD_ZONE ? 0 : (v - Math.sign(v) * DEAD_ZONE) / (1 - DEAD_ZONE));
    return { x: dz(pad.axes[i]), y: dz(pad.axes[i + 1]) };
  },
  /** Analog trigger value 0..1 ('LT' | 'RT'). */
  trigger(name) {
    const b = pads[0]?.buttons[BUTTONS.indexOf(name)];
    return b ? b.value : 0;
  },
  get connected() {
    return pads.length > 0 || readPads().length > 0;
  },
  rumble(duration = 120, strength = 0.6) {
    try {
      pads[0]?.vibrationActuator?.playEffect('dual-rumble', { duration, strongMagnitude: strength, weakMagnitude: strength });
    } catch {}
  },
};

// ---- Spatial navigation for DOM interfaces (menus, boards made of buttons) ----

const FOCUSABLE = 'button, a[href], input, select, textarea, [tabindex]:not([tabindex="-1"]), [data-pad]';

function visible(el) {
  if (el.disabled || el.closest('[hidden], [inert]')) return false;
  const r = el.getBoundingClientRect();
  if (r.width === 0 || r.height === 0) return false;
  const s = getComputedStyle(el);
  return s.visibility !== 'hidden' && s.display !== 'none';
}

const center = (r) => ({ x: r.left + r.width / 2, y: r.top + r.height / 2 });

function nearest(from, candidates, dir) {
  const a = center(from.getBoundingClientRect());
  let best = null;
  let bestScore = Infinity;
  for (const el of candidates) {
    if (el === from) continue;
    const b = center(el.getBoundingClientRect());
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const main = dir === 'Left' ? -dx : dir === 'Right' ? dx : dir === 'Up' ? -dy : dy;
    const cross = dir === 'Left' || dir === 'Right' ? Math.abs(dy) : Math.abs(dx);
    if (main <= 1) continue;
    const score = main + cross * 2;
    if (score < bestScore) ((bestScore = score), (best = el));
  }
  return best;
}

/**
 * Make a DOM interface playable with a gamepad: D-pad / left stick move the focus to the
 * nearest focusable element in that direction, A clicks it, B calls onBack (default: history.back()
 * when there is somewhere to go back to). Disabled buttons are skipped.
 * Options: { root = document.body, onBack, selector } — returns a function that turns it off.
 */
export function gamepadUI({ root = document.body, onBack, selector = FOCUSABLE } = {}) {
  injectCss();
  const items = () => Array.from(root.querySelectorAll(selector)).filter(visible);
  const current = () => {
    const el = document.activeElement;
    return el && el !== document.body && root.contains(el) && visible(el) ? el : null;
  };
  const focus = (el) => {
    if (!el) return;
    document.documentElement.classList.add('jeux-pad-active');
    el.focus({ preventScroll: true });
    el.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  };
  const move = (dir) => {
    const list = items();
    if (!list.length) return;
    const cur = current();
    if (!cur) return focus(list[0]);
    focus(nearest(cur, list, dir) || cur);
  };

  const repeatTimers = new Map();
  const offs = [];
  for (const dir of ['Up', 'Down', 'Left', 'Right']) {
    for (const name of [dir, `Stick${dir}`]) {
      offs.push(
        gamepad.on(name, () => {
          move(dir);
          clearTimeout(repeatTimers.get(name));
          const repeat = () => {
            if (!gamepad.held(name)) return;
            move(dir);
            repeatTimers.set(name, setTimeout(repeat, REPEAT_RATE));
          };
          repeatTimers.set(name, setTimeout(repeat, REPEAT_DELAY));
        }),
      );
    }
  }
  offs.push(
    gamepad.on('A', () => {
      const cur = current();
      if (cur) cur.click();
      else move('Down');
    }),
  );
  offs.push(
    gamepad.on('B', () => {
      if (onBack) onBack();
      else if (history.length > 1) history.back();
    }),
  );
  // Back to the normal look as soon as the mouse or a finger is used
  const calm = () => document.documentElement.classList.remove('jeux-pad-active');
  addEventListener('pointerdown', calm, true);
  return () => {
    offs.forEach((off) => off());
    repeatTimers.forEach((t) => clearTimeout(t));
    removeEventListener('pointerdown', calm, true);
  };
}

let cssDone = false;
function injectCss() {
  if (cssDone || typeof document === 'undefined') return;
  cssDone = true;
  const style = document.createElement('style');
  // Inset ring: stays visible inside containers with overflow:hidden
  style.textContent = `.jeux-pad-active :focus{outline:5px solid #ffb020 !important;outline-offset:-5px !important;box-shadow:inset 0 0 0 9px rgba(255,176,32,.3) !important}`;
  document.head.appendChild(style);
}
