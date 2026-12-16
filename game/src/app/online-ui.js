/*
 * Bonhomme: a snowman runner. https://github.com/gre/bonhomme
 * Copyright (C) 2014-2026 @greweb
 *
 * This program is free software: you can redistribute it and/or modify it under the terms of the
 * GNU General Public License as published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version. See LICENSE.
 */

// The online parts of the screens: Local / Public scores in the home drawer (this device's runs, or the
// ranking of the period, day or hour, shared by everyone), the room's status, my name (asked after my first
// run in the ranking, changed from the menu), and on the end screen the server's verdict on the run.
import { host } from './host.js';
import { app, ctx } from './state.js';
import { $, esc, fmt, clockText, toast } from './dom.js';
import { periodWords, PERIOD_NAMES, previousKey, villageOf } from '../local/period.js';
import { cleanName, nameShape, CODE_RE } from '../backend/protocol.js';
import { t } from '../i18n/i18n.js';
import { STUDY_KEYS } from '../render3d/study.js';

const rankBadge = (i) => `<span class="rk rk${i < 3 ? i + 1 : 'n'}">${i + 1}</span>`;
const localRow = (r, i, mine) =>
  `<li class="${mine ? 'me' : ''}">${rankBadge(i)}<span class="nm">${clockText(r.at)}</span><span class="sc">${t('scores.row', { dist: fmt(r.score) })}</span></li>`;
const boardRow = (r, i) =>
  `<li class="${r.me ? 'me' : ''}">${rankBadge(i)}<span class="nm">${esc(r.name)}${r.me ? t('scores.you') : ''}</span><span class="sc">${t('scores.row', { dist: fmt(r.score) })}</span></li>`;

/** Public scores shown (a server, and the player chose it). */
export const publicShown = () => ctx.backend.available && ctx.backend.enabled;

const STATUS = {
  connecting: ['', 'online.connecting'],
  unreachable: ['bad', 'online.unreachable'],
  stale: ['bad', 'online.stale'],
};

/**
 * The ways to play, in the panel's « Play » switch. Each one: what it is called (i18n play.<name>, and its
 * tooltip play.<name>.title), whether it is the one going on, and how to go to it (the online backend: public scores on or off, a private room's code). A new way to play is
 * a new entry here.
 */
export const PLAY_MODES = {
  offline: {
    is: (be) => !be.enabled,
    go: (be) => be.setEnabled(false),
  },
  online: {
    is: (be) => be.enabled && !be.room().code,
    go: (be) => (be.setEnabled(true), be.room().code && be.setRoom(null)),
  },
  private: {
    is: (be) => be.enabled && Boolean(be.room().code),
    go: (be) => (be.setEnabled(true), be.setRoom(be.room().code || true)),
  },
};
/** The ways to play offered here: all of them, or those the host page keeps (app/host.js `modes`). */
const MODES = Object.keys(PLAY_MODES).filter((m) => !host.modes || host.modes.includes(m));
const playMode = (be) => Object.keys(PLAY_MODES).find((m) => PLAY_MODES[m].is(be)) || 'offline';

/** The podium of the period before `v` (`list`: its ranking or my runs, best first), under a heading with its
 *  village's name; '' when there is none. */
function prevRows(v, list, row, [a, b]) {
  if (!list?.length) return '';
  const name = villageOf(previousKey(v.key)).name;
  return `<li class="empty prev">${esc(`${a} ${b} · ${name}`)}</li>${list.slice(0, 3).map(row).join('')}`;
}

/**
 * The scores of the village `v`, as list items: the ranking with everyone when online, else my runs on this
 * device; the first `n` (my place after them when I am further down). more: there are others.
 */
function scoreRows(v, n = Infinity) {
  const be = ctx.backend;
  const w = periodWords(v.period);
  if (publicShown() && be.status() === 'online') {
    const top = be.board(v.key);
    if (!top) return { rows: `<li class="empty">${t('scores.loading')}</li>`, more: false };
    if (!top.length)
      return { rows: `<li class="empty">${t('scores.nobody')}</li>${prevRows(v, be.prevBoard(v.key), boardRow, [w.prev1, w.prev2])}`, more: false };
    const rows = top.slice(0, n).map(boardRow);
    const mine = top.findIndex((t) => t.me);
    if (mine >= n) rows.push('<li class="gap" aria-hidden="true">…</li>', boardRow(top[mine], mine));
    return { rows: rows.join(''), more: top.length > n };
  }
  const runs = be.hourRuns(v.key);
  if (!runs.length) {
    const prev = be.hourRuns(previousKey(v.key));
    return {
      rows: `<li class="empty">${t('scores.noRun', { this: w.this })}</li>${prevRows(v, prev, (r, i) => localRow(r, i, false), [w.localPrev1, w.localPrev2])}`,
      more: false,
    };
  }
  return {
    rows: runs
      .slice(0, n)
      .map((r, i) => localRow(r, i, false))
      .join(''),
    more: runs.length > n,
  };
}

