/*
 * Bonhomme: a snowman runner. https://github.com/gre/bonhomme
 * Copyright (C) 2014-2026 @greweb
 *
 * This program is free software: you can redistribute it and/or modify it under the terms of the
 * GNU General Public License as published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version. See LICENSE.
 */

// Room: one shard of a village of the period (named <key>-<n> or <key>-p-<CODE>, the key of a day or an hour).
// It relays each message as it comes (presence, positions, starts and ends of runs) and keeps nothing but
// each connection's own state (≤ 2 KB): no memory of its own, no timer (so a Durable Object hibernates
// between messages). Tickets and ends of runs go to the Hour.
//
// This class knows no platform. What runs it (a Durable Object: ../room.js; a Node process: ../../node) gives
// it a host and calls onConnect, onMessage, onClose, onError:
//   @typedef {object} RoomHost
//   @property {string} name                     the room's name
//   @property {() => Iterable<Conn>} connections   every open connection: { id, state, setState(s), send(text), close(code, why) }
//   @property {(text: string, except?: string[]) => void} broadcast   to every connection but those ids
//   @property {(key: string) => any} hour       the Hour of a period (core/hour.js, or a stub of it)
//   @property {{ BANNED?: string }} env
//   @property {boolean} [fixedNames]            the host names the players (the connection's query): no renaming
import { W } from '../../../game/src/sim/sim.js';
import { validKey, joinable } from '../../../game/src/local/period.js';
import {
  ROOM_CAP,
  MAX_MESSAGE,
  MAX_P_PER_S,
  SAMPLE_LEN,
  CLOSE_FULL,
  CLOSE_REPLACED,
  CLOSE_REFUSED,
  parseRoom,
  RENAME_EVERY_MS,
  EMOTES,
  EMOTE_EVERY_MS,
  EMOTE_SLACK_MS,
} from '../../../game/src/backend/protocol.js';
import { nameOr, validName } from '../names.js';

/** Samples in a position message, at most (16 ticks = 4; a little room for a late one). */
const MAX_SAMPLES = 8;
/** A look string (sim/look.js: « o:hat.scarf.nose.arms.buttons.trail », or an old snowman id). */
const SKINS = /^(o:)?[a-z0-9-]{1,16}(\.[a-z0-9-]{1,16}){0,5}$/;

/** Messages other than positions, a second, at most (more are ignored). */
const MAX_MSG_PER_S = 12;

async function sha256hex(s) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

const send = (conn, msg) => {
  try {
    conn.send(JSON.stringify(msg));
  } catch {}
};

export class RoomCore {
  /** @param {RoomHost} host what runs this room: see the top of this file */
  constructor(host) {
    this.host = host;
  }

  get info() {
    return parseRoom(this.host.name);
  }

  hour() {
    return this.host.hour(this.info.key);
  }

