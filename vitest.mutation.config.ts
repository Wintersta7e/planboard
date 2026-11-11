import { configDefaults, defineConfig, mergeConfig } from "vitest/config";

import base from "./vitest.config.js";

// The unit suite as the mutation run sees it. The tooling suites drive the linters, the compiler
// and the build, never the code under src, so no mutant can change their result.
export default defineConfig(
  mergeConfig(base, {
    test: {
      exclude: [
        ...configDefaults.exclude,
        "test/boundaries.test.ts",
        "test/build.test.ts",
        "test/tooling.test.ts",
      ],
      // A mutant must be killed or survive the same way on every run, so the generated inputs
      // are fixed here; the regular suite keeps drawing fresh ones.
      setupFiles: ["vitest.mutation.setup.ts"],
    },
  }),
);
