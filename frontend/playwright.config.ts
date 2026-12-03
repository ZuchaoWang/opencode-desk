import { defineConfig } from "@playwright/test";

// The end-to-end suite runs against the script-built stack (scripts/e2e.sh):
// one worker, no retries, headless, and the two fixed viewports. The mobile
// project picks up only the specs under tests/e2e-textual/mobile, so no spec
// ever skips at runtime.
export default defineConfig({
  testDir: "tests/e2e-textual",
  timeout: 45_000,
  fullyParallel: false,
  workers: 1,
  retries: 0,
  expect: { timeout: 7_000 },
  reporter: [["list"]],
  projects: [
    {
      name: "desktop",
      use: { viewport: { width: 1280, height: 800 } },
      testIgnore: /mobile[\\/]/,
    },
    {
      name: "mobile",
      use: { viewport: { width: 390, height: 844 } },
      testMatch: /mobile[\\/].*\.spec\.ts$/,
    },
  ],
});
