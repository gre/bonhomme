/*
 * Bonhomme: a snowman runner. https://github.com/gre/bonhomme
 * Copyright (C) 2014-2026 @greweb
 *
 * This program is free software: you can redistribute it and/or modify it under the terms of the
 * GNU General Public License as published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version. See LICENSE.
 */

// The online server in a Node process: the same Room and Hour as the Worker (src/core), on plain objects. One
// SQLite file per period in `dir`, deleted 48 h after its end; rooms live while they have a socket. It opens
// no port: the process that embeds it hands it requests and WebSockets (serve.js is the smallest such process).
//
//   const host = createHost({ open: betterSqlite(Database), dir: '/data/bonhomme' });
//   host.api('GET', new URL(request.url), origin)   → { status, headers, body } for /api/*
//   host.connect(ws, roomName, url.searchParams)    a WebSocket of /parties/room/<roomName> (the `ws` package's, or alike)
//
// Options:
//   open           (file) → { sql, close }: node/sqlite.js
//   dir            where the periods' files go
//   env            { BANNED, TEST, BENCH } as the Worker's vars
//   allowedOrigin  (origin) → boolean, for the CORS headers of api() (default: none, the same site only)
//   thread         true: runs are replayed on a thread of their own (verify-worker.js)
//   onRun          ({ key, player, name, runId, score, ticks, x, y, at }) after each verified run (a new best of
//                  its player in the period)
//   ghosts         how many of the period's best runs keep their trace, one per player (default 1: the echo of
//                  the best run). More: /api/hour/<key>/echoes gives them, and the game shows each as a ghost
//   fixedNames     true: the embedding process names the players (connect's `who`), the game cannot rename them
// A process with accounts of its own passes `who` to connect(): { player: its id for him (any string), name }.
// The player's secret id and name of the query are then ignored, and onRun gets `player` back as it was given.
import fs from 'node:fs';
import path from 'node:path';
import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import { Worker } from 'node:worker_threads';
import { HourCore } from '../src/core/hour.js';
import { RoomCore } from '../src/core/room.js';
import { knownKey, boardMaxAge, joinableKey, hourRoute } from '../src/core/api.js';
import { parseRoom, CODE_RE } from '../../game/src/backend/protocol.js';

const HOUR_METHODS = ['info', 'join', 'setCount', 'ticket', 'end', 'rename', 'snapshot', 'echo', 'echoes', 'mismatches', 'bench', 'setSkew', 'onAlarm'];
const SWEEP_MS = 30 * 60_000;
const PING_MS = 30_000;
const sha256 = (s) => createHash('sha256').update(s).digest('hex');

