/*
 * Bonhomme: a snowman runner. https://github.com/gre/bonhomme
 * Copyright (C) 2014-2026 @greweb
 *
 * This program is free software: you can redistribute it and/or modify it under the terms of the
 * GNU General Public License as published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version. See LICENSE.
 */

// The online parts of the screens: Local / Public scores in the home drawer (this device's runs, or the
// ranking of the hour shared by everyone), the room's status, my name (asked after my first run in the
// ranking, changed from the menu), and on the end screen the server's verdict on the run.
import { app, ctx } from './state.js';
import { $, esc, fmt, clockText, toast } from './dom.js';
import { cleanName, nameShape, CODE_RE } from '../backend/protocol.js';

const rankBadge = (i) => `<span class="rk rk${i < 3 ? i + 1 : 'n'}">${i + 1}</span>`;
const localRow = (r, i, mine) =>
  `<li class="${mine ? 'me' : ''}">${rankBadge(i)}<span class="nm">${clockText(r.at)}</span><span class="sc">${fmt(r.score)} m</span></li>`;
const boardRow = (t, i) =>
  `<li class="${t.me ? 'me' : ''}">${rankBadge(i)}<span class="nm">${esc(t.name)}${t.me ? ' (you)' : ''}</span><span class="sc">${fmt(t.score)} m</span></li>`;

/** Public scores shown (a server, and the player chose it). */
export const publicShown = () => ctx.backend.available && ctx.backend.enabled;

const STATUS = {
  connecting: ['', 'Connecting…'],
  unreachable: ['bad', 'Server out of reach: your runs are kept on this device'],
  stale: ['bad', 'A new version of the game is out: reload the page to play online'],
};

/** The home drawer: the switch, the status, the scores of the hour, my name. */
export function renderHomeScores(v) {
  const be = ctx.backend;
  $('score-mode').hidden = !be.available;
  const pub = publicShown();
  $('mode-local').setAttribute('aria-checked', String(!pub));
  $('mode-public').setAttribute('aria-checked', String(pub));
  $('home-scores-title').textContent = pub ? 'This hour, everyone' : 'This hour, on this device';
  const status = be.status();
  const line = $('home-online');
  line.hidden = !pub;
  if (pub) {
    const room = be.room();
    const [cls, text] =
      status === 'online' ? ['on', `Online · ${room.players} in your village${room.code ? ` · private room ${room.code}` : ''}`] : STATUS[status] || ['', ''];
    line.innerHTML = `<span class="dot ${cls}"></span>${esc(text)}`;
  }
  let rows;
  if (pub && status === 'online') {
    const top = be.board(v.key);
    rows = !top
      ? '<li class="empty">Loading the ranking…</li>'
      : top.length
        ? top.slice(0, 10).map(boardRow).join('')
        : '<li class="empty">Nobody in the ranking yet · your turn!</li>';
  } else {
    const runs = be.hourRuns(v.key);
    rows = runs.length
      ? runs
          .slice(0, 5)
          .map((r, i) => localRow(r, i, false))
          .join('')
      : '<li class="empty">No run yet this hour · your turn!</li>';
  }
  $('home-scores').innerHTML = rows;
  // private rooms: create one (a link to share), join one by its code, leave it
  const room = be.room();
  $('home-room').hidden = !pub || status === 'off';
  $('room-public').hidden = Boolean(room.code);
  $('room-private').hidden = !room.code;
  $('room-code-shown').textContent = room.code || '—';
  // the name, in « Your snowman »: whenever the game can go online (kept here until it is)
  $('home-name-form').hidden = status === 'off';
}

/** End screen: the verdict of the server, the name asked after the first ranked run, the ranking. */
export function renderDeadOnline(r) {
  const be = ctx.backend;
  const pub = publicShown() && be.status() === 'online';
  const verdict = $('dead-verdict');
  const runId = r?.result?.runId;
  const v = runId ? be.verdict(runId) : null;
  verdict.hidden = !pub || !runId;
  verdict.className = 'verdict';
  if (!verdict.hidden) {
    if (!v) verdict.textContent = 'Checking your run on the server…';
    else if (v.status === 'verified') {
      verdict.classList.add('ok');
      verdict.textContent = v.rank ? `Verified ✓ · #${v.rank} of the hour` : 'Verified ✓';
    } else if (v.status === 'unranked') verdict.textContent = 'Sent · not better than your best of the hour';
    else if (v.status === 'lost') verdict.textContent = 'No answer from the server: kept on this device only';
    else {
      verdict.classList.add('bad');
      verdict.textContent = 'Not verified by the server: kept on this device only';
    }
  }
  const ask = $('dead-name-form');
  const asking = pub && be.needName();
  if (asking && ask.hidden) {
    ask.hidden = false;
    $('dead-name-input').value = '';
    $('dead-name-input').classList.remove('bad');
  } else if (!asking) ask.hidden = true;
  // the ranking of the hour, everyone, when online; else my runs of the hour on this device
  $('dead-board-title').textContent = pub ? 'Ranking of the hour' : 'Local hourly score';
  if (!pub) return false;
  const top = r ? be.board(r.key) : null;
  if (!top) return false;
  const rows = top.slice(0, 5).map(boardRow);
  const mine = top.findIndex((t) => t.me);
  if (mine >= 5) rows.push('<li class="gap" aria-hidden="true">…</li>', boardRow(top[mine], mine));
  $('dead-list').innerHTML = rows.join('') || '<li class="empty">Nobody in the ranking yet</li>';
  return true;
}

function bindNameForm(form, input, { onDone }) {
  input.addEventListener('input', () => {
    const c = cleanName(input.value);
    input.classList.toggle('bad', input.value.length > 0 && !nameShape(c));
  });
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    if (!ctx.backend.setName(input.value)) {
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

/** Once at boot: the switch, the name forms, and the screens redrawn when the server says something. */
export function bindOnlineUI({ renderHome, renderDead }) {
  const be = ctx.backend;
  const pick = (on) => {
    be.setEnabled(on);
    renderHome();
  };
  $('mode-local').addEventListener('click', () => pick(false));
  $('mode-public').addEventListener('click', () => pick(true));

  // private rooms: the code goes in the page's URL (?room=CODE), the link to share
  const roomLink = (code) => {
    const u = new URL(location.href);
    if (code) u.searchParams.set('room', code);
    else u.searchParams.delete('room');
    return u;
  };
  const goRoom = (code) => {
    const c = be.setRoom(code);
    history.replaceState(null, '', roomLink(c));
    renderHome();
    return c;
  };
  $('btn-room-new').addEventListener('click', () => {
    const c = goRoom(true);
    navigator.clipboard?.writeText(String(roomLink(c))).then(
      () => toast(`Private room ${c}: link copied, send it to your friends`),
      () => toast(`Private room ${c}`),
    );
  });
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
  $('btn-room-copy').addEventListener('click', () => {
    const link = String(roomLink(be.room().code));
    navigator.clipboard?.writeText(link).then(
      () => toast('Link copied'),
      () => toast(link),
    );
  });
  $('btn-room-leave').addEventListener('click', () => goRoom(null));

  const input = $('home-name-input');
  input.value = be.name() || '';
  $('btn-me').addEventListener('click', () => (input.value = be.name() || ''));
  bindNameForm($('home-name-form'), input, {
    onDone: () => {
      input.classList.add('ok');
      setTimeout(() => input.classList.remove('ok'), 900);
      renderHome();
    },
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
    else if (app.screen === 'dead') renderDead();
  });
}
