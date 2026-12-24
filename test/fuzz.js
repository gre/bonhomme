// Fuzz of the determinism (nightly, .github/workflows/fuzz.yml): random villages (daily and hourly seeds),
// random start ticks, the bot with or without shopping (and pauses), longer runs than the determinism test. Each run is
//   - played in Bun (the reference here), hashing the snowman (`hashes`) and the
//     rest of the world (`world`) every 600 ticks, plus the map;
//   - replayed by the server's verify (server/src/verify.js) from its inputs: it must give the same score;
//   - played in Node (V8, as the server's workerd), then in Chromium, Firefox and WebKit (Playwright): the
//     same hashes.
// A difference prints the fuzz seed, the run and the first tick that differs. One fuzz seed, one set of runs:
//   bun run test:fuzz --seed=123456 [--runs=40] [--ticks=18000] [--browsers=chromium,firefox,webkit | none]
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { RULES, encodeRle } from '../game/src/sim/sim.js';
import { verifyRun } from '../server/src/verify.js';
import { botRun } from './lib/determinism.js';
import { eventKey } from './lib/coverage.js';
import { RUNTIME, differences, playIn } from './lib/play.js';

const arg = (name, def) => {
  const a = process.argv.find((s) => s.startsWith(`--${name}=`));
  return a ? a.slice(name.length + 3) : def;
};
const seed = +arg('seed', (Math.random() * 2 ** 31) >>> 0) >>> 0;
const nRuns = +arg('runs', 40);
const ticks = +arg('ticks', 18_000); // 5 minutes (most runs melt before)
const browsers = arg('browsers', 'chromium,firefox,webkit')
  .split(',')
  .filter((b) => b && b !== 'none');
const unknown = browsers.filter((b) => !['chromium', 'firefox', 'webkit'].includes(b));
if (unknown.length) (console.error(`unknown browser: ${unknown.join(', ')} (chromium, firefox, webkit or none)`), process.exit(2));

const other = RUNTIME === 'bun' ? 'node' : 'bun';
const repro = `bun run test:fuzz --seed=${seed} --runs=${nRuns} --ticks=${ticks}`;
console.log(`fuzz seed ${seed}: ${nRuns} runs of up to ${ticks} ticks, rules ${RULES}, ${[RUNTIME, other, ...browsers].join(' + ')}`);
console.log(`reproduce: ${repro}\n`);

// ── the runs of this seed ──
const lcg = (s) => () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296;
const r = lcg(seed ^ 0x5bd1e995);
const day0 = Date.UTC(2026, 0, 1);
const specs = Array.from({ length: nRuns }, () => {
  const iso = new Date(day0 + Math.floor(r() * 5 * 8766) * 3600e3).toISOString();
  const village = r() < 0.25 ? `jour:${iso.slice(0, 10)}` : `jour:${iso.slice(0, 13).replace(/[-T]/g, '')}`;
  return { seed: village, startTick: Math.floor(r() * 5_400_000), botSeed: 1 + Math.floor(r() * 1e6), shop: r() < 0.5, pause: r() < 0.3, ticks };
});
const label = (i) => `run ${i} ${JSON.stringify(specs[i])}`;

const failures = [];
const fail = (msg) => (failures.push(msg), console.log(`FAIL ${msg}`));

// ── this runtime, and the server's replay ──
const t0 = Date.now();
const met = new Map();
const ref = specs.map((s, i) => {
  const run = botRun(s.seed, {
    ...s,
    record: true,
    world: true,
    observe: (sim) => sim.events.forEach((e) => met.set(eventKey(e), (met.get(eventKey(e)) || 0) + 1)),
  });
  const v = verifyRun({ seed: s.seed, startTick: s.startTick, rules: RULES, rle: encodeRle(run.inputs), ticks: run.ticks, score: run.score });
  const ok = v.ok && v.dead === run.dead;
  console.log(
    `  ${String(i).padStart(2)} ${s.seed.padEnd(16)} start ${String(s.startTick).padStart(7)} bot ${String(s.botSeed).padStart(6)}${s.shop ? ' shop' : '     '}${s.pause ? ' pause' : '      '}  ${String(run.ticks).padStart(5)} ticks ${String(run.score).padStart(5)} m ${run.dead ? 'melted' : 'alive '}  verify ${ok ? 'ok' : 'FAIL'}`,
  );
  if (!ok)
    fail(
      `${label(i)}: the server's replay gives ${JSON.stringify({ ok: v.ok, why: v.why, score: v.score, dead: v.dead })}, the run ${JSON.stringify({ score: run.score, dead: run.dead })}`,
    );
  delete run.inputs;
  return run;
});
const nTicks = ref.reduce((a, x) => a + x.ticks, 0);
console.log(`\n${RUNTIME}: ${nTicks} ticks in ${Date.now() - t0} ms; events met: ${[...met.keys()].sort().join(' ')}\n`);

/** The runs of another engine against ours; `play(specs)` plays runs there. */
async function compare(name, version, got, play, t1) {
  const bad = await differences(specs, ref, got, play);
  for (const b of bad) fail(`${name} differs from ${RUNTIME}, ${b}`);
  console.log(`${name.padEnd(8)} ${version}: ${bad.length ? 'runs differ' : `the same ${specs.length} runs as ${RUNTIME}`} (${Date.now() - t1} ms)`);
}

// ── the other runtime ──
{
  const t1 = Date.now();
  const { version, runs } = await playIn(other, specs);
  await compare(other, version, runs, async (list) => (await playIn(other, list)).runs, t1);
}

// ── the browsers ──
if (browsers.length) {
  const { chromium, firefox, webkit } = await import('playwright');
  const engines = { chromium, firefox, webkit };
  const root = fileURLToPath(new URL('..', import.meta.url));
  const types = { '.js': 'text/javascript', '.html': 'text/html', '.json': 'application/json' };
  const server = createServer(async (req, res) => {
    try {
      const path = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname));
      if (path.includes('..')) throw new Error();
      const body = await readFile(join(root, path));
      res.writeHead(200, { 'content-type': types[extname(path)] || 'application/octet-stream' });
      res.end(body);
    } catch {
      res.writeHead(404).end();
    }
  });
  await new Promise((ok) => server.listen(+arg('port', 0), '127.0.0.1', ok));
  const base = `http://127.0.0.1:${server.address().port}`;

  const playPage = (page, list) =>
    page.evaluate(async (list) => {
      const { botRun } = await import('/test/lib/determinism.js');
      return list.map((s) => {
        const { hashes, world, map, score, ticks, dead } = botRun(s.seed, { ...s, world: true });
        return { hashes, world, map, score, ticks, dead };
      });
    }, list);

  for (const name of browsers) {
    const t1 = Date.now();
    const browser = await engines[name].launch();
    const page = await browser.newPage();
    await page.goto(`${base}/test/e2e/blank.html`);
    const got = await playPage(page, specs);
    await compare(name, browser.version(), got, (list) => playPage(page, list), t1);
    await browser.close();
  }
  server.close();
}

if (failures.length) {
  console.log(`\n${failures.length} failure(s), fuzz seed ${seed}. Reproduce: ${repro}`);
  process.exit(1);
}
console.log(`\nok: fuzz seed ${seed}`);
