// End-to-end and cross-engine tests: Chromium, Firefox and WebKit, the game served as static files.
import { defineConfig, devices } from '@playwright/test';

/** E2E_PORT: another port for the static server, and E2E_SERVER_PORT for online.spec.js's local server (a
 *  second checkout running its tests meanwhile). */
export const STATIC_PORT = Number(process.env.E2E_PORT) || 4173;

export default defineConfig({
  testDir: 'test/e2e',
  timeout: 120_000,
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
  use: { baseURL: `http://localhost:${STATIC_PORT}` },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
    { name: 'firefox', use: { ...devices['Desktop Firefox'] } },
    { name: 'webkit', use: { ...devices['Desktop Safari'] } },
  ],
  webServer: [{ command: `pnpm exec serve -l ${STATIC_PORT} --no-clipboard .`, port: STATIC_PORT, reuseExistingServer: true }],
});
