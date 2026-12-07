import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defineConfig } from '@playwright/test';

const persistTo = mkdtempSync(join(tmpdir(), 'amikit-e2e-'));

export default defineConfig({
  testDir: './test/e2e',
  use: {
    baseURL: 'http://127.0.0.1:8788',
    trace: 'retain-on-failure',
    ...(process.env.PLAYWRIGHT_USE_SYSTEM_CHROME === '1' ? { channel: 'chrome' } : {}),
  },
  webServer: {
    command: [
      'npm run build',
      `npx wrangler d1 migrations apply amikit-test --local --config wrangler.test.jsonc --persist-to ${persistTo}`,
      `npx wrangler d1 execute amikit-test --local --config wrangler.test.jsonc --persist-to ${persistTo} --file test/e2e/seed.sql`,
      `npx wrangler pages dev dist --persist-to ${persistTo} --port 8788 --compatibility-date 2026-11-30 --compatibility-flag nodejs_compat --d1 DB=00000000-0000-0000-0000-000000000001 --r2 IMAGES=amikit-test-images --binding ENVIRONMENT=test --binding SESSION_PEPPER=test-pepper-with-at-least-32-bytes --binding CRON_SECRET=test-cron-secret-with-at-least-32-bytes`,
    ].join(' && '),
    url: 'http://127.0.0.1:8788',
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
  },
});
