import { setImmediate as nextTurn } from "node:timers/promises";

import { describe, expect, it } from "vitest";

import { browseRootsFor } from "../src/browse.js";
import { isWindows } from "./helpers.js";

describe(browseRootsFor, () => {
  it("offers root and home away from Windows", async () => {
    expect.hasAssertions();
    await expect(browseRootsFor("linux", undefined, "/home/ada")).resolves.toStrictEqual([
      { name: "/", path: "/" },
      { name: "~", path: "/home/ada" },
    ]);
  });

  // The drive scan cannot run on the machine testing it, hence the injected probe.
  it("offers every drive that exists on Windows", async () => {
    expect.hasAssertions();

    const seen: string[] = [];
    const isDirectory = async (target: string): Promise<boolean> => {
      seen.push(target);
      await nextTurn();
      return target === "C:\\" || target === "E:\\";
    };

    await expect(browseRootsFor("win32", isDirectory)).resolves.toStrictEqual([
      { name: "C:\\", path: "C:\\" },
      { name: "E:\\", path: "E:\\" },
    ]);
    expect(seen).toHaveLength(26);
    expect(seen[0]).toBe("A:\\");
  });

  // With the real probe on a machine that has no drive letters, every candidate simply misses.
  it.skipIf(isWindows)("finds no Windows drives on a POSIX filesystem", async () => {
    expect.hasAssertions();
    await expect(browseRootsFor("win32")).resolves.toStrictEqual([]);
  });
});
