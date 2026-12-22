import { defineConfig } from '@playwright/test';

// Browser tests for what unit tests can't reach: src/ui drawing and reacting to real clicks.
export default defineConfig({
  testDir: 'e2e',
  testMatch: '*.e2e.ts',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  reporter: 'list',
  use: { baseURL: 'http://127.0.0.1:5179', viewport: { width: 1280, height: 900 }, locale: 'en-US' },
  webServer: { command: 'npx vite --port 5179 --strictPort --host 127.0.0.1 --bypass-lock', url: 'http://127.0.0.1:5179', reuseExistingServer: false },
});
