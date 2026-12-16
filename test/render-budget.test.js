// The render budget: the real renderer, run in Node on a fake WebGL 2 context (test/lib/render-bench.js), over
// fixed situations (the menu, the start, a village with its grizzly, the merchant) at low, medium and high.
// Counts only, deterministic: what each part of the scene costs in draw calls, per frame. Every feature keeps
// or improves rendering performance: a change that draws more fails here, with what grew and what to do
// (docs/PERF.md « Budget »). The budget: test/render-budget.json.
//   node test/render-budget.test.js --print    the numbers measured now, against the budget
//   node test/render-budget.test.js --write    the budget rewritten from them (measured + headroom)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import fs from 'node:fs';

const BUDGET_FILE = new URL('./render-budget.json', import.meta.url);
const BENCH = new URL('./lib/render-bench.js', import.meta.url);
const TIERS = ['low', 'medium', 'high'];
const PRINT = process.argv.includes('--print');
const WRITE = process.argv.includes('--write');

/** Room left above a measured count: 10 % and at least 1 (counts move a little with unrelated changes). */
const headroom = (n) => n + Math.max(1, Math.ceil(n * 0.1));

// Keys of the quality preset the renderer may read without any level defining them: study toggles that only
// ?qx= sets (docs/PERF.md), off by default. Any other key read must exist in Q (render3d/renderer.js).
const QX_ONLY = ['bloomPass', 'carCones', 'carHalos', 'carMaxX', 'farClip', 'fogBanks', 'gfTrail', 'trailEvery', 'unshare'];
// Read, but defined by no level: known bugs, each with its fix. Drop an entry when its fix lands.
const KNOWN_MISSING = {
  low: 'renderer.js #updateCarrots reads this.q.low, never defined (the longer lead of the fall markers at low never applies): fixed on branch render-safe-falls (Q.low.fallLead)',
};

const ADVICE = [
  'What to do (AGENTS.md « Performance »): merge the meshes of each rigid part, one per material (mergePivot, render3d/models.js);',
  'draw repeated things with one InstancedMesh (render3d/instanced.js); never give one material to both a Mesh and an InstancedMesh',
  '(withTwin); hide a mesh while it is empty; keep what is off screen out of the passes (culling, jobs built ahead); castShadow only',
  'where the shadow shows. If the cost is worth it: raise the budget in the same PR (node test/render-budget.test.js --write) and justify',
  'it in the PR body.',
].join('\n');

