/*
 * Bonhomme: a snowman runner. https://github.com/gre/bonhomme
 * Copyright (C) 2014-2026 @greweb
 *
 * This program is free software: you can redistribute it and/or modify it under the terms of the
 * GNU General Public License as published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version. See LICENSE.
 */

// The screens over the world: home (village of the day or the hour, the switch between the two, its clock,
// the scores), help, credits, pause and the end of a run. Plus the settings icons at the top right.
import { gamepad } from '../input/gamepad.js';
import { renderShopLegend } from '../input/pockets.js';
import { audio } from '../audio/audio.js';
import { icon } from '../ui/icons.js';
import { app, ctx } from './state.js';
import { $, esc, fmt, clockText } from './dom.js';
import { periodWords } from '../local/period.js';
import { manualLevel, qualityText } from './quality.js';
import { renderHomeScores, renderDeadOnline, renderPeriod, renderAllScores } from './online-ui.js';
import { t } from '../i18n/i18n.js';

const SCREENS = ['home', 'help', 'legend', 'credits', 'privacy', 'scores', 'pause', 'dead'];
/** The screens Back leaves for the home screen (controls.js): the game's, and the host page's. */
export const SUB_SCREENS = ['help', 'legend', 'credits', 'privacy', 'scores'];
/** The host page's own screens (app/host.js `screens`): id → { body, render }. */
const hosted = new Map();

/** Once at boot: a screen and a button of the home panel for each screen of the host page. */
export function addScreens(list) {
  for (const s of list) {
    const id = `x-${s.id}`;
    if (hosted.has(id)) continue;
    const sec = document.createElement('section');
    sec.id = `screen-${id}`;
    sec.className = 'screen';
    sec.hidden = true;
    sec.innerHTML = `<div class="card dark"><div class="card-head"><button class="btn ghost back-btn" data-back aria-label="${esc(t('back'))}">${icon('back')}</button><h2>${esc(s.label || s.id)}</h2></div><div class="host-screen"></div></div>`;
    $('screen-scores').after(sec);
    hosted.set(id, { body: sec.querySelector('.host-screen'), render: s.render });
    SCREENS.push(id);
    SUB_SCREENS.push(id);
    const b = document.createElement('button');
    b.className = 'link-btn';
    b.textContent = s.label || s.id;
    b.addEventListener('click', () => show(id));
    $('home-more').append(b);
  }
  $('home-more').hidden = !hosted.size;
}

export function show(name) {
  app.screen = name;
  document.body.dataset.screen = name || '';
  for (const s of SCREENS) $('screen-' + s).hidden = s !== name;
  if (name === 'home') renderHome();
  if (name === 'scores') renderAllScores(app.village);
  if (name === 'legend') renderHelp();
  const own = hosted.get(name);
  if (own) {
    own.body.textContent = '';
    try {
      own.render(own.body);
    } catch (err) {
      console.error('host screen', name, err);
    }
  }
  renderSettings();
  if (name && (gamepad.connected || app.lastInputKind === 'pad'))
    $('screen-' + name)
      .querySelector('.btn.primary:not(:disabled), .btn:not(:disabled)')
      ?.focus({ preventScroll: true });
}

// ── home ──
const rankBadge = (i) => `<span class="rk rk${i < 3 ? i + 1 : 'n'}">${i + 1}</span>`;
const runRow = (r, i, mine) =>
  `<li class="${mine ? 'me' : ''}">${rankBadge(i)}<span class="nm">${clockText(r.at)}</span><span class="sc">${t('scores.row', { dist: fmt(r.score) })}</span></li>`;

export function renderHome() {
  const v = app.village;
  if (!v) return;
  for (const e of document.querySelectorAll('.js-village')) e.textContent = v.name;
  renderPeriod();
  // the « Scores » drawer: my runs of the period on this device, or the ranking of the period (public)
  renderHomeScores(v);
  const all = ctx.backend.allTimeBest();
  $('home-alltime').innerHTML = all > 0 ? `${icon('star', { size: 16 })}<span>${t('home.allTime')}</span><b>${t('scores.row', { dist: fmt(all) })}</b>` : '';
  renderClock();
}

