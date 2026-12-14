// The Node host (server/node/host.js) with a process that has accounts of its own: it names the players
// (`who`), gets their verified runs back (onRun), and the game cannot rename them. The protocol itself is
// tested against both hosts by test/protocol (PROTO_HOST=node).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHost } from '../server/node/host.js';
import { nodeSqlite } from '../server/node/sqlite.js';
import { Sim, RULES, TICK_MS, encodeRle } from '../game/src/sim/sim.js';
import { newBot, botInput } from '../game/src/sim/attract.js';
import { villageAt } from '../game/src/local/period.js';

/** A WebSocket as the host sees one: what it sends is kept, next(type) waits for a message. */
function fakeSocket() {
  const ws = new EventEmitter();
  ws.readyState = 1;
  ws.got = [];
  ws.send = (text) => (ws.got.push(JSON.parse(text)), ws.emit('got'));
  ws.close = (code) => ((ws.readyState = 3), (ws.closed = code), ws.emit('close'));
  ws.say = (m) => ws.emit('message', Buffer.from(JSON.stringify(m)), false);
  ws.next = async (type) => {
    for (;;) {
      const i = ws.got.findIndex((m) => m[0] === type);
      if (i >= 0) return ws.got.splice(i, 1)[0];
      await new Promise((r) => ws.once('got', r));
    }
  };
  return ws;
}

test('accounts: the host names the player, his verified run comes back to onRun, no renaming', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'bonhomme-host-'));
  const runs = [];
  const host = createHost({ open: await nodeSqlite(), dir, fixedNames: true, onRun: (r) => runs.push(r) });
  try {
    const v = villageAt(Date.now(), 'daily');
    const { room } = JSON.parse((await host.api('GET', new URL(`http://x/api/join?key=${v.key}`))).body);
    const ws = fakeSocket();
    host.connect(ws, room, new URLSearchParams({ pid: 'not-a-pid', name: 'IGNORED', skin: 'classique', rules: String(RULES) }), {
      player: 'account-7',
      name: 'Zoé',
    });
    const [, w] = await ws.next('w');
    assert.equal(w.room, room);

    // a run that started 110 ticks ago on the world clock and ends in about a second
    const startTick = Math.floor((Date.now() - v.epoch) / TICK_MS) - 110;
    const sim = new Sim(v.seed, { startTick });
    const bot = newBot(3);
    const inputs = [];
    while (sim.tick < 180 && !sim.p.dead) {
      const d = botInput(sim, bot);
      inputs.push(d);
      sim.step(d);
    }
    assert.ok(sim.score > 0, 'the bot went somewhere');
    ws.say(['s', 'run-1', startTick]);
    ws.say(['e', 'run-1', sim.score, Math.round(sim.p.x), Math.round(sim.p.y), sim.tick, encodeRle(inputs)]);
    const verdict = await ws.next('v');
    assert.deepEqual(verdict.slice(0, 4), ['v', 'run-1', true, sim.score]);
    assert.equal(runs.length, 1);
    assert.equal(runs[0].player, 'account-7');
    assert.equal(runs[0].score, sim.score);
    assert.equal(runs[0].key, v.key);

    const board = JSON.parse((await host.api('GET', new URL(`http://x/api/hour/${v.key}`))).body);
    assert.deepEqual(
      board.top.map((t) => [t.name, t.score]),
      [['ZOE', sim.score]],
    );

    ws.say(['n', 'HACKER']);
    assert.deepEqual(await ws.next('x'), ['x', 'name', 'refused']);
  } finally {
    await host.close();
  }
});

test('periods over for 48 h: their files are deleted when the host starts', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'bonhomme-host-'));
  for (const f of ['20200101.db', '20200101.db-wal', '2020010112.db', 'notes.txt']) writeFileSync(join(dir, f), '');
  const host = createHost({ open: await nodeSqlite(), dir });
  await host.close();
  assert.deepEqual(readdirSync(dir), ['notes.txt']);
});
