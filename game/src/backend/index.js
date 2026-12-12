/*
 * Bonhomme: a snowman runner. https://github.com/gre/bonhomme
 * Copyright (C) 2014-2026 @greweb
 *
 * This program is free software: you can redistribute it and/or modify it under the terms of the
 * GNU General Public License as published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version. See LICENSE.
 */

// The only place that knows where the world and the scores come from. The app and the renderer get the
// backend from here at boot and never import an implementation directly.
//
// Interface (see local.js):
//   now(), worldTick(epoch), village(ms) → { key, seed, name, start, end, epoch }
//   startRun(village) → { mode, key, seed, epoch, startTick, rules }
//   endRun({ key, score, x, y, track }) → { at, hourBest, allTime, newHourBest, newAllTime }
//   hourRuns(key), hourBest(key), allTimeBest(), scoresRev(), echo(key), carrots(key), fans(ms), others()
//
// This version is local only. A multiplayer version would add an online backend here (the upstream
// jeux server protocol: runs verified by the server, shared ranking, live players, races).
import { createLocalBackend } from './local.js';

export const createBackend = () => createLocalBackend();
