/*
 * Bonhomme: a snowman runner. https://github.com/gre/bonhomme
 * Copyright (C) 2014-2026 @greweb
 *
 * This program is free software: you can redistribute it and/or modify it under the terms of the
 * GNU General Public License as published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version. See LICENSE.
 */

// The online backend: the local backend (everything personal stays on this device: my runs, my records,
// my echo), plus what the server shares: the server's clock, the ranking of the period (runs replayed by the
// server), the other players of my room, live, their carrots, and the public echo of the period's best run.
// A period is the day or the hour, the player's choice (local/period.js): each has its rooms and its ranking.
// The game never waits on the network: no server, a refused one or a quota reached, and `kind` is 'local'
// again, others() is empty, and the game goes on as it would offline.
import { RULES, TICK_MS, PAUSE, encodeRle } from '../sim/sim.js';
import { villageAt, villageOf, periodKey, previousKey } from '../local/period.js';
import { readText, writeText } from '../local/storage.js';
import { mySkin, onOutfit } from '../local/outfit.js';
import { createLocalBackend } from './local.js';
import { createSocket, createClock, getJSON, urls, serverUrls } from './net.js';
import {
  P_EVERY,
  SAMPLE_EVERY,
  SAMPLE_LEN,
  F_AIR,
  F_ROLL,
  F_SLED,
  F_PAUSE,
  OTHERS_DELAY,
  HIDE_TICKS,
  IDLE_P_EVERY,
  DEFAULT_NAME,
  cleanName,
  nameShape,
  CODE_RE,
  newCode,
  parseRoom,
  RENAME_EVERY_MS,
  EMOTES,
  EMOTE_EVERY_MS,
  EMOTE_MS,
  FINAL_MS,
} from './protocol.js';

const PID_KEY = 'bonhomme:v1:pid';
const NAME_KEY = 'bonhomme:v1:name';
/** 'public' (scores shared with everyone, live players) or 'local' (this device only): the player's choice. */
const MODE_KEY = 'bonhomme:v1:scores-mode';
const START_LEAD_TICKS = 6; // as local.js
/** Connection failures in a row before the game says « local ». */
const MAX_FAILURES = 3;
/** Samples kept per player (~4 s). */
const KEEP_SAMPLES = 64;
/** A carrot seen live (['e']) stays until the ranking of the hour brings it back, at most this long. */
const LIVE_CARROT_MS = 120_000;
/** The clock is set again at most this often, in the menu only. */
const RESYNC_MS = 5 * 60_000;
/** No verdict after this long (the socket dropped, the server failed): the end screen says so. */
const VERDICT_MS = 20_000;
/** A tab hidden this long in the menu leaves its room. */
const AWAY_MS = 5 * 60_000;
/** The build this page was served from (sent along, for the logs). */
const BUILD = 'dev';

const lerpAngle = (a, b, t) => {
  let d = b - a;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return a + d * t;
};

/** The anonymous player token: 128 random bits, made silently once, kept on this device (a secret). */
function playerToken() {
  let pid = readText(PID_KEY, '');
  if (!/^[0-9a-f]{32}$/.test(pid)) {
    const b = new Uint8Array(16);
    crypto.getRandomValues(b);
    pid = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
    writeText(PID_KEY, pid);
  }
  return pid;
}

/**
 * @param {string | { http: string, rooms: string }} host the server, e.g. 'bonhomme.example.workers.dev' or
 *   'localhost:8787'; or the two bases a host page gives (net.js serverUrls)
 * @param {{ code?: string|null, period?: string|null, name?: string|null, always?: boolean }} [opt] code: the
 *   private room to join (?room=CODE); period: the villages asked by the page's link (?period=hourly); name:
 *   the player's name when the site gives it (he cannot change it here); always: no choice of local scores
 */
