/*
 * Bonhomme: a snowman runner. https://github.com/gre/bonhomme
 * Copyright (C) 2014-2026 @greweb
 *
 * This program is free software: you can redistribute it and/or modify it under the terms of the
 * GNU General Public License as published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version. See LICENSE.
 */

// What the read routes (/api/*) of every host agree on: which periods the server answers for, and how long a
// ranking may be cached.
import { villageOf, validKey, joinable } from '../../../game/src/local/period.js';
import { KEEP_MS, FINAL_MS } from '../../../game/src/backend/protocol.js';

/** A period's key the server answers for (a day YYYYMMDD or an hour YYYYMMDDHH): a real one, from 48 h after
 *  its end to the next one. */
export function knownKey(key, now) {
  if (!validKey(key)) return false;
  const v = villageOf(key);
  return v.start <= now + (v.end - v.start) && v.end + KEEP_MS > now;
}
/** How long a cache keeps a period's ranking (s): 5 while runs can still come in; 10 min once its ranking is
 *  final (FINAL_MS): the podium of the period before, which every player of an empty village reads, no longer
 *  changes (but a ban, env.BANNED, shows within 10 min). */
export const boardMaxAge = (key, now) => (now > villageOf(key).end + FINAL_MS ? 600 : 5);
/** A period one can join now: the current one, or one just before or after (local/period.js joinable). */
export const joinableKey = (key, now) => knownKey(key, now) && joinable(key, now);
/** /api/hour/<key>[/echo | /echoes] → { key, echo, echoes } or null. */
export function hourRoute(pathname) {
  const m = /^\/api\/hour\/(\d{8}|\d{10})(\/echo|\/echoes)?$/.exec(pathname);
  return m ? { key: m[1], echo: m[2] === '/echo', echoes: m[2] === '/echoes' } : null;
}

/** Origins allowed: the game on GitHub Pages, on xmasxp.com, its previews on Netlify (preprod:
 * https://<deploy>--xmasxp2026.netlify.app), master's staging on Cloudflare Pages (bonhomme-staging.pages.dev and
 * its <deploy>.bonhomme-staging.pages.dev, docs/RELEASING.md) and any local server (this machine or the local
 * network's: a phone on the same wifi). */
export function allowedOrigin(origin) {
  if (!origin) return false;
  return (
    origin === 'https://gre.github.io' ||
    origin === 'https://xmasxp.com' ||
    /^https:\/\/[a-z0-9-]+--xmasxp2026\.netlify\.app$/.test(origin) ||
    /^https:\/\/([a-z0-9-]+\.)?bonhomme-staging\.pages\.dev$/.test(origin) ||
    /^http:\/\/(localhost|127\.0\.0\.1|192\.168\.\d{1,3}\.\d{1,3}|10\.\d{1,3}\.\d{1,3}\.\d{1,3}|172\.(1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3})(:\d{1,5})?$/.test(
      origin,
    )
  );
}
