/*
 * Bonhomme: a snowman runner. https://github.com/gre/bonhomme
 * Copyright (C) 2014-2026 @greweb
 *
 * This program is free software: you can redistribute it and/or modify it under the terms of the
 * GNU General Public License as published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version. See LICENSE.
 */

// Hour: the truth of one village of a period (named by its key: YYYYMMDD for a day, YYYYMMDDHH for an hour;
// « hour » below means either). Run tickets, the replay of runs (the only place the sim runs on the server),
// the ranking of the period, the carrots, the public echo and the directory of its rooms. Everything sits in
// its SQLite, thrown away 48 h after the end of the period. Rooms and the routes call it; it has no socket of
// its own.
//
// This class knows no platform. What runs it (a Durable Object: ../hour.js; a Node process: ../../node) gives
// it a host, and calls its methods one at a time:
//   @typedef {object} HourHost
//   @property {string} key                      the period's key
//   @property {(q: string, ...args: any[]) => any[]} sql   its own SQLite: the rows of a statement (blobs are
//                                               ArrayBuffers both ways; a string of several statements, no args)
//   @property {(ms: number) => any} setAlarm    onAlarm() is called at that time
//   @property {() => any} deleteAll             everything kept is dropped
//   @property {(name: string) => any} room      a room of the period: { headcount(), bump(rev) }
//   @property {{ BANNED?: string, TEST?: string, BENCH?: string }} env
//   @property {number} [ghosts]                 the best runs of the period whose trace is kept, one per player
//                                               (default 1: the echo of the best run alone)
//   @property {(run: object, opt: object) => any} [verify]   replays a run in place of verifyRun (may be async)
//   @property {(run: { key, player, name, runId, score, ticks, x, y, at }) => void} [onRun]   after each verified run
import { RULES, TICK_MS, TRACK_EVERY, MAX_TICKS, W } from '../../../game/src/sim/sim.js';
import { villageOf } from '../../../game/src/local/period.js';
import {
  ROOM_FILL,
  START_SLACK,
  END_EARLY_MS,
  END_LATE_MS,
  END_GRACE_MS,
  TOP_N,
  CARROTS_N,
  RUNS_KEPT,
  KEEP_MS,
  publicRoom,
  privateRoom,
  CODE_RE,
} from '../../../game/src/backend/protocol.js';
import { verifyRun } from '../verify.js';

