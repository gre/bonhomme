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
import { parseRoom, CODE_RE } from '../../game/src/backend/protocol.js';
import { knownKey, boardMaxAge, joinableKey, hourRoute, allowedOrigin } from './core/api.js';

export { knownKey, boardMaxAge, allowedOrigin };

export { Room } from './room.js';
export { Hour } from './hour.js';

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

    const m = hourRoute(url.pathname);
    if (m) {
      const { key, echo } = m;
      if (!knownKey(key, now) || m.echoes) return json({ error: 'key' }, origin, { status: 404 }); // (echoes: a host that keeps several ghosts)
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
