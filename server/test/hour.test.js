// Hour, inside workerd: tickets, the real-time window (clock moved by setSkew), the replay, the top 50,
// carrots, echo, rules frozen per hour, the purge alarm, and the directory of rooms.
import { describe, test, expect } from 'vitest';
import { env } from 'cloudflare:workers';
import { runInDurableObject, runDurableObjectAlarm } from 'cloudflare:test';
import { getServerByName } from 'partyserver';
import { RULES, TICK_MS } from '../../game/src/sim/sim.js';
import { villageOf, hourStart } from '../../game/src/local/period.js';
import { ROOM_FILL, TOP_N, KEEP_MS, RUNS_KEPT } from '../../game/src/backend/protocol.js';
import melt15 from './fixtures/melt-15.json';
import melt00 from './fixtures/melt-00.json';

const KEY = '2026121315'; // melt-15 was played in this village
const v = villageOf(KEY);
const atTick = (tick) => v.epoch + tick * TICK_MS;
const P = (n) => n.toString(16).padStart(8, '0').padEnd(64, '0'); // a player's hash (its public id: the first 8)
// A purge alarm is set for 48 h after its period ends; one set in the past is moved to now, so the
// periods whose alarm a test reads are always ahead of the real clock.
const AHEAD_HOUR = '2099121319';
const AHEAD_DAY = '20991212';

async function hour(key = KEY) {
  return getServerByName(env.Hour, key);
}
/** The hour's clock at `ms`. */
async function clock(h, ms) {
  await h.setSkew(ms - Date.now());
}
const runOf = (f) => ({ score: f.score, x: 160, y: -100, ticks: f.ticks, rle: f.rle });

/** A run played from its ticket to its end, on time. */
async function play(h, player, runId, f, { late = 300, ticketAt = 0, ...over } = {}) {
  await clock(h, atTick(f.startTick) + ticketAt);
  expect(await h.ticket(player, runId, f.startTick)).toEqual({ ok: true });
  await clock(h, atTick(f.startTick + f.ticks) + late);
  return h.end(player, 'TESTER', runId, { ...runOf(f), ...over });
}

describe('tickets', () => {
  test('a start on the world clock, give or take 2 s', async () => {
    const h = await hour('2026121316');
    const w = villageOf('2026121316');
    const t = 4_752_000 + 3600 * 10;
    await clock(h, w.epoch + t * TICK_MS);
    expect(await h.ticket(P(1), 'a', t + 100)).toEqual({ ok: true });
    expect(await h.ticket(P(2), 'b', t - 119)).toEqual({ ok: true });
    expect(await h.ticket(P(3), 'c', t + 130)).toEqual({ ok: false, why: 'clock' });
    expect(await h.ticket(P(4), 'd', 1.5)).toEqual({ ok: false, why: 'bad' });
  });

  test('one run every 2 s per player', async () => {
    const h = await hour('2026121317');
    const w = villageOf('2026121317');
    const t = 4_752_000 + 3600 * 10;
    await clock(h, w.epoch + t * TICK_MS);
    expect(await h.ticket(P(5), 'r1', t)).toEqual({ ok: true });
    expect(await h.ticket(P(5), 'r2', t)).toEqual({ ok: false, why: 'rate' });
    await clock(h, w.epoch + t * TICK_MS + 2100);
    expect(await h.ticket(P(5), 'r3', t + 126)).toEqual({ ok: true });
  });
});

