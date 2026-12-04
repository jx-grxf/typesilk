import { defineConfig, devices } from "@playwright/test";

const PORT = 4173;

// Smoke tests against the production build served by `vite preview`. There is no worker behind
// it, so /api answers 404 and the pages have to cope with that the way they do offline.
export default defineConfig({
  testDir: "e2e",
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? "github" : "list",
  timeout: 20_000,
  use: {
    baseURL: `http://localhost:${PORT}`,
    serviceWorkers: "block",
    trace: "retain-on-failure",
  },
  // WebKit stands in for Safari: it runs the module before a stylesheet applies more often, has no
  // SVG backdrop filters and no prefers-reduced-transparency, so both engines run every test
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"] } },
    { name: "webkit", use: { ...devices["Desktop Safari"] } },
  ],
  webServer: {
    command: "npx vite build && npm run preview",
    url: `http://localhost:${PORT}`,
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
  },
});
