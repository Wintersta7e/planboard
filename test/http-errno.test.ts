import * as fs from "node:fs/promises";

import { describe, expect, it, vi } from "vitest";

import { readBrowseTarget, readProjectDirectory } from "../src/http.js";

// EPERM cannot be provoked from an unprivileged test, so stat() is made to fail with it. Every
// export stays a spy on the real function until a test says otherwise.
vi.mock(import("node:fs/promises"), { spy: true });

const failWith = (code: string): void => {
  const error = Object.assign(new Error(`${code}: system message, stat '/somewhere'`), { code });
  vi.mocked(fs.stat).mockRejectedValueOnce(error);
};

const active = { filePath: "/board/gameplan.json", id: "p", projectName: "p" };

describe("a stat() refused with EPERM", () => {
  it("answers the project route's unreadable error, not the system's message", async () => {
    expect.hasAssertions();

    failWith("EPERM");

    await expect(readProjectDirectory({ dir: "/somewhere" })).rejects.toThrow(
      new Error("dir is unreadable"),
    );
  });

  it("answers the browse route's unreadable error, not the system's message", async () => {
    expect.hasAssertions();

    failWith("EPERM");

    await expect(readBrowseTarget("/api/browse?dir=%2Fsomewhere", active)).rejects.toThrow(
      new Error("dir is unreadable"),
    );
  });

  // Codes this guard does not know keep their own message, as before.
  it("passes any other errno through unchanged", async () => {
    expect.hasAssertions();

    failWith("EIO");

    await expect(readProjectDirectory({ dir: "/somewhere" })).rejects.toThrow(
      "EIO: system message",
    );
  });
});