/** The screen of all the scores of the period. */
export function renderAllScores(v) {
  if (!v) return;
  const w = periodWords(v.period);
  $('all-scores-sub').textContent = `${v.name} · ${w.This} · ${t(publicShown() ? 'scores.everyone' : 'scores.device')}`;
  $('all-scores').innerHTML = scoreRows(v).rows;
}

/** The home panel: my name (when the game can go online), how I play, the status, the scores of the period. */
export function renderHomeScores(v) {
  const be = ctx.backend;
  const pub = publicShown();
  const w = periodWords(v.period);
  // the name and « Play »: only when there is a server (the local build has neither)
  $('home-play').hidden = !be.available || MODES.length < 2; // one way to play: nothing to choose
  $('home-name-row').hidden = !be.available || Boolean(be.fixedName); // a name given by the host page
  const mode = playMode(be);
  for (const b of $('play-mode').children) b.setAttribute('aria-checked', String(b.dataset.play === mode));
  $('home-scores-title').textContent = `${w.This} · ${t(pub ? 'scores.everyone' : 'scores.device')}`;
  const status = be.status();
  const line = $('home-online');
  line.hidden = !pub;
  if (pub) {
    const room = be.room();
    const [cls, text] =
      status === 'online'
        ? ['on', t(room.code ? 'online.inRoom' : 'online.inVillage', { n: room.players })]
        : STATUS[status]
          ? [STATUS[status][0], t(STATUS[status][1])]
          : ['', ''];
    line.innerHTML = `<span class="dot ${cls}"></span>${esc(text)}`;
  }
  const { rows, more } = scoreRows(v, 5);
  $('home-scores').innerHTML = rows;
  $('btn-scores-all').hidden = !more;
  // a private room: its code, its link, another one by its code
  $('home-room').hidden = mode !== 'private';
  $('room-code-shown').textContent = be.room().code || '—';
}

/** End screen: the verdict of the server, the name asked after the first ranked run, the ranking. */
export function renderDeadOnline(r) {
  const be = ctx.backend;
  const pub = publicShown() && be.status() === 'online';
  const w = periodWords(r?.village?.period);
  const verdict = $('dead-verdict');
  const runId = r?.result?.runId;
  const v = runId ? be.verdict(runId) : null;
  verdict.hidden = !pub || !runId;
  verdict.className = 'verdict';
  if (!verdict.hidden) {
    if (!v) verdict.textContent = t('end.checking');
    else if (v.status === 'verified') {
      verdict.classList.add('ok');
      verdict.textContent = v.rank ? t('end.verifiedRank', { rank: v.rank, of: w.of }) : t('end.verified');
    } else if (v.status === 'unranked') verdict.textContent = t('end.unranked', { of: w.of });
    else if (v.status === 'lost') verdict.textContent = t('end.lost');
    else {
      verdict.classList.add('bad');
      verdict.textContent = t('end.refused');
    }
  }
  const ask = $('dead-name-form');
  const asking = pub && be.needName();
  if (asking && ask.hidden) {
    ask.hidden = false;
    $('dead-name-input').value = '';
    $('dead-name-input').classList.remove('bad');
  } else if (!asking) ask.hidden = true;
  // the ranking of the period, everyone, when online; else my runs of the period on this device
  $('dead-board-title').textContent = pub ? t('end.ranking', { of: w.of }) : w.localScore;
  $('dead-name-label').textContent = t('end.askName', { of: w.of });
  if (!pub) return false;
  const top = r ? be.board(r.key) : null;
  if (!top) return false;
  const rows = top.slice(0, 5).map(boardRow);
  const mine = top.findIndex((t) => t.me);
  if (mine >= 5) rows.push('<li class="gap" aria-hidden="true">…</li>', boardRow(top[mine], mine));
  $('dead-list').innerHTML = rows.join('') || `<li class="empty">${t('scores.nobodyYet')}</li>`;
  return true;
}

function bindNameForm(form, input, { onDone }) {
  input.addEventListener('input', () => {
    const c = cleanName(input.value);
    input.classList.toggle('bad', input.value.length > 0 && !nameShape(c));
  });
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    if (!cleanName(input.value) || !ctx.backend.setName(input.value)) {
      input.classList.add('bad');
      input.focus();
      return;
    }
    input.blur();
    onDone(true);
  });
  form.querySelector('[data-cancel]')?.addEventListener('click', () => onDone(false));
}

/** The corner: the room's name (e.g. 2026121306-0) when online, nothing otherwise. */
let infoShown = '';
export function renderNetInfo() {
  const be = ctx.backend;
  const text = be.available && be.status() === 'online' ? be.room().name || '' : '';
  if (text !== infoShown) $('net-info').textContent = infoShown = text;
}

/** The periods' switch of the home screen (Daily, Hourly…): the villages, the rooms and the scores of that period. */
export function renderPeriod() {
  const p = ctx.backend.period();
  for (const b of document.querySelectorAll('#period [data-period]')) b.setAttribute('aria-checked', String(b.dataset.period === p));
}

