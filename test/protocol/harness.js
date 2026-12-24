// The protocol tests' world: a local server (the Worker in wrangler dev, or the Node host) and scripted
// WebSocket clients.
import { spawn } from 'node:child_process';
import { createWriteStream, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';
import WebSocket from 'ws';
import { RULES, TICK_MS, Sim, encodeRle, DASH, dashMin } from '../../game/src/sim/sim.js';
import { newBot, botInput } from '../../game/src/sim/attract.js';
import { villageAt, villageOf, hourKey } from '../../game/src/local/period.js';
import { parseRoom } from '../../game/src/backend/protocol.js';

export const ORIGIN = 'http://localhost:3000';
const SERVER_DIR = new URL('../../server/', import.meta.url).pathname;

/** The server the tests talk to: the Worker (wrangler dev), or with PROTO_HOST=node (or bun) the host of
 *  server/node, run by that runtime. */
const PROTO_HOST = process.env.PROTO_HOST;
if (PROTO_HOST && !['node', 'bun'].includes(PROTO_HOST)) throw new Error(`PROTO_HOST=${PROTO_HOST}: node or bun`);

/** The server on `port`, ready to answer; stop() kills it. `logFile`: its output also goes there; `runtime`:
 *  the host of server/node run by it ('node', 'bun'), whatever PROTO_HOST says. */
export async function startWorker(port = 8791, { logFile, runtime = PROTO_HOST } = {}) {
  const data = `/tmp/bonhomme-proto-${port}-${Date.now()}`;
  const proc = runtime
    ? spawn(runtime, ['node/serve.js', '--port', String(port), '--dir', data, '--thread'], {
        cwd: SERVER_DIR,
        env: { ...process.env, TEST: '1' },
        stdio: ['ignore', 'pipe', 'pipe'],
        detached: true,
      })
    : spawn('bunx', ['wrangler', 'dev', '--port', String(port), '--var', 'TEST:1', '--persist-to', data], {
        cwd: SERVER_DIR,
        stdio: ['ignore', 'pipe', 'pipe'],
        detached: true,
      });
  let log = '';
  let file = null;
  if (logFile) {
    mkdirSync(dirname(logFile), { recursive: true });
    file = createWriteStream(logFile).on('error', () => {});
    proc.on('close', () => file.end()); // after its last words
  }
  const out = (d) => ((log += d), file?.write(d));
  proc.stdout.on('data', out);
  proc.stderr.on('data', out);
  const base = `http://localhost:${port}`;
  for (let i = 0; i < 120; i++) {
    try {
      const r = await fetch(`${base}/api/time`);
      if (r.ok) break;
    } catch {}
    if (i === 119) throw new Error(`the server did not start:\n${log}`);
    await sleep(500);
  }
  return {
    base,
    host: `localhost:${port}`,
    stop() {
      try {
        process.kill(-proc.pid, 'SIGTERM');
      } catch {}
    },
  };
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const newPid = () => randomBytes(16).toString('hex');

export async function getJSON(url) {
  const r = await fetch(url, { headers: { Origin: ORIGIN } });
  return r.json();
}

/** The room to join for the current hour (or a private one). */
export async function join(w, code) {
  const q = new URLSearchParams({ key: hourKey(Date.now()) });
  if (code) q.set('code', code);
  return (await getJSON(`${w.base}/api/join?${q}`)).room;
}

/** A scripted player: every message received is kept; next() waits for one. */
export class Client {
  constructor(w, room, { pid = newPid(), name = 'TESTER', rules = RULES, origin = ORIGIN, skin = 'classique' } = {}) {
    this.pid = pid;
    this.room = room;
    this.msgs = [];
    this.waiters = [];
    this.closed = null;
    const q = new URLSearchParams({ pid, name, skin, rules: String(rules), build: 'test' });
    this.ws = new WebSocket(`ws://${w.host}/parties/room/${room}?${q}`, { headers: origin ? { Origin: origin } : {} });
    this.ready = new Promise((res, rej) => {
      this.ws.on('open', res);
      this.ws.on('error', rej);
      this.ws.on('unexpected-response', (req, r) => rej(new Error(`HTTP ${r.statusCode}`)));
    });
    this.ws.on('message', (d) => {
      const m = JSON.parse(String(d));
      this.msgs.push(m);
      for (const w of [...this.waiters]) if (w.pred(m)) (this.waiters.splice(this.waiters.indexOf(w), 1), w.res(m));
    });
    this.ws.on('close', (code) => {
      this.closed = code;
      for (const w of [...this.waiters]) if (w.closeOk) w.res(['closed', code]);
    });
  }
  send(m) {
    this.ws.send(JSON.stringify(m));
  }
  /** The first message (already received or to come) matching `type` and `pred`. */
  next(type, pred = () => true, timeout = 10_000) {
    const ok = (m) => m[0] === type && pred(m);
    const i = this.msgs.findIndex(ok);
    if (i >= 0) return Promise.resolve(this.msgs.splice(i, 1)[0]);
    return new Promise((res, rej) => {
      const w = { pred: ok, res: (m) => (clearTimeout(t), this.msgs.splice(this.msgs.indexOf(m), 1), res(m)) };
      const t = setTimeout(() => (this.waiters.splice(this.waiters.indexOf(w), 1), rej(new Error(`no ${type} within ${timeout} ms`))), timeout);
      this.waiters.push(w);
    });
  }
  /** Waits for the socket to close; its code. */
  async closedWith(timeout = 10_000) {
    const t0 = Date.now();
    while (this.closed == null && Date.now() - t0 < timeout) await sleep(20);
    return this.closed;
  }
  close() {
    this.ws.close();
  }
}

/** The menu's bot (attract.js, whose runs the sim tests record) does not roll; a scripted player does, against
 *  what stops him (a house, a fence) for a second, when he can. */
function rollWhenStuck(sim, d, m) {
  const p = sim.p;
  if (p.maxProgress < m.best - 2) ((m.best = p.maxProgress), (m.at = sim.tick));
  const can = !p.dashCd && !p.roll && !p.dash && !p.air && p.life > dashMin(sim.rules) + 20;
  if (sim.tick - m.at > 60 && can && d > 0 && d < DASH) return ((m.at = sim.tick), d | DASH);
  return d;
}

/**
 * A run of `ticks` ticks played by the bot on the village of its room (its day or its hour; the current hour
 * when the room is not named), in real time: ['s'] at its start, ['p']
 * every 16 ticks as the world clock goes, ['e'] at its end (alive: he goes back to the menu).
 * @returns {{ runId, startTick, score, x, y, ticks, rle }}
 */
export async function playRun(c, ticks, { sendP = true, cheat = 0, at = Date.now } = {}) {
  const key = parseRoom(c.room)?.key;
  const v = key ? villageOf(key) : villageAt(at(), 'hourly');
  const runId = randomUUID();
  const startTick = Math.floor((at() - v.epoch) / TICK_MS) + 6;
  c.send(['s', runId, startTick]);
  const sim = new Sim(v.seed, { startTick });
  const bot = newBot(3);
  const stuck = { best: 0, at: 0 };
  const inputs = [];
  let samples = [];
  let tick0 = 0;
  while (sim.tick < ticks && !sim.p.dead) {
    const target = Math.floor((at() - v.epoch) / TICK_MS) - startTick;
    while (sim.tick < Math.min(ticks, target) && !sim.p.dead) {
      const d = rollWhenStuck(sim, botInput(sim, bot), stuck);
      inputs.push(d);
      sim.step(d);
      if (sim.tick % 4 === 0) {
        if (!samples.length) tick0 = sim.tick;
        samples.push(Math.round(sim.p.x), Math.round(sim.p.y), Math.round(sim.p.life), 0);
        if (samples.length === 16) {
          if (sendP) c.send(['p', tick0, ...samples]);
          samples = [];
        }
      }
    }
    await sleep(15);
  }
  const run = { runId, startTick, score: sim.score + cheat, x: Math.round(sim.p.x), y: Math.round(sim.p.y), ticks: sim.tick, rle: encodeRle(inputs) };
  c.send(['e', runId, run.score, run.x, run.y, run.ticks, run.rle]);
  return run;
}