describe('end of a run', () => {
  test('verified: rank, best of the hour, echo', async () => {
    const h = await hour();
    const skin = 'o:noel.bleue.carotte.lanterne.charbon.neige';
    const v1 = await play(h, P(10), 'run-1', melt15, { skin });
    expect(v1).toMatchObject({ status: 'verified', score: melt15.score, rank: 1, hourBest: melt15.score, changed: true });
    const e = await h.echo();
    expect(e).toMatchObject({ score: melt15.score, every: 4, name: 'TESTER', skin });
    expect(e.track.length).toBe(Math.floor(melt15.ticks / 4) * 3);
    const s = await h.snapshot();
    expect(s.top).toEqual([{ id: P(10).slice(0, 8), name: 'TESTER', score: melt15.score }]);
    // the carrot is where the replay ended, not where he says (160, -100)
    expect(s.carrots[0]).toMatchObject({ x: v1.x, y: v1.y, score: melt15.score, name: 'TESTER' });
    expect([v1.x, v1.y]).not.toEqual([160, -100]);
  });

  test('a player keeps his best runs of the hour', async () => {
    const h = await hour();
    const me = P(90);
    expect(await play(h, me, 'kept-best', melt15)).toMatchObject({ status: 'verified' });
    for (let i = 0; i < RUNS_KEPT + 4; i++) {
      const f = { ...melt15, startTick: melt15.startTick + 200 * (i + 1) };
      expect(await play(h, me, `kept-low-${i}`, f, { score: 10 + i })).toMatchObject({ status: 'unranked' });
    }
    const s = await h.snapshot();
    const mine = s.carrots.filter((c) => c.u.startsWith(me.slice(0, 8)));
    expect(mine.map((c) => c.score).sort((a, b) => b - a)).toEqual([melt15.score, ...Array.from({ length: RUNS_KEPT - 1 }, (_, i) => 23 - i)]);
    expect(s.top.find((t) => t.id === me.slice(0, 8))).toMatchObject({ score: melt15.score });
    // as many later runs as good as his best (unranked): his verified best stays, and his ranking
    for (let i = 0; i < RUNS_KEPT; i++) {
      const f = { ...melt15, startTick: melt15.startTick + 200 * (RUNS_KEPT + 5 + i) };
      expect(await play(h, me, `kept-tie-${i}`, f)).toMatchObject({ status: 'unranked' });
    }
    expect((await h.snapshot()).top.find((t) => t.id === me.slice(0, 8))).toMatchObject({ score: melt15.score });
  });

  test('a ticket is used once, by its player', async () => {
    const h = await hour();
    expect(await play(h, P(11), 'run-2', melt15)).toMatchObject({ status: 'verified' });
    expect(await h.end(P(11), 'TESTER', 'run-2', runOf(melt15))).toMatchObject({ status: 'rejected', why: 'ticket' });
    await clock(h, atTick(melt15.startTick));
    await h.ticket(P(12), 'run-3', melt15.startTick);
    await clock(h, atTick(melt15.startTick + melt15.ticks));
    expect(await h.end(P(13), 'TESTER', 'run-3', runOf(melt15))).toMatchObject({ status: 'rejected', why: 'ticket' });
    expect(await h.end(P(13), 'TESTER', 'nope', runOf(melt15))).toMatchObject({ status: 'rejected', why: 'ticket' });
  });

  test('real time: not 2 s early, not 5 s late', async () => {
    const h = await hour();
    expect(await play(h, P(20), 'early', melt15, { late: -2500 })).toMatchObject({ status: 'rejected', why: 'time', lag: expect.closeTo(-2500, -1) });
    expect(await play(h, P(21), 'late', melt15, { late: 5500 })).toMatchObject({ status: 'rejected', why: 'time', lag: expect.closeTo(5500, -1) });
    expect(await play(h, P(22), 'early-ok', melt15, { late: -1500 })).toMatchObject({ status: 'verified' });
    expect(await play(h, P(23), 'late-ok', melt15, { late: 4500 })).toMatchObject({ status: 'verified' });
  });

  test('a score changed by hand is a mismatch, kept for a look', async () => {
    const h = await hour();
    const r = await play(h, P(30), 'cheat', melt15, { score: melt15.score + 50 });
    expect(r).toMatchObject({ status: 'mismatch', replayed: melt15.score });
    const mm = await h.mismatches();
    expect(mm.find((m) => m.score === melt15.score + 50)).toMatchObject({ replayed: melt15.score, ticks: melt15.ticks });
    const snap = await h.snapshot();
    expect(snap.top.some((t) => t.id === P(30).slice(0, 8))).toBe(false);
    expect(snap.carrots.some((c) => c.score === melt15.score + 50)).toBe(false); // no carrot for it either
  });

  test('wrong length: rejected', async () => {
    const h = await hour();
    expect(await play(h, P(31), 'len', melt15, { ticks: melt15.ticks + 1 })).toMatchObject({ status: 'rejected', why: 'length' });
  });

  test('not better than his own best: kept unranked (a carrot), not replayed', async () => {
    const h = await hour();
    expect(await play(h, P(40), 'best', melt15, { ticketAt: -1500 })).toMatchObject({ status: 'verified' });
    // the same score again, even with inputs that do not replay to it: never replayed
    const r = await play(h, P(40), 'again', melt15, { rle: [25, 3], ticketAt: 1500 });
    expect(r).toMatchObject({ status: 'unranked', rank: expect.any(Number) });
    const s = await h.snapshot();
    expect(s.carrots.filter((c) => c.u.startsWith(P(40).slice(0, 8)))).toHaveLength(2);
  });

  test('a carrot wears the scarf of its run', async () => {
    const h = await hour('2026121315');
    const skin = 'o:classique.sapin.carotte.branches.charbon.neige';
    await play(h, P(42), 'scarf', melt15, { skin });
    const s = await h.snapshot();
    expect(s.carrots.find((c) => c.u.startsWith(P(42).slice(0, 8)))).toMatchObject({ skin });
  });

  test('a run of another village (another seed) does not replay', async () => {
    const h = await hour();
    // melt-00's inputs played in village 15 at melt-15's start
    const r = await play(h, P(41), 'other', { ...melt15, rle: melt00.rle, ticks: melt00.ticks, score: melt00.score });
    expect(r.status).toBe('mismatch');
  });
});

