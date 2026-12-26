import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    coverage: {
      // The browser app is DOM code; the browser tests cover it (scripts/page-coverage.mjs).
      exclude: ["src/app/main.ts", "src/app/page/**"],
      include: ["src/**/*.ts"],
      provider: "v8",
      reporter: ["text", "lcov"],
      // A ratchet, not a target: these sit just under what the suite reaches today, so a drop
      // fails `npm test` (and CI) instead of going unnoticed. Raise them, never lower them.
      thresholds: {
        branches: 97,
        functions: 98,
        lines: 99,
        // The seam the UI talks to, the store that holds the only copy of the plan, and the board
        // check and row tree the browser app shares. Pinned per file so a large well-covered file
        // cannot mask a regression in any of them.
        "src/app/intake.ts": { branches: 100, functions: 100, lines: 100, statements: 100 },
        "src/app/tree.ts": { branches: 100, functions: 100, lines: 100, statements: 100 },
        "src/http.ts": { branches: 96, functions: 100, lines: 99, statements: 99 },
        "src/store.ts": { branches: 100, functions: 100, lines: 100, statements: 100 },
        statements: 99,
      },
    },
    include: ["test/**/*.test.ts"],
    // A test that passes only after another one has run fails here instead of hiding.
    sequence: { shuffle: true },
  },
});
