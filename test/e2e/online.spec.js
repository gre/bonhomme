// The online game in a real browser, against a local Worker (wrangler dev): a run verified by the server,
// another player of the room seen from the menu, a private room by its link, the game without the server.
// Chromium only (the cross-engine part is determinism.spec.js).
import { test, expect } from '@playwright/test';
import { startWorker, Client, playRun } from '../protocol/harness.js';

test.skip(({ browserName }) => browserName !== 'chromium', 'one engine is enough here');
test.use({ viewport: { width: 480, height: 360 }, launchOptions: { args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] } });
test.describe.configure({ mode: 'serial', timeout: 300_000 }); // WebGL in software: a slow page

// Every page at the lowest picture quality: these tests are about the server, not the drawing. In software WebGL
// all the pages of the browser share one GPU process: a page at « high » compiling its programs blocks its main
// thread for tens of seconds, longer when another page draws meanwhile (the private room's two players).
// E2E_CPU_THROTTLE=4: every page that much slower (CDP), to see here what a slow CI runner sees.
const throttle = Number(process.env.E2E_CPU_THROTTLE) || 0;
const lowQuality = (ctx) =>
  ctx.addInitScript(() => {
    try {
      localStorage.setItem('bonhomme:quality', 'low');
    } catch {}
  });
/** Throttled before anything loads in it (E2E_CPU_THROTTLE). */
async function slow(ctx, page) {
  if (throttle > 1) await (await ctx.newCDPSession(page)).send('Emulation.setCPUThrottlingRate', { rate: throttle });
  return page;
}
test.beforeEach(async ({ context, page }) => {
  await lowQuality(context);
  await slow(context, page);
});

let w;
test.beforeAll(async ({}, info) => {
  // E2E_SERVER_PORT: another port for the local server (with E2E_PORT, playwright.config.js)
  w = await startWorker(Number(process.env.E2E_SERVER_PORT) || 8797, { logFile: `test-results/wrangler-${info.project.name}.log` }); // kept by CI on a failure
});
test.afterAll(() => w?.stop());

/** The page's online backend, read from inside the page. */
const be = (page, f) => page.evaluate(`import('/game/src/app/state.js').then(({ ctx }) => (${f})(ctx.backend))`);

/** The verdict on the run just ended, as the page got it, and what explains it: the run's facts, the page's
 *  clock, the sockets opened, the last refusals ('x'). */
const verdictOf = (page) =>
  page.evaluate(`import('/game/src/app/state.js').then(({ app, ctx }) => {
    const runId = app.run?.result?.runId;
    return { runId, v: runId ? ctx.backend.verdict(runId) : null, trace: ctx.backend.trace(), mode: app.mode };
  })`);

/** How far the last run went (m), whatever the mode: on a slow page a single frame steps seconds of the run, he
 *  can pass the mark and be dead before the next poll. */
const distance = (page) =>
  page.evaluate(`import('/game/src/app/state.js').then(({ app }) => (!app.run ? 0 : app.run.recorded ? app.run.score : app.sim.score))`);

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
  // not verified: say why (the server's reason, the run's timing, the socket) rather than only the end screen's
  // words. No runId: the server never heard of this run (not online at its start, or its end not sent)
  const sent = await verdictOf(page);
  if (!sent.runId) throw new Error(`the run was not sent to the server: ${JSON.stringify(sent.trace)}`);
  // 'lost' after 20 s without an answer, but a late verdict still replaces it: wait for one up to 60 s
  await expect
    .poll(async () => (await verdictOf(page)).v?.status ?? '', { timeout: 60_000 })
    .not.toMatch(/^(lost)?$/)
    .catch(() => {});
  const got = await verdictOf(page);
  if (got.v?.status !== 'verified') {
    const end = got.trace.ends.find((e) => e.runId === got.runId);
    throw new Error(
      [
        `verdict ${got.v?.status} (why: ${got.v?.why ?? '?'}${got.v?.lag != null ? `, ${got.v.lag} ms after the expected end, server side` : ''})`,
        `run ${got.runId}: ${end ? `startTick ${end.startTick}, ${end.ticks} ticks, sent ${end.late} ms after its expected end on the page's clock, socket ${end.open ? 'open' : 'closed'}` : 'no end sent'}`,
        `page clock − Date.now(): ${got.trace.clockOffset} ms (synced: ${got.trace.synced}); sockets opened: ${got.trace.opens}`,
        `server refusals ('x'): ${JSON.stringify(got.trace.errors)}`,
        `verdict: ${JSON.stringify(got.v)}`,
      ].join('\n'),
    );
  }
  await expect(page.locator('#dead-verdict')).toHaveText(/Verified/, { timeout: 10_000 });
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
  // two players: two contexts (each its own player token), closed at the end (left open, both pages would go
  // on drawing in software WebGL through the next tests)
  const contexts = [];
  const page = async () => {
    const c = await browser.newContext({ baseURL, viewport: { width: 480, height: 360 } });
    contexts.push(c);
    await lowQuality(c);
    return slow(c, await c.newPage());
  };
  try {
    const a = await page();
    await open(a);
    await be(a, '(b) => b.setRoom("K7QXM")');
    await expect.poll(() => be(a, '(b) => b.room().name'), { timeout: 60_000 }).toMatch(/-p-K7QXM$/);
    const b = await page();
    await open(b, '&room=K7QXM');
    await expect.poll(() => be(b, '(b) => b.room()'), { timeout: 60_000 }).toMatchObject({ code: 'K7QXM', players: 2 });
    await expect.poll(() => be(a, '(b) => b.room().players'), { timeout: 60_000 }).toBe(2);
  } finally {
    await Promise.all(contexts.map((c) => c.close()));
  }
});

test('no server: the game plays on this device', async ({ page }) => {
  await page.goto('/game/index.html?online=localhost:9', { waitUntil: 'domcontentloaded' });
  await page.click('#btn-play');
  await page.keyboard.down('ArrowUp');
  await expect.poll(() => distance(page), { timeout: 120_000 }).toBeGreaterThanOrEqual(10); // he goes up the course
  await page.keyboard.up('ArrowUp');
  expect(await be(page, '(b) => b.status()')).not.toBe('online');
});
