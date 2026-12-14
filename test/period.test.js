// The periods of the villages (local/period.js): a day (the default) or an hour. Their keys name the scores,
// the rooms and the server's Hour; their seeds and epochs make the village, so they must not drift.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dailySeed, dayEpoch } from '../game/src/sim/sim.js';
import {
  PERIODS,
  PERIOD_NAMES,
  periodWords,
  periodKey,
  periodOf,
  keyStart,
  validKey,
  villageOf,
  villageAt,
  joinable,
  previousKey,
  DEFAULT_PERIOD,
} from '../game/src/local/period.js';
import { parseRoom, publicRoom, privateRoom } from '../game/src/backend/protocol.js';

const AT = Date.UTC(2026, 11, 14, 9, 30); // Dec 14 2026, 09:30 UTC

test('daily is the default', () => {
  assert.equal(DEFAULT_PERIOD, 'daily');
  assert.equal(villageAt(AT).key, '20261214');
});

test('keys: YYYYMMDD for a day, YYYYMMDDHH for an hour (UTC)', () => {
  assert.equal(periodKey(AT, 'daily'), '20261214');
  assert.equal(periodKey(AT, 'hourly'), '2026121409');
  assert.equal(periodOf('20261214'), 'daily');
  assert.equal(periodOf('2026121409'), 'hourly');
  assert.equal(periodOf('202612140'), null);
  assert.equal(periodOf('bench'), null);
  assert.ok(validKey('20261231') && validKey('2026121423'));
  assert.ok(!validKey('20261232') && !validKey('2026121424') && !validKey('20261314'));
});

test('the daily village is upstream’s village of the day: same seed, same world clock', () => {
  const v = villageOf('20261214');
  assert.equal(v.period, 'daily');
  assert.equal(v.seed, dailySeed('2026-12-14'));
  assert.equal(v.epoch, dayEpoch('2026-12-14'));
  assert.equal(v.start, Date.UTC(2026, 11, 14));
  assert.equal(v.end, Date.UTC(2026, 11, 15));
});

test('the hourly village as before: seed jour:<key>, world 22 h ahead', () => {
  const v = villageOf('2026121409');
  assert.equal(v.period, 'hourly');
  assert.equal(v.seed, 'jour:2026121409');
  assert.equal(v.start, keyStart('2026121409'));
  assert.equal(v.start, Date.UTC(2026, 11, 14, 9));
  assert.equal(v.end - v.start, 3_600_000);
  assert.equal(v.epoch, v.start - 22 * 3_600_000);
  assert.notEqual(v.seed, villageOf('20261214').seed);
});

test('rooms of a day and rooms of an hour', () => {
  assert.deepEqual(parseRoom(publicRoom('20261214', 3)), { key: '20261214', shard: 3, code: null });
  assert.deepEqual(parseRoom(privateRoom('20261214', 'K7QXM')), { key: '20261214', shard: null, code: 'K7QXM' });
  assert.deepEqual(parseRoom(publicRoom('2026121409', 0)), { key: '2026121409', shard: 0, code: null });
  assert.equal(parseRoom('202612140-0'), null);
  assert.equal(parseRoom('20261214090-0'), null);
});

test('every period is complete, and keys of two periods never look alike', () => {
  const at = Date.UTC(2026, 11, 14, 9, 30);
  for (const p of PERIOD_NAMES) {
    const P = PERIODS[p];
    for (const f of ['key', 'start', 'end', 'seed']) assert.equal(typeof P[f], 'function', `${p}.${f}`);
    const words = periodWords(p);
    for (const w of ['label', 'title', 'of', 'this', 'This', 'prev1', 'prev2', 'localPrev1', 'localPrev2'])
      assert.ok(words[w] && !words[w].startsWith('period.'), `${p}: ${w}`);
    assert.match(words.unitBest('1,371'), /1,371/);
    const key = periodKey(at, p);
    assert.equal(periodOf(key), p);
    const v = villageOf(key);
    assert.ok(v.start <= at && at < v.end && v.seed.startsWith('jour:'), p);
  }
});

test('previousKey: yesterday, the hour before (UTC, across months, years and days)', () => {
  assert.equal(previousKey('20261214'), '20261213');
  assert.equal(previousKey('20261201'), '20261130');
  assert.equal(previousKey('20270101'), '20261231');
  assert.equal(previousKey('20280301'), '20280229');
  assert.equal(previousKey('2026121409'), '2026121408');
  assert.equal(previousKey('2026121400'), '2026121323');
  assert.equal(previousKey('2027010100'), '2026123123');
  assert.equal(previousKey('bench'), null);
  // for every period: the one that ends where `key` starts, a key of the same period
  for (const p of PERIOD_NAMES) {
    const key = periodKey(AT, p);
    const prev = previousKey(key);
    assert.equal(periodOf(prev), p);
    assert.ok(validKey(prev));
    assert.equal(villageOf(prev).end, villageOf(key).start, p);
  }
});

test('joinable: a minute before the start, until 21 min after the end (a run still going), for every period', () => {
  const now = Date.UTC(2026, 11, 14, 9, 30);
  assert.ok(joinable('2026121409', now) && joinable('2026121409', Date.UTC(2026, 11, 14, 10, 20)));
  assert.ok(!joinable('2026121409', Date.UTC(2026, 11, 14, 10, 22)) && !joinable('2026121410', now));
  assert.ok(joinable('2026121410', Date.UTC(2026, 11, 14, 9, 59, 30)));
  const mid = Date.UTC(2026, 11, 15);
  assert.ok(joinable('20261214', mid + 20 * 60_000) && !joinable('20261214', mid + 22 * 60_000));
  assert.ok(joinable('20261215', mid - 30_000) && !joinable('20261215', mid - 2 * 60_000));
  assert.ok(!joinable('20261214', now - 2 * 86_400_000) && !joinable('20261232', now));
});
