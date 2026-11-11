import * as fs from "node:fs/promises";
import path from "node:path";

import { describe, expect, it, vi } from "vitest";

import { readProjectRegistry } from "../src/projects.js";
import { captureStderr, temporaryDirectory } from "./helpers.js";

// The rename that keeps an unreadable registry aside cannot be made to fail on demand, so the
// next one fails with the code instead. Every export stays a spy on the real function otherwise.
vi.mock(import("node:fs/promises"), { spy: true });

const corruptRegistry = async (): Promise<string> => {
  const registryPath = path.join(await temporaryDirectory(), "projects.json");
  await fs.writeFile(registryPath, "{ nope", "utf8");
  return registryPath;
};

const failRenameWith = (code: string): void => {
  const error = Object.assign(new Error(`${code}: system message, rename '/somewhere'`), { code });
  vi.mocked(fs.rename).mockRejectedValueOnce(error);
};

describe("keeping an unreadable registry aside", () => {
  it("starts empty without a warning when another request already moved it", async () => {
    expect.hasAssertions();

    const stderr = captureStderr();
    const registryPath = await corruptRegistry();
    failRenameWith("ENOENT");

    await expect(readProjectRegistry(registryPath)).resolves.toStrictEqual({
      projects: [],
      version: 1,
    });
    expect(stderr).toStrictEqual([]);
  });

  it("refuses to go on when the file cannot be moved, rather than lose it", async () => {
    expect.hasAssertions();

    captureStderr();
    const registryPath = await corruptRegistry();
    failRenameWith("EACCES");

    await expect(readProjectRegistry(registryPath)).rejects.toMatchObject({ code: "EACCES" });
    await expect(fs.readFile(registryPath, "utf8")).resolves.toBe("{ nope");
  });
});
