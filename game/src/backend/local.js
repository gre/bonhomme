/*
 * Bonhomme: a snowman runner. https://github.com/gre/bonhomme
 * Copyright (C) 2014-2026 @greweb
 *
 * This program is free software: you can redistribute it and/or modify it under the terms of the
 * GNU General Public License as published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version. See LICENSE.
 */

// The local backend: this device's clock, the village of the period (the day or the hour, the player's
// choice), scores and echo in localStorage. It implements the backend interface the app talks to
// (backend/index.js); the online backend (shared ranking, live players, server-verified runs) wraps it.
import { RULES, TICK_MS, TRACK_EVERY } from '../sim/sim.js';
import { fanSlot } from '../sim/fans.js';
import { villageAt, isPeriod, DEFAULT_PERIOD } from '../local/period.js';
import { readText, writeText } from '../local/storage.js';
import { hourRuns, hourBest, allTimeBest, recordRun, loadEcho, saveEcho, scoresRev } from '../local/scores.js';
import { mySkin } from '../local/outfit.js';
import { RUNS_KEPT } from './protocol.js';
import { t } from '../i18n/i18n.js';

/** A run starts a few ticks after it is asked for (as the server did): the world is ahead of the input. */
const START_LEAD_TICKS = 6;
/** What the crowd at the start cheers: no player names in this version, generic cheers instead
 *  (they fill the « GO … ! », « … CHAMPION », « FAN CLUB … » placards), in the page's language. */
const CHEERS = ['BONHOMME', ...t('placard.cheers').split('|')];
/** The period chosen by the player (local/period.js PERIODS; DEFAULT_PERIOD when none). */
const PERIOD_KEY = 'bonhomme:v1:period';

/** @param {{ period?: string|null }} [opt] period: from the page's link (?period=hourly, a friend's private
 *  room), over the one kept for this page only: the player's own choice stays the default */
export function createLocalBackend({ period: asked = null } = {}) {
  const now = () => Date.now();
  let period = isPeriod(asked) ? asked : readText(PERIOD_KEY, DEFAULT_PERIOD);
  if (!isPeriod(period)) period = DEFAULT_PERIOD;
  return {
    kind: 'local',
    now,
    /** World tick (fractional) of a world whose tick 0 is `epoch`. */
    worldTick: (epoch) => (now() - epoch) / TICK_MS,
    /** The period of the villages (a name of PERIODS). */
    period: () => period,
    /** Another period (the menu's switch): kept on this device. */
    setPeriod(p) {
      if (!isPeriod(p)) return period;
      writeText(PERIOD_KEY, (period = p));
      return period;
    },
    /** The village of the period (at `ms`): { key, period, seed, name, start, end, epoch }. */
    village: (ms = now(), p = period) => villageAt(ms, p),
    /** A run on the village `v`, starting now. */
    startRun(v) {
      return { mode: 'daily', key: v.key, seed: v.seed, epoch: v.epoch, startTick: Math.floor((now() - v.epoch) / TICK_MS) + START_LEAD_TICKS, rules: RULES };
    },
    /** The end of a run (score in metres, where he stopped, the trace when recorded). */
    endRun({ key, score, x, y, track }) {
      if (!(score > 0)) return { at: 0, hourBest: hourBest(key), allTime: allTimeBest(), newHourBest: false, newAllTime: false }; // left at the start: not a run
      const res = recordRun(key, { score, x, y, skin: mySkin() });
      if (track && res.newHourBest) saveEcho(key, score, track, TRACK_EVERY, mySkin());
      return res;
    },
    hourRuns,
    /** Changes whenever the scores change. */
    scoresRev,
    hourBest,
    allTimeBest,
    /** The echo of my best run of the hour, or null. */
    echo: (key) => loadEcho(key),
    /** Carrots where I melted during this period: my RUNS_KEPT best runs, as the server keeps for each player. */
    carrots: (key) =>
      hourRuns(key)
        .map((r, i) => ({ x: r.x, y: r.y, score: r.score, skin: r.skin, u: `me:${r.at || i}` }))
        .sort((a, b) => b.score - a.score)
        .slice(0, RUNS_KEPT),
    /** The crowd's placards: the same draw for 5 minutes. */
    fans: (ms = now()) => ({ pool: CHEERS, win: fanSlot(ms) }),
    /** Live players: nobody, locally. */
    others: () => [],
    onTick() {},
    available: false,
    enabled: false,
    setEnabled: () => false,
    status: () => 'off',
    publicEcho: () => null,
    publicEchoes: () => [],
    board: () => null,
    prevBoard: () => null,
    room: () => ({ name: null, code: null, players: 0 }),
    setRoom: () => null,
    name: () => null,
    setName: () => false,
    needName: () => false,
    skipName() {},
    verdict: () => null,
    onChange: () => () => {},
  };
}
