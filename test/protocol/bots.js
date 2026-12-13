// Bots playing on a local server, without end: node test/protocol/bots.js [count] [host]
// How many are there drifts at random between half of `count` and `count`: bots come and go.
// Each one joins the hour's room, plays a real run (the attract bot, in real time, so the server verifies
// it), rests a few seconds in the menu, and plays again.
import { Client, join, playRun, sleep } from './harness.js';
import { ITEMS, DEFAULT_OUTFIT, encodeOutfit } from '../../game/src/sim/look.js';

const N = Number(process.argv[2] || 20);
const host = process.argv[3] || 'localhost:8787';
const w = { host, base: `http://${host}` };
const NAMES = [
  'NEIGE',
  'FLOCON',
  'GIVRE',
  'BOULE',
  'CAROTTE',
  'MOUFLE',
  'LUGE',
  'SAPIN',
  'GLACON',
  'BLIZZARD',
  'FRIMAS',
  'POLAIRE',
  'YETI',
  'IGLOO',
  'GRESIL',
  'BONNET',
  'ECHARPE',
  'HIVER',
  'NOEL',
  'AVALANCHE',
];

/** The bots wanted at this time: bot i plays while i < target. */
let target = N;
(function drift() {
  target = Math.max(Math.ceil(N / 2), Math.min(N, target + Math.round((Math.random() - 0.5) * 6)));
  console.log(`-- ${target} bots wanted`);
  setTimeout(drift, 20_000 + Math.random() * 40_000);
})();

let runs = 0;
let verified = 0;
async function bot(i) {
  const name = NAMES[i % NAMES.length] + (i >= NAMES.length ? i : '');
  const skin = encodeOutfit({ ...DEFAULT_OUTFIT, scarf: ITEMS.scarf[i % ITEMS.scarf.length].id });
  for (;;) {
    while (i >= target) await sleep(1000 + Math.random() * 4000);
    try {
      const c = new Client(w, await join(w), { name, skin });
      await c.ready;
      for (let k = 0; c.closed == null; k++) {
        // the longest a run may last: most melt well before
        const run = await playRun(c, 20 * 60 * 60, { at: Date.now });
        const v = await c.next('v', (m) => m[1] === run.runId, 30_000).catch(() => null);
        runs++;
        if (v?.[6] === 'verified') verified++;
        console.log(
          `${name}: ${run.score} m in ${Math.round(run.ticks / 60)} s, ${v ? v[6] + (v[4] ? ' #' + v[4] : '') : 'no verdict'} (${verified}/${runs} verified)`,
        );
        await sleep(3000 + Math.random() * 12_000);
        if (i >= target) {
          c.close(); // gone for now
          break;
        }
      }
    } catch (e) {
      console.log(`${name}: ${e.message}`);
    }
    await sleep(5000);
  }
}

for (let i = 0; i < N; i++) {
  bot(i);
  await sleep(700); // not all at once
}
