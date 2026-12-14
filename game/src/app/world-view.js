/*
 * Bonhomme: a snowman runner. https://github.com/gre/bonhomme
 * Copyright (C) 2014-2026 @greweb
 *
 * This program is free software: you can redistribute it and/or modify it under the terms of the
 * GNU General Public License as published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version. See LICENSE.
 */

// What the world shows besides our snowman, from the backend: the echo of my best run of the period, day
// or hour (a translucent snowman replayed from the start of the run), carrots where I melted during it, the
// line of its best, the in-world slate of its scores and the crowd's placards.
import { app, ctx, inRunMode } from './state.js';
import { fmt, clockText } from './dom.js';
import { periodOf, periodWords } from '../local/period.js';
import { publicShown } from './online-ui.js';

const ECHO_COLOR = '#7fb2ff';
const BEST_TINT = '#ffc24d'; // the period's best run: a golden ghost, apart from my blue one

function lerpAngle(a, b, t) {
  let d = b - a;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return a + d * t;
}
export { lerpAngle };

/** The echo, at our run's tick (it lived in another moment of the world: it does not see our cars). */
export function echoes() {
  if (!app.showEcho || !inRunMode()) return [];
  const out = [];
  const w = periodWords(app.run?.village?.period);
  const mine = ghost(app.echo, 'echo', `My best ${w.of}`, ECHO_COLOR);
  if (mine) out.push(mine);
  // online: the period's best run (everyone's), replayed by the server, when it beats mine (offline, or
  // mine on top: my echo alone). Golden, under the player's name.
  const pub = ctx.backend.publicEcho(app.run?.key);
  const best = pub && ghost(pub, 'echo-public', `${pub.name} · best ${w.of}`, BEST_TINT, BEST_TINT);
  if (best) out.push(best);
  return out;
}

/** A ghost on a trace { track: [x, y, life, …], every }, at our run's tick (`tint`: its body, else blue). */
function ghost(g, id, name, color, tint = null) {
  if (!g?.track) return null;
  const t = g.track;
  const f = Math.max(0, app.sim.tick / g.every - 1); // sample i: the position after tick (i + 1) × every
  const i = Math.floor(f);
  if ((i + 2) * 3 > t.length) return null;
  const k = f - i;
  const dx = t[i * 3 + 3] - t[i * 3];
  const dy = t[i * 3 + 4] - t[i * 3 + 1];
  const moving = dx * dx + dy * dy > 0.5;
  g.face = moving ? lerpAngle(g.face ?? -Math.PI / 2, Math.atan2(dy, dx), 0.2) : (g.face ?? -Math.PI / 2);
  g.walk = (g.walk || 0) + (moving ? 0.25 : 0);
  return {
    id,
    echo: true,
    x: t[i * 3] + dx * k,
    y: t[i * 3 + 1] + dy * k,
    life: t[i * 3 + 2],
    name,
    color,
    tint,
    skin: 'classique',
    alpha: 0.38,
    face: g.face,
    walk: g.walk,
  };
}

/** The key of the village shown (the run's while a run is on, else the period's). */
const shownKey = () => (app.mode === 'menu' ? app.village?.key : app.run?.key || app.village?.key);

let cache = { key: null, rev: -1, carrots: [], board: null };
/** Refreshed only when the scores change. */
function refresh() {
  const key = shownKey();
  if (!key) return cache;
  const rev = ctx.backend.scoresRev();
  if (cache.key === key && cache.rev === rev && cache.top === (publicShown() && ctx.backend.status() === 'online')) return cache;
  const carrots = ctx.backend.carrots(key);
  // public scores: the ranking of the period (the server's) on the chalkboard; else my runs on this device
  const want = publicShown() && ctx.backend.status() === 'online';
  const top = want ? ctx.backend.board(key) : null;
  const w = periodWords(periodOf(key));
  let board;
  if (top) {
    const rows = top.slice(0, 5).map((t, i) => ({ name: t.name, score: t.score, rank: i + 1, me: t.me, color: t.me ? '#ff7b00' : '#7fb2ff' }));
    board = { rows, flags: [], title: [w.label, 'ranking'], when: w.this };
  } else {
    const runs = ctx.backend.hourRuns(key);
    const best = runs[0];
    const rows = runs.slice(0, 5).map((r, i) => ({ name: clockText(r.at), score: r.score, rank: i + 1, me: r === best, color: '#ff7b00' }));
    board = { rows, flags: [], title: [`Local ${w.label.toLowerCase()}`, 'score'], when: w.this };
  }
  cache = { key, rev, top: want, carrots, board };
  return cache;
}

export const worldCarrots = () => refresh().carrots;
export const worldBoard = () => refresh().board;

/** The period's best as a line across the field (where it was when the run started). */
export function worldLines() {
  const key = shownKey();
  const best = app.mode === 'menu' ? ctx.backend.hourBest(key) : app.bestAtStart;
  return best >= 5 ? [{ y: -best * 10, label: `Best ${periodWords(periodOf(key)).of} ${fmt(best)} m`, color: '#ff7b00' }] : [];
}
