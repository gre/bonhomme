/*
 * Bonhomme: a snowman runner. https://github.com/gre/bonhomme
 * Copyright (C) 2014-2026 @greweb
 *
 * This program is free software: you can redistribute it and/or modify it under the terms of the
 * GNU General Public License as published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version. See LICENSE.
 */

// Emotes: hello, wow, sorry, brrr, popping above my snowman, seen by the players of my room (online,
// during a run: the others only see me then). Never in the sim: a run and its replay are the same with or
// without them. Keys 1 2 3 4; on a gamepad the right stick (up, right, down, left); on touch a button that
// opens a wheel of four.
import { gamepad } from '../input/gamepad.js';
import { EMOTES } from '../backend/protocol.js';
import { drawEmote } from '../ui/emote-art.js';
import { t } from '../i18n/i18n.js';
import { app, ctx } from './state.js';
import { $ } from './dom.js';
import { touchUI } from './hud.js';

const KEYS = { Digit1: 0, Digit2: 1, Digit3: 2, Digit4: 3, Numpad1: 0, Numpad2: 1, Numpad3: 2, Numpad4: 3 };
/** The right stick pushed this far picks an emote; back under REST, it can pick again. */
const FLICK = 0.7;
const REST = 0.3;

const can = () => app.mode === 'playing' && Boolean(ctx.backend.canEmote?.());
const send = (e) => can() && ctx.backend.emote(e);

function picture(e, size) {
  const cv = document.createElement('canvas');
  cv.width = cv.height = size * 2; // sharp on a phone
  const c = cv.getContext('2d');
  c.translate(size * 0.1, size * 0.1); // a margin: hello's wave goes a little past its box
  drawEmote(c, e, size * 1.8);
  cv.setAttribute('aria-hidden', 'true');
  return cv;
}

export function bindEmotes() {
  addEventListener('keydown', (e) => {
    if (e.repeat || !(e.code in KEYS) || e.ctrlKey || e.metaKey || e.altKey || e.target.closest?.('input, textarea')) return; // Ctrl/Cmd+1: a browser tab
    if (can()) (send(KEYS[e.code]), e.preventDefault());
  });

  // the right stick: up hello, right wow, down sorry, left brrr (once per push)
  let armed = true;
  gamepad.on('frame', () => {
    const { x, y } = gamepad.stick('right');
    const m = Math.hypot(x, y);
    if (m < REST) return void (armed = true);
    if (!armed || m < FLICK) return;
    armed = false;
    if (Math.abs(y) >= Math.abs(x)) send(y < 0 ? 0 : 2);
    else send(x > 0 ? 1 : 3);
  });

  // touch: the button and its wheel
  const btn = $('btn-emote');
  const wheel = $('emote-wheel');
  const pic = picture(0, 40); // plain on the button's dark disc (no outline)
  btn.append(pic);
  const open = (on) => {
    wheel.hidden = !on;
    btn.setAttribute('aria-expanded', String(on));
  };
  EMOTES.forEach((name, i) => {
    const b = document.createElement('button');
    b.className = 'emote-pick';
    b.style.setProperty('--i', i);
    b.setAttribute('aria-label', t(`emote.${name}`));
    b.title = `${t(`emote.${name}`)} (${i + 1})`;
    b.append(picture(i, 34));
    b.addEventListener('pointerdown', (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      send(i);
      open(false);
    });
    wheel.append(b);
  });
  btn.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    e.stopPropagation();
    open(wheel.hidden);
  });
  addEventListener('pointerdown', (e) => {
    if (!wheel.hidden && !e.target.closest?.('#emote-wheel, #btn-emote')) open(false);
  });
  ctx.closeEmotes = () => open(false);
}

/** The touch button: in a run, online, someone else in my room to see it; not while the merchant's panel
 *  shows (it covers that corner: a tap would buy). */
export function renderEmoteBtn() {
  const on = can() && touchUI() && ctx.backend.room().players > 1 && !ctx.pockets?.shop;
  const btn = $('btn-emote');
  if (btn.hidden === !on) return;
  btn.hidden = !on;
  if (!on) ctx.closeEmotes?.();
}