/** Once at boot: the switches, the name forms, and the screens redrawn when the server says something. */
export function bindOnlineUI({ renderHome, renderDead, onPeriod }) {
  const be = ctx.backend;
  // how I play (Offline, Online, Room…): the room's link in the page's URL
  for (const m of MODES) {
    const P = PLAY_MODES[m];
    const b = document.createElement('button');
    b.className = 'seg-btn';
    b.setAttribute('role', 'radio');
    b.dataset.play = m;
    b.textContent = t(`play.${m}`);
    b.title = t(`play.${m}.title`);
    $('play-mode').append(b);
    b.addEventListener('click', () => {
      if (playMode(be) === m) return;
      P.go(be);
      const code = be.enabled ? be.room().code : null;
      history.replaceState(null, '', roomLink(code));
      // into a private room (a new one, or the last one again): its link to send
      if (code) copyLink(code, t('room.newCopied', { code }));
      renderHome();
    });
  }

  // the periods (Daily, Hourly…): the village changes at once (onPeriod), not during a run
  for (const p of PERIOD_NAMES) {
    const b = document.createElement('button');
    b.className = 'seg-btn';
    b.setAttribute('role', 'radio');
    b.dataset.period = p;
    b.textContent = periodWords(p).label;
    b.title = periodWords(p).title;
    $('period').append(b);
    b.addEventListener('click', () => {
      if (be.period() === b.dataset.period) return;
      if (be.setPeriod(b.dataset.period) !== b.dataset.period) return; // refused (a run going on)
      // a private room's link in the page's URL: with the new period (friends land in the same village)
      const q = new URL(location.href).searchParams;
      if (q.has('room') || q.has('period')) history.replaceState(null, '', roomLink(be.enabled ? be.room().code : null));
      renderPeriod();
      onPeriod();
    });
  }
  renderPeriod();

  // private rooms: the code goes in the page's URL (?room=CODE), the link to share; with the period
  // (?period=…): friends land in the same village
  function roomLink(code) {
    const u = new URL(location.href);
    u.searchParams.delete('lang'); // a friend gets the link in his own language
    for (const k of STUDY_KEYS) u.searchParams.delete(k); // a perf study's flags (study.js) stay on this device
    if (code) (u.searchParams.set('room', code), u.searchParams.set('period', be.period()));
    else (u.searchParams.delete('room'), u.searchParams.delete('period'));
    return u;
  }
  const goRoom = (code) => {
    const c = be.setRoom(code);
    history.replaceState(null, '', roomLink(c));
    renderHome();
    return c;
  };
  function copyLink(code, said) {
    const link = String(roomLink(code));
    navigator.clipboard?.writeText(link).then(
      () => toast(said),
      () => toast(link),
    );
  }
  $('room-join').addEventListener('submit', (e) => {
    e.preventDefault();
    const input = $('room-code');
    const c = input.value.trim().toUpperCase();
    if (!CODE_RE.test(c)) return void (input.classList.add('bad'), input.focus());
    input.classList.remove('bad');
    input.value = '';
    input.blur();
    goRoom(c);
  });
  $('btn-room-copy').addEventListener('click', () => copyLink(be.room().code, t('room.copied')));

  // my name: saved as I type (a moment after the last key), when it is a valid one
  const input = $('home-name-input');
  input.value = be.name() || '';
  let typing = 0;
  input.addEventListener('input', () => {
    clearTimeout(typing);
    const c = cleanName(input.value);
    const empty = !input.value.trim(); // an empty field: no nickname (symbols only: a bad one, the name stays)
    const ok = empty || nameShape(c);
    input.classList.toggle('bad', !ok);
    if (!ok || (empty ? null : c) === be.name()) return;
    typing = setTimeout(() => {
      if (!be.setName(empty ? '' : input.value)) return;
      input.classList.add('ok');
      setTimeout(() => input.classList.remove('ok'), 900);
      renderHome();
    }, 600);
  });
  // leaving the field: it shows the name kept (cleaned: « zoé » → ZOE; an invalid one: the last one kept; empty:
  // none)
  input.addEventListener('blur', () => {
    clearTimeout(typing);
    const c = cleanName(input.value);
    const empty = !input.value.trim();
    if ((empty || nameShape(c)) && (empty ? null : c) !== be.name()) be.setName(empty ? '' : c);
    input.value = be.name() || '';
    input.classList.remove('bad');
  });
  input.addEventListener('keydown', (e) => e.key === 'Enter' && input.blur());
  // × : no nickname
  const clear = $('home-name-clear');
  const showClear = () => (clear.hidden = !input.value);
  input.addEventListener('input', showClear);
  input.addEventListener('blur', showClear);
  showClear();
  clear.addEventListener('pointerdown', (e) => e.preventDefault()); // the field keeps the focus (its bubble)
  clear.addEventListener('click', () => {
    clearTimeout(typing);
    input.value = '';
    input.classList.remove('bad');
    be.setName('');
    showClear();
    renderHome();
  });
  bindNameForm($('dead-name-form'), $('dead-name-input'), {
    onDone: (saved) => {
      if (!saved) be.skipName();
      $('dead-name-form').hidden = true;
      renderDead();
    },
  });

  be.onChange(() => {
    if (app.screen === 'home') renderHome();
    else if (app.screen === 'scores') renderAllScores(app.village);
    else if (app.screen === 'dead') renderDead();
  });
}
