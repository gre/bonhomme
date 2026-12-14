/*
 * Bonhomme: a snowman runner. https://github.com/gre/bonhomme
 * Copyright (C) 2014-2026 @greweb
 *
 * This program is free software: you can redistribute it and/or modify it under the terms of the
 * GNU General Public License as published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version. See LICENSE.
 */

// The wire of the online backend: one native WebSocket to the room (reconnected after 1 s, 2 s, 4 s… up to
// 15 s), the server's clock (an NTP-like exchange: the sample with the smallest round trip wins), and the
// read routes (/api/*). Nothing here knows the game; online.js does.

const SYNC_SAMPLES = 6;
const BACKOFF_MIN = 1000;
const BACKOFF_MAX = 15_000;
const FETCH_TIMEOUT = 6000;

/** http(s)/ws(s) base URLs of a host: plain for this machine and the local network's, secure for anything else. */
export function urls(host) {
  const local = /^(localhost|127\.0\.0\.1|192\.168\.\d+\.\d+|10\.\d+\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+)(:\d+)?$/.test(host);
  return { http: `${local ? 'http' : 'https'}://${host}`, ws: `${local ? 'ws' : 'wss'}://${host}` };
}

/**
 * The same of a server a host page names by its two bases (app/host.js `server`): `http` for the read routes,
 * `rooms` for the rooms' WebSockets, each a full URL or a path of this site.
 * @returns {{ http: string, rooms: string }} without a trailing slash
 */
export function serverUrls({ http, rooms }, loc = globalThis.location) {
  const trim = (s) => s.replace(/\/+$/, '');
  const ws = rooms.startsWith('/') ? `${loc.protocol === 'https:' ? 'wss' : 'ws'}://${loc.host}${rooms}` : rooms;
  return { http: trim(http), rooms: trim(ws) };
}

/** GET a JSON route; null on any failure (the game never waits on the network). */
export async function getJSON(url) {
  const ac = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = ac && setTimeout(() => ac.abort(), FETCH_TIMEOUT);
  try {
    const res = await fetch(url, { signal: ac?.signal, cache: 'no-store' });
    if (!res.ok) return { error: res.status };
    return await res.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * A connection that comes back by itself.
 * @param {{ url: () => Promise<string|null>, onMessage: (m: any[]) => void, onOpen?: () => void, onClose?: (code: number, failures: number) => void }} o
 *   url: the room's WebSocket URL, asked again before each attempt (null: no room now, try later)
 */
export function createSocket({ url, onMessage, onOpen, onClose }) {
  let ws = null;
  let stopped = false;
  let failures = 0;
  let timer = 0;
  let opened = false;
  let attempt = 0; // a restart while url() is awaited: that older answer is dropped

  const retry = (ms = Math.min(BACKOFF_MAX, BACKOFF_MIN * 2 ** Math.max(0, failures - 1))) => {
    clearTimeout(timer);
    if (!stopped) timer = setTimeout(open, ms);
  };

  async function open() {
    if (stopped || ws) return;
    const a = ++attempt;
    const u = await url().catch(() => null);
    if (stopped || ws || a !== attempt) return;
    if (!u) {
      failures++;
      onClose?.(0, failures);
      return retry();
    }
    let s;
    try {
      s = new WebSocket(u);
    } catch {
      failures++;
      return retry();
    }
    ws = s;
    opened = false;
    s.onopen = () => {
      opened = true;
      failures = 0;
      onOpen?.();
    };
    s.onmessage = (e) => {
      if (ws !== s) return; // an old socket, closing (a restart): its last words are not for us
      let m;
      try {
        m = JSON.parse(e.data);
      } catch {
        return;
      }
      if (Array.isArray(m)) onMessage(m);
    };
    s.onclose = (e) => {
      if (ws !== s) return;
      ws = null;
      if (!opened) failures++;
      onClose?.(e.code, failures);
      // refused (stale rules, banned…), or replaced by another tab: not again by itself (the caller decides)
      if (e.code === 4003 || e.code === 4002) return;
      retry();
    };
    s.onerror = () => {};
  }

  return {
    start() {
      stopped = false;
      failures = 0;
      open();
    },
    /** Closes and opens again at once (another room). */
    restart() {
      const s = ws;
      ws = null;
      failures = 0;
      try {
        s?.close(1000, 'moving');
      } catch {}
      clearTimeout(timer);
      if (!stopped) open();
    },
    stop() {
      stopped = true;
      clearTimeout(timer);
      const s = ws;
      ws = null;
      try {
        s?.close(1000, 'bye');
      } catch {}
    },
    send(m) {
      if (ws?.readyState !== 1) return false;
      try {
        ws.send(JSON.stringify(m));
        return true;
      } catch {
        return false;
      }
    },
    get open() {
      return ws?.readyState === 1;
    },
    get failures() {
      return failures;
    },
  };
}

/**
 * The server's clock from ['t', t0] / ['t', t0, now] exchanges: of SYNC_SAMPLES samples, the one with the
 * smallest round trip (its error is at most rtt / 2). now() = base + performance.now(): monotonic.
 */
export function createClock(perf = () => performance.now()) {
  let base = null; // server ms − performance ms
  let best = Infinity;
  let pending = 0;
  return {
    /** Starts a round of samples; `send(t0)` sends one ['t', t0]. */
    start(send) {
      best = Infinity;
      pending = SYNC_SAMPLES;
      send(perf());
    },
    /** A ['t', t0, now] came back; returns true if another sample should be sent. */
    sample(t0, now, send) {
      const t1 = perf();
      const rtt = t1 - t0;
      if (rtt >= 0 && rtt < best) {
        best = rtt;
        base = now + rtt / 2 - t1;
      }
      if (--pending > 0) {
        send(perf());
        return true;
      }
      return false;
    },
    get synced() {
      return base != null;
    },
    now: () => (base == null ? Date.now() : base + perf()),
  };
}