describe('ranking', () => {
  test('top 50: the best run of each player', async () => {
    const h = await hour('2026121317');
    await h.info();
    await runInDurableObject(h, (o, state) => {
      for (let i = 0; i < 60; i++)
        for (const k of [0, 1])
          state.storage.sql.exec(
            "INSERT INTO runs (run_id, player, name, score, x, y, ticks, at, status) VALUES (?, ?, ?, ?, 0, 0, 100, ?, 'verified')",
            `r${i}-${k}`,
            P(1000 + i),
            `P${i}`,
            100 + i * 10 + k * 5,
            i,
          );
    });
    const s = await h.snapshot();
    expect(s.top).toHaveLength(TOP_N);
    expect(s.top[0]).toEqual({ id: P(1059).slice(0, 8), name: 'P59', score: 100 + 590 + 5 });
    expect(s.top.map((t) => t.score)).toEqual([...s.top.map((t) => t.score)].sort((a, b) => b - a));
  });

  test('rename: his runs of the hour carry the new name', async () => {
    const h = await hour();
    await play(h, P(50), 'named', melt15);
    expect(await h.rename(P(50), 'NEW NAME')).toMatchObject({ changed: true });
    expect((await h.snapshot()).top.find((t) => t.id === P(50).slice(0, 8)).name).toBe('NEW NAME');
    expect(await h.rename(P(51), 'NOBODY')).toMatchObject({ changed: false });
    // the public echo is someone's run: it carries his name of now
    const e = await runInDurableObject(h, (o, state) =>
      state.storage.sql.exec('SELECT e.name AS echo, r.name AS run FROM echo e JOIN runs r ON r.run_id = e.run_id').one(),
    );
    expect(e.echo).toBe(e.run);
    await runInDurableObject(h, (o, state) => state.storage.sql.exec("UPDATE echo SET run_id = 'named'"));
    await h.rename(P(50), 'NEWER');
    expect((await h.echo()).name).toBe('NEWER');
  });
});

