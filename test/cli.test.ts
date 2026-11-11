import { readFileSync } from "node:fs";

import { afterEach, describe, expect, it, vi } from "vitest";

describe("cli entry point", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("wires argv and the app html into the runtime, and reports the exit code", async () => {
    expect.hasAssertions();

    const written: string[] = [];
    const argv = process.argv;
    const exitCode = process.exitCode;
    vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
      written.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"));
      return true;
    });
    process.argv = ["node", "gameplan", "--help"];

    try {
      // The entry point runs on import; --help keeps it off the network and off the disk.
      await import("../src/cli.js");
    } finally {
      process.argv = argv;
    }

    expect(written.join("")).toContain("gameplan -- a local planning board for game projects.");
    expect(process.exitCode).toBe(0);

    process.exitCode = exitCode;
  });
});

// The executables are too slow to build in the unit suite, so this pins what they bundle: the
// same entry as bin/gameplan.js, which sets the exit code (unit-tested in cli-runtime.test.ts).
describe("single-file executable entries", () => {
  it.each(["build-sea.mjs", "build-sea-win.mjs"])(
    "%s runs the shared entry, not the bare command",
    (script) => {
      expect.hasAssertions();

      const source = readFileSync(new URL(`../scripts/${script}`, import.meta.url), "utf8");

      expect(source).toContain('import { runGameplanEntry } from "../cli-runtime.js";');
      expect(source).toContain("void runGameplanEntry({");
      expect(source).not.toContain("runGameplanCli");
    },
  );
});
