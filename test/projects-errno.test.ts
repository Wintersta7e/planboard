import { readFileSync, statSync } from "node:fs";
import { readdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";

import {
  findProjectEntry,
  readProjectRegistry,
  registerProject,
  unregisterProject,
} from "../src/projects.js";
import { captureStderr, temporaryDirectory } from "./helpers.js";

// The rename that keeps an unreadable registry aside cannot be made to fail on demand, so the
// next one fails with the code instead. Every export stays a spy on the real function otherwise.
vi.mock(import("node:fs/promises"), { spy: true });
vi.mock(import("node:fs"), { spy: true });

const corruptRegistry = async (): Promise<string> => {
  const registryPath = path.join(await temporaryDirectory(), "projects.json");
  await writeFile(registryPath, "{ nope", "utf8");
  return registryPath;
};

const failRenameWith = (code: string): void => {
  const error = Object.assign(new Error(`${code}: system message, rename '/somewhere'`), { code });
  vi.mocked(rename).mockRejectedValueOnce(error);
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
    await expect(readFile(registryPath, "utf8")).resolves.toBe("{ nope");
  });
});

const heldError = (code: string): NodeJS.ErrnoException =>
  Object.assign(new Error(`${code}: system message, open '/somewhere'`), { code });

// More refusals than one read makes tries.
const holdRegistry = (code: string): void => {
  vi.mocked(readFile).mockRejectedValue(heldError(code));
};

const listOfOne = async (): Promise<{ directory: string; registryPath: string }> => {
  const directory = await temporaryDirectory();
  const registryPath = path.join(directory, "registry", "projects.json");
  await registerProject(path.join(directory, "One", "planboard.json"), registryPath);
  return { directory, registryPath };
};

describe("a project list another program holds open", () => {
  afterEach(() => {
    vi.mocked(readFile).mockReset();
  });

  it("is read once the file is free", async () => {
    expect.hasAssertions();

    const { registryPath } = await listOfOne();
    vi.mocked(readFile).mockRejectedValueOnce(heldError("EBUSY"));

    await expect(readProjectRegistry(registryPath)).resolves.toMatchObject({
      projects: [{ name: "One" }],
    });
  });

  it.each(["EACCES", "EIO"])("is not taken for an empty one on %s", async (code) => {
    expect.hasAssertions();

    const { registryPath } = await listOfOne();
    holdRegistry(code);

    await expect(readProjectRegistry(registryPath)).rejects.toMatchObject({ code });
  });

  it("is not written over by the project being added or forgotten", async () => {
    expect.hasAssertions();

    const { directory, registryPath } = await listOfOne();
    const before = readFileSync(registryPath, "utf8");
    holdRegistry("EBUSY");

    await expect(
      registerProject(path.join(directory, "Two", "planboard.json"), registryPath),
    ).rejects.toMatchObject({ code: "EBUSY" });
    await expect(unregisterProject("any", registryPath)).rejects.toMatchObject({ code: "EBUSY" });
    expect(readFileSync(registryPath, "utf8")).toBe(before);
  });
});

describe("keeping two unreadable registries aside", () => {
  it("keeps both when they turn up within one second", async () => {
    expect.hasAssertions();

    captureStderr();
    vi.useFakeTimers({ now: new Date("2026-01-01T00:00:00Z"), toFake: ["Date"] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const registryPath = await corruptRegistry();
    await readProjectRegistry(registryPath);
    await writeFile(registryPath, "{ nope either", "utf8");
    await readProjectRegistry(registryPath);

    const directory = path.dirname(registryPath);
    const names = await readdir(directory);
    const kept = await Promise.all(
      names.map(async (name) => readFile(path.join(directory, name), "utf8")),
    );

    expect(kept.toSorted((left, right) => left.length - right.length)).toStrictEqual([
      "{ nope",
      "{ nope either",
    ]);
  });

  it("never takes a list just written for the unreadable one it replaced", async () => {
    expect.hasAssertions();

    captureStderr();
    const registryPath = await corruptRegistry();
    // The listing has read the damaged file and is slow to go on; a project is added meanwhile.
    vi.mocked(readFile).mockImplementationOnce(async () => {
      await delay(100);
      return "{ nope";
    });
    const boardPath = path.join(path.dirname(registryPath), "Added", "planboard.json");

    const [, entry] = await Promise.all([
      readProjectRegistry(registryPath),
      registerProject(boardPath, registryPath),
    ]);

    await expect(readProjectRegistry(registryPath)).resolves.toStrictEqual({
      projects: [entry],
      version: 1,
    });
  });
});

describe("boards on a file system that numbers no files", () => {
  it("are told apart by their paths alone", async () => {
    expect.hasAssertions();

    const directory = await temporaryDirectory();
    const boards = ["One", "Two"].map((name) => path.join(directory, `${name}.json`));
    await Promise.all(boards.map(async (board) => writeFile(board, "{}", "utf8")));
    const unnumbered = statSync(directory, { bigint: true });
    unnumbered.ino = 0n;
    const [one = "", two = ""] = boards;
    vi.mocked(statSync).mockReturnValueOnce(unnumbered).mockReturnValueOnce(unnumbered);
    onTestFinished(() => {
      vi.mocked(statSync).mockReset();
    });

    expect(findProjectEntry([{ id: "one", name: "One", path: one }], two)).toBeUndefined();
  });
});
