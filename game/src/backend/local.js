/*
 * Bonhomme: a snowman runner. https://github.com/gre/bonhomme
 * Copyright (C) 2014-2026 @greweb
 *
 * This program is free software: you can redistribute it and/or modify it under the terms of the
 * GNU General Public License as published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version. See LICENSE.
 */

// The local backend: this device's clock, the village of the hour, scores and echo in localStorage.
// It implements the backend interface the app talks to (backend/index.js); an online backend (shared
// ranking, live players, server-verified runs) would implement the same one.
import { RULES, TICK_MS, TRACK_EVERY } from '../sim/sim.js';
import { fanSlot } from '../sim/fans.js';
import { villageAt } from '../local/hourly.js';
import { hourRuns, hourBest, allTimeBest, recordRun, loadEcho, saveEcho, scoresRev } from '../local/scores.js';
import { mySkin } from '../local/scarf.js';
import { RUNS_KEPT } from './protocol.js';

/** A run starts a few ticks after it is asked for (as the server did): the world is ahead of the input. */
const START_LEAD_TICKS = 6;
/** What the crowd at the start cheers: no player names in this version, generic cheers instead
 *  (they fill the « GO … ! », « … CHAMPION », « FAN CLUB … » placards). */
const CHEERS = ['BONHOMME', 'SNOWMAN', 'SNOWBALL', 'MR CARROT', 'BIG BALL', 'FROSTY FEET'];

export function createLocalBackend() {
  const now = () => Date.now();
  return {
    kind: 'local',
    now,
    /** World tick (fractional) of a world whose tick 0 is `epoch`. */
    worldTick: (epoch) => (now() - epoch) / TICK_MS,
    /** The village of the hour (at `ms`): { key, seed, name, start, end, epoch }. */
    village: (ms = now()) => villageAt(ms),
    /** A run on the village `v`, starting now. */
    startRun(v) {
      return { mode: 'daily', key: v.key, seed: v.seed, epoch: v.epoch, startTick: Math.floor((now() - v.epoch) / TICK_MS) + START_LEAD_TICKS, rules: RULES };
    },
    /** The end of a run (score in metres, where he stopped, the trace when recorded). */
    endRun({ key, score, x, y, track }) {
      if (!(score > 0)) return { at: 0, hourBest: hourBest(key), allTime: allTimeBest(), newHourBest: false, newAllTime: false }; // left at the start: not a run
      const res = recordRun(key, { score, x, y, skin: mySkin() });
      if (track && res.newHourBest) saveEcho(key, score, track, TRACK_EVERY);
      return res;
    },
    hourRuns,
    /** Changes whenever the scores change. */
    scoresRev,
    hourBest,
    allTimeBest,
    /** The echo of my best run of the hour, or null. */
    echo: (key) => loadEcho(key),
    /** Carrots where I melted during this hour. */
    // my RUNS_KEPT best runs of the hour, as the server keeps for each player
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
    board: () => null,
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
