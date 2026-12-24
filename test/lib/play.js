// Bot runs played by a given runtime (node, bun) in a process of its own, to compare the engines: V8 (Node,
// workerd, Chromium) and JavaScriptCore (Bun, WebKit). Used by test/parity.js and test/fuzz.js.
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { botRun } from './determinism.js';

/** The runtime of this process: 'bun' or 'node' (Bun also sets process.versions.node). */
export const RUNTIME = process.versions.bun ? 'bun' : 'node';

/** What two engines must agree on, for each spec (botRun's options, with its seed). */
export const play = (specs) =>
  specs.map((s) => {
    const { hashes, world, map, score, ticks, dead } = botRun(s.seed, { ...s, world: true });
    return { hashes, world, map, score, ticks, dead };
  });

/** play(specs) in `runtime`: { version, runs }. Fails if another runtime answers to that name (`bun --bun`
 *  puts itself in the place of node: Bun would be compared with Bun). */
export function playIn(runtime, specs) {
  return new Promise((resolve, reject) => {
    const child = spawn(runtime, [fileURLToPath(import.meta.url)], { stdio: ['pipe', 'pipe', 'inherit'] });
    let out = '';
    child.stdout.setEncoding('utf8').on('data', (d) => (out += d));
    child.on('error', reject);
    child.on('close', (code) => {
      if (code !== 0) return reject(new Error(`${runtime} failed, exit ${code}`));
      const res = JSON.parse(out);
      if (res.runtime !== runtime) return reject(new Error(`"${runtime}" is ${res.runtime} ${res.version} here: nothing to compare`));
      resolve(res);
    });
    child.stdin.end(JSON.stringify(specs));
  });
}

/** The first tick where the runs of a spec differ, replayed tick by tick from the checkpoint before (`want` and
 *  `got`: the runs hashed every 600 ticks; `playGot(specs)`: the other engine). Null: what differs is not hashed. */
export async function firstTick(spec, want, got, playGot) {
  const n = Math.max(want.hashes.length, got.hashes.length);
  let i = 0;
  while (i < n && want.hashes[i] === got.hashes[i] && want.world[i] === got.world[i]) i++;
  if (i === n) return null;
  const fine = { ...spec, ticks: Math.min(spec.ticks ?? 3600, (i + 1) * 600), every: 1 };
  const [a] = play([fine]);
  const [b] = await playGot([fine]);
  for (let k = 0; k < Math.max(a.hashes.length, b.hashes.length); k++) {
    if (a.hashes[k] !== b.hashes[k]) return { tick: k + 1, what: 'the snowman (x, y, life, score)' };
    if (a.world[k] !== b.world[k]) return { tick: k + 1, what: 'the world (dogs, bears, bales, cars, shots…)' };
  }
  return null;
}

/** Each difference between the runs of two engines, in words. */
export async function differences(specs, want, got, playGot) {
  const out = [];
  if (got.length !== specs.length || want.length !== specs.length) return [`${got.length} runs, ${want.length} expected`];
  for (let i = 0; i < specs.length; i++) {
    const [w, g] = [want[i], got[i]];
    const label = `run ${i} ${JSON.stringify(specs[i])}`;
    const end = ({ score, ticks, dead }) => JSON.stringify({ score, ticks, dead });
    const same = w.map === g.map && end(w) === end(g) && `${w.hashes}` === `${g.hashes}` && `${w.world}` === `${g.world}`;
    if (same) continue;
    if (g.map !== w.map) out.push(`${label}: the map differs`);
    const at = await firstTick(specs[i], w, g, playGot);
    if (at) out.push(`${label}: ${at.what} differs first at tick ${at.tick}`);
    else if (g.map === w.map) out.push(`${label}: ends as ${end(g)}, expected ${end(w)}`);
  }
  return out;
}

// as a child process: the specs on stdin, the runs on stdout
if (import.meta.main) {
  let input = '';
  for await (const d of process.stdin.setEncoding('utf8')) input += d;
  const runs = play(JSON.parse(input));
  process.stdout.write(JSON.stringify({ runtime: RUNTIME, version: process.versions[RUNTIME], runs }));
}