export function createOnlineBackend(host, { code = null, period = null, name = null, always = false } = {}) {
  const local = createLocalBackend({ period });
  const { http, rooms } = typeof host === 'string' ? { http: urls(host).http, rooms: `${urls(host).ws}/parties/room` } : serverUrls(host);
  const fixedName = name != null;
  const clock = createClock();
  const pid = playerToken();
  const listeners = new Set();
  const changed = (what) => {
    for (const f of listeners) f(what);
  };

  const st = {
    kind: 'local', // 'online' once the room has welcomed us, 'local' when the server is out of reach
    stale: false, // refused: this page is too old for the hour's rules (reload)
    id: null, // my public id
    room: null, // the room's name
    code: CODE_RE.test(code || '') ? code : null,
    roomKey: null, // the period of the room (its key)
    rules: null, // the rules of the room's period
    emotes: 0, // the emotes the room relays (its welcome says how many; an older room: none)
    emote: null, // { e, at } my last emote (at: performance.now())
    players: new Map(), // id → { id, name, skin, samples: [{ t, x, y, life, f }], face, walk, startTick }
    name: cleanName(fixedName ? name : readText(NAME_KEY, '')) || null,
    askName: false,
    run: null, // { runId, key, epoch, startTick, samples: [], tick0, sent } my run, when the server knows of it
    running: false,
    rev: 0, // bumps scoresRev() (verdicts, ranking)
    board: null, // { key, rules, rev, top, carrots } of /api/hour/<key>
    boardAt: 0,
    echo: null, // { key, score, every, track, name } of /api/hour/<key>/echo
    echoes: null, // { key, rev, list: [{ id, score, every, track, name, skin }] } of /api/hour/<key>/echoes (a server that keeps several)
    liveCarrots: [], // [{ key, u, x, y, score, name, at }]
    verdicts: new Map(), // runId → { ok, status, score, rank, hourBest, why, lag }
    trace: { opens: 0, errors: [], ends: [], offline: null }, // what explains a verdict (tests): sockets opened, the last 'x', the ends sent, the last run not sent
    refused: null, // ['stale', 'rules 47'] of the last 'x' before a close
    nameUnsent: false,
    replaced: false, // another tab of mine took my place: back online when this one is used again
    syncAt: 0,
  };
  const now = () => clock.now();

  // ── the room ───────────────────────────────────────────────────────────────
  async function roomUrl() {
    // the period of the run going on (a reconnection must not move it to the next period's room), else the
    // server's (a device clock off by minutes would ask for the wrong one before the first sync)
    const period = local.period();
    let t = now();
    if (!clock.synced) t = (await getJSON(`${http}/api/time`))?.now || t;
    const key = st.run?.key || periodKey(t, period);
    const q = new URLSearchParams({ key });
    if (st.code) q.set('code', st.code);
    const j = await getJSON(`${http}/api/join?${q}`);
    // the period switched meanwhile: this room is not ours (the socket asks again, net.js drops this answer)
    if (!j?.room || (!st.run && local.period() !== period)) return null;
    st.roomKey = parseRoom(j.room)?.key || key;
    const p = new URLSearchParams({ pid, name: st.name || DEFAULT_NAME, skin: mySkin(), rules: String(RULES), build: BUILD });
    return `${rooms}/${j.room}?${p}`;
  }

  const sock = createSocket({
    url: roomUrl,
    onMessage,
    onOpen() {
      st.refused = null;
      st.trace.opens++;
      if (!st.running) clock.start((t0) => sock.send(['t', t0]));
      else if (st.run) sock.send(['s', st.run.runId, st.run.startTick, 1]); // back mid-run: the others see me again
      if (st.nameUnsent) sendName();
    },
    onClose(code, failures) {
      st.players.clear();
      const why = st.refused;
      st.refused = null;
      if (code === 4002) return void ((st.replaced = true), goLocal()); // another tab of mine is online: this one comes back when used
      if (code === 4003) {
        // only a newer version of the game is « stale »; a room of another hour (a clock off): again soon
        if (why?.[0] === 'stale' && why[1] === 'hour') {
          // again later, slower each time (a run still going in an hour that is over: until it ends)
          clearTimeout(hourRetry);
          hourRetry = setTimeout(() => enabled && !away && !st.replaced && sock.start(), Math.min(60_000, 3000 * 2 ** hourRetries++));
          return goLocal();
        }
        if (why?.[0] === 'stale') st.stale = true;
        return goLocal();
      }
      if (failures >= MAX_FAILURES) goLocal();
      else if (st.kind === 'online') changed('room');
    },
  });

  // my name to the room: the latest one, at most once per RENAME_EVERY_MS (it is saved as it is typed); not
  // connected now: sent when back (onOpen)
  let nameSentAt = -Infinity;
  let nameTimer = 0;
  function sendName() {
    clearTimeout(nameTimer);
    st.nameUnsent = true;
    const wait = nameSentAt + RENAME_EVERY_MS + 200 - Date.now();
    if (wait > 0) return void (nameTimer = setTimeout(sendName, wait));
    if (sock.send(['n', st.name || DEFAULT_NAME])) ((nameSentAt = Date.now()), (st.nameUnsent = false)); // none: the default one
  }

  let hourRetry = 0;
  let hourRetries = 0;

  function goLocal() {
    if (st.kind === 'local' && !st.room) return;
    st.kind = 'local';
    st.room = null;
    st.players.clear();
    changed('kind');
  }

  function onMessage(m) {
    switch (m[0]) {
      case 'w': {
        const w = m[1] || {};
        hourRetries = 0;
        st.kind = 'online';
        st.id = w.id;
        st.room = w.room;
        st.rules = w.rules;
        st.emotes = Number.isInteger(w.emotes) ? Math.max(0, Math.min(w.emotes, EMOTES.length)) : 0;
        st.players.clear();
        for (const p of w.players || []) addPlayer(p.id, p.name, p.skin, p.startTick); // startTick: already in a run
        loadBoard(true);
        changed('room');
        return;
      }
      case 't':
        if (!st.running) {
          if (!clock.sample(m[1], m[2], (t0) => sock.send(['t', t0]))) st.syncAt = performance.now();
        }
        return;
      case 'j':
        addPlayer(m[1], m[2], m[3]);
        return changed('room');
      case 'l':
        st.players.delete(m[1]);
        return changed('room');
      case 'n': {
        const p = st.players.get(m[1]);
        if (p) p.name = m[2];
        return;
      }
      case 'k': {
        const p = st.players.get(m[1]);
        if (p) p.skin = m[2];
        return;
      }
      case 'm': {
        const p = st.players.get(m[1]);
        if (p && Number.isInteger(m[2]) && m[2] >= 0 && m[2] < EMOTES.length) p.emote = { e: m[2], at: performance.now() };
        return;
      }
      case 's': {
        const p = st.players.get(m[1]);
        if (p) ((p.samples = []), (p.startTick = m[2]), (p.ended = false));
        return;
      }
      case 'p': {
        const p = st.players.get(m[1]);
        if (!p || !Number.isInteger(m[2]) || p.startTick == null) return;
        for (let i = 3, k = 0; i + SAMPLE_LEN <= m.length; i += SAMPLE_LEN, k++)
          p.samples.push({ t: p.startTick + m[2] + k * SAMPLE_EVERY, x: m[i], y: m[i + 1], life: m[i + 2], f: m[i + 3] });
        if (p.samples.length > KEEP_SAMPLES) p.samples.splice(0, p.samples.length - KEEP_SAMPLES);
        return;
      }
      case 'e': {
        const p = st.players.get(m[1]);
        if (p) ((p.ended = true), (p.samples = []));
        if (st.roomKey && m[2] > 0)
          // his run, as the server kept it (no carrot when refused)
          st.liveCarrots.push({
            key: st.roomKey,
            u: `${m[1]}:live:${Date.now()}`,
            x: m[3],
            y: m[4],
            score: m[2],
            name: p?.name || DEFAULT_NAME,
            skin: p?.skin,
            at: Date.now(),
          });
        st.rev++;
        return;
      }
      case 'v': {
        const [, runId, ok, score, rank, hourBest, status, why, lag] = m;
        const v = { runId, ok, score, rank, hourBest, status: status || (ok ? 'verified' : 'rejected'), why, lag };
        st.verdicts.set(runId, v);
        if (ok && !st.name && !fixedName) st.askName = true; // the first run in the ranking: what is your name?
        st.rev++;
        if (ok) st.mine = true; // the 'b' that follows is my run's: read at once (the end screen shows it)
        changed('verdict'); // the ranking follows with 'b' when it changed
        return;
      }
      case 'b':
        // every client of every room reads the ranking after a 'b': spread over 0-3 s, and after a run
        if (st.board && m[1] <= st.board.rev) return;
        st.boardWant = Math.max(st.boardWant || 0, m[1]);
        if (st.mine) ((st.mine = false), (st.boardWant = 0), loadBoard(true, m[1]));
        else if (!st.running) scheduleBoard();
        return;
      case 'x':
        st.trace.errors = [...st.trace.errors.slice(-7), [m[1], m[2], Math.round(now())]];
        // said just before the server closes: why (the close code alone does not tell)
        if (m[1] === 'stale' || m[1] === 'banned' || m[1] === 'rate' || m[1] === 'bad' || m[1] === 'replaced') st.refused = [m[1], m[2]];
        if (m[1] === 'replaced') ((st.replaced = true), sock.stop(), goLocal()); // this player in another tab: that one is online
        changed('error');
        return;
    }
  }

  function addPlayer(id, name, skin, startTick = null) {
    if (!id || id === st.id) return;
    st.players.set(id, {
      id,
      name: name || DEFAULT_NAME,
      skin: skin || 'classique',
      samples: [],
      face: -Math.PI / 2,
      walk: 0,
      startTick: Number.isInteger(startTick) ? startTick : null,
    });
  }

  let boardTimer = 0;
  function scheduleBoard() {
    if (boardTimer) return;
    boardTimer = setTimeout(() => {
      boardTimer = 0;
      const want = st.boardWant;
      st.boardWant = 0;
      if (want && !(st.board && want <= st.board.rev)) loadBoard(true, want);
    }, Math.random() * 3000);
  }

  let boardLoading = null;
  let boardAgain = null; // a newer revision announced while loading: loaded right after
  async function loadBoard(force = false, rev = null) {
    const key = st.roomKey || periodKey(now(), local.period());
    if (boardLoading) return void (force && (boardAgain = { rev: Math.max(rev ?? -1, boardAgain?.rev ?? -1) }));
    // not forced: once in 30 s, loaded or not (a server failing must not be asked at every frame)
    if (!force && (st.board?.key === key || st.boardKey === key) && performance.now() - st.boardAt < 30_000) return;
    st.boardKey = key;
    st.boardAt = performance.now();
    boardLoading = (async () => {
      // ?v=<rev>: past the edge cache when the room says the ranking changed
      const b = await getJSON(`${http}/api/hour/${key}${rev != null ? `?v=${rev}` : ''}`);
      if (b && !b.error && b.key === key) {
        const best = st.board?.key === key ? st.board.top[0]?.score : -1;
        st.board = b;
        // live carrots now in the ranking's carrots: the server's copy is enough
        st.liveCarrots = st.liveCarrots.filter(
          (c) => Date.now() - c.at < LIVE_CARROT_MS && c.key === key && !b.carrots.some((s) => s.x === c.x && s.y === c.y && s.score === c.score),
        );
        st.rev++;
        if ((b.top[0]?.score || 0) !== best || st.echo?.key !== key) loadEcho(key, b.top[0]?.score || 0);
        if (b.echoes > 1 && (st.echoes?.key !== key || st.echoes.rev !== b.rev)) loadEchoes(key, b.rev);
        changed('board');
      }
    })().finally(() => {
      boardLoading = null;
      if (boardAgain) {
        const { rev: again } = boardAgain;
        boardAgain = null;
        if (again < 0 || !st.board || st.board.rev < again) loadBoard(true, again < 0 ? null : again);
      }
    });
    return boardLoading;
  }

  async function loadEcho(key, best = 0, tries = 3) {
    // ?v=<best score>: a new record is a new echo, past the edge cache
    const e = await getJSON(`${http}/api/hour/${key}/echo?v=${best}`);
    const echo = e && !e.error && Array.isArray(e.track) ? { key, ...e } : { key, track: null };
    st.echo = echo;
    // older than the ranking (the edge cache answers its copy for a second after a record) or failed: asked
    // again a little later, else the best run's ghost would wait for the next record
    if ((echo.score || 0) < best && tries > 1) setTimeout(() => st.echo === echo && loadEcho(key, best, tries - 1), 2000);
  }

  /** The ghosts of a server that keeps several (its ranking says so: `echoes`), read again when the ranking changes. */
  async function loadEchoes(key, rev, tries = 3) {
    const was = st.echoes?.key === key ? st.echoes.list : [];
    st.echoes = { key, rev, list: was };
    const e = await getJSON(`${http}/api/hour/${key}/echoes?v=${rev}`);
    if (st.echoes?.key !== key || st.echoes.rev !== rev) return;
    // failed: asked again a little later, else the ghosts would wait for the next change of the ranking
    if (!Array.isArray(e))
      return void (tries > 1 && setTimeout(() => st.echoes?.key === key && st.echoes.rev === rev && loadEchoes(key, rev, tries - 1), 2000));
    // a ghost whose run did not change keeps its object (world-view.js keeps its heading on it), under its name of now
    st.echoes.list = e
      .filter((g) => Array.isArray(g?.track))
      .map((g) => {
        const o = was.find((o) => o.id === g.id && o.score === g.score);
        return o ? Object.assign(o, { name: g.name, skin: g.skin }) : g;
      });
  }

  // The podium of the period before (yesterday, the hour before): read once, it no longer changes once its
  // last runs are in (FINAL_MS after its end); before that, or after a failure, again a minute later.
  const prevBoards = new Map(); // key → { top, at, final, loading }
  async function loadPrevBoard(key) {
    const old = prevBoards.get(key);
    const e = { top: old?.top || null, at: performance.now(), final: now() > villageOf(key).end + FINAL_MS, loading: true };
    prevBoards.set(key, e);
    const b = await getJSON(`${http}/api/hour/${key}`);
    e.loading = false;
    if (b && !b.error && b.key === key && Array.isArray(b.top)) {
      e.top = b.top.slice(0, 3);
      st.rev++;
      changed('board');
    } else e.final = false;
    // asked again by the views (they ask when the scores change): a minute later, unless final
    if (!e.final) setTimeout(() => prevBoards.get(key) === e && (st.rev++, changed('board')), 61_000);
  }

  // the period turns (in the menu): the room of the new one; the clock again now and then (in the menu)
  setInterval(() => {
    if (st.running) return;
    const key = periodKey(now(), local.period());
    if (st.roomKey && key !== st.roomKey && st.kind === 'online') {
      st.roomKey = key;
      st.board = null;
      st.echo = null;
      sock.restart();
      return;
    }
    // the clock again now and then; and at once if never synced (the socket opened during a run)
    if (sock.open && (!clock.synced || performance.now() - st.syncAt > RESYNC_MS) && performance.now() - st.syncAt > 5000) {
      st.syncAt = performance.now();
      clock.start((t0) => sock.send(['t', t0]));
    }
  }, 1000);

  let enabled = always || readText(MODE_KEY, 'public') !== 'local';
  if (enabled) sock.start();

  // a tab hidden for a while, in the menu: it leaves its room (a place for someone else), and comes back
  // when shown again. A run goes on (the game pauses it anyway)
  let hiddenTimer = 0;
  let away = false;
  if (typeof document === 'object')
    document.addEventListener('visibilitychange', () => {
      clearTimeout(hiddenTimer);
      if (document.hidden)
        hiddenTimer = setTimeout(() => {
          if (!st.running && enabled) ((away = true), sock.stop(), goLocal());
        }, AWAY_MS);
      else if (away) ((away = false), enabled && sock.start());
    });
  // replaced by another tab of mine: this one comes back online when it is used again
  const comeBack = () => {
    if (!st.replaced || !enabled || st.running || sock.open || away || document.hidden) return;
    st.replaced = false;
    sock.start();
  };
  if (typeof window === 'object') (window.addEventListener('focus', comeBack), window.addEventListener('pointerdown', comeBack));

  // ── my run ─────────────────────────────────────────────────────────────────
  const runRules = (key) => (st.kind === 'online' && st.roomKey === key && st.rules ? st.rules : RULES);

  function flagsOf(sim, d) {
    const p = sim.p;
    return (p.air > 0 ? F_AIR : 0) | (p.dash > 0 ? F_ROLL : 0) | (p.sled ? F_SLED : 0) | ((d & 255) === PAUSE ? F_PAUSE : 0);
  }

  // ── others ─────────────────────────────────────────────────────────────────
  /** Where a player is at world tick t (between his two samples around it). */
  function sampleAt(p, t) {
    const s = p.samples;
    if (!s.length || t - s[s.length - 1].t > HIDE_TICKS) return null;
    let i = s.length - 1;
    while (i > 0 && s[i - 1].t > t) i--;
    const b = s[i];
    const a = s[i - 1] || b;
    const k = b.t > a.t ? Math.max(0, Math.min(1, (t - a.t) / (b.t - a.t))) : 1;
    return { x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k, life: a.life + (b.life - a.life) * k, f: (k < 0.5 ? a : b).f, a, b };
  }

  /** An emote still showing: { e, age } (age in ms), else null. */
  const emoteOf = (x) => {
    const age = x ? performance.now() - x.at : Infinity;
    return age < EMOTE_MS ? { e: x.e, age } : null;
  };

  // a new scarf, hat or hands: the others see it now (when not connected, the next connection carries it)
  onOutfit(() => st.kind === 'online' && sock.send(['k', mySkin()]));

  const api = {
    get kind() {
      return st.kind;
    },
    /** A server exists: the player can choose between local and public scores. */
    available: true,
    get enabled() {
      return enabled;
    },
    /** Public scores (on) or this device's only (off); not during a run. */
    setEnabled(on) {
      on = Boolean(on) || always;
      if (st.running || on === enabled) return enabled;
      enabled = on;
      writeText(MODE_KEY, on ? 'public' : 'local');
      if (on) {
        st.stale = false;
        sock.start();
      } else {
        sock.stop();
        goLocal();
      }
      changed('kind');
      return enabled;
    },
    /** 'off' (local scores chosen), 'connecting', 'online', 'unreachable', 'stale' (reload the page). */
    status() {
      if (!enabled) return 'off';
      if (st.stale) return 'stale';
      if (st.kind === 'online') return 'online';
      return sock.failures >= MAX_FAILURES ? 'unreachable' : 'connecting';
    },
    now,
    worldTick: (epoch) => (now() - epoch) / TICK_MS,
    period: local.period,
    /** Another period (the menu's switch; not during a run): the rooms and the ranking of that one. */
    setPeriod(p) {
      if (st.running || p === local.period()) return local.period();
      local.setPeriod(p);
      st.board = null;
      st.boardKey = null; // its ranking is loaded at once when back to it
      st.boardAt = 0;
      st.echo = null;
      // the old room is left: its players are not drawn in the new village, its name is not shown, and the 1 s
      // check does not restart for its key, while the new room is joined (roomUrl sets roomKey again)
      st.players.clear();
      st.roomKey = null;
      st.room = null;
      st.rules = null;
      if (st.kind === 'online') st.kind = 'local';
      clearTimeout(hourRetry); // a retry for the old period's room
      hourRetries = 0;
      if (enabled && !away && !st.replaced) sock.restart();
      changed('room');
      return local.period();
    },
    village: (ms = now(), p = local.period()) => villageAt(ms, p),

    startRun(v) {
      const startTick = Math.floor((now() - v.epoch) / TICK_MS) + START_LEAD_TICKS;
      const run = { mode: 'daily', key: v.key, seed: v.seed, epoch: v.epoch, startTick, rules: runRules(v.key) };
      st.running = true;
      st.run = null;
      if (st.kind === 'online' && st.roomKey === v.key && sock.open) {
        const runId = crypto.randomUUID ? crypto.randomUUID() : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
        st.run = { runId, key: v.key, startTick, samples: [], tick0: 0, lastSent: null, lastAt: -Infinity };
        sock.send(['s', runId, startTick]);
        run.runId = runId;
      } else st.trace.offline = { key: v.key, kind: st.kind, roomKey: st.roomKey, open: sock.open }; // a run the server never hears of
      return run;
    },

    /** Each tick of my run (after sim.step(d)): a sample every SAMPLE_EVERY ticks, sent every P_EVERY. */
    onTick(sim, d) {
      const r = st.run;
      if (!r || sim.tick % SAMPLE_EVERY) return;
      const p = sim.p;
      if (!r.samples.length) r.tick0 = sim.tick;
      r.samples.push(Math.round(p.x), Math.round(p.y), Math.round(p.life), flagsOf(sim, d));
      if (r.samples.length >= (P_EVERY / SAMPLE_EVERY) * SAMPLE_LEN) {
        // nobody to see it: nothing sent; standing still (AFK at the start…): the same again only now and then
        const same = r.lastSent && r.samples.every((v, i) => v === r.lastSent[i % SAMPLE_LEN]);
        if (st.players.size && !(same && sim.tick - r.lastAt < IDLE_P_EVERY)) {
          sock.send(['p', r.tick0, ...r.samples]);
          r.lastAt = sim.tick;
        }
        r.lastSent = r.samples.slice(-SAMPLE_LEN);
        r.samples = [];
      }
    },

    endRun(res) {
      st.running = false;
      const out = local.endRun(res);
      const r = st.run;
      st.run = null;
      if (r && res.key === r.key && res.score > 0 && Array.isArray(res.inputs)) {
        if (r.samples.length && st.players.size) sock.send(['p', r.tick0, ...r.samples]);
        const ticks = res.inputs.length;
        // the page's clock against the end the server expects (it allows 2 s early, 5 s late)
        const late = Math.round(now() - (villageOf(r.key).epoch + (r.startTick + ticks) * TICK_MS));
        st.trace.ends = [...st.trace.ends.slice(-3), { runId: r.runId, startTick: r.startTick, ticks, late, open: sock.open }];
        if (sock.send(['e', r.runId, res.score, Math.round(res.x), Math.round(res.y), ticks, encodeRle(res.inputs)])) {
          out.runId = r.runId;
          const id = r.runId;
          setTimeout(() => {
            if (st.verdicts.has(id)) return;
            st.verdicts.set(id, { runId: id, ok: false, status: 'lost' }); // a late verdict still replaces it
            changed('verdict');
          }, VERDICT_MS);
        }
      }
      if (st.boardWant) scheduleBoard(); // a 'b' came during the run
      return out;
    },

    hourRuns: local.hourRuns,
    hourBest: local.hourBest,
    allTimeBest: local.allTimeBest,
    scoresRev: () => local.scoresRev() * 1000 + st.rev,
    echo: local.echo,

    /** The best run of the hour, replayed by the server: another ghost (null if none, or it is mine). */
    publicEcho(key) {
      const e = st.echo;
      if (!e?.track || e.key !== key) return null;
      if (e.score <= local.hourBest(key)) return null; // mine is better: my echo shows the way
      return e;
    },

    /** The other players' best runs of the period, best first, from a server that keeps several ghosts ([]
     *  from the others): `best` on the period's best run. Mine is not among them (my echo is). */
    publicEchoes(key) {
      const e = st.echoes;
      if (!e || e.key !== key || st.kind !== 'online') return [];
      return e.list.filter((g) => g.id !== st.id).map((g) => ((g.best = g === e.list[0]), g));
    },

    carrots(key) {
      const mine = local.carrots(key);
      if (st.kind !== 'online') return mine;
      const me = st.id;
      const shared = st.board?.key === key ? st.board.carrots.filter((c) => !c.u.startsWith(`${me}:`)) : [];
      const live = st.liveCarrots.filter((c) => c.key === key);
      return [...mine, ...shared, ...live];
    },

    fans(ms = now()) {
      const f = local.fans(ms);
      const names = st.kind === 'online' && st.board ? [...new Set(st.board.top.map((t) => t.name))].slice(0, 12) : [];
      return names.length ? { ...f, pool: [...names, ...f.pool].slice(0, Math.max(f.pool.length, names.length)) } : f;
    },

    /** The players of my room, as the renderer draws them (OTHERS_DELAY ticks in the past). */
    others() {
      if (st.kind !== 'online' || !st.roomKey) return [];
      const epoch = villageOf(st.roomKey).epoch;
      const t = (now() - epoch) / TICK_MS - OTHERS_DELAY;
      const out = [];
      for (const p of st.players.values()) {
        if (p.ended) continue;
        const s = sampleAt(p, t);
        if (!s) continue;
        const dx = s.b.x - s.a.x;
        const dy = s.b.y - s.a.y;
        const moving = dx * dx + dy * dy > 0.5 && !(s.f & F_PAUSE);
        p.face = moving ? lerpAngle(p.face, Math.atan2(dy, dx), 0.2) : p.face;
        if (moving) p.walk += 0.25;
        out.push({
          id: `o:${p.id}`,
          x: s.x,
          y: s.y,
          life: s.life,
          name: p.name,
          skin: p.skin,
          face: p.face,
          walk: p.walk,
          air: s.f & F_AIR ? 0.5 : 0,
          roll: s.f & F_ROLL ? (p.walk * 0.2) % 1 : -1,
          sled: Boolean(s.f & F_SLED),
          alpha: 1,
          emote: emoteOf(p.emote),
        });
      }
      return out;
    },

    /** Emotes can be sent: online, in a room that relays them. */
    canEmote: () => st.kind === 'online' && st.emotes > 0 && sock.open,
    /** Show emote `e` (an index of EMOTES) above my snowman, to the others of my room. False when it cannot
     *  (offline, an older server) or too soon after the last one (the room would drop it). */
    emote(e) {
      if (!api.canEmote() || !Number.isInteger(e) || e < 0 || e >= st.emotes) return false; // a room relaying fewer would refuse it
      const t = performance.now();
      if (st.emote && t - st.emote.at < EMOTE_EVERY_MS) return false;
      if (!sock.send(['m', e])) return false;
      st.emote = { e, at: t };
      return true;
    },
    /** My emote still showing: { e, age }, else null. */
    myEmote: () => emoteOf(st.emote),

    /** The ranking of the hour `key` (null when not known): [{ id, name, score, me }]. */
    board(key) {
      if (st.board?.key !== key) {
        if (st.kind === 'online') loadBoard();
        return null;
      }
      return st.board.top.map((t) => ({ ...t, me: t.id === st.id }));
    },

    /** The top 3 of the period before `key` (null when not known): [{ id, name, score, me }]. */
    prevBoard(key) {
      const pk = previousKey(key);
      if (!pk || st.kind !== 'online') return null;
      const e = prevBoards.get(pk);
      if (!e || (!e.loading && !e.final && performance.now() - e.at > 60_000)) loadPrevBoard(pk);
      return e?.top ? e.top.map((t) => ({ ...t, me: t.id === st.id })) : null;
    },

    room: () => (st.kind === 'online' ? { name: st.room, code: st.code, players: st.players.size + 1 } : { name: null, code: st.code, players: 0 }),

    /** A private room (code: null = back to the public ones; true = a new code). */
    setRoom(code) {
      st.code = code === true ? newCode() : CODE_RE.test(code || '') ? code : null;
      if (!st.running) sock.restart();
      changed('room');
      return st.code;
    },

    name: () => st.name,
    /** The site names the player: no name field, no question. */
    fixedName,
    /** The first run in the ranking asks for a name (once). */
    needName: () => st.askName && !st.name,
    /** My nickname ('' or null: none, back to DEFAULT_NAME on the board); false when it is not a valid one. */
    setName(raw) {
      if (fixedName) return false;
      const n = cleanName(raw);
      if (n && !nameShape(n)) return false;
      if ((n || null) === st.name) return true;
      st.name = n || null;
      if (n) st.askName = false;
      writeText(NAME_KEY, n);
      sendName();
      return true;
    },
    skipName() {
      st.askName = false;
    },

    /** The server's verdict on a run: null while waiting, { status: 'lost' } if it never came. */
    verdict: (runId) => st.verdicts.get(runId) || null,
    get stale() {
      return st.stale;
    },
    onChange(f) {
      listeners.add(f);
      return () => listeners.delete(f);
    },
    /** Tests: what explains a verdict (sockets opened, the last refusals, the ends sent, the clock's offset). */
    trace: () => ({ ...st.trace, clockOffset: Math.round(now() - Date.now()), synced: clock.synced }),
  };
  return api;
}
