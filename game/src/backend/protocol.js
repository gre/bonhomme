/*
 * Bonhomme: a snowman runner. https://github.com/gre/bonhomme
 * Copyright (C) 2014-2026 @greweb
 *
 * This program is free software: you can redistribute it and/or modify it under the terms of the
 * GNU General Public License as published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version. See LICENSE.
 */

// The online protocol, shared by the game (backend/online.js, net.js) and the server (server/src, which
// imports this file as it imports the sim). Every message is a JSON array [type, ...fields] on the room's
// WebSocket, wss://<host>/parties/room/<name>?pid=…&name=…&skin=…&rules=…&build=…
//
// client → server            server → client
//   ['t', t0]                  ['w', { id, now, room, cap, rules, players: [{ id, name, skin }] }]
//   ['s', runId, startTick]    ['t', t0, now]
//   ['p', tick0, x, y, life, f, …]   ['j', id, name, skin]  ['l', id]
//   ['e', runId, score, x, y, ticks, rle]   ['s', id, startTick]  ['p', id, tick0, …]  ['e', id, score, x, y]
//   ['n', name]                ['v', runId, ok, score, rank, hourBest, status, why?, lag?]  ['b', rev]  ['x', code, message]
//   ['m', emote]               (why: not verified because… 'ticket', 'time' (lag: ms after the expected end), 'over', 'norun'…)
//                              ['n', id, name]  ['m', id, emote]
//
// Emotes (['m']): an index of EMOTES, relayed to the others of the room, never kept, never in a run. A server
// that relays them says so in its welcome (w.emotes = EMOTES.length): the game sends none to an older one
// (which would answer ['x', 'bad', 'type']); an older game ignores ['m', id, emote].

/** Players in a room at most; a public shard takes new players up to ROOM_FILL. */
export const ROOM_CAP = 16;
export const ROOM_FILL = 12;
/** A position message every P_EVERY ticks, a sample every SAMPLE_EVERY (= TRACK_EVERY) ticks in it. */
export const P_EVERY = 16;
export const SAMPLE_EVERY = 4;
/** Fields of a sample: x, y, life, flags. */
export const SAMPLE_LEN = 4;
/** Sample flags. */
export const F_AIR = 1;
export const F_ROLL = 2;
export const F_SLED = 4;
export const F_PAUSE = 8;
/** Others are drawn this many ticks in the past (≈ 330 ms), hidden after HIDE_TICKS without a sample (1.5 s:
 *  more than the time between two messages of a player standing still, IDLE_P_EVERY). */
export const OTHERS_DELAY = 30;
export const HIDE_TICKS = 90;
/** Standing still, the same samples are sent again only this often (ticks): an AFK player costs 4× less. */
export const IDLE_P_EVERY = 64;
/** The largest message the server reads. A 20 minute rle is ~30 KB as played, but a direction changing
 *  every tick (a shaky stick) gives 144 000 numbers, ~600 KB: under the 1 MiB of a WebSocket message. */
export const MAX_MESSAGE = 1024 * 1024;
/** Position messages per second and per connection, at most. */
export const MAX_P_PER_S = 6;
/** The emotes a player shows above his snowman (i18n emote.<name>, drawn by render3d/renderer.js). */
export const EMOTES = ['hello', 'wow', 'sorry', 'brrr'];
/** The game sends one emote per EMOTE_EVERY_MS at most; the room drops one that comes less than
 *  EMOTE_EVERY_MS - EMOTE_SLACK_MS after the last (the network can bring two closer). Each shows EMOTE_MS. */
export const EMOTE_EVERY_MS = 1500;
export const EMOTE_SLACK_MS = 500;
export const EMOTE_MS = 2000;
/** Start of a run on the server's world clock: at most this far from the server's own tick (2 s). */
export const START_SLACK = 120;
/** The end of a run, against epoch + (startTick + ticks) × TICK_MS: at most 2 s early, 5 s late. */
export const END_EARLY_MS = 2000;
export const END_LATE_MS = 5000;
/** A room still takes the ends of its hour's runs this long after the hour (MAX_TICKS + 1 min). */
export const END_GRACE_MS = 21 * 60_000;
/** A period's ranking is final this long after its end: its grace, and a margin for the ends still queued. */
export const FINAL_MS = END_GRACE_MS + 2 * 60_000;
/** Close codes. */
export const CLOSE_FULL = 4001;
export const CLOSE_REPLACED = 4002;
export const CLOSE_REFUSED = 4003;
/** Top of the hour, carrots kept, echo samples at most. */
export const TOP_N = 50;
export const CARROTS_N = 200;
/** Each player keeps his RUNS_KEPT best runs of the period (his carrots): the others are deleted. */
export const RUNS_KEPT = 10;
/** Server data of a period is dropped this long after its end (local/scores.js KEEP_MS). */
export const KEEP_MS = 48 * 3_600_000;

/** Private room codes: 5 characters, no 0/O, 1/I. */
export const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const CODE_RE = /^[A-HJ-NP-Z2-9]{5}$/;
export const newCode = (rand = Math.random) => Array.from({ length: 5 }, () => CODE_CHARS[(rand() * CODE_CHARS.length) | 0]).join('');

/** Room names: <key>-<n> (public shard), <key>-p-<CODE> (private); the key of a day (YYYYMMDD) or an hour
 *  (YYYYMMDDHH), local/period.js. */
export const publicRoom = (key, n) => `${key}-${n}`;
export const privateRoom = (key, code) => `${key}-p-${code}`;
const ROOM_RE = /^(\d{8}|\d{10})-(?:(0|[1-9]\d{0,2})|p-([A-HJ-NP-Z2-9]{5}))$/; // no leading zero: one name per shard
/** { key, shard, code } of a room name, or null. */
export function parseRoom(name) {
  const m = ROOM_RE.exec(name || '');
  return m ? { key: m[1], shard: m[2] != null ? +m[2] : null, code: m[3] || null } : null;
}

/** A player renames himself at most this often (the room refuses the others): the game waits for it. */
export const RENAME_EVERY_MS = 10_000;

/** Names: 1 to 12 characters among A-Z, 0-9 and the space, in capitals (as the crowd's placards). */
export const DEFAULT_NAME = 'BONHOMME';
export function cleanName(s) {
  return String(s ?? '')
    .normalize('NFD') // « Zoé » → ZOE, not ZO
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/[^A-Z0-9 ]/g, '')
    .replace(/ +/g, ' ')
    .trim()
    .slice(0, 12)
    .trim();
}
export const nameShape = (s) => /^[A-Z0-9 ]{1,12}$/.test(s) && s === s.trim();
