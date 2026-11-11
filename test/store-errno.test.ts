import * as fs from "node:fs/promises";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { SaveFailedError, writeBoardTextAtomic } from "../src/store.js";
import { temporaryDirectory } from "./helpers.js";

// Windows refuses a rename onto a file another process holds open, which an unprivileged test on
// any system cannot provoke, so rename() is made to fail with the code instead. Every export stays
// a spy on the real function until a test says otherwise.
vi.mock(import("node:fs/promises"), { spy: true });

const original = '{\n  "sheets": []\n}\n';
const edited = '{"sheets":[],"project":"Edited"}';

const renameError = (code: string): NodeJS.ErrnoException =>
  Object.assign(new Error(`${code}: system message, rename '/somewhere'`), { code });

const boardFile = async (): Promise<{ directory: string; filePath: string }> => {
  const directory = await temporaryDirectory();
  const filePath = path.join(directory, "gameplan.json");
  await fs.writeFile(filePath, original, "utf8");
  return { directory, filePath };
};

const temporaryFiles = async (directory: string): Promise<string[]> => {
  const names = await fs.readdir(directory);
  return names.filter((name) => name.endsWith(".tmp"));
};

describe("a board save whose rename is refused", () => {
  // A test that fails early must not hand its unused refusals to the next one.
  afterEach(() => {
    vi.mocked(fs.rename).mockReset();
    vi.mocked(fs.writeFile).mockReset();
  });

  it.each(["EPERM", "EACCES", "EBUSY"])(
    "retries %s until the file is free, then saves",
    async (code) => {
      expect.hasAssertions();

      const { directory, filePath } = await boardFile();
      const rename = vi.mocked(fs.rename);
      rename.mockClear();
      rename
        .mockRejectedValueOnce(renameError(code))
        .mockRejectedValueOnce(renameError(code))
        .mockRejectedValueOnce(renameError(code));

      await writeBoardTextAtomic(filePath, edited);

      expect(rename).toHaveBeenCalledTimes(4);
      expect(JSON.parse(await fs.readFile(filePath, "utf8"))).toMatchObject({ project: "Edited" });
      await expect(temporaryFiles(directory)).resolves.toStrictEqual([]);
    },
  );

  it("gives up after eight tries within a second, keeps the board and removes its temp file", async () => {
    expect.hasAssertions();

    const { directory, filePath } = await boardFile();
    const rename = vi.mocked(fs.rename);
    rename.mockClear();
    // Eight refusals queued: a ninth try would succeed, so a save that went on past eight shows.
    for (let refusal = 0; refusal < 8; refusal += 1) {
      rename.mockRejectedValueOnce(renameError("EPERM"));
    }
    const started = performance.now();

    await expect(writeBoardTextAtomic(filePath, edited)).rejects.toThrow(
      new SaveFailedError(renameError("EPERM")),
    );

    expect(performance.now() - started).toBeLessThan(1000);
    expect(rename).toHaveBeenCalledTimes(8);
    await expect(fs.readFile(filePath, "utf8")).resolves.toBe(original);
    await expect(temporaryFiles(directory)).resolves.toStrictEqual([]);
  });

  it("does not retry a refusal that waiting cannot clear", async () => {
    expect.hasAssertions();

    const { directory, filePath } = await boardFile();
    const rename = vi.mocked(fs.rename);
    rename.mockClear();
    rename.mockRejectedValueOnce(renameError("EXDEV"));

    await expect(writeBoardTextAtomic(filePath, edited)).rejects.toBeInstanceOf(SaveFailedError);

    expect(rename).toHaveBeenCalledTimes(1);
    await expect(fs.readFile(filePath, "utf8")).resolves.toBe(original);
    await expect(temporaryFiles(directory)).resolves.toStrictEqual([]);
  });

  it("removes its temp file when writing it fails", async () => {
    expect.hasAssertions();

    const { directory, filePath } = await boardFile();
    vi.mocked(fs.writeFile).mockImplementationOnce(async (target) => {
      // Leave a partial file behind, as a full disk would, then fail.
      await fs.writeFile(target, "{");
      throw Object.assign(new Error("ENOSPC: system message"), { code: "ENOSPC" });
    });

    await expect(writeBoardTextAtomic(filePath, edited)).rejects.toBeInstanceOf(SaveFailedError);

    await expect(fs.readFile(filePath, "utf8")).resolves.toBe(original);
    await expect(temporaryFiles(directory)).resolves.toStrictEqual([]);
  });
});
