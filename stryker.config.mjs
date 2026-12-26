import os from "node:os";
import process from "node:process";

export default {
  checkers: ["typescript"],
  // The run is long. At home it takes half the machine, so the computer stays usable; the computer
  // CI rents has nothing else to do.
  concurrency: process.env.CI
    ? os.availableParallelism()
    : Math.max(1, Math.floor(os.availableParallelism() / 2)),
  ignorePatterns: [
    "coverage",
    "dist",
    "docs",
    "demo-board",
    "playwright-report",
    "reports",
    "test-results",
  ],
  incremental: true,
  incrementalFile: "reports/stryker-incremental.json",
  // The browser app is DOM code; the end-to-end suite covers it, not the unit suite.
  mutate: ["src/**/*.ts", "!src/app/main.ts", "!src/app/page/**"],
  reporters: ["clear-text", "html", "progress"],
  testRunner: "vitest",
  // A ratchet: the first full run scored 80.71. Raise it as survivors are killed, never lower it.
  thresholds: { break: 80, high: 80, low: 60 },
  tsconfigFile: "tsconfig.json",
  vitest: { configFile: "vitest.mutation.config.ts" },
};
