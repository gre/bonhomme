// The game on a page that hosts it on a site of its own (app/host.js): the site's server (here the Node host),
// a player it names, one way to play, a screen of its own. Chromium only.
import { test, expect } from '@playwright/test';
import { startWorker } from '../protocol/harness.js';

test.skip(({ browserName }) => browserName !== 'chromium', 'one engine is enough here');
test.use({ viewport: { width: 480, height: 360 }, launchOptions: { args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] } });
test.describe.configure({ mode: 'serial', timeout: 300_000 }); // WebGL in software: a slow page

const PORT = (Number(process.env.E2E_SERVER_PORT) || 8797) + 1;
let w;
test.beforeAll(async ({}, info) => {
  w = await startWorker(PORT, { runtime: 'node', logFile: `test-results/node-host-${info.project.name}.log` });
});
test.afterAll(() => w?.stop());

const be = (page, f) => page.evaluate(`import('/game/src/app/state.js').then(({ ctx }) => (${f})(ctx.backend))`);

test('a host page: its server, its name for the player, one way to play, its own screen', async ({ context, page }) => {
  await context.addInitScript((host) => {
    try {
      localStorage.setItem('bonhomme:quality', 'low');
      localStorage.setItem('bonhomme:v1:name', 'MINE'); // a name kept by the game's own page: not used here
    } catch {}
    window.BONHOMME_HOST = Promise.resolve({
      server: { http: `http://${host}`, rooms: `ws://${host}/parties/room` },
      name: 'Zoé',
      modes: ['online'],
      screens: [{ id: 'album', label: 'Album', render: (el) => (el.textContent = `opened ${(window.albumOpened = (window.albumOpened || 0) + 1)}`) }],
    });
  }, w.host);
  await page.goto('/game/index.html?room=ABCDE', { waitUntil: 'domcontentloaded' });
  await expect.poll(() => be(page, '(b) => b.status()'), { timeout: 90_000 }).toBe('online');
  expect(await be(page, '(b) => [b.name(), b.fixedName, b.setName("OTHER"), b.name(), b.room().code, b.setEnabled(false)]')).toEqual([
    'ZOE',
    true,
    false,
    'ZOE',
    null, // no private rooms here: the link's code is ignored
    true, // and no offline scores
  ]);
  await page.click('#btn-scores');
  await expect(page.locator('#home-name-row')).toBeHidden();
  await expect(page.locator('#home-play')).toBeHidden();
  await page.click('#home-more button');
  await expect(page.locator('#screen-x-album .host-screen')).toHaveText('opened 1');
  await page.keyboard.press('Escape');
  await expect(page.locator('#screen-home')).toBeVisible();
  await page.click('#home-more button');
  await expect(page.locator('#screen-x-album .host-screen')).toHaveText('opened 2'); // drawn again at each opening
  await page.click('#screen-x-album [data-back]');
  await expect(page.locator('#screen-home')).toBeVisible();
});

test('the game’s own page: no host, nothing of the above', async ({ page }) => {
  await page.goto('/game/index.html?offline', { waitUntil: 'domcontentloaded' });
  await expect(page.locator('#screen-home')).toBeVisible({ timeout: 90_000 });
  await page.click('#btn-scores');
  await expect(page.locator('#home-more')).toBeHidden();
});
