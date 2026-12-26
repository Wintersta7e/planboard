import os from "node:os";

export default {
  checkers: ["typescript"],
  // Half the machine: the run is long, and the computer stays usable while it goes.
  concurrency: Math.max(1, Math.floor(os.availableParallelism() / 2)),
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