export function createHost({ open, dir, env = {}, allowedOrigin = () => false, thread = false, onRun = null, fixedNames = false, ghosts = 1 }) {
  fs.mkdirSync(dir, { recursive: true });
  const hours = new Map(); // key → { api, close }
  const rooms = new Map(); // name → { core, conns }
  const accounts = new Map(); // the hash a Room knows a player by → the embedding process's id for him
  let closed = false;
  // The players the embedding process names (`who`) get their id from this secret, kept beside the periods'
  // files (the same player across restarts): an id nobody can make up from an account's name.
  let secret = null;
  function accountPid(player) {
    if (!secret) {
      const file = path.join(dir, 'secret');
      try {
        secret = fs.readFileSync(file, 'utf8').trim();
      } catch {}
      if (!/^[0-9a-f]{64}$/.test(secret || '')) {
        secret = randomBytes(32).toString('hex');
        fs.writeFileSync(file, secret, { mode: 0o600 });
      }
    }
    return createHmac('sha256', secret).update(String(player)).digest('hex').slice(0, 32);
  }

  // ── replays on a thread ──────────────────────────────────────────────────
  let worker = null;
  let seq = 0;
  const waiting = new Map();
  function verifyInThread(run, opt) {
    if (!worker) {
      const w = (worker = new Worker(new URL('./verify-worker.js', import.meta.url)));
      worker.unref();
      worker.on('message', ({ id, result }) => (waiting.get(id)?.(result), waiting.delete(id)));
      const lost = (err) => {
        if (worker !== w) return; // (its error, then its exit: once; a newer thread is not this one's to end)
        console.error('replay thread', err);
        worker = null;
        for (const done of waiting.values()) done({ ok: false, why: 'length' });
        waiting.clear();
      };
      worker.on('error', lost);
      worker.on('exit', (code) => code && lost(new Error(`exit ${code}`)));
    }
    return new Promise((done) => {
      waiting.set(++seq, done);
      worker.postMessage({ id: seq, run, opt });
    });
  }

  // ── periods ──────────────────────────────────────────────────────────────
  const fileOf = (key) => path.join(dir, `${key}.db`);
  const remove = (key) => ['', '-wal', '-shm'].forEach((x) => fs.rmSync(fileOf(key) + x, { force: true }));

  /** The Hour of a period: its methods, called one at a time (as a Durable Object's are). */
  function hourOf(key) {
    let h = hours.get(key);
    if (h) return h.api;
    const db = open(fileOf(key));
    let shut = false;
    const close = () => {
      shut = true;
      hours.delete(key);
      try {
        db.close();
      } catch {}
    };
    const core = new HourCore({
      key,
      sql: (q, ...args) => (shut ? [] : db.sql(q, ...args)), // (a timer of the Hour after its file is closed: nothing)
      setAlarm() {}, // the sweep below does it: a timer would not survive a restart
      deleteAll: () => (close(), remove(key)),
      room: roomApi,
      env,
      ghosts,
      verify: thread ? verifyInThread : undefined,
      onRun: onRun && ((run) => onRun({ ...run, player: accounts.get(run.player) ?? run.player })),
    });
    let tail = Promise.resolve();
    const api = {};
    for (const m of HOUR_METHODS)
      api[m] = (...args) => {
        const p = tail.then(() => core[m](...args));
        tail = p.catch(() => {});
        return p;
      };
    hours.set(key, (h = { api, close }));
    return api;
  }

  /** Periods over for 48 h: dropped (the open ones, and the files of a process before this one). */
  function sweep(now = Date.now()) {
    for (const [key, h] of hours) if (!knownKey(key, now)) h.api.onAlarm().catch((err) => console.error('purge', key, err));
    for (const f of fs.readdirSync(dir)) {
      const key = /^(\d{8}|\d{10})\.db$/.exec(f)?.[1];
      if (key && !hours.has(key) && !knownKey(key, now)) remove(key);
    }
  }
  sweep();
  const sweeper = setInterval(sweep, SWEEP_MS);
  sweeper.unref();

  // ── rooms ────────────────────────────────────────────────────────────────
  function roomOf(name) {
    let r = rooms.get(name);
    if (r) return r;
    const conns = new Set();
    const core = new RoomCore({
      name,
      connections: () => conns,
      broadcast: (text, except = []) => {
        for (const c of conns) if (!except.includes(c.id)) c.send(text);
      },
      hour: hourOf,
      env,
      fixedNames,
    });
    rooms.set(name, (r = { core, conns }));
    return r;
  }
  /** What an Hour asks of a room (one without sockets is not kept: nobody in it). */
  const roomApi = (name) => {
    const r = rooms.get(name);
    return { headcount: () => (r ? r.core.headcount() : 0), bump: (rev) => r?.core.bump(rev) };
  };

  /**
   * A WebSocket of a room, already accepted (the caller refuses a bad room name or origin before the upgrade).
   * @param ws a `ws` WebSocket (send, close, on('message' | 'close' | 'error'))
   * @param {string} name the room's name (protocol.js parseRoom)
   * @param {URLSearchParams} query the connection's query: pid, name, skin, rules, build
   * @param {{ player: string, name: string } | null} [who] the player, when the embedding process knows him
   */
  function connect(ws, name, query, who = null) {
    if (closed || !parseRoom(name)) return ws.close(1008, 'room');
    const q = new URLSearchParams(query);
    if (who) {
      const pid = accountPid(who.player);
      accounts.set(sha256(pid), who.player);
      q.set('pid', pid);
      q.set('name', String(who.name ?? ''));
    }
    const r = roomOf(name);
    const conn = {
      id: randomUUID(),
      state: null,
      setState(s) {
        this.state = s;
      },
      send(text) {
        try {
          if (ws.readyState === 1) ws.send(text);
        } catch {}
      },
      close(code, why) {
        try {
          ws.close(code, why);
        } catch {}
      },
    };
    r.conns.add(conn);
    const run = (what, p) => Promise.resolve(p).catch((err) => console.error(what, name, err));
    ws.on('message', (data, binary) => closed || run('message', r.core.onMessage(conn, binary ? data : String(data))));
    // a player who vanished without a word (a phone out of network) leaves the room: no pong for a ping, gone
    let alive = true;
    ws.on('pong', () => (alive = true));
    const pinger = setInterval(() => {
      if (!alive) return ws.terminate?.();
      alive = false;
      try {
        ws.ping?.();
      } catch {}
    }, PING_MS);
    pinger.unref();
    let gone = false;
    const leave = async () => {
      if (gone) return;
      gone = true;
      clearInterval(pinger);
      r.conns.delete(conn); // before onClose: the room counts who is left
      // (stopping: the files are closing; the next process's Hours ask a room they have not heard from)
      if (!closed) await run('close', r.core.onClose(conn));
      if (!r.conns.size && rooms.get(name) === r) rooms.delete(name);
    };
    ws.on('close', leave);
    ws.on('error', leave);
    run('connect', r.core.onConnect(conn, `http://host/?${q}`));
  }

  // ── read routes ──────────────────────────────────────────────────────────
  /**
   * /api/* (the path as the game asks it, whatever the caller mounts it under).
   * @param {string} method
   * @param {URL} url
   * @param {string | null} [origin] the request's Origin header
   * @returns {Promise<{ status: number, headers: Record<string, string>, body: string }>}
   */
  async function api(method, url, origin = null) {
    const now = Date.now();
    const cors = { Vary: 'Origin' };
    if (origin && allowedOrigin(origin))
      Object.assign(cors, { 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Methods': 'GET, OPTIONS', 'Access-Control-Max-Age': '86400' });
    const json = (body, { status = 200, maxAge = 0 } = {}) => ({
      status,
      headers: { 'Content-Type': 'application/json', 'Cache-Control': maxAge ? `public, max-age=${maxAge}` : 'no-store', ...cors },
      body: JSON.stringify(body ?? null),
    });
    if (closed) return json({ error: 'closed' }, { status: 503 });
    if (method === 'OPTIONS') return { status: 204, headers: cors, body: '' };
    if (method !== 'GET') return json({ error: 'method' }, { status: 405 });
    if (url.pathname === '/api/time') return json({ now });
    if (url.pathname === '/api/join') {
      const key = url.searchParams.get('key') || '';
      const code = url.searchParams.get('code');
      if (!joinableKey(key, now) || (code && !CODE_RE.test(code))) return json({ error: 'key' }, { status: 400 });
      return json({ room: await hourOf(key).join(code || null) });
    }
    const m = hourRoute(url.pathname);
    if (m) {
      if (!knownKey(m.key, now)) return json({ error: 'key' }, { status: 404 });
      if (m.echo) return json(await hourOf(m.key).echo(), { maxAge: 30 });
      if (m.echoes) return ghosts > 1 ? json(await hourOf(m.key).echoes(), { maxAge: 30 }) : json({ error: 'key' }, { status: 404 });
      return json(await hourOf(m.key).snapshot(), { maxAge: boardMaxAge(m.key, now) });
    }
    return json({ error: 'not found' }, { status: 404 });
  }

  /** Stops: sockets closed, files closed (kept: the next process reads them again). */
  async function close() {
    closed = true;
    clearInterval(sweeper);
    for (const r of rooms.values()) for (const c of r.conns) c.close(1001, 'closing');
    for (const h of [...hours.values()]) h.close();
    await worker?.terminate();
  }

  return { api, connect, close, sweep, hour: hourOf };
}