/** The countdown to the next village (called every second on the home screen). */
export function renderClock() {
  const v = app.village;
  if (!v) return;
  const left = Math.max(0, v.end - ctx.backend.now());
  const h = Math.floor(left / 3_600_000);
  const m = Math.floor((left % 3_600_000) / 60000);
  const s = Math.floor((left % 60000) / 1000);
  const pad = (n) => String(n).padStart(2, '0');
  const text = h ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
  for (const e of document.querySelectorAll('.js-countdown')) e.textContent = text;
}

// ── help ──
let helpDone = false;
function renderHelp() {
  if (helpDone) return;
  helpDone = true;
  ctx.objets.renderLegend($('ob-pick'), $('ob-road'));
  renderShopLegend($('ob-shop'));
}

// ── end of a run ──
export function renderDead() {
  const r = app.run;
  const res = r?.result;
  $('dead-title').textContent = app.cause || t('end.melted');
  $('dead-dist').textContent = fmt(r?.score ?? app.sim.score);
  const badges = [];
  if (res?.newAllTime) badges.push(`<span class="badge gold">${icon('star', { size: 16 })}${t('end.newAllTime')}</span>`);
  else if (res?.newHourBest)
    badges.push(`<span class="badge gold">${icon('trophy', { size: 16 })}${t('hud.best', { of: periodWords(r?.village?.period).of })}</span>`);
  $('dead-badges').innerHTML = badges.join('');
  // online: the verdict, my name, the ranking of the period; else my runs of this run's village on this device
  const shared = renderDeadOnline(r);
  const runs = r && !shared ? ctx.backend.hourRuns(r.key) : [];
  const mine = res?.at ? runs.findIndex((x) => x.at === res.at) : -1;
  const rows = runs.slice(0, 5).map((x, i) => runRow(x, i, i === mine));
  if (mine >= 5) rows.push('<li class="gap" aria-hidden="true">…</li>', runRow(runs[mine], mine, true));
  if (!shared) $('dead-list').innerHTML = rows.join('');
  $('dead-rank').textContent = $('dead-rank').title = r?.village?.name || '';
  const st = r?.stats;
  const it = (ic, txt, label) => `<span class="stat" title="${label}">${icon(ic, { size: 15, label })}${txt}</span>`;
  $('dead-info').innerHTML = st
    ? [
        st.gold ? it('carrot', `${st.gold}/3`, t('stat.carrots')) : '',
        it('snow', st.snow, t('stat.snow')),
        it('flame', st.fire, t('stat.fire')),
        it('car', st.cars, t('stat.cars')),
        it('road', st.roads, t('stat.roads')),
      ].join('')
    : '';
  if ((gamepad.connected || app.lastInputKind === 'keys') && !$('screen-dead').contains(document.activeElement)) $('btn-again').focus({ preventScroll: true });
}

// ── settings: top-right icons, the state in the icon (struck out when off) and in the tooltip ──
export function renderSettings() {
  const set = (id, ic, label, text = '') => {
    const b = $(id);
    b.innerHTML = `${icon(ic, { size: 20 })}${text ? `<small>${esc(text)}</small>` : ''}`;
    b.title = label;
    b.setAttribute('aria-label', label);
  };
  set('btn-mute', audio.muted ? 'mute' : 'sound', audio.muted ? t('settings.soundOff') : t('settings.soundOn'));
  $('btn-mute').classList.toggle('off', audio.muted);
  set('btn-echo', 'ghost', app.showEcho ? t('settings.echoShown') : t('settings.echoHidden'));
  $('btn-echo').classList.toggle('off', !app.showEcho);
  renderQualityBtn();
}

let qualityShown = '';
/** The quality button (#186): « Auto · high » over « 900p », or the level picked by hand; during a run, the
 *  change waiting for its end (« → medium », also on the pause screen). */
export function renderQualityBtn() {
  const b = $('btn-quality');
  const l = qualityText();
  const html = `${icon('eye', { size: 20 })}<span class="q-txt"><b>${esc(l.main)}</b>${l.next ? `<i class="q-next">→ ${esc(l.next)}</i>` : l.res ? `<i>${esc(l.res)}</i>` : ''}</span>`;
  if (html + l.title !== qualityShown) {
    qualityShown = html + l.title;
    b.innerHTML = html;
    b.title = l.title;
    b.setAttribute('aria-label', l.title);
    b.classList.toggle('q-auto', !manualLevel());
  }
  const note = $('pause-quality');
  note.hidden = !l.nextLong;
  note.textContent = l.nextLong ? t('quality.pause', { next: l.nextLong }) : '';
}