/** One tier measured in its own process (its own module state, the three side by side). */
function measure(tier) {
  return new Promise((resolve, reject) => {
    const child = fork(BENCH, [tier], { stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
    let err = '';
    let res = null;
    child.stderr.on('data', (d) => (err += d));
    child.on('message', (m) => (res = m));
    child.on('error', reject);
    child.on('exit', (code) => (res && code === 0 ? resolve(res) : reject(new Error(`render bench (${tier}) failed, exit ${code}\n${err.slice(-4000)}`))));
  });
}

const t0 = Date.now();
const results = Object.fromEntries((await Promise.all(TIERS.map(measure))).map((r) => [r.tier, r]));
const seconds = ((Date.now() - t0) / 1000).toFixed(1);

/** Per tier: per pass, each category's peak draw calls in one frame (and the situation of that peak); per
 *  situation, the median GL draws and program switches per frame. */
function summarize(res) {
  const out = { main: {}, shadow: {}, where: { main: {}, shadow: {} }, frames: {}, reselects: 0, empty: 0, glEmpty: 0, reselectsBy: {}, emptyBy: {} };
  for (const s of res.situations) {
    for (const pass of ['main', 'shadow'])
      for (const [c, n] of Object.entries(s[pass])) if (n > (out[pass][c] ?? -1)) ((out[pass][c] = n), (out.where[pass][c] = s.id));
    out.frames[s.id] = { draws: s.draws, switches: s.switches };
    out.reselects += s.reselectsTotal;
    out.empty += s.emptyTotal;
    out.glEmpty += s.glEmpty;
    for (const [k, n] of Object.entries(s.reselects)) out.reselectsBy[`${s.id} ${k}`] = n;
    for (const [k, n] of Object.entries(s.empty)) out.emptyBy[`${s.id} ${k}`] = n;
  }
  return out;
}
const sums = Object.fromEntries(TIERS.map((t) => [t, summarize(results[t])]));

/** The budget file from the numbers measured now: [measured, budget] pairs, the largest first. */
function budgetFrom() {
  const pairs = (o) =>
    Object.fromEntries(
      Object.entries(o)
        .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
        .map(([k, n]) => [k, [n, headroom(n)]]),
    );
  const tiers = {};
  for (const t of TIERS) {
    const s = sums[t];
    tiers[t] = {
      main: pairs(s.main),
      shadow: pairs(s.shadow),
      frames: Object.fromEntries(
        Object.entries(s.frames).map(([id, f]) => [id, { draws: [f.draws, headroom(f.draws)], switches: [f.switches, headroom(f.switches)] }]),
      ),
    };
  }
  return {
    about: [
      'Render budget (test/render-budget.test.js, docs/PERF.md « Budget »). Each entry: [measured, budget].',
      'main / shadow: the most draw calls one category of the scene (render3d/profiler.js) made in one frame, in any situation.',
      'frames: per situation, the median GL draw calls and program switches (useProgram) per frame.',
      'Budget = measured + 10 % (at least 1). Written by node test/render-budget.test.js --write: a raise is justified in the PR body.',
    ],
    measuredOn: 'node, fake WebGL 2, window 600x900 at device pixel ratio 1, 2 sim ticks a frame',
    tiers,
  };
}

const fmt = (o, pass) =>
  Object.entries(o)
    .map(([k, v]) => `${k} ${v}`)
    .join(' · ') || `(no ${pass} pass)`;

if (PRINT || WRITE) {
  const budget = fs.existsSync(BUDGET_FILE) ? JSON.parse(fs.readFileSync(BUDGET_FILE, 'utf8')) : { tiers: {} };
  const lines = [`render bench: ${seconds} s (3 tiers side by side)`];
  for (const t of TIERS) {
    const s = sums[t];
    const b = budget.tiers[t] || { main: {}, shadow: {}, frames: {} };
    lines.push(`\n${t}:`);
    for (const pass of ['main', 'shadow']) {
      const cats = [...new Set([...Object.keys(s[pass]), ...Object.keys(b[pass] || {})])].sort((x, y) => (s[pass][y] || 0) - (s[pass][x] || 0));
      lines.push(`  ${pass}: ` + (cats.map((c) => `${c} ${s[pass][c] ?? 0}${b[pass]?.[c] ? '/' + b[pass][c][1] : ' (new)'}`).join(' · ') || '-'));
    }
    for (const [id, f] of Object.entries(s.frames))
      lines.push(`  ${id}: ${f.draws}/${b.frames?.[id]?.draws?.[1] ?? '?'} draws, ${f.switches}/${b.frames?.[id]?.switches?.[1] ?? '?'} switches per frame`);
    lines.push(
      `  program re-selections ${s.reselects}, empty draws ${s.empty + s.glEmpty}, quality keys read undefined: ${results[t].missingQ.join(' ') || '-'}`,
    );
  }
  console.log(lines.join('\n'));
  if (WRITE) {
    fs.writeFileSync(BUDGET_FILE, JSON.stringify(budgetFrom(), null, 2) + '\n');
    console.log(`\nwritten: ${BUDGET_FILE.pathname} (format it: oxfmt test/render-budget.json)`);
  }
} else {
  const budget = JSON.parse(fs.readFileSync(BUDGET_FILE, 'utf8'));

  for (const tier of TIERS) {
    const s = sums[tier];
    const b = budget.tiers[tier];

    test(`${tier}: draw calls per category within budget (main and shadow passes)`, (t) => {
      t.diagnostic(`render bench: ${seconds} s for the 3 tiers`);
      const over = [];
      for (const pass of ['main', 'shadow']) {
        t.diagnostic(`${pass}: ${fmt(s[pass], pass)}`);
        for (const [c, n] of Object.entries(s[pass])) {
          const entry = b[pass][c];
          const where = `situation ${s.where[pass][c]}`;
          if (!entry) over.push(`${tier} ${pass}: new category "${c}": ${n} draw calls in a frame (${where}), not in the budget`);
          else if (n > entry[1])
            over.push(
              `${tier} ${pass}: "${c}" makes ${n} draw calls in a frame (${where}): +${n - entry[0]} over the ${entry[0]} measured before, budget ${entry[1]}`,
            );
        }
        for (const [c, [m]] of Object.entries(b[pass]))
          if (!s[pass][c] && m > 0) t.diagnostic(`${tier} ${pass}: "${c}" no longer drawn (budget ${m}): lower the budget (--write)`);
      }
      assert.ok(!over.length, `${over.join('\n')}\n\n${ADVICE}`);
    });

    test(`${tier}: draw calls and program switches per frame within budget`, (t) => {
      const over = [];
      for (const [id, f] of Object.entries(s.frames)) {
        t.diagnostic(`${id}: ${f.draws} draws, ${f.switches} program switches per frame (medians)`);
        const fb = b.frames[id];
        assert.ok(fb, `${tier}: situation ${id} has no budget: node test/render-budget.test.js --write`);
        if (f.draws > fb.draws[1])
          over.push(
            `${tier} ${id}: ${f.draws} GL draw calls per frame (median): +${f.draws - fb.draws[0]} over the ${fb.draws[0]} measured before, budget ${fb.draws[1]}`,
          );
        if (f.switches > fb.switches[1])
          over.push(
            `${tier} ${id}: ${f.switches} program switches per frame (median): +${f.switches - fb.switches[0]} over the ${fb.switches[0]} measured before, budget ${fb.switches[1]} (each new material is a switch: share materials, one per look)`,
          );
      }
      assert.ok(!over.length, `${over.join('\n')}\n\n${ADVICE}`);
    });

    test(`${tier}: three never re-selects a shader program in steady state`, () => {
      const by = Object.entries(s.reselectsBy)
        .sort((x, y) => y[1] - x[1])
        .slice(0, 12)
        .map(([k, n]) => `  ${n}× ${k}`)
        .join('\n');
      assert.equal(
        s.reselects,
        0,
        `${tier}: three looked a program up again ${s.reselects} times over the measured frames (its parameters and cache key rebuilt, garbage included):\n${by}\n` +
          'A material drawn by both a Mesh and an InstancedMesh (or with and without instance colours): build it with withTwin() and draw ' +
          'repeats with the InstancedMesh of render3d/instanced.js; or a material whose needsUpdate (or version) changes every frame: set it once.',
      );
    });

    test(`${tier}: no draw call that draws nothing`, () => {
      const by = Object.entries(s.emptyBy)
        .sort((x, y) => y[1] - x[1])
        .slice(0, 12)
        .map(([k, n]) => `  ${n}× ${k}`)
        .join('\n');
      assert.equal(
        s.empty + s.glEmpty,
        0,
        `${tier}: ${s.empty} draws of empty meshes (instanced count 0, empty draw range) and ${s.glEmpty} GL draw calls of nothing:\n${by}\n` +
          'Each still costs its JS (program, uniforms, state) on the slow devices: hide the mesh (visible = false) while it has nothing to draw.',
      );
    });
  }

  test('quality keys read are defined by a level of Q', () => {
    const defined = new Set(Object.values(results.low.presets).flat());
    const read = new Set(TIERS.flatMap((t) => results[t].missingQ));
    const bad = [...read].filter((k) => !defined.has(k) && !QX_ONLY.includes(k) && !(k in KNOWN_MISSING));
    assert.deepEqual(
      bad,
      [],
      `the renderer reads quality keys no level defines: ${bad.map((k) => `q.${k}`).join(', ')} (always undefined: the code behind never runs). ` +
        'Define the key in the levels of Q (render3d/renderer.js) where it applies, or fix the name.',
    );
  });
}
