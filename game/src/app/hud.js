/*
 * Bonhomme: a snowman runner. https://github.com/gre/bonhomme
 * Copyright (C) 2014-2026 @greweb
 *
 * This program is free software: you can redistribute it and/or modify it under the terms of the
 * GNU General Public License as published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version. See LICENSE.
 */

// The in-run HUD: distance, snow gauge, loot counters, roll recharge, the controls help of the first
// 100 m and the low-snow danger (grey picture, muffled sound).
import { dashCooldown, powerTicks } from '../sim/sim.js';
import { purseOf } from '../sim/items.js';
import { audio } from '../audio/audio.js';
import { icon } from '../ui/icons.js';
import { app, ctx, inRunMode } from './state.js';
import { $, fmt, sizeOf } from './dom.js';
import { periodWords } from '../local/period.js';
import { t } from '../i18n/i18n.js';

export const touchUI = () => app.lastInputKind === 'touch' || matchMedia('(pointer: coarse)').matches;

/** Run mode on / off: the HUD, the inputs, the touch buttons. */
export function setPlaying(on) {
  document.body.classList.toggle('playing', on);
  document.body.classList.toggle('menu', !on);
  $('hud').hidden = !on;
  ctx.input.enabled = on;
  ctx.pockets.setEnabled(on);
  if (!on) ctx.input.reset();
  if (on) document.activeElement?.blur?.(); // while playing, Space / A is the jump, not a click on a button
  ctx.setPadUI?.(!on);
  $('btn-dash').hidden = !on || !touchUI();
  $('btn-jump').hidden = !on || !touchUI();
  // in an iframe (Christmas Experiments calendar): its top-left return button hides during a run
  if (window.parent !== window) window.parent.postMessage(on ? 'hideLogo' : 'showLogo', '*');
}

// ── distance and size ──
let hudCache = '';
export function updateHud() {
  const sim = app.sim;
  const p = sim.p;
  const score = sim.score;
  const size = sizeOf(p.life);
  const best = app.bestAtStart;
  const w = periodWords(app.run?.village?.period);
  const rank = best >= 10 ? (score > best ? t('hud.best', { of: w.of }) : w.unitBest(fmt(best))) : '';
  const key = `${score}|${size}|${rank}`;
  if (key === hudCache) return;
  hudCache = key;
  $('hud-dist').innerHTML = `${fmt(score)}<small> m</small>`;
  $('hud-rank').textContent = rank;
  $('hud-size').textContent = size.toFixed(1);
  $('hud-bar').style.width = `${Math.max(3, Math.min(100, (p.life / 500) * 100))}%`;
  const el = document.querySelector('.hud-size');
  el.classList.toggle('low', p.life < 150);
  el.classList.toggle('crit', p.life < 60);
}

// ── roll recharge: a ring around the touch button, or a HUD chip without touch buttons ──
let rollCache = '';
function renderRoll() {
  const sim = app.sim;
  const cd = sim && inRunMode() && dashCooldown(sim.rules) > 120 ? sim.p.dashCd : 0;
  const frac = cd ? 1 - cd / dashCooldown(sim.rules) : 1;
  const secs = Math.ceil(cd / 60);
  const chip = cd > 0 && !touchUI();
  const key = cd ? `${Math.round(frac * 200)}|${secs}|${chip}` : '';
  if (key === rollCache) return;
  rollCache = key;
  const btn = $('btn-dash');
  btn.classList.toggle('recharge', cd > 0);
  const el = $('hud-roll');
  el.hidden = !chip;
  if (!cd) return;
  btn.style.setProperty('--cd', frac.toFixed(3));
  btn.querySelector('.cd-s').textContent = secs;
  el.style.setProperty('--cd', frac.toFixed(3));
  el.querySelector('b').textContent = t('hud.secs', { n: secs });
}

