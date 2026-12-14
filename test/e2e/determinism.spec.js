// One simulation on every engine: 20 seeds played by a bot, the state hashed every 600 ticks (the snowman, and
// the rest of the world) and the map hashed, identical in Node (the reference: workerd is V8 too) and in
// Chromium, Firefox and WebKit. Then the runs that meet the rare events (test/lib/coverage.js), the same way.
import { test, expect } from '@playwright/test';
import { allRuns, botRun } from '../lib/determinism.js';
import { COVERAGE_RUNS } from '../lib/coverage.js';

const strip = (rs) => rs.map(({ seed, hashes, world, map, score, ticks, dead }) => ({ seed, hashes, world, map, score, ticks, dead }));

test('the sim gives the same hashes as Node', async ({ page }) => {
  const expected = strip(allRuns({ world: true }));
  await page.goto('/test/e2e/blank.html');
  const got = await page.evaluate(async () => {
    const { allRuns } = await import('/test/lib/determinism.js');
    return allRuns({ world: true }).map(({ seed, hashes, world, map, score, ticks, dead }) => ({ seed, hashes, world, map, score, ticks, dead }));
  });
  expect(got).toEqual(expected);
});

test('the rare events give the same hashes as Node', async ({ page }) => {
  const expected = strip(COVERAGE_RUNS.map((s) => botRun(s.seed, { ...s, world: true })));
  await page.goto('/test/e2e/blank.html');
  const got = await page.evaluate(async () => {
    const { botRun } = await import('/test/lib/determinism.js');
    const { COVERAGE_RUNS } = await import('/test/lib/coverage.js');
    return COVERAGE_RUNS.map((s) => botRun(s.seed, { ...s, world: true })).map(({ seed, hashes, world, map, score, ticks, dead }) => ({
      seed,
      hashes,
      world,
      map,
      score,
      ticks,
      dead,
    }));
  });
  expect(got).toEqual(expected);
});
