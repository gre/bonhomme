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
import { periodOf, periodWords, previousKey, villageOf } from '../local/period.js';
import { publicShown } from './online-ui.js';
import { t } from '../i18n/i18n.js';
import { mySkin } from '../local/outfit.js';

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
  const mine = ghost(app.echo, 'echo', t('world.myBest'), ECHO_COLOR, null, app.echo?.skin ?? mySkin()); // what I wore on that run (echoes kept before: what I wear now)
  if (mine) out.push(mine);
  // online: the period's best run (everyone's), replayed by the server, when it beats mine (offline, or
  // mine on top: my echo alone). Golden, under the player's name.
  // a server that keeps several ghosts: the best run of each of the others (the period's best one golden)
  const many = ctx.backend.publicEchoes(app.run?.key);
  for (const g of many) {
    const gold = g.best ? BEST_TINT : null;
    const one = ghost(g, `echo-${g.id}`, g.best ? t('world.theirBest', { name: g.name }) : g.name, gold || ECHO_COLOR, gold, g.skin);
    if (one) out.push(one);
  }
  if (many.length) return out;
  const pub = ctx.backend.publicEcho(app.run?.key);
  const best = pub && ghost(pub, 'echo-public', t('world.theirBest', { name: pub.name }), BEST_TINT, BEST_TINT, pub.skin); // what its runner wore (servers before it: bare)
  if (best) out.push(best);
  return out;
}

/** A ghost on a trace { track: [x, y, life, …], every }, at our run's tick (`tint`: its body, else blue; `skin`: its look). */
function ghost(g, id, name, color, tint = null, skin = null) {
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
    skin: typeof skin === 'string' && skin ? skin : 'classique',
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
  // nothing yet in this period: the podium of the one before (yesterday's, the hour before's), under the name
  // of its village, until the first run of this one
  const prevKey = previousKey(key);
  const foot = `— ${villageOf(prevKey).name} —`;
  const publicRows = (list) => list.map((e, i) => ({ name: e.name, score: e.score, rank: i + 1, me: e.me, color: e.me ? '#ff7b00' : '#7fb2ff' }));
  const localRows = (runs, best = true) => runs.map((r, i) => ({ name: clockText(r.at), score: r.score, rank: i + 1, me: best && i === 0, color: '#ff7b00' }));
  let board;
  if (top) {
    const prev = top.length ? null : ctx.backend.prevBoard(key);
    board = prev?.length
      ? { rows: publicRows(prev.slice(0, 3)), flags: [], title: [w.prev1, w.prev2], when: w.this, foot }
      : { rows: publicRows(top.slice(0, 5)), flags: [], title: [w.board1, w.board2], when: w.this };
  } else {
    const runs = ctx.backend.hourRuns(key);
    // (online, the ranking still loading: not my podium of before, the public one comes)
    const prev = runs.length || want ? [] : ctx.backend.hourRuns(prevKey);
    board = prev.length
      ? { rows: localRows(prev.slice(0, 3), false), flags: [], title: [w.localPrev1, w.localPrev2], when: w.this, foot }
      : { rows: localRows(runs.slice(0, 5)), flags: [], title: [w.local1, w.local2], when: w.this };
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
  return best >= 5 ? [{ y: -best * 10, label: t('world.bestLine', { of: periodWords(periodOf(key)).of, dist: fmt(best) }), color: '#ff7b00' }] : [];
}
