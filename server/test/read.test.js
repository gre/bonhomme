// The read routes of the Worker for the period before (yesterday's podium, the hour before's): served
// without a join until 48 h after its end, and cached long once its runs are all in.
import { test, expect } from 'vitest';
import { exports } from 'cloudflare:workers';
import { knownKey, boardMaxAge } from '../src/index.js';
import { villageOf, periodKey, previousKey, PERIOD_NAMES } from '../../game/src/local/period.js';
import { END_GRACE_MS, KEEP_MS } from '../../game/src/backend/protocol.js';

const AT = Date.UTC(2026, 11, 14, 9, 30);

test('the period before is still known; the one 48 h after its end is not', () => {
  for (const p of PERIOD_NAMES) {
    const prev = previousKey(periodKey(AT, p));
    expect(knownKey(prev, AT), p).toBe(true);
    expect(knownKey(prev, villageOf(prev).end + KEEP_MS + 1), p).toBe(false);
  }
  expect(knownKey('20261212', AT)).toBe(true); // ended 33 h 30 min ago
  expect(knownKey('20261211', AT)).toBe(false); // ended 57 h 30 min ago
});

test('a ranking is cached 5 s while runs can come in, an hour after', () => {
  for (const p of PERIOD_NAMES) {
    const key = periodKey(AT, p);
    const v = villageOf(key);
    expect(boardMaxAge(key, AT), p).toBe(5);
    expect(boardMaxAge(key, v.end + END_GRACE_MS - 1), p).toBe(5);
    expect(boardMaxAge(key, v.end + END_GRACE_MS + 1), p).toBe(3600);
  }
});

test('GET /api/hour/<the period before>: its board, without a join', async () => {
  for (const p of PERIOD_NAMES) {
    const prev = previousKey(periodKey(Date.now(), p));
    const res = await exports.default.fetch(`http://localhost/api/hour/${prev}`, { headers: { Origin: 'http://localhost:4222' } });
    expect(res.status, p).toBe(200);
    const b = await res.json();
    expect(b).toMatchObject({ key: prev, top: [], carrots: [] });
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe('http://localhost:4222');
  }
});
