// The replay's cost: each recorded run (server/test/fixtures/*.json) replayed in Bun (or in Node: node server/test/bench.js), and in workerd
// (wrangler dev with BENCH=1, POST /api/bench). workerd freezes its clocks during a request, so the time is
// taken from outside: the slope over runs of different lengths (ms per tick) leaves the request's own cost
// out. The result, for a run of 20 minutes (MAX_TICKS), is what the Hour spends on its longest replay.
//   bun run bench
import { readdirSync, readFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { verifyRun } from '../src/verify.js';
import { MAX_TICKS } from '../../game/src/sim/sim.js';

const DIR = new URL('./fixtures/', import.meta.url);
const PORT = 8811;
const REPEAT = 5;
const runs = readdirSync(DIR)
  .filter((f) => f.endsWith('.json'))
  .map((f) => JSON.parse(readFileSync(new URL(f, DIR), 'utf8')))
  .sort((a, b) => a.ticks - b.ticks);

const median = (xs) => [...xs].sort((a, b) => a - b)[xs.length >> 1];
/** Least squares: ms = a + b · ticks. */
function fit(points) {
  const n = points.length;
  const mx = points.reduce((s, p) => s + p[0], 0) / n;
  const my = points.reduce((s, p) => s + p[1], 0) / n;
  const b = points.reduce((s, p) => s + (p[0] - mx) * (p[1] - my), 0) / points.reduce((s, p) => s + (p[0] - mx) ** 2, 0);
  return { a: my - b * mx, b };
}

async function measure(label, one) {
  const points = [];
  for (const f of runs) {
    const ms = [];
    for (let i = 0; i < REPEAT; i++) ms.push(await one(f));
    const m = median(ms);
    points.push([f.ticks, m]);
    console.log(`  ${label} ${f.name.padEnd(18)} ${String(f.ticks).padStart(6)} ticks ${m.toFixed(1).padStart(8)} ms`);
  }
  const { a, b } = fit(points);
  console.log(
    `  ${label}: ${(b * 1000).toFixed(2)} ms per 1000 ticks (+ ${a.toFixed(1)} ms each), 20 minutes (${MAX_TICKS} ticks): ${(b * MAX_TICKS).toFixed(0)} ms\n`,
  );
}

console.log(`${runs.length} runs, the longest ${runs.at(-1).ticks} ticks\n`);
await measure(process.versions.bun ? 'bun' : 'node', async (f) => {
  const t0 = performance.now();
  const r = verifyRun(f, { track: true, shared: false }); // (each replay makes its chunks: a run alone)
  if (!r.ok) throw new Error(`${f.name}: ${r.why}`);
  return performance.now() - t0;
});

const proc = spawn('bunx', ['wrangler', 'dev', '--port', String(PORT), '--var', 'BENCH:1', '--persist-to', `/tmp/bonhomme-bench-${Date.now()}`], {
  cwd: new URL('..', import.meta.url).pathname,
  stdio: ['ignore', 'pipe', 'pipe'],
  detached: true,
});
let log = '';
proc.stdout.on('data', (d) => (log += d));
proc.stderr.on('data', (d) => (log += d));
try {
  const base = `http://localhost:${PORT}`;
  for (let i = 0; ; i++) {
    try {
      if ((await fetch(`${base}/api/time`)).ok) break;
    } catch {}
    if (i > 240) throw new Error(`wrangler dev did not start:\n${log}`);
    await new Promise((r) => setTimeout(r, 500));
  }
  await measure('workerd', async (f) => {
    const t0 = performance.now();
    const r = await (await fetch(`${base}/api/bench`, { method: 'POST', body: JSON.stringify(f) })).json();
    if (!r.ok) throw new Error(`${f.name}: not ok`);
    return performance.now() - t0;
  });
} finally {
  process.kill(-proc.pid, 'SIGTERM');
}
