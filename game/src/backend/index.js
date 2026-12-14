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
// Interface (see local.js; online.js adds what is shared). A key names a period's village: YYYYMMDD (daily)
// or YYYYMMDDHH (hourly); « hour » in the names below means that period, whichever it is.
//   now(), worldTick(epoch), period(), setPeriod(p), village(ms) → { key, period, seed, name, start, end, epoch }
//   startRun(village) → { mode, key, seed, epoch, startTick, rules }
//   onTick(sim, input) after each step of my run
//   endRun({ key, score, x, y, track, inputs }) → { at, hourBest, allTime, newHourBest, newAllTime }
//   hourRuns(key), hourBest(key), allTimeBest(), scoresRev(), echo(key), carrots(key), fans(ms), others()
//   publicEcho(key), publicEchoes(key), board(key), prevBoard(key), room(), setRoom(code), name(), setName(name), needName(), skipName(), kind
//
// Online on a real site (https) with ONLINE_HOST; on a plain http page (local development, the tests) only
// with ?online=<host>, e.g. ?online=localhost:8787 (never on https: a link with ?online=evil.com would hand
// the player's secret id to another server). Not with ?offline. ?room=CODE joins a private room,
// ?period=<name> (daily, hourly…) picks the villages (a private room's link carries it).
import { createLocalBackend } from './local.js';
import { createOnlineBackend } from './online.js';

/** The server of the online version ('' = local only). Set once the Worker is deployed (spec, milestone 6). */
export const ONLINE_HOST = 'bonhomme.gre-bonhomme.workers.dev';

export function createBackend(
  search = typeof location === 'object' ? location.search : '',
  protocol = typeof location === 'object' ? location.protocol : 'http:',
  site = {},
) {
  const q = new URLSearchParams(search);
  // a page that hosts the game on a site of its own (app/host.js): its server, its player's name, its ways to play
  if (site.server) {
    const rooms = !site.modes || site.modes.includes('private');
    return createOnlineBackend(site.server, {
      code: (rooms && (q.get('room') || '').toUpperCase()) || null,
      period: q.get('period'),
      name: site.name,
      always: Boolean(site.modes) && !site.modes.includes('offline'),
    });
  }
  // a plain http page (this machine, the local network, the tests): online only with ?online=, never the real
  // server by default; a real site (https): the real server, never another one
  const host = protocol === 'http:' ? q.get('online') : ONLINE_HOST;
  const period = q.get('period');
  if (!host || q.has('offline') || !/^[a-z0-9.-]+(:\d{1,5})?$/i.test(host)) return createLocalBackend({ period });
  return createOnlineBackend(host.toLowerCase(), { code: (q.get('room') || '').toUpperCase() || null, period });
}
