import { defineConfig, devices } from '@playwright/test';

const BASE_URL = process.env.BASE_URL ?? 'http://localhost:4300';

export default defineConfig({
  testDir: './test',
  timeout: 30_000,
  expect: { timeout: 8_000 },
  retries: 0,
  workers: 2,
  reporter: [
    ['list'],
    ['junit', { outputFile: 'reports/xmlReport/results.xml' }],
    ['html', { outputFolder: 'reports/htmlReport', open: 'never' }],
  ],
  use: {
    ...devices['Desktop Chrome'],
    baseURL: BASE_URL,
    viewport: { width: 1366, height: 768 },
    trace: 'retain-on-failure',
  },
  // Sirve la app ya compilada. Si hay una en ese puerto, la reutiliza.
  webServer: {
    command: 'node ../e2e/serve.js',
    url: BASE_URL,
    reuseExistingServer: true,
    timeout: 20_000,
  },
});
