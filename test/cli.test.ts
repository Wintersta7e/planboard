import { readFileSync } from "node:fs";

import { afterEach, describe, expect, it, vi } from "vitest";

describe("cli entry point", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("wires argv and the app html into the runtime, and reports the exit code", async () => {
    expect.hasAssertions();

    const written: string[] = [];
    const { argv } = process;
    const { exitCode } = process;
    vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
      written.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"));
      return true;
    });
    process.argv = ["node", "planboard", "--help"];

    try {
      // The entry point runs on import; --help keeps it off the network and off the disk.
      await import("../src/cli.js");
    } finally {
      process.argv = argv;
    }

    expect(written.join("")).toContain("planboard -- a local planning board for your projects.");
    expect(process.exitCode).toBe(0);

    process.exitCode = exitCode;
  });
});

// The executables are too slow to build in the unit suite, so this pins what they bundle: the
// same entry as bin/planboard.js, which sets the exit code (unit-tested in cli-runtime.test.ts).
describe("single-file executable entries", () => {
  it.each(["build-sea.mjs", "build-sea-win.mjs"])(
    "%s runs the shared entry, not the bare command",
    (script) => {
      expect.hasAssertions();

      const source = readFileSync(new URL(`../scripts/${script}`, import.meta.url), "utf8");

      expect(source).toContain('import { runPlanboardEntry } from "../cli-runtime.js";');
      expect(source).toContain("void runPlanboardEntry({");
      expect(source).not.toContain("runPlanboardCli");
    },
  );
});
