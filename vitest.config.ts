import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    coverage: {
      include: ["src/**/*.ts"],
      provider: "v8",
      reporter: ["text", "lcov"],
      // A ratchet, not a target: these sit just under what the suite reaches today, so a drop
      // fails `npm test` (and CI) instead of going unnoticed. Raise them, never lower them.
      thresholds: {
        branches: 92,
        functions: 92,
        lines: 97,
        statements: 97,
        // The seam the UI talks to. Pinned per file so a large well-covered file cannot mask it.
        "src/http.ts": { branches: 85, functions: 100, lines: 95, statements: 95 },
        "src/store.ts": { branches: 100, functions: 100, lines: 100, statements: 100 },
      },
    },
    include: ["test/**/*.test.ts"],
  },
});