/** Runs whose inputs are kept after a mismatch, to be replayed by hand. */
const KEEP_MISMATCH = 20;
/** A player starts at most one run in this long (a ticket each). */
const TICKET_EVERY_MS = 2000;
/** A room counted full and not heard from for this long is asked its players again (join). */
const CHECK_MS = 30_000;
/** Other rooms are told the ranking changed at most this often. */
const NOTIFY_EVERY_MS = 1000;
/** The lowest a carrot can be (y grows downwards; the start line is near 330). */
const START_Y_MAX = 400;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS tickets (
  run_id TEXT PRIMARY KEY, player TEXT NOT NULL, start_tick INTEGER NOT NULL, rules INTEGER NOT NULL,
  at INTEGER NOT NULL, used INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS tickets_player ON tickets (player, at);
CREATE TABLE IF NOT EXISTS runs (
  run_id TEXT PRIMARY KEY, player TEXT NOT NULL, name TEXT NOT NULL, score INTEGER NOT NULL,
  x INTEGER NOT NULL, y INTEGER NOT NULL, ticks INTEGER NOT NULL, at INTEGER NOT NULL, status TEXT NOT NULL,
  skin TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS runs_rank ON runs (status, score DESC);
CREATE INDEX IF NOT EXISTS runs_at ON runs (at DESC);
CREATE INDEX IF NOT EXISTS runs_player ON runs (player, at DESC);
CREATE TABLE IF NOT EXISTS echo (
  id INTEGER PRIMARY KEY CHECK (id = 1), run_id TEXT NOT NULL, score INTEGER NOT NULL, every INTEGER NOT NULL,
  name TEXT NOT NULL, track BLOB NOT NULL
);
CREATE TABLE IF NOT EXISTS traces (
  player TEXT PRIMARY KEY, run_id TEXT NOT NULL, score INTEGER NOT NULL, every INTEGER NOT NULL, name TEXT NOT NULL,
  track BLOB NOT NULL
);
CREATE TABLE IF NOT EXISTS rooms (name TEXT PRIMARY KEY, shard INTEGER, players INTEGER NOT NULL, at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL);
`;

export class HourCore {
  /** @param {HourHost} host what runs this period: see the top of this file */
  constructor(host) {
    this.host = host;
  }

  #ready = false;
  /** Clock offset (tests only: env.TEST). */
  #skew = 0;

  now() {
    return Date.now() + this.#skew;
  }

  get #ghosts() {
    return Math.max(1, Math.min(TOP_N, Math.floor(this.host.ghosts) || 1));
  }

  get key() {
    return this.host.key;
  }

  /** A room of this period, to call (a failure there is a rejected promise here). */
  async #room(name) {
    return this.host.room(name);
  }

  #sql(q, ...args) {
    return this.host.sql(q, ...args);
  }

  #meta(k, fallback = null) {
    const r = this.#sql('SELECT v FROM meta WHERE k = ?', k)[0];
    return r ? r.v : fallback;
  }

  #setMeta(k, v) {
    this.#sql('INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v', k, String(v));
  }

  /** Tables, the rules of the hour (frozen at creation), the purge alarm. */
  async #init() {
    if (this.#ready) return;
    this.#sql(SCHEMA);
    // an hour created by an older version (a deploy during the hour): its runs get the newer columns
    if (!this.#sql('PRAGMA table_info(runs)').some((c) => c.name === 'skin')) this.#sql("ALTER TABLE runs ADD COLUMN skin TEXT NOT NULL DEFAULT ''");
    if (this.#meta('rules') == null) {
      this.#setMeta('rules', RULES);
      this.#setMeta('rev', 0);
      await this.host.setAlarm(villageOf(this.key).end + KEEP_MS);
    }
    this.#ready = true;
  }

  async onAlarm() {
    await this.host.deleteAll();
    this.#reads.clear();
    this.#ready = false;
  }

  // ── tests ────────────────────────────────────────────────────────────────
  /** Moves this hour's clock (tests only). */
  setSkew(ms) {
    if (this.host.env.TEST !== '1') throw new Error('tests only');
    this.#skew = ms;
  }

  // ── rooms ────────────────────────────────────────────────────────────────
  /** { rules, rev } of the hour. */
  async info() {
    await this.#init();
    return { rules: +this.#meta('rules'), rev: +this.#meta('rev', 0) };
  }

  /** The room to join: the private room of `code`, or the first public shard under ROOM_FILL players. */
  async join(code) {
    await this.#init();
    const at = this.now();
    if (code) {
      if (!CODE_RE.test(code)) return null;
      return privateRoom(this.key, code); // listed by its first connection (setCount): asking costs nothing
    }
    // a room's count comes from the room itself, at each connection and each leave; but a room stopped without
    // its onClose (a crash, a deploy: Cloudflare restarts the Durable Objects) keeps its last count, and a room
    // seen full would never be joined again, so never corrected: a full one not heard from lately is asked
    // again, first (at most once per CHECK_MS each)
    const stale = this.#sql('SELECT name FROM rooms WHERE shard IS NOT NULL AND players >= ? AND at < ? ORDER BY shard', ROOM_FILL, at - CHECK_MS).map(
      (r) => r.name,
    );
    if (stale.length) {
      // claimed before asking (other joins come in during the calls: they don't ask again), asked together, and a
      // count the room sent meanwhile (a later `at`) is kept over the answer
      this.#sql('UPDATE rooms SET at = ? WHERE name IN (SELECT value FROM json_each(?))', at, JSON.stringify(stale));
      const counts = await Promise.all(
        stale.map((name) =>
          this.#room(name)
            .then((r) => r.headcount())
            .catch(() => null),
        ),
      );
      stale.forEach((name, i) => counts[i] != null && this.#sql('UPDATE rooms SET players = ? WHERE name = ? AND at = ?', counts[i], name, at));
    }
    const open = this.#sql('SELECT shard FROM rooms WHERE shard IS NOT NULL AND players < ? ORDER BY shard LIMIT 1', ROOM_FILL)[0];
    if (open) return publicRoom(this.key, open.shard);
    const n = (this.#sql('SELECT MAX(shard) AS m FROM rooms')[0]?.m ?? -1) + 1;
    this.#sql('INSERT INTO rooms (name, shard, players, at) VALUES (?, ?, 0, ?)', publicRoom(this.key, n), n, at);
    return publicRoom(this.key, n);
  }

  /** A room tells how many players it has now. */
  async setCount(room, n, shard = null) {
    await this.#init();
    this.#sql(
      'INSERT INTO rooms (name, shard, players, at) VALUES (?, ?, ?, ?) ON CONFLICT (name) DO UPDATE SET players = excluded.players, at = excluded.at',
      room,
      shard,
      n,
      this.now(),
    );
  }

  // ── runs ─────────────────────────────────────────────────────────────────
  /** A run starts: its ticket, if it starts now on the world clock. One open ticket per player. */
  async ticket(player, runId, startTick, at = null) {
    await this.#init();
    if (typeof runId !== 'string' || runId.length > 64 || !Number.isInteger(startTick)) return { ok: false, why: 'bad' };
    const v = villageOf(this.key);
    const now = at ?? this.now(); // when the room received it: a queue here must not make it late
    const last = this.#sql('SELECT MAX(at) AS a FROM tickets WHERE player = ?', player)[0]?.a;
    if (last != null && now - last < TICKET_EVERY_MS) return { ok: false, why: 'rate' };
    if (now > v.end) return { ok: false, why: 'hour' };
    if (Math.abs(startTick - (now - v.epoch) / TICK_MS) > START_SLACK) return { ok: false, why: 'clock' };
    this.#sql('DELETE FROM tickets WHERE player = ? AND used = 0', player);
    this.#sql(
      'INSERT INTO tickets (run_id, player, start_tick, rules, at) VALUES (?, ?, ?, ?, ?) ON CONFLICT (run_id) DO NOTHING',
      runId,
      player,
      startTick,
      +this.#meta('rules'),
      now,
    );
    return { ok: true };
  }

  #best(player) {
    return this.#sql("SELECT MAX(score) AS s FROM runs WHERE player = ? AND status = 'verified'", player)[0]?.s || 0;
  }

  #top() {
    return this.#sql(
      `WITH best AS (
         SELECT player, MAX(score) AS score, MIN(at) AS at,
           (SELECT name FROM runs r2 WHERE r2.player = runs.player ORDER BY at DESC LIMIT 1) AS name
         FROM runs WHERE status = 'verified' AND player NOT IN (SELECT value FROM json_each(?)) GROUP BY player)
       SELECT player, score, name FROM best ORDER BY score DESC, at ASC LIMIT ?`,
      this.#banned(),
      TOP_N,
    );
  }

  /** The players banned by hand (env.BANNED: hashes of pid): refused by the rooms, hidden here. */
  #banned() {
    return JSON.stringify((this.host.env.BANNED || '').split(',').filter(Boolean));
  }

  #bump() {
    this.#reads.clear(); // the snapshot and the echo change with it
    const rev = +this.#meta('rev', 0) + 1;
    this.#setMeta('rev', rev);
    return rev;
  }

  /**
   * The end of a run: checked in the order of the spec (ticket, length, real time, replay), then kept.
   * @returns {{ status: 'verified'|'unranked'|'mismatch'|'rejected', why?: string, lag?: number, score: number, rank: number, hourBest: number, rev: number, changed: boolean }}
   */
  async end(player, name, runId, { score, x, y, ticks, rle, skin = '' }, fromRoom = null, at = null) {
    await this.#init();
    const now = at ?? this.now(); // when the room received it: a queue of replays here must not make it late
    let cx = 0; // where his carrot goes (set below)
    let cy = 0;
    const done = (status, why, extra = {}) => {
      const top = this.#top();
      return {
        status,
        why,
        score,
        rank: top.findIndex((t) => t.player === player) + 1 || null, // null: outside the top
        x: cx,
        y: cy,
        hourBest: top[0]?.score || 0,
        rev: +this.#meta('rev', 0),
        changed: false,
        ...extra,
      };
    };
    if (typeof runId !== 'string' || !Number.isFinite(score) || !Number.isFinite(x) || !Number.isFinite(y)) return done('rejected', 'bad');
    if (!(score > 0)) return done('rejected', 'empty');
    const t = this.#sql('SELECT * FROM tickets WHERE run_id = ?', runId)[0];
    if (!t || t.used || t.player !== player) return done('rejected', 'ticket');
    this.#sql('UPDATE tickets SET used = 1 WHERE run_id = ?', runId);
    if (!Number.isInteger(ticks) || ticks <= 0 || ticks > MAX_TICKS || !Array.isArray(rle)) return done('rejected', 'length');
    const v = villageOf(this.key);
    const lag = now - (v.epoch + (t.start_tick + ticks) * TICK_MS);
    if (lag < -END_EARLY_MS || lag > END_LATE_MS) return done('rejected', 'time', { lag: Math.round(lag) });
    if (now > v.end + END_GRACE_MS) return done('rejected', 'over'); // the period is over (and its grace)

    // where the carrot goes: the replay's when replayed; else what he says, kept on the course near his score
    cx = Math.min(W, Math.max(0, Math.round(x)));
    cy = Math.min(START_Y_MAX, Math.max(-(score + 50) * 10, Math.round(y)));
    const keep = (status) => (
      this.#reads.clear(), // a new carrot, even unranked
      this.#sql(
        'INSERT INTO runs (run_id, player, name, score, x, y, ticks, at, status, skin) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        runId,
        player,
        name,
        Math.round(score),
        cx,
        cy,
        ticks,
        now,
        status,
        typeof skin === 'string' ? skin.slice(0, 64) : '',
      ),
      // his RUNS_KEPT best runs of the hour stay (mismatches last; at a tie, the verified one first: his
      // ranking), the others go: the base, the snapshot and
      // the carrots stay bounded, and each player is shown by his best runs
      this.#sql(
        "DELETE FROM runs WHERE player = ? AND run_id NOT IN (SELECT run_id FROM runs WHERE player = ? ORDER BY status = 'mismatch', score DESC, status = 'verified' DESC, at DESC LIMIT ?)",
        player,
        player,
        RUNS_KEPT,
      )
    );
    // only the runs that can change the ranking (the player's best of the hour) are replayed
    if (score <= this.#best(player)) {
      keep('unranked');
      return done('unranked');
    }
    // (a host may replay elsewhere, on a thread of its own: it then calls this Hour's methods one at a time)
    const r = await (this.host.verify ?? verifyRun)({ seed: v.seed, startTick: t.start_tick, rules: t.rules, rle, ticks, score }, { track: true });
    if (!r.ok) {
      if (r.why === 'length') return done('rejected', 'length');
      keep('mismatch');
      this.#setMeta(`mismatch:${runId}`, JSON.stringify({ seed: v.seed, startTick: t.start_tick, rules: t.rules, ticks, score, replayed: r.score, rle }));
      const old = this.#sql("SELECT k FROM meta WHERE k LIKE 'mismatch:%' ORDER BY rowid DESC LIMIT -1 OFFSET ?", KEEP_MISMATCH);
      for (const o of old) this.#sql('DELETE FROM meta WHERE k = ?', o.k);
      return done('mismatch', 'replay', { replayed: r.score });
    }
    const prevBest =
      this.#sql("SELECT MAX(score) AS s FROM runs WHERE status = 'verified' AND player NOT IN (SELECT value FROM json_each(?))", this.#banned())[0]?.s || 0;
    ((cx = r.x), (cy = r.y));
    keep('verified');
    if (score > prevBest && r.track) {
      const track = new Int32Array(r.track);
      this.#sql(
        'INSERT INTO echo (id, run_id, score, every, name, track) VALUES (1, ?, ?, ?, ?, ?) ON CONFLICT (id) DO UPDATE SET run_id = excluded.run_id, score = excluded.score, every = excluded.every, name = excluded.name, track = excluded.track',
        runId,
        score,
        TRACK_EVERY,
        name,
        track.buffer,
      );
    }
    // a host that shows more ghosts than the best run's: this player's best trace, among the top ones
    if (this.#ghosts > 1 && r.track) {
      this.#sql(
        'INSERT INTO traces (player, run_id, score, every, name, track) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (player) DO UPDATE SET run_id = excluded.run_id, score = excluded.score, every = excluded.every, name = excluded.name, track = excluded.track',
        player,
        runId,
        Math.round(score),
        TRACK_EVERY,
        name,
        new Int32Array(r.track).buffer,
      );
      // (a banned player keeps no place among them; equal scores: the first one in)
      this.#sql(
        'DELETE FROM traces WHERE player NOT IN (SELECT player FROM traces WHERE player NOT IN (SELECT value FROM json_each(?)) ORDER BY score DESC, rowid ASC LIMIT ?)',
        this.#banned(),
        this.#ghosts,
      );
    }
    const rev = this.#bump();
    await this.#notify(rev, fromRoom);
    try {
      // the host's own records (a new best of the period for this player, replayed)
      this.host.onRun?.({ key: this.key, player, name, runId, score: Math.round(score), ticks, x: cx, y: cy, at: now });
    } catch (err) {
      console.error('onRun', err);
    }
    return done('verified', undefined, { rev, changed: true });
  }

  /** The player chose a name: his runs of the hour carry it. */
  async rename(player, name, fromRoom = null) {
    await this.#init();
    const n = this.#sql('SELECT COUNT(*) AS n FROM runs WHERE player = ?', player)[0].n;
    if (!n) return { rev: +this.#meta('rev', 0), changed: false };
    this.#sql('UPDATE runs SET name = ? WHERE player = ?', name, player);
    this.#sql('UPDATE echo SET name = ? WHERE run_id IN (SELECT run_id FROM runs WHERE player = ?)', name, player);
    this.#sql('UPDATE traces SET name = ? WHERE player = ?', name, player);
    const rev = this.#bump();
    await this.#notify(rev, fromRoom);
    return { rev, changed: true };
  }

  /** The other rooms of the hour (with players) learn that the ranking changed. */
  // at most once a second (the latest rev): a burst of runs or renames is one message to each room
  #notified = 0;
  #notifyLater = null;
  async #notify(rev, fromRoom) {
    const wait = this.#notified + NOTIFY_EVERY_MS - Date.now();
    if (wait > 0) {
      this.#notifyLater ??= setTimeout(() => {
        this.#notifyLater = null;
        this.#notify(+this.#meta('rev', 0), null);
      }, wait);
      return;
    }
    this.#notified = Date.now();
    const rooms = this.#sql('SELECT name FROM rooms WHERE players > 0 AND name != ?', fromRoom || '');
    await Promise.allSettled(rooms.map(async ({ name }) => (await this.#room(name)).bump(rev)));
  }

  // ── reads (/api/hour) ────────────────────────────────────────────────────
  // the snapshot and the echo, built once per revision (every client of every room reads them after a 'b')
  #reads = new Map();
  async snapshot() {
    await this.#init();
    if (!this.#reads.has('snapshot')) this.#reads.set('snapshot', this.#snapshot());
    return this.#reads.get('snapshot');
  }

  #snapshot() {
    const top = this.#top().map((t) => ({ id: t.player.slice(0, 8), name: t.name, score: t.score }));
    const carrots = this.#sql(
      "SELECT run_id, player, name, score, x, y, skin FROM runs WHERE status IN ('verified', 'unranked') AND player NOT IN (SELECT value FROM json_each(?)) ORDER BY at DESC LIMIT ?",
      this.#banned(),
      CARROTS_N,
    ).map((r) => ({ u: `${r.player.slice(0, 8)}:${r.run_id.slice(0, 8)}`, x: r.x, y: r.y, score: r.score, name: r.name, skin: r.skin || undefined }));
    // echoes: this server keeps that many ghosts (/api/hour/<key>/echoes); not said when it keeps the one echo
    return { key: this.key, rules: +this.#meta('rules'), rev: +this.#meta('rev', 0), top, carrots, ...(this.#ghosts > 1 ? { echoes: this.#ghosts } : {}) };
  }

  async echo() {
    await this.#init();
    if (!this.#reads.has('echo')) this.#reads.set('echo', this.#echo());
    return this.#reads.get('echo');
  }

  #echo() {
    // skin: the look its runner wore (the ghost wears it too; older clients ignore it)
    const e = this.#sql('SELECT e.score, e.every, e.name, e.track, r.skin FROM echo e LEFT JOIN runs r ON r.run_id = e.run_id WHERE e.id = 1')[0];
    return e ? { score: e.score, every: e.every, name: e.name, track: Array.from(new Int32Array(e.track)), ...(e.skin ? { skin: e.skin } : {}) } : null;
  }

  /** The ghosts of the period: the best run of each of its top players, best first (a host with `ghosts`). */
  async echoes() {
    await this.#init();
    if (!this.#reads.has('echoes')) this.#reads.set('echoes', this.#echoes());
    return this.#reads.get('echoes');
  }

  #echoes() {
    if (this.#ghosts <= 1) return [];
    return this.#sql(
      'SELECT t.player, t.score, t.every, t.name, t.track, r.skin FROM traces t LEFT JOIN runs r ON r.run_id = t.run_id WHERE t.player NOT IN (SELECT value FROM json_each(?)) ORDER BY t.score DESC, t.rowid ASC LIMIT ?',
      this.#banned(),
      this.#ghosts,
    ).map((e) => ({
      id: e.player.slice(0, 8),
      score: e.score,
      every: e.every,
      name: e.name,
      track: Array.from(new Int32Array(e.track)),
      ...(e.skin ? { skin: e.skin } : {}),
    }));
  }

  /** A mismatch kept for replaying by hand. */
  async mismatches() {
    await this.#init();
    return this.#sql("SELECT k, v FROM meta WHERE k LIKE 'mismatch:%'").map((r) => JSON.parse(r.v));
  }

  /** Benchmark (wrangler dev with BENCH=1 only): replays a recorded run, returns the time it took. */
  async bench(f) {
    if (this.host.env.BENCH !== '1') throw new Error('bench only');
    const t0 = performance.now();
    const r = verifyRun(f, { track: true });
    return { ok: r.ok, score: r.score, ms: performance.now() - t0 };
  }
}
