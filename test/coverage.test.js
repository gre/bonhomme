// What the determinism runs meet (test/lib/coverage.js): every event of EXPECTED is met by the 20 runs of the
// determinism test or by COVERAGE_RUNS, and no run meets an event that is neither EXPECTED nor LEFT_OUT (a new
// kind of event: add it, and a run that meets it). When the rules change and a rare event is no longer met:
// node test/coverage-search.js, then COVERAGE_RUNS and EXPECTED from what it prints.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cover, DETERMINISM_RUNS, COVERAGE_RUNS, EXPECTED, LEFT_OUT } from './lib/coverage.js';

const det = cover(DETERMINISM_RUNS);
const rare = cover(COVERAGE_RUNS);

const keys = [...new Set([...EXPECTED, ...det.counts.keys(), ...rare.counts.keys()])].sort();
const cell = (c, k) => (c.counts.has(k) ? `${c.counts.get(k)} in ${c.runs.get(k)}` : '-');
const table = [
  `${'event'.padEnd(20)} ${`determinism (${DETERMINISM_RUNS.length} runs)`.padEnd(26)} ${`coverage (${COVERAGE_RUNS.length} runs)`.padEnd(22)} first met`,
  ...keys.map((k) => `${k.padEnd(20)} ${cell(det, k).padEnd(26)} ${cell(rare, k).padEnd(22)} ${det.first.get(k) || rare.first.get(k) || ''}`),
  ...Object.entries(LEFT_OUT).map(([k, why]) => `${k.padEnd(20)} left out: ${why}`),
].join('\n');

test('every expected event is met', (t) => {
  t.diagnostic(`\n${table}`);
  const missing = EXPECTED.filter((k) => !det.counts.has(k) && !rare.counts.has(k));
  assert.deepEqual(missing, [], `never met: ${missing.join(', ')} (node test/coverage-search.js finds runs that meet them)`);
});

test('every event met is known', () => {
  const unknown = keys.filter((k) => !EXPECTED.includes(k) && !(k in LEFT_OUT));
  assert.deepEqual(unknown, [], `new events: ${unknown.join(', ')} (add them to EXPECTED in test/lib/coverage.js)`);
});
