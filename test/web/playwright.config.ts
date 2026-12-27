import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: ".",
  // Not `*.test.ts` or `*.spec.ts`, so `bun test` never collects these Playwright-runner files.
  testMatch: "**/*.e2e.ts",
  outputDir: join(tmpdir(), "hunk-web-test-results"),
  // Each test owns a private daemon port and runtime directory, so files can run side by side.
  // Two browsers, daemons, and sessions fit a four-core CI runner without starving each other.
  workers: 2,
  // Gives the run its own directory and stops anything a crashed worker left running.
  globalSetup: "./globalSetup.ts",
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  timeout: 120_000,
  reporter: process.env.CI ? "github" : "list",
  use: {
    ...devices["Desktop Chrome"],
    trace: "off",
  },
});
