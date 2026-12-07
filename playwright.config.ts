import { defineConfig } from '@playwright/test';

// End-to-end tests: the app in a real browser, typed at key by key. They run
// against the dev server, which exposes the note's editor to them.

const port = 5199;
const ci = !!process.env.CI;

export default defineConfig({
  testDir: 'e2e',
  testMatch: '**/*.e2e.ts',
  fullyParallel: true,
  forbidOnly: ci,
  retries: ci ? 2 : 0,
  reporter: ci ? [['github'], ['list']] : 'list',
  use: {
    baseURL: `http://localhost:${port}/`,
    // The Chrome already installed, here and on GitHub's runners.
    channel: 'chrome',
    viewport: { width: 1100, height: 800 },
    trace: 'retain-on-failure',
  },
  webServer: {
    command: `npx vite --port ${port} --strictPort`,
    url: `http://localhost:${port}/`,
    reuseExistingServer: !ci,
  },
});
