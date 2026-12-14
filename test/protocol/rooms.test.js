// Rooms: public shards filled up to ROOM_FILL, a full room refuses, private rooms by code, many players from one place.
import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { ROOM_FILL, ROOM_CAP, EMOTES, EMOTE_EVERY_MS } from '../../game/src/backend/protocol.js';
import { hourKey, periodKey } from '../../game/src/local/period.js';
import { startWorker, Client, join, sleep } from './harness.js';

let w;
before(async () => {
  w = await startWorker(8793);
});
after(() => w?.stop());

async function enter(room, opt) {
  const c = new Client(w, room, opt);
  await c.ready;
  await c.next('w');
  return c;
}

describe('public shards', () => {
  test(`the ${ROOM_FILL + 1}th player goes to shard 1; the room counts its players as they come and go`, async () => {
    const key = hourKey(Date.now());
    const clients = [];
    for (let i = 0; i < ROOM_FILL; i++) {
      const room = await join(w);
      assert.equal(room, `${key}-0`, `player ${i + 1}`);
      clients.push(await enter(room));
    }
    assert.equal(await join(w), `${key}-1`);
    // one leaves shard 0: the next player gets his place
    clients.pop().close();
    await sleep(500);
    assert.equal(await join(w), `${key}-0`);
    for (const c of clients) c.close();
  });

  test(`a full room (${ROOM_CAP}) refuses the next one`, async () => {
    const room = `${hourKey(Date.now())}-7`;
    const clients = [];
    for (let i = 0; i < ROOM_CAP; i++) clients.push(await enter(room));
    const late = new Client(w, room);
    await late.ready;
    assert.equal((await late.next('x'))[1], 'full');
    for (const c of clients) c.close();
  });
});

describe('private rooms', () => {
  test('a code brings two players together, apart from the public shards', async () => {
    const room = await join(w, 'K7QXM');
    assert.equal(room, `${hourKey(Date.now())}-p-K7QXM`);
    const a = await enter(room, { name: 'ALICE' });
    const b = await enter(await join(w, 'K7QXM'), { name: 'BOB' });
    assert.deepEqual((await a.next('j')).slice(2, 3), ['BOB']);
    const lone = await enter(await join(w));
    await sleep(300);
    assert.equal(a.msgs.filter((m) => m[0] === 'j').length, 0); // nobody else came in
    a.close();
    b.close();
    lone.close();
  });

  test('a day (Daily) has its own rooms: /api/join gives one, a player is welcomed there', async () => {
    const day = periodKey(Date.now(), 'daily');
    const room = await (await fetch(`${w.base}/api/join?key=${day}`)).json();
    assert.equal(room.room, `${day}-0`);
    const c = await enter(room.room);
    assert.equal(c.closed, null);
    c.close();
    const old = await fetch(`${w.base}/api/join?key=${periodKey(Date.now() - 3 * 86_400_000, 'daily')}`);
    assert.equal(old.status, 400);
  });

  test('a bad code: refused by /api/join', async () => {
    const r = await fetch(`${w.base}/api/join?key=${hourKey(Date.now())}&code=OOPS0`);
    assert.equal(r.status, 400);
  });
});

describe('limits', () => {
  test('players from one place (one IP: a school, a family) are all welcome: the IP is never read', async () => {
    const room = `${hourKey(Date.now())}-9`;
    const same = [];
    for (let i = 0; i < 8; i++) same.push(await enter(room));
    assert.equal(same.length, 8);
    assert.ok(same.every((c) => c.closed == null));
    for (const c of same) c.close();
  });

  test('positions: at most 6 a second relayed', async () => {
    const room = `${hourKey(Date.now())}-8`;
    const a = await enter(room);
    const b = await enter(room);
    a.send(['s', 'r1', 1]);
    // the room counts per second of its clock: the burst within one second (not across two)
    while (Date.now() % 1000 > 300) await sleep(10);
    for (let i = 0; i < 20; i++) a.send(['p', i * 16, 100, -i, 200, 0]);
    await sleep(800);
    const got = b.msgs.filter((m) => m[0] === 'p').length;
    assert.ok(got <= 6 && got >= 5, `relayed ${got}`);
    a.close();
    b.close();
  });

  test('an end without a start: refused, no carrot shown to the others', async () => {
    const room = `${hourKey(Date.now())}-6`;
    const a = await enter(room);
    const b = await enter(room);
    a.send(['e', 'nope', 99999999, -99999, 123456789, 600, [0, 600]]);
    assert.deepEqual((await a.next('v')).slice(2), [false, 0, null, 0, 'rejected', 'norun']);
    await sleep(300);
    assert.equal(b.msgs.filter((m) => m[0] === 'e').length, 0);
    a.close();
    b.close();
  });

  test('a name changes at most once in 10 s', async () => {
    const room = `${hourKey(Date.now())}-5`;
    const a = await enter(room);
    const b = await enter(room);
    a.send(['n', 'FIRST']);
    assert.deepEqual((await b.next('n')).slice(2), ['FIRST']);
    a.send(['n', 'SECOND']);
    assert.deepEqual((await a.next('x')).slice(1), ['name', 'rate']);
    a.close();
    b.close();
  });

  test('a new look (scarf, hat, hands) reaches the others; a bad look string is refused', async () => {
    const room = `${hourKey(Date.now())}-4`;
    const a = await enter(room);
    const b = await enter(room);
    const skin = 'o:roi.or.carotte.lanterne.charbon.neige';
    a.send(['k', skin]);
    assert.deepEqual((await b.next('k')).slice(2), [skin]);
    a.send(['k', '<script>']);
    assert.deepEqual((await a.next('x')).slice(1), ['bad', 'k']);
    a.close();
    b.close();
  });

  test('emotes: said in the welcome, relayed to the others (not back), one per 1.5 s, a bad one refused', async () => {
    const room = `${hourKey(Date.now())}-3`;
    const a = new Client(w, room);
    await a.ready;
    assert.equal((await a.next('w'))[1].emotes, EMOTES.length);
    const b = await enter(room);
    a.send(['m', 1]);
    const m = await b.next('m');
    assert.equal(m[2], 1);
    assert.match(m[1], /^[0-9a-f]{8}$/);
    for (let i = 0; i < 5; i++) a.send(['m', 2]); // too soon (under EMOTE_EVERY_MS - EMOTE_SLACK_MS): dropped
    await sleep(300);
    assert.equal(b.msgs.filter((x) => x[0] === 'm').length, 0);
    await sleep(EMOTE_EVERY_MS);
    a.send(['m', 3]);
    assert.equal((await b.next('m'))[2], 3);
    for (const bad of [EMOTES.length, -1, 1.5, 'hello', null]) {
      a.send(['m', bad]);
      assert.deepEqual((await a.next('x')).slice(1), ['bad', 'm']);
    }
    assert.equal(a.msgs.filter((x) => x[0] === 'm').length, 0); // never back to the sender
    assert.equal(a.closed, null);
    a.close();
    b.close();
  });
});
