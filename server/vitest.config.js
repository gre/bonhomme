// Server tests, run inside workerd (the Workers runtime) with the Durable Objects of wrangler.jsonc.
import { defineConfig } from 'vitest/config';
import { cloudflareTest } from '@cloudflare/vitest-plugin';

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: './wrangler.jsonc' },
      miniflare: { bindings: { TEST: '1' } },
    }),
  ],
  test: { include: ['test/**/*.test.js'], testTimeout: 120_000 },
});