// ── golden snowflakes, golden carrots, the power-up and its time left ──
const POWER = { scarf: 'scarf', magnet: 'magnet', cocoa: 'cup' }; // its icon; its label (i18n power.<kind>) says what it does, not its name
export function renderLoot() {
  renderRoll();
  const sim = app.sim;
  if (!sim || !inRunMode()) {
    $('hud-flakes').hidden = $('hud-gold').hidden = $('hud-power').hidden = true;
    return;
  }
  const st = sim.runStats;
  const won = sim.shops ? purseOf(sim) : st.flakes || 0; // the merchant's currency
  $('hud-flakes').hidden = !won;
  if (won) $('hud-flakes').querySelector('b').textContent = won;
  $('hud-gold').hidden = !st.gold;
  if (st.gold) $('hud-gold').querySelector('b').textContent = `${st.gold}/3`;
  const p = sim.p;
  const kind = p.scarf > 0 ? 'scarf' : p.magnet > 0 ? 'magnet' : p.cocoa > 0 ? 'cocoa' : null;
  const el = $('hud-power');
  el.hidden = !kind;
  if (!kind) return;
  if (el.dataset.kind !== kind) {
    el.dataset.kind = kind;
    el.querySelector('.ic').innerHTML = icon(POWER[kind], { size: 18 });
    el.querySelector('b').textContent = t(`power.${kind}`);
  }
  el.querySelector('i').style.width = `${Math.round((p[kind] / powerTicks(kind, sim.rules)) * 100)}%`;
}

// ── controls help at the start of a run (until 100 m), in the side margin, for the input in use ──
const HELP_ROWS = {
  touch: [
    [`<b class="ctl-wide">${t('hud.swipe')}</b>`, 'ctl.move'],
    [icon('jump', { size: 18 }), 'ctl.jump'],
    [icon('dash', { size: 18 }), 'ctl.roll'],
  ],
  keys: [
    ['<kbd>↑</kbd><kbd>←</kbd><kbd>→</kbd>', 'ctl.move'],
    [`<kbd class="ctl-wide">${t('key.space')}</kbd>`, 'ctl.jump'],
    ['<kbd>C</kbd>', 'ctl.roll'],
    ['<kbd>V</kbd><kbd>B</kbd><kbd>N</kbd>', 'ctl.items'],
    ['<kbd>1</kbd><kbd>2</kbd><kbd>3</kbd><kbd>4</kbd>', 'ctl.emotes', 'online'],
    ['<kbd class="ctl-wide">Esc</kbd>', 'ctl.pause'],
  ],
  mouse: [
    [`<b class="ctl-wide">${t('hud.clickDrag')}</b>`, 'ctl.move'],
    [`<kbd class="ctl-wide">${t('key.space')}</kbd>`, 'ctl.jump'],
    ['<kbd>C</kbd>', 'ctl.roll'],
    ['<kbd>V</kbd><kbd>B</kbd><kbd>N</kbd>', 'ctl.items'],
    ['<kbd>1</kbd><kbd>2</kbd><kbd>3</kbd><kbd>4</kbd>', 'ctl.emotes', 'online'],
    ['<kbd class="ctl-wide">Esc</kbd>', 'ctl.pause'],
  ],
  pad: [
    ['<kbd class="ctl-pad">L</kbd>', 'ctl.move'],
    ['<kbd class="ctl-pad ctl-a">A</kbd>', 'ctl.jump'],
    ['<kbd class="ctl-pad ctl-b">B</kbd>', 'ctl.roll'],
    ['<kbd class="ctl-wide">LB</kbd><kbd class="ctl-pad">Y</kbd><kbd class="ctl-wide">RB</kbd>', 'ctl.items'],
    ['<kbd class="ctl-pad">R</kbd>', 'ctl.emotes', 'online'],
    ['<kbd class="ctl-wide">Start</kbd>', 'ctl.pause'],
  ],
};
export function showHint() {
  const h = $('hint');
  const k = HELP_ROWS[app.lastInputKind] ? app.lastInputKind : 'keys';
  h.dataset.kind = k;
  h.innerHTML =
    HELP_ROWS[k]
      .filter(([, , only]) => only !== 'online' || ctx.backend.canEmote?.()) // emotes: only where they reach someone
      .map(([key, label]) => `<div class="ctl-row"><span class="ctl-k">${key}</span><span class="ctl-t">${t(label)}</span></div>`)
      .join('') + `<div class="ctl-note">${t('hud.rollNote')}</div>`;
  h.style.opacity = '';
  h.hidden = false;
  placeHint();
}
/** Keep the help in the left margin, outside the track (narrower toward the top of the screen);
 *  compact (one narrow column, high on the screen) on a phone. */
