import { defineConfig, devices } from '@playwright/test';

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
    viewport: { width: 1100, height: 800 },
    trace: 'retain-on-failure',
  },
  projects: [
    // The Chrome already installed, here and on GitHub's runners.
    { name: 'chrome', use: { channel: 'chrome' } },
    // The on-screen math keyboard as on an iPad, in Safari's engine, which
    // behaves differently there (`npx playwright install webkit` once).
    { name: 'ipad', use: { ...devices['iPad Pro 11'] }, testMatch: 'on-screen-keyboard.e2e.ts' },
  ],
  webServer: {
    command: `npx vite --port ${port} --strictPort`,
    url: `http://localhost:${port}/`,
    reuseExistingServer: !ci,
  },
});
