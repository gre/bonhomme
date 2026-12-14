/*
 * Bonhomme: a snowman runner. https://github.com/gre/bonhomme
 * Copyright (C) 2014-2026 @greweb
 *
 * This program is free software: you can redistribute it and/or modify it under the terms of the
 * GNU General Public License as published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version. See LICENSE.
 */

// The Worker: no state. CORS, the read routes /api/* (with a short HTTP cache, to spare requests to the
// Durable Objects) and the rooms' WebSockets (/parties/room/<name>, routed by partyserver).
import { routePartykitRequest } from 'partyserver';
import { stub } from './stub.js';
import { villageOf, validKey, joinable } from '../../game/src/local/period.js';
import { parseRoom, CODE_RE, KEEP_MS, FINAL_MS } from '../../game/src/backend/protocol.js';

export { Room } from './room.js';
export { Hour } from './hour.js';

/** Origins allowed: the game on GitHub Pages, on xmasxp.com, its previews on Netlify (preprod:
 * https://<deploy>--xmasxp2026.netlify.app) and any local server (this machine or the local network's: a phone
 * on the same wifi). */
export function allowedOrigin(origin) {
  if (!origin) return false;
  return (
    origin === 'https://gre.github.io' ||
    origin === 'https://xmasxp.com' ||
    /^https:\/\/[a-z0-9-]+--xmasxp2026\.netlify\.app$/.test(origin) ||
    /^http:\/\/(localhost|127\.0\.0\.1|192\.168\.\d{1,3}\.\d{1,3}|10\.\d{1,3}\.\d{1,3}\.\d{1,3}|172\.(1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3})(:\d{1,5})?$/.test(
      origin,
    )
  );
}

function cors(origin) {
  const h = { Vary: 'Origin' };
  if (allowedOrigin(origin))
    Object.assign(h, { 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Methods': 'GET, OPTIONS', 'Access-Control-Max-Age': '86400' });
  return h;
}

const json = (body, origin, { status = 200, maxAge = 0 } = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': maxAge ? `public, max-age=${maxAge}` : 'no-store', ...cors(origin) },
  });

/** A period's key the server answers for (a day YYYYMMDD or an hour YYYYMMDDHH): a real one, from 48 h after
 *  its end to the next one. */
export function knownKey(key, now) {
  if (!validKey(key)) return false;
  const v = villageOf(key);
  return v.start <= now + (v.end - v.start) && v.end + KEEP_MS > now;
}
/** How long the edge keeps a period's ranking (s): 5 while runs can still come in; 10 min once its ranking is
 *  final (FINAL_MS): the podium of the period before, which every player of an empty village reads, no longer
 *  changes (but a ban, env.BANNED, shows within 10 min). */
export const boardMaxAge = (key, now) => (now > villageOf(key).end + FINAL_MS ? 600 : 5);
/** A period one can join now: the current one, or one just before or after (local/period.js joinable). */
const joinableKey = (key, now) => knownKey(key, now) && joinable(key, now);

/** The version a cached body answers `?v=` with: a ranking's rev, an echo's score. */
const versionOf = (b) => (b ? (b.rev ?? b.score ?? 0) : 0);

/** A cached read: the Worker answers from the cache for `maxAge` seconds. */
async function cached(request, ctx, maxAge, make) {
  const cache = caches.default;
  const url = new URL(request.url);
  // ?v=<n>: the client knows of a newer version (the room said the ranking changed: its rev; a new record:
  // its score). An older cached copy is read again from the Hour, but at most once a second: a made-up `v`
  // cannot send every request to the Durable Object.
  const v = Number(url.searchParams.get('v'));
  const keyReq = new Request(url.origin + url.pathname, { method: 'GET' });
  let res = await cache.match(keyReq);
  const stale = res && v > Number(res.headers.get('X-V') || 0) && Date.now() - Number(res.headers.get('X-At') || 0) > 1000;
  if (!res || stale) {
    const body = await make();
    res = new Response(body == null ? 'null' : JSON.stringify(body), {
      headers: {
        'Content-Type': 'application/json',
        'Cache-Control': `public, max-age=${maxAge}`,
        'X-V': String(versionOf(body)),
        'X-At': String(Date.now()),
      },
    });
    ctx.waitUntil(cache.put(keyReq, res.clone()));
  }
  const out = new Response(res.body, res);
  for (const [k, v] of Object.entries(cors(request.headers.get('Origin')))) out.headers.set(k, v);
  return out;
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const origin = request.headers.get('Origin');
    const now = Date.now();
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors(origin) });

    if (url.pathname.startsWith('/parties/')) {
      return (
        (await routePartykitRequest(request, env, {
          onBeforeConnect: (req, { party, name }) => {
            if (party !== 'room' || !parseRoom(name)) return new Response('Not found', { status: 404 });
            if (!allowedOrigin(req.headers.get('Origin'))) return new Response('Forbidden', { status: 403 });
          },
          // the rooms take nothing but WebSockets
          onBeforeRequest: () => new Response('Not found', { status: 404 }),
        })) || new Response('Not found', { status: 404 })
      );
    }
    if (request.method !== 'GET' && !(env.BENCH === '1' && url.pathname === '/api/bench')) return json({ error: 'method' }, origin, { status: 405 });

    if (url.pathname === '/api/time') return json({ now }, origin);

    if (url.pathname === '/api/join') {
      const key = url.searchParams.get('key') || '';
      const code = url.searchParams.get('code');
      if (!joinableKey(key, now) || (code && !CODE_RE.test(code))) return json({ error: 'key' }, origin, { status: 400 });
      const room = await stub(env.Hour, key).join(code || null);
      return json({ room }, origin);
    }

    const m = /^\/api\/hour\/(\d{8}|\d{10})(\/echo)?$/.exec(url.pathname);
    if (m) {
      const [, key, echo] = m;
      if (!knownKey(key, now)) return json({ error: 'key' }, origin, { status: 404 });
      const hour = () => stub(env.Hour, key);
      if (echo) return cached(request, ctx, 30, async () => (await hour()).echo());
      return cached(request, ctx, boardMaxAge(key, now), async () => (await hour()).snapshot());
    }

    if (url.pathname === '/api/bench' && env.BENCH === '1' && request.method === 'POST') {
      const f = await request.json();
      return json(await stub(env.Hour, 'bench').bench(f), origin);
    }
    return json({ error: 'not found' }, origin, { status: 404 });
  },
};
