// The protocol, end to end on a local Worker (wrangler dev) with scripted WebSocket clients.
import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { RULES } from '../../game/src/sim/sim.js';
import { startWorker, Client, join, playRun, getJSON, newPid, sleep } from './harness.js';

let w;
before(async () => {
  w = await startWorker(8791);
});
after(() => w?.stop());

describe('clock', () => {
  test('t: the server time echoed with t0', async () => {
    const c = new Client(w, await join(w));
    await c.ready;
    const welcome = await c.next('w');
    assert.equal(welcome[1].rules, RULES);
    assert.ok(Math.abs(welcome[1].now - Date.now()) < 1000);
    c.send(['t', 123.5]);
    const [, t0, now] = await c.next('t');
    assert.equal(t0, 123.5);
    assert.ok(Math.abs(now - Date.now()) < 1000);
    c.close();
  });
});

describe('runs', () => {
  test('a run played online comes back verified, in the ranking', async () => {
    const room = await join(w);
    const c = new Client(w, room, { name: 'ROBOT ONE' });
    await c.ready;
    await c.next('w');
    const run = await playRun(c, 300);
    const v = await c.next('v', (m) => m[1] === run.runId, 15_000);
    assert.deepEqual(v.slice(2), [true, run.score, 1, run.score, 'verified']);
    const b = await c.next('b');
    assert.ok(b[1] >= 1);
    const key = room.slice(0, 10);
    const h = await getJSON(`${w.base}/api/hour/${key}`);
    assert.equal(h.top[0].name, 'ROBOT ONE');
    assert.equal(h.top[0].score, run.score);
    c.close();
  });

  test('a score changed by hand comes back refused', async () => {
    const c = new Client(w, await join(w));
    await c.ready;
    await c.next('w');
    const run = await playRun(c, 240, { cheat: 40 });
    const v = await c.next('v', (m) => m[1] === run.runId, 15_000);
    assert.equal(v[2], false);
    assert.equal(v[6], 'mismatch');
    assert.equal(v[7], 'replay');
    c.close();
  });

  test('an end without its start (no ticket) is refused', async () => {
    const c = new Client(w, await join(w));
    await c.ready;
    await c.next('w');
    c.send(['e', 'no-ticket', 50, 100, -500, 300, [25, 300]]);
    const v = await c.next('v', (m) => m[1] === 'no-ticket');
    assert.equal(v[6], 'rejected');
    assert.equal(v[7], 'norun'); // no 's' on this connection: the Room answers
    c.close();
  });
});

describe('refusals', () => {
  test('rules older than the hour’s: stale, closed', async () => {
    const c = new Client(w, await join(w), { rules: RULES - 1 });
    await c.ready;
    const x = await c.next('x');
    assert.equal(x[1], 'stale');
    assert.equal(await c.closedWith(15_000), 4003); // local workerd: the close frame comes after ~10 s
  });

  test('an origin that is not the game’s: refused', async () => {
    const c = new Client(w, await join(w), { origin: 'https://evil.example' });
    await assert.rejects(c.ready);
  });

  test('a bad pid: refused', async () => {
    const c = new Client(w, await join(w), { pid: 'nope' });
    await c.ready;
    assert.deepEqual((await c.next('x')).slice(1), ['bad', 'pid']);
  });

  test('one connection per player: the new one replaces the old one', async () => {
    const room = await join(w);
    const pid = newPid();
    const a = new Client(w, room, { pid });
    await a.ready;
    await a.next('w');
    const b = new Client(w, room, { pid });
    await b.ready;
    const id = (await b.next('w'))[1].id;
    assert.equal((await a.next('x'))[1], 'replaced');
    // the room counts him once
    const c = new Client(w, room);
    await c.ready;
    const welcome = await c.next('w');
    assert.equal(welcome[1].players.filter((p) => p.id === id).length, 1);
    b.close();
    c.close();
  });

  test('messages that are not the protocol: an error, nothing more', async () => {
    const c = new Client(w, await join(w));
    await c.ready;
    await c.next('w');
    c.ws.send('not json');
    assert.deepEqual((await c.next('x')).slice(1), ['bad', 'json']);
    c.send(['?']);
    assert.deepEqual((await c.next('x')).slice(1), ['bad', 'type']);
    c.close();
  });
});
