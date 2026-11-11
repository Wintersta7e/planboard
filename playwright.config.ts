import { defineConfig, devices } from "@playwright/test";

// Every test starts its own server on its own port (see e2e/fixtures.ts), so there is no
// shared webServer here and the specs can run in parallel. The server serves dist/app.html,
// read once at startup: build before running this suite.
export default defineConfig({
  forbidOnly: !!process.env["CI"],
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  reporter: "list",
  retries: 0,
  testDir: "e2e",
});
