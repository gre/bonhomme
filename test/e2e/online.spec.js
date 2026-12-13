// The online game in a real browser, against a local Worker (wrangler dev): a run verified by the server,
// another player of the room seen from the menu, a private room by its link, the game without the server.
// Chromium only (the cross-engine part is determinism.spec.js).
import { test, expect } from '@playwright/test';
import { startWorker, Client, playRun } from '../protocol/harness.js';

test.skip(({ browserName }) => browserName !== 'chromium', 'one engine is enough here');
test.use({ viewport: { width: 480, height: 360 }, launchOptions: { args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] } });
test.describe.configure({ mode: 'serial', timeout: 300_000 }); // WebGL in software: a slow page

let w;
test.beforeAll(async () => {
  w = await startWorker(8797);
});
test.afterAll(() => w?.stop());

/** The page's online backend, read from inside the page. */
const be = (page, f) => page.evaluate(`import('/game/src/app/state.js').then(({ ctx }) => (${f})(ctx.backend))`);

const progress = (page) => page.evaluate(`import('/game/src/app/state.js').then(({ app }) => app.mode === 'playing' ? app.sim.p.maxProgress : 0)`);

async function open(page, query = '') {
  await page.goto(`/game/index.html?online=${w.host}${query}`, { waitUntil: 'domcontentloaded' });
  await expect.poll(() => be(page, '(b) => b.status()'), { timeout: 90_000 }).toBe('online');
}

test('a run comes back verified, and the end screen says so', async ({ page }) => {
  await open(page);
  await page.click('#btn-play');
  // forward until he is well out of the start area (there he would never melt), or a car got him first;
  // then nothing: he melts
  await page.keyboard.down('ArrowUp');
  const goneOrDead = () =>
    page.evaluate(`import('/game/src/app/state.js').then(({ app }) => app.mode === 'dead' || (app.mode === 'playing' && app.sim.p.maxProgress < -400))`);
  await expect.poll(goneOrDead, { timeout: 120_000 }).toBe(true);
  await page.keyboard.up('ArrowUp');
  await expect(page.locator('#screen-dead')).toBeVisible({ timeout: 150_000 });
  await expect(page.locator('#dead-verdict')).toHaveText(/Verified/, { timeout: 60_000 });
  // the first run in the ranking asks for a name; given, it is in the ranking
  await expect(page.locator('#dead-name-form')).toBeVisible();
  await page.fill('#dead-name-input', 'PLAYWRIGHT');
  await page.press('#dead-name-input', 'Enter');
  await expect(page.locator('#dead-board')).toContainText('PLAYWRIGHT', { timeout: 15_000 });
});

test('another player of my room runs: I see him from the menu', async ({ page }) => {
  await open(page);
  const room = await be(page, '(b) => b.room().name');
  const c = new Client(w, room, { name: 'SCRIPTED' });
  await c.ready;
  const run = playRun(c, 900);
  await expect.poll(() => be(page, '(b) => b.others().map((o) => o.name)'), { timeout: 60_000 }).toContain('SCRIPTED');
  await run;
  c.close();
});

test('a private room: its link brings two players together', async ({ browser, baseURL }) => {
  const page = async () => (await browser.newContext({ baseURL, viewport: { width: 480, height: 360 } })).newPage();
  const a = await page();
  await open(a);
  await be(a, '(b) => b.setRoom("K7QXM")');
  await expect.poll(() => be(a, '(b) => b.room().name'), { timeout: 60_000 }).toMatch(/-p-K7QXM$/);
  const b = await page();
  await open(b, '&room=K7QXM');
  await expect.poll(() => be(b, '(b) => b.room()'), { timeout: 60_000 }).toMatchObject({ code: 'K7QXM', players: 2 });
  await expect.poll(() => be(a, '(b) => b.room().players'), { timeout: 60_000 }).toBe(2);
});

test('no server: the game plays on this device', async ({ page }) => {
  await page.goto('/game/index.html?online=localhost:9', { waitUntil: 'domcontentloaded' });
  await page.click('#btn-play');
  await page.keyboard.down('ArrowUp');
  await expect.poll(() => progress(page), { timeout: 120_000 }).toBeLessThan(-100); // he goes up the course
  await page.keyboard.up('ArrowUp');
  expect(await be(page, '(b) => b.status()')).not.toBe('online');
});
