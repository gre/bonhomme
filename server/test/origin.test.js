import { test, expect } from 'vitest';
import { allowedOrigin } from '../src/index.js';

test('allowed origins', () => {
  for (const o of [
    'https://gre.github.io',
    'https://xmasxp.com',
    'https://day-13-pr-23--xmasxp2026.netlify.app',
    'https://bonhomme-staging.pages.dev',
    'https://3f2a9c1e.bonhomme-staging.pages.dev',
    'http://localhost:4173',
    'http://192.168.1.111:4173',
  ])
    expect(allowedOrigin(o), o).toBe(true);
  for (const o of [
    null,
    'https://xmasxp2026.netlify.app.evil.com',
    'https://evil--xmasxp2026.netlify.app.evil.com',
    'https://evil.com/--xmasxp2026.netlify.app',
    'https://other--xmasxp2027.netlify.app',
    'http://day-13--xmasxp2026.netlify.app',
    'https://evil.com',
    'https://bonhomme-staging.pages.dev.evil.com',
    'https://evil.com/.bonhomme-staging.pages.dev',
    'https://a.b.bonhomme-staging.pages.dev',
    'http://bonhomme-staging.pages.dev',
  ])
    expect(allowedOrigin(o), String(o)).toBe(false);
});