describe('hour', () => {
  test('rules frozen at creation: the tickets carry the hour’s rules', async () => {
    const h = await hour('2026121318');
    expect((await h.info()).rules).toBe(RULES);
    await runInDurableObject(h, (o, state) => state.storage.sql.exec("UPDATE meta SET v = '45' WHERE k = 'rules'"));
    expect((await h.info()).rules).toBe(45);
    const w = villageOf('2026121318');
    await clock(h, w.epoch + 4_753_000 * TICK_MS);
    expect(await h.ticket(P(60), 'r', 4_753_000)).toEqual({ ok: true });
    const t = await runInDurableObject(h, (o, state) => state.storage.sql.exec("SELECT rules FROM tickets WHERE run_id = 'r'").one());
    expect(t.rules).toBe(45);
  });

  test('purge alarm: 48 h after the end of the hour, everything goes', async () => {
    const h = await hour(AHEAD_HOUR);
    await play(await hour(AHEAD_HOUR), P(70), 'x', melt15, {}).catch(() => {}); // another village: rejected or not, it writes
    await h.setCount(`${AHEAD_HOUR}-0`, 3, 0);
    const at = await runInDurableObject(h, (o, state) => state.storage.getAlarm());
    expect(at).toBe(hourStart(AHEAD_HOUR) + 3_600_000 + KEEP_MS);
    expect(await runDurableObjectAlarm(h)).toBe(true);
    const n = await runInDurableObject(
      h,
      (o, state) => state.storage.sql.exec("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name = 'rooms'").one().n,
    );
    expect(n).toBe(0);
  });
});

describe('rooms', () => {
  test(`public shards: the ${ROOM_FILL + 1}th player goes to shard 1`, async () => {
    const h = await hour('2026121320');
    const r0 = await h.join(null);
    expect(r0).toBe('2026121320-0');
    await h.setCount(r0, ROOM_FILL - 1, 0);
    expect(await h.join(null)).toBe(r0);
    await h.setCount(r0, ROOM_FILL, 0);
    expect(await h.join(null)).toBe('2026121320-1');
    await h.setCount('2026121320-1', 2, 1);
    expect(await h.join(null)).toBe('2026121320-1');
    // a place frees up in shard 0: it fills first
    await h.setCount(r0, 5, 0);
    expect(await h.join(null)).toBe(r0);
  });

  test('a room counted full but stopped without its leaves (a crash, a deploy) is joined again', async () => {
    const h = await hour('2026121321');
    const t = Date.now();
    await clock(h, t);
    const r0 = await h.join(null);
    await h.setCount(r0, ROOM_FILL, 0); // its last count: full; the room itself has nobody
    expect(await h.join(null)).toBe('2026121321-1'); // heard from just now: believed
    await clock(h, t + 31_000);
    expect(await h.join(null)).toBe(r0); // not heard from since: asked, it is empty
  });

  test('private rooms by code', async () => {
    const h = await hour('2026121320');
    expect(await h.join('K7QXM')).toBe('2026121320-p-K7QXM');
    expect(await h.join('bad!!')).toBe(null);
    expect(await h.join('ABCD0')).toBe(null); // 0 is not in the alphabet
  });
});

describe('a day (Daily): an Hour named YYYYMMDD', () => {
  const DAY = '20261212';
  const d = villageOf(DAY);

  test('tickets all day long, none after its end', async () => {
    const h = await hour(DAY);
    const late = d.end - 30 * 60_000; // 23:30 UTC
    const t = Math.floor((late - d.epoch) / TICK_MS);
    await clock(h, late);
    expect(await h.ticket(P(80), 'd1', t)).toEqual({ ok: true });
    const after = d.end + 60_000;
    await clock(h, after);
    expect(await h.ticket(P(81), 'd2', Math.floor((after - d.epoch) / TICK_MS))).toEqual({ ok: false, why: 'hour' });
  });

  test('its rooms carry the day; purged 48 h after the end of the day', async () => {
    const h = await hour(AHEAD_DAY);
    const a = villageOf(AHEAD_DAY);
    expect(await h.join(null)).toBe(`${AHEAD_DAY}-0`);
    expect(await h.join('K7QXM')).toBe(`${AHEAD_DAY}-p-K7QXM`);
    const at = await runInDurableObject(h, (o, state) => state.storage.getAlarm());
    expect(at).toBe(a.end + KEEP_MS);
    expect(d.end - d.start).toBe(24 * 3_600_000);
    expect(a.end - a.start).toBe(24 * 3_600_000);
  });
});
