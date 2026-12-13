// One simulation on every engine: 20 seeds played by a bot, the state hashed every 600 ticks and the map
// hashed, identical in Node (the reference: workerd is V8 too) and in Chromium, Firefox and WebKit.
import { test, expect } from '@playwright/test';
import { allRuns } from '../lib/determinism.js';

const strip = (rs) => rs.map(({ seed, hashes, map, score, ticks, dead }) => ({ seed, hashes, map, score, ticks, dead }));

test('the sim gives the same hashes as Node', async ({ page }) => {
  const expected = strip(allRuns());
  await page.goto('/test/e2e/blank.html');
  const got = await page.evaluate(async () => {
    const { allRuns } = await import('/test/lib/determinism.js');
    return allRuns().map(({ seed, hashes, map, score, ticks, dead }) => ({ seed, hashes, map, score, ticks, dead }));
  });
  expect(got).toEqual(expected);
});