function placeHint() {
  const h = $('hint');
  const r = ctx.renderer;
  if (h.hidden || !app.sim) return;
  const kind = app.lastInputKind in HELP_ROWS ? app.lastInputKind : 'keys';
  if (kind !== h.dataset.kind) return showHint(); // the player switched input
  const top = r.viewTop ?? app.sim.p.y - 800;
  const bottom = r.viewBottom ?? app.sim.p.y + 100;
  const edgeAt = (sy) => {
    let x = r.screenOf(0, bottom, 0).x;
    for (let k = 0; k <= 24; k++) {
      const q = r.screenOf(0, top + ((bottom - top) * k) / 24, 0);
      x = q.x;
      if (q.y >= sy) break;
    }
    return x;
  };
  const wide = edgeAt(innerHeight * 0.6) - 8 >= 190;
  h.classList.toggle('compact', !wide);
  const hudBottom = $('hud')?.querySelector('.hud-left')?.getBoundingClientRect().bottom || 0;
  const t = wide ? Math.round(innerHeight * 0.42 - h.offsetHeight / 2) : Math.round(Math.max(hudBottom + 10, innerHeight * 0.14));
  const edge = edgeAt(t + h.offsetHeight); // the lowest point of the panel is where the margin is narrowest
  h.style.top = `${t}px`;
  h.style.left = `${Math.max(4, wide ? edge - 12 - h.offsetWidth : Math.min(6, edge - 4 - h.offsetWidth))}px`;
}
export function updateHint(score) {
  const h = $('hint');
  if (h.hidden) return;
  if (score >= 100) return void (h.hidden = true);
  h.style.opacity = score <= 60 ? '' : String(Math.max(0, 1 - (score - 60) / 40));
  if (app.sim.tick % 12 === 0) placeHint(); // the camera only moves up: an occasional check is enough
}

// ── low snow: grey picture and muffled sound in the last few percent of the gauge ──
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const DANGER_FROM = 8; // % of the gauge where it begins
const DANGER_FULL = 2; // fully grey and muffled
let dangerAt = 0;
let dangerCssKey = '';
export function dangerTick() {
  const now = performance.now();
  const dt = Math.min(100, now - (dangerAt || now));
  dangerAt = now;
  const p = app.sim?.p;
  const alive = p && !p.dead && inRunMode(); // the moment he melts, it goes away at once
  const pct = p ? (p.life / 500) * 100 : 100;
  const target = alive ? clamp((DANGER_FROM - pct) / (DANGER_FROM - DANGER_FULL), 0, 1) : 0;
  // fast in, slower out (a refill washes the grey away in about half a second)
  app.danger += (target - app.danger) * (1 - Math.pow(target > app.danger ? 0.85 : 0.93, dt / 16.7));
  if (p?.dead || app.mode === 'dead' || app.danger < 0.002) app.danger = 0;
  // without the composer (medium, low): a vignette overlay instead of the grey
  const css = !(ctx.renderer.composer && ctx.renderer.looks);
  const k = css ? Math.round(app.danger * 40) : 0;
  const beat = app.danger > 0.72 ? 'fast' : 'slow';
  const key = `${k}|${beat}`;
  if (key !== dangerCssKey) {
    dangerCssKey = key;
    const v = $('danger-vignette');
    v.style.opacity = (k / 40).toFixed(2);
    v.className = beat;
  }
  audio.setMuffle(app.danger);
  return app.danger;
}