  #players() {
    const out = [];
    for (const c of this.host.connections()) if (c.state?.id) out.push(c);
    return out;
  }

  async #count() {
    const n = this.#players().length;
    await (await this.hour()).setCount(this.host.name, n, this.info.shard);
  }

  async onConnect(conn, requestUrl) {
    const info = this.info;
    const url = new URL(requestUrl);
    const q = url.searchParams;
    const pid = q.get('pid') || '';
    const refuse = (code, why, msg) => {
      send(conn, ['x', why, msg]);
      conn.close(code, why);
    };
    if (!info || !validKey(info.key)) return refuse(CLOSE_REFUSED, 'bad', 'room'); // 20261232: not a day
    if (!/^[0-9a-f]{32}$/.test(pid)) return refuse(CLOSE_REFUSED, 'bad', 'pid');
    const now = Date.now();
    if (!joinable(info.key, now)) return refuse(CLOSE_REFUSED, 'stale', 'hour'); // the same window as /api/join
    const h = await sha256hex(pid);
    if ((this.host.env.BANNED || '').split(',').includes(h)) return refuse(CLOSE_REFUSED, 'banned', '');
    const hour = await this.hour();
    const { rules } = await hour.info();
    const max = +q.get('rules') || 0;
    if (max < rules) return refuse(CLOSE_REFUSED, 'stale', `rules ${rules}`);
    const id = h.slice(0, 8);
    const others = this.#players().filter((c) => c.id !== conn.id);
    // one connection per player: the new one replaces the old one
    for (const c of others)
      if (c.state.h === h) {
        send(c, ['x', 'replaced', '']); // said first: a close frame can take a while to arrive
        c.setState({ ...c.state, id: null });
        c.close(CLOSE_REPLACED, 'replaced');
      }
    const rest = others.filter((c) => c.state.h !== h);
    if (rest.length >= ROOM_CAP) return refuse(CLOSE_FULL, 'full', '');
    const name = nameOr(q.get('name'));
    const skin = SKINS.test(q.get('skin') || '') ? q.get('skin') : 'classique';
    conn.setState({ h, id, name, skin, pSec: 0, pN: 0, mSec: 0, mN: 0, nAt: 0, eAt: 0, last: -1, run: null });
    await hour.setCount(this.host.name, rest.length + 1, info.shard); // before 'w': /api/join already counts him
    send(conn, [
      'w',
      {
        id,
        now: Date.now(),
        room: this.host.name,
        cap: ROOM_CAP,
        rules,
        emotes: EMOTES.length, // this room relays emotes (['m']): an older one does not say so
        players: rest.map((c) => ({ id: c.state.id, name: c.state.name, skin: c.state.skin, startTick: c.state.run ?? null })),
      },
    ]);
    this.host.broadcast(JSON.stringify(['j', id, name, skin]), [conn.id]);
  }

  async onClose(conn) {
    if (!conn.state?.id) return;
    // the same player may already be back on another connection (replaced): then he did not leave
    if (!this.#players().some((c) => c.id !== conn.id && c.state.id === conn.state.id)) this.host.broadcast(JSON.stringify(['l', conn.state.id]), [conn.id]);
    await this.#count();
  }

  async onError(conn) {
    await this.onClose(conn);
  }

  async onMessage(conn, raw) {
    let st = conn.state;
    if (!st?.id) return;
    if (typeof raw !== 'string' || raw.length > MAX_MESSAGE) return send(conn, ['x', 'bad', 'size']);
    let m;
    try {
      m = JSON.parse(raw);
    } catch {
      return send(conn, ['x', 'bad', 'json']);
    }
    if (!Array.isArray(m)) return send(conn, ['x', 'bad', 'shape']);
    const at = Date.now(); // its arrival: the Hour checks the time against this, not its own (a queue there)
    if (m[0] !== 'p') {
      // other messages: at most MAX_MSG_PER_S a second (a clock sync is a few)
      const sec = Math.floor(at / 1000);
      const mN = sec === st.mSec ? st.mN + 1 : 1;
      conn.setState((st = { ...st, mSec: sec, mN }));
      if (mN > MAX_MSG_PER_S) return;
    }
    switch (m[0]) {
      case 't':
        return send(conn, ['t', m[1], Date.now()]);
      case 'p':
        return this.#positions(conn, st, m);
      case 's': {
        const [, runId, startTick, again] = m; // again: back after a reconnection, the ticket is already there
        if (typeof runId !== 'string' || runId.length > 64 || !Number.isInteger(startTick)) return send(conn, ['x', 'bad', 's']);
        conn.setState({ ...st, last: -1, run: startTick }); // a player joining later learns it (w)
        this.host.broadcast(JSON.stringify(['s', st.id, startTick]), [conn.id]);
        if (again === 1) return;
        const r = await (await this.hour()).ticket(st.h, runId, startTick, at);
        if (!r.ok) send(conn, ['x', 'ticket', r.why]);
        return;
      }
      case 'e': {
        const [, runId, score, x, y, ticks, rle] = m;
        if (typeof runId !== 'string' || !Number.isFinite(score) || !Number.isFinite(x) || !Number.isFinite(y)) return send(conn, ['x', 'bad', 'e']);
        if (conn.state.run == null) return send(conn, ['v', runId, false, 0, null, 0, 'rejected', 'norun']); // no run started here
        conn.setState({ ...conn.state, run: null });
        let v;
        try {
          v = await (await this.hour()).end(st.h, st.name, runId, { score, x, y, ticks, rle, skin: st.skin }, this.host.name, at);
        } catch (err) {
          console.error('end', err);
          return send(conn, ['v', runId, false, 0, null, 0, 'error', 'internal']); // the client does not wait forever
        }
        // the others see his carrot once the Hour has it, where the Hour put it
        if (v.status === 'verified' || v.status === 'unranked') this.host.broadcast(JSON.stringify(['e', st.id, Math.round(v.score), v.x, v.y]), [conn.id]);
        else this.host.broadcast(JSON.stringify(['e', st.id, 0, 0, 0]), [conn.id]); // his run is over, no carrot
        // why it was not verified (and how late it came, for 'time'): after the status, older clients ignore it
        const why = v.why ? (v.lag != null ? [v.why, v.lag] : [v.why]) : [];
        send(conn, ['v', runId, v.status === 'verified', v.score, v.rank, v.hourBest, v.status, ...why]);
        if (v.changed) this.host.broadcast(JSON.stringify(['b', v.rev]));
        return;
      }
      case 'k': {
        // a new look (the scarf chosen in the menu): the others see it, his next carrots wear it
        const skin = m[1];
        if (typeof skin !== 'string' || !SKINS.test(skin)) return send(conn, ['x', 'bad', 'k']);
        if (skin === st.skin) return;
        conn.setState({ ...st, skin });
        this.host.broadcast(JSON.stringify(['k', st.id, skin]), [conn.id]);
        return;
      }
      case 'n': {
        const name = this.host.fixedNames ? null : validName(m[1]); // a host that names its players itself
        if (!name) return send(conn, ['x', 'name', 'refused']);
        if (at - st.nAt < RENAME_EVERY_MS) return send(conn, ['x', 'name', 'rate']);
        conn.setState({ ...st, name, nAt: at });
        // the same name as at connection still goes to the Hour: a name chosen offline comes in the query, and
        // the ranking of the hour still has the old one
        if (name !== st.name) this.host.broadcast(JSON.stringify(['n', st.id, name]));
        const r = await (await this.hour()).rename(st.h, name, this.host.name);
        if (r.changed) this.host.broadcast(JSON.stringify(['b', r.rev]));
        return;
      }
      case 'm': {
        // an emote: relayed to the others, never kept; too soon after the last one, dropped silently
        const e = m[1];
        if (!Number.isInteger(e) || e < 0 || e >= EMOTES.length) return send(conn, ['x', 'bad', 'm']);
        if (at - (st.eAt || 0) < EMOTE_EVERY_MS - EMOTE_SLACK_MS) return;
        conn.setState({ ...st, eAt: at });
        this.host.broadcast(JSON.stringify(['m', st.id, e]), [conn.id]);
        return;
      }
      default:
        return send(conn, ['x', 'bad', 'type']);
    }
  }

  /** ['p', tick0, x, y, life, f, …]: relayed as it is (with the sender's id) when it looks right. */
  #positions(conn, st, m) {
    const sec = Math.floor(Date.now() / 1000);
    const pN = sec === st.pSec ? st.pN + 1 : 1;
    const tick0 = m[1];
    const n = m.length - 2;
    let ok = pN <= MAX_P_PER_S && Number.isInteger(tick0) && tick0 > st.last && n > 0 && n % SAMPLE_LEN === 0 && n / SAMPLE_LEN <= MAX_SAMPLES;
    for (let i = 2; ok && i < m.length; i += SAMPLE_LEN) {
      const [x, y, life, f] = [m[i], m[i + 1], m[i + 2], m[i + 3]];
      ok =
        Number.isFinite(x) &&
        x >= 0 &&
        x <= W &&
        Number.isFinite(y) &&
        Math.abs(y) < 1e7 &&
        Number.isFinite(life) &&
        Math.abs(life) < 1e5 &&
        Number.isInteger(f) &&
        f >= 0 &&
        f < 16;
    }
    conn.setState({ ...st, pSec: sec, pN, last: ok ? tick0 : st.last });
    if (!ok) return; // ignored, as the spec says (no error: a late message after a reconnection is common)
    this.host.broadcast(JSON.stringify(['p', st.id, ...m.slice(1)]), [conn.id]);
  }

  /** Its players now (the Hour checks a count it holds: a room stopped without its onClose leaves an old one). */
  headcount() {
    return this.#players().length;
  }

  /** Hour: the ranking of the hour changed (a run in another room). */
  bump(rev) {
    this.host.broadcast(JSON.stringify(['b', rev]));
  }
}
