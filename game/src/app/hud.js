/*
 * Bonhomme: a snowman runner. https://github.com/gre/bonhomme
 * Copyright (C) 2014-2026 @greweb
 *
 * This program is free software: you can redistribute it and/or modify it under the terms of the
 * GNU General Public License as published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version. See LICENSE.
 */

// The in-run HUD: distance, snow gauge, loot counters, roll recharge, the controls help of the first
// 100 m, the first-run coach (jump, roll), the roll hint when he is too big to pass (once per browser
// session) and the low-snow danger (grey picture, muffled sound).
import { dashCooldown, dashMin, powerTicks, CHUNK, ROAD_H } from '../sim/sim.js';
import { readJSON, writeJSON } from '../local/storage.js';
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
  if (!on) (ctx.input.reset(), hideCoach(true), hideRollHint());
  if (on) document.activeElement?.blur?.(); // while playing, Space / A is the jump, not a click on a button
  ctx.setPadUI?.(!on);
  $('btn-dash').hidden = !on || !touchUI();
  $('btn-jump').hidden = !on || !touchUI();
  // in an iframe (Christmas Experiments calendar): its top-left return button hides during a run
  if (window.parent !== window) window.parent.postMessage(on ? 'hideLogo' : 'showLogo', '*');
}

// ── distance and size ──
let hudScore = null;
let hudDistNode = null;
let hudRank = null;
let hudSize = null;
let hudBarW = -1;
let hudLow = null;
let hudCrit = null;
export function updateHud() {
  const sim = app.sim;
  const p = sim.p;
  const score = sim.score;
  const size = sizeOf(p.life);
  const best = app.bestAtStart;
  const w = periodWords(app.run?.village?.period);
  const rank = best >= 10 ? (score > best ? t('hud.best', { of: w.of }) : w.unitBest(fmt(best))) : '';
  if (score !== hudScore) {
    hudScore = score;
    const text = fmt(score);
    const el = $('hud-dist');
    if (hudDistNode && hudDistNode.parentNode === el) hudDistNode.nodeValue = text;
    else {
      el.innerHTML = `${text}<small> m</small>`;
      hudDistNode = el.firstChild?.nodeType === 3 ? el.firstChild : null;
    }
  }
  if (rank !== hudRank) $('hud-rank').textContent = hudRank = rank;
  if (size !== hudSize) $('hud-size').textContent = (hudSize = size).toFixed(1);
  const widthPct = Math.round(Math.max(3, Math.min(100, (p.life / 500) * 100)));
  if (widthPct !== hudBarW) $('hud-bar').style.width = `${(hudBarW = widthPct)}%`;
  const low = p.life < 150;
  const crit = p.life < 60;
  if (low !== hudLow || crit !== hudCrit) {
    const el = document.querySelector('.hud-size');
    el.classList.toggle('low', (hudLow = low));
    el.classList.toggle('crit', (hudCrit = crit));
  }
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
let lootCache = '';
export function renderLoot() {
  renderRoll();
  const sim = app.sim;
  if (!sim || !inRunMode()) {
    if (lootCache !== 'off') {
      lootCache = 'off';
      $('hud-flakes').hidden = $('hud-gold').hidden = $('hud-power').hidden = true;
    }
    return;
  }
  const st = sim.runStats;
  const won = sim.shops ? purseOf(sim) : st.flakes || 0; // the merchant's currency
  const p = sim.p;
  const kind = p.scarf > 0 ? 'scarf' : p.magnet > 0 ? 'magnet' : p.cocoa > 0 ? 'cocoa' : null;
  const pct = kind ? Math.round((p[kind] / powerTicks(kind, sim.rules)) * 100) : '';
  const key = `${won}|${st.gold}|${kind || ''}|${pct}`;
  if (key === lootCache) return;
  lootCache = key;
  $('hud-flakes').hidden = !won;
  if (won) $('hud-flakes').querySelector('b').textContent = won;
  $('hud-gold').hidden = !st.gold;
  if (st.gold) $('hud-gold').querySelector('b').textContent = `${st.gold}/3`;
  const el = $('hud-power');
  el.hidden = !kind;
  if (!kind) return;
  if (el.dataset.kind !== kind) {
    el.dataset.kind = kind;
    el.querySelector('.ic').innerHTML = icon(POWER[kind], { size: 18 });
    el.querySelector('b').textContent = t(`power.${kind}`);
  }
  el.querySelector('i').style.width = `${pct}%`;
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
  h.innerHTML = HELP_ROWS[k]
    .filter(([, , only]) => only !== 'online' || ctx.backend.canEmote?.()) // emotes: only where they reach someone
    .map(([key, label]) => `<div class="ctl-row"><span class="ctl-k">${key}</span><span class="ctl-t">${t(label)}</span></div>`)
    .join('');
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
  const t = Math.round(Math.max(hudBottom + 10, wide ? innerHeight * 0.42 - h.offsetHeight / 2 : innerHeight * 0.14)); // under the top-left stack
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

// ── first-run coach: before the first fence ahead, a ghost hand taps Jump (or the key pulses); before the
// first road, Roll. Once per run, until the player has done it once (then never again on this device).
// Render only: it reads the map ahead, never blocks the view or a tap, and the game never waits for it.
const COACH_KEY = 'bonhomme:coach';
const COACH_TICKS = 270; // 4.5 s at most
const COACH_FROM = 460; // shown when the obstacle is this close ahead (world units: about 2 s of walking)…
const COACH_TO = 50; // …and not this close (too late to read it)
const FENCE_JUMP_LIFE = 150; // as in the sim (rules ≥ 22): smaller than that, he cannot jump over a fence
const COACH = {
  jump: { btn: 'btn-jump', text: 'coach.jump', key: { keys: 'space', mouse: 'space', pad: 'A' } },
  roll: { btn: 'btn-dash', text: 'coach.roll', key: { keys: 'C', mouse: 'C', pad: 'B' } },
};
const HAND =
  '<rect x="17" y="2" width="13" height="40" rx="6.5"/><rect x="29" y="24" width="11" height="22" rx="5.5"/>' +
  '<rect x="39" y="28" width="10" height="20" rx="5"/><rect x="14" y="30" width="38" height="36" rx="14"/>' +
  '<rect x="3" y="38" width="12" height="24" rx="6" transform="rotate(-28 9 50)"/>';
const HAND_SVG = `<svg class="coach-hand" viewBox="0 0 60 72" width="72" height="86" aria-hidden="true"><g fill="#1d2d4a" stroke="#1d2d4a" stroke-width="4" stroke-linejoin="round">${HAND}</g><g fill="#fff">${HAND}</g></svg>`;
const TIP = { x: 28, y: 5 }; // the fingertip in the hand's 72 × 86 box (px)
let coachDone = null; // { jump, roll }: done once on this device
let coachRun = {}; // shown in this run
let coach = null; // the one shown: { kind, until, past }

function done() {
  if (!coachDone) {
    const v = readJSON(COACH_KEY, null);
    coachDone = v && typeof v === 'object' ? v : {};
  }
  return coachDone;
}

/** A new run: each coach may show once more (if not done yet). */
export function coachStart() {
  coachRun = {};
  hideCoach();
}

/** Off screen. again: a pause, not its end (it may show again in this run). */
export function hideCoach(again = false) {
  if (again && coach) coachRun[coach.kind] = false;
  coach = null;
  $('coach').hidden = true;
  $('btn-jump').classList.remove('coach-on');
  $('btn-dash').classList.remove('coach-on');
}

/** Each tick of our run (after the sim's step), with what the player asked for: done once the sim took it. */
export function coachTick(jump, roll) {
  const d = done();
  const sim = app.sim;
  const p = sim.p;
  for (const [k, did] of [
    ['jump', jump && p.air > 0],
    ['roll', roll && p.dash > 0],
  ])
    if (did && !d[k]) {
      d[k] = true;
      writeJSON(COACH_KEY, d);
    }
  if (coach) {
    if (d[coach.kind] || sim.tick >= coach.until || p.y < coach.past || p.dead) hideCoach();
    else if (sim.tick % 12 === 0) placeCoach(); // the buttons may move (rotation, settings)
    return;
  }
  if (sim.tick % 6 || p.dead) return; // a look ahead ten times a second is plenty
  for (const kind of ['jump', 'roll']) {
    if (d[kind] || coachRun[kind]) continue;
    const past = obstacleAhead(kind, sim);
    if (past == null) continue;
    coachRun[kind] = true;
    coach = { kind, until: sim.tick + COACH_TICKS, past };
    $('coach').hidden = false;
    placeCoach(true);
    return;
  }
}

/** The first fence in his way (jump) or road (roll) between COACH_TO and COACH_FROM ahead: the y past
 *  which the coach goes away; null if none, or if he couldn't do it now (too small, roll recharging). */
function obstacleAhead(kind, sim) {
  const p = sim.p;
  if (kind === 'jump' && (sim.rules < 22 || p.life < FENCE_JUMP_LIFE || p.air > 0)) return null;
  if (kind === 'roll' && (p.dash > 0 || p.roll || p.air > 0 || p.dashCd > 0 || p.life <= dashMin(sim.rules))) return null;
  const i = Math.max(1, Math.ceil(-p.y / CHUNK)); // the chunk he is in (chunk i spans -i·CHUNK … -(i-1)·CHUNK)
  for (const c of [sim.chunk(i), sim.chunk(i + 1)]) {
    if (kind === 'jump') {
      for (const b of c.barriers || []) {
        const ahead = p.y - b.y;
        if (b.kind === 'fence' && ahead > COACH_TO && ahead < COACH_FROM && Math.abs(b.x - p.x) < b.w / 2 + 50) return b.y - 30;
      }
    } else {
      for (const r of c.roads) {
        const ahead = p.y - (r.y + ROAD_H);
        if (ahead > COACH_TO && ahead < COACH_FROM) return r.y - 20;
      }
    }
  }
  return null;
}

/** On touch: the ghost hand on the button (wherever it is), the words above it. Otherwise: the key. */
function placeCoach(fresh = false) {
  const el = $('coach');
  const c = COACH[coach.kind];
  const btn = $(c.btn);
  const r = !btn.hidden && touchUI() ? btn.getBoundingClientRect() : null;
  const mode = r?.width ? 'touch' : 'key';
  const inputKind = app.lastInputKind === 'pad' ? 'pad' : 'keys';
  const sig = `${coach.kind}|${mode}|${inputKind}`;
  if (fresh || el.dataset.sig !== sig) {
    el.dataset.sig = sig;
    el.className = `coach-${mode} coach-${coach.kind}`;
    const k = c.key[inputKind];
    const cap =
      mode === 'touch'
        ? ''
        : `<kbd class="${k === 'space' ? 'wide' : k === 'A' ? 'pad pad-a' : k === 'B' ? 'pad pad-b' : ''}">${k === 'space' ? t('key.space') : k}</kbd>`;
    el.innerHTML = `${mode === 'touch' ? `<i class="coach-ring"></i>${HAND_SVG}` : ''}<div class="coach-say">${cap}<span>${t(c.text)}</span></div>`;
    btn.classList.toggle('coach-on', mode === 'touch');
  }
  if (mode !== 'touch') return el.style.removeProperty('--x');
  const cx = r.left + r.width / 2;
  const cy = r.top + r.height / 2;
  const flip = cx < innerWidth / 2; // buttons on the left (left-handed): the hand comes from the left
  el.style.setProperty('--x', `${Math.round(cx)}px`);
  el.style.setProperty('--y', `${Math.round(cy)}px`);
  el.style.setProperty('--r', `${Math.round(r.width / 2)}px`);
  const hand = el.querySelector('.coach-hand');
  hand.style.left = `${Math.round(cx - (flip ? 72 - TIP.x : TIP.x))}px`;
  hand.style.top = `${Math.round(cy - TIP.y)}px`;
  hand.classList.toggle('flip', flip);
  const say = el.querySelector('.coach-say');
  say.style.left = `${Math.round(Math.max(8, Math.min(innerWidth - say.offsetWidth - 8, cx - say.offsetWidth / 2)))}px`;
  say.style.top = `${Math.round(r.top - say.offsetHeight - 14)}px`;
}

// ── « Too big to pass? Roll »: when his size holds him back (stuck.js), once per browser session ──
const ROLL_HINT_KEY = 'bonhomme:v1:roll-hint';
const ROLL_KEY = { keys: 'C', mouse: 'C', pad: 'B' }; // touch: the Roll button itself nods
let rollHinted = false;
let rollHintTimer = 0;
let rollHintAt = 0;
let rollDue = null;
/** Not shown yet in this browser session (sessionStorage: kept while the tab lives, not on the device). */
export function rollHintDue() {
  if (rollHinted) return false;
  if (rollDue !== null) return rollDue;
  try {
    return (rollDue = !sessionStorage.getItem(ROLL_HINT_KEY));
  } catch {
    return (rollDue = true);
  }
}
export function showRollHint() {
  rollHinted = true;
  rollHintAt = performance.now();
  const el = $('hud-stuck');
  const key = touchUI() ? '' : ROLL_KEY[app.lastInputKind] || 'C';
  el.querySelector('b').textContent = t('hud.stuckRoll');
  const kbd = el.querySelector('kbd');
  kbd.textContent = key;
  kbd.hidden = !key;
  el.hidden = false;
  $('btn-dash').classList.toggle('nudge', !key);
  clearTimeout(rollHintTimer);
  rollHintTimer = setTimeout(hideRollHint, 6000);
}
/** `rolled`: he rolled, so it was read. Cut short otherwise (pause, death in the first 2 s): it may come again. */
export function hideRollHint(rolled = false) {
  if ($('hud-stuck').hidden) return;
  if (rolled || performance.now() - rollHintAt >= 2000) {
    try {
      sessionStorage.setItem(ROLL_HINT_KEY, '1');
      rollDue = false;
    } catch {}
  } else rollHinted = false;
  clearTimeout(rollHintTimer);
  $('hud-stuck').hidden = true;
  $('btn-dash').classList.remove('nudge');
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
