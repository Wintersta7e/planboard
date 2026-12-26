import * as fs from "node:fs/promises";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  MissingBoardError,
  readBoardText,
  SaveFailedError,
  StaleBoardError,
  writeBoardTextAtomic,
} from "../src/store.js";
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

// The first rename is refused, and `meanwhile` is what the holder does to the file before that.
const saveWhileHeld = async (
  filePath: string,
  meanwhile: () => Promise<void>,
): Promise<unknown> => {
  const { etag } = await readBoardText(filePath);
  vi.mocked(fs.rename).mockImplementationOnce(async () => {
    await meanwhile();
    throw renameError("EBUSY");
  });
  return writeBoardTextAtomic(filePath, edited, etag);
};

// The holder is often an editor saving its own version: once it lets go, the file is a newer one.
describe("a board changed while a save waits to replace it", () => {
  afterEach(() => {
    vi.mocked(fs.rename).mockReset();
  });

  it("is refused as stale, and keeps what the other program wrote", async () => {
    expect.hasAssertions();

    const { directory, filePath } = await boardFile();
    const outside = '{"sheets":[],"project":"From the editor"}';

    await expect(
      saveWhileHeld(filePath, async () => fs.writeFile(filePath, outside, "utf8")),
    ).rejects.toThrow(StaleBoardError);

    await expect(fs.readFile(filePath, "utf8")).resolves.toBe(outside);
    await expect(temporaryFiles(directory)).resolves.toStrictEqual([]);
  });

  it("is refused as missing when the file was deleted, and stays deleted", async () => {
    expect.hasAssertions();

    const { directory, filePath } = await boardFile();

    await expect(saveWhileHeld(filePath, async () => fs.rm(filePath))).rejects.toThrow(
      MissingBoardError,
    );

    await expect(fs.readdir(directory)).resolves.toStrictEqual([]);
  });

  it("is saved when the file is still the one the page read", async () => {
    expect.hasAssertions();

    const { filePath } = await boardFile();

    await saveWhileHeld(filePath, async () => {
      await fs.stat(filePath);
    });

    await expect(fs.readFile(filePath, "utf8")).resolves.toContain("Edited");
  });
});

describe("a board another program holds open", () => {
  afterEach(() => {
    vi.mocked(fs.readFile).mockReset();
  });

  it.each(["EPERM", "EACCES", "EBUSY"])("is read once %s has passed", async (code) => {
    expect.hasAssertions();

    const { filePath } = await boardFile();
    vi.mocked(fs.readFile)
      .mockRejectedValueOnce(renameError(code))
      .mockRejectedValueOnce(renameError(code));

    await expect(readBoardText(filePath)).resolves.toMatchObject({ text: original });
  });

  it("is saved once its revision can be read again", async () => {
    expect.hasAssertions();

    const { filePath } = await boardFile();
    const { etag } = await readBoardText(filePath);
    vi.mocked(fs.readFile).mockRejectedValueOnce(renameError("EBUSY"));

    await writeBoardTextAtomic(filePath, edited, etag);

    await expect(fs.readFile(filePath, "utf8")).resolves.toContain("Edited");
  });
});

describe("a board on a file system that keeps no permissions", () => {
  it("is saved all the same", async () => {
    expect.hasAssertions();

    const { filePath } = await boardFile();
    vi.mocked(fs.chmod).mockRejectedValueOnce(renameError("EPERM"));

    await writeBoardTextAtomic(filePath, edited);

    await expect(fs.readFile(filePath, "utf8")).resolves.toContain("Edited");
  });

  it("is not saved when its permissions cannot be asked for", async () => {
    expect.hasAssertions();

    const { directory, filePath } = await boardFile();
    vi.mocked(fs.stat).mockRejectedValueOnce(renameError("EIO"));

    await expect(writeBoardTextAtomic(filePath, edited)).rejects.toBeInstanceOf(SaveFailedError);

    await expect(fs.readFile(filePath, "utf8")).resolves.toBe(original);
    await expect(temporaryFiles(directory)).resolves.toStrictEqual([]);
  });
});
