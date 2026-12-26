import { mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";

import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";

import { backupFolder, saveBoard } from "../src/backups.js";
import type { BoardOnDisk } from "../src/backups.js";
import { formatJson, StaleBoardError } from "../src/store.js";
import { BOARD_FILE, captureStderr, isWindows, temporaryDirectory } from "./helpers.js";

const START = Date.UTC(2026, 0, 31, 12);
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

const boardCalled = (project: string): string => formatJson({ project, sheets: [], version: 1 });

const boardOnDisk = async (): Promise<BoardOnDisk> => {
  const directory = await temporaryDirectory();
  const filePath = path.join(directory, "Demo", BOARD_FILE);
  await mkdir(path.dirname(filePath));
  await writeFile(filePath, boardCalled("first"));
  return { filePath, registryPath: path.join(directory, "lists", "projects.json") };
};

const saveAt = async (board: BoardOnDisk, time: number, project: string): Promise<void> => {
  vi.setSystemTime(time);
  await saveBoard(board, boardCalled(project));
};

const namesIn = async (folder: string): Promise<string[]> => {
  const names = await readdir(folder);
  return names.toSorted((one, other) => one.localeCompare(other));
};

const backupsOf = async (board: BoardOnDisk): Promise<string[]> => {
  const folder = backupFolder(board);
  const names = await namesIn(folder);
  return Promise.all(names.map(async (name) => readFile(path.join(folder, name), "utf8")));
};

describe(saveBoard, () => {
  beforeEach(() => {
    // Only the clock: a file that is held is waited for with a real timer.
    vi.useFakeTimers({ now: START, toFake: ["Date"] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
  });

  it("keeps the board a save replaces, by project and time", async () => {
    expect.hasAssertions();

    const board = await boardOnDisk();
    await saveAt(board, START, "second");

    await expect(readFile(board.filePath, "utf8")).resolves.toBe(boardCalled("second"));
    await expect(backupsOf(board)).resolves.toStrictEqual([boardCalled("first")]);
    await expect(readdir(backupFolder(board))).resolves.toStrictEqual([
      "2026-01-31T12-00-00.000Z.json",
    ]);
    expect(path.relative(path.dirname(board.registryPath ?? ""), backupFolder(board))).toMatch(
      /^backups[\/\\]Demo-[0-9a-f]{16}$/v,
    );
  });

  it("makes one an hour, of the board as it was then", async () => {
    expect.hasAssertions();

    const board = await boardOnDisk();
    await saveAt(board, START, "second");
    await saveAt(board, START + HOUR - 1, "third");
    await saveAt(board, START + HOUR, "fourth");

    await expect(backupsOf(board)).resolves.toStrictEqual([
      boardCalled("first"),
      boardCalled("third"),
    ]);
  });

  it("keeps the last twenty, and files of any other name", async () => {
    expect.hasAssertions();

    const board = await boardOnDisk();
    const folder = backupFolder(board);
    await mkdir(folder, { recursive: true });
    const days = Array.from({ length: 21 }, (_none, day) => String(day + 1).padStart(2, "0"));
    const old = days.map((day) => `2026-01-${day}T08-00-00.000Z.json`);
    await Promise.all(
      ["0 mine.json", ...old].map(async (name) => writeFile(path.join(folder, name), "")),
    );

    await saveAt(board, START, "second");

    await expect(namesIn(folder)).resolves.toStrictEqual([
      "0 mine.json",
      ...old.slice(2),
      "2026-01-31T12-00-00.000Z.json",
    ]);
  });

  it("does not wait for a backup from the future to grow old", async () => {
    expect.hasAssertions();

    const board = await boardOnDisk();
    await saveAt(board, START + 1000 * HOUR, "second");
    await saveAt(board, START, "third");

    await expect(backupsOf(board)).resolves.toHaveLength(2);
  });

  it("refuses a stale save as before", async () => {
    expect.hasAssertions();

    const board = await boardOnDisk();

    await expect(saveBoard(board, boardCalled("second"), '"older"')).rejects.toBeInstanceOf(
      StaleBoardError,
    );
    await expect(readFile(board.filePath, "utf8")).resolves.toBe(boardCalled("first"));
  });

  it("saves a board that is not there yet, with nothing to keep or to report", async () => {
    expect.hasAssertions();

    const stderr = captureStderr();
    const board = await boardOnDisk();
    await rm(board.filePath);
    await saveAt(board, START, "second");

    await expect(readFile(board.filePath, "utf8")).resolves.toBe(boardCalled("second"));
    await expect(readdir(backupFolder(board))).rejects.toThrow("ENOENT");
    expect(stderr).toStrictEqual([]);
  });

  it("saves the board and says so when no backup can be made", async () => {
    expect.hasAssertions();

    const stderr = captureStderr();
    const board = await boardOnDisk();
    // A file where their folder should be
    await mkdir(path.dirname(backupFolder(board)), { recursive: true });
    await writeFile(backupFolder(board), "");
    await saveAt(board, START, "second");

    await expect(readFile(board.filePath, "utf8")).resolves.toBe(boardCalled("second"));
    expect(stderr.join("")).toContain(`planboard: no backup made of ${board.filePath}: `);
  });

  it.skipIf(isWindows)("lets nobody else read them", async () => {
    expect.hasAssertions();

    const board = await boardOnDisk();
    await saveAt(board, START, "second");
    const folder = backupFolder(board);
    const [name = ""] = await readdir(folder);
    const modes = await Promise.all([stat(folder), stat(path.join(folder, name))]);

    expect(modes.map(({ mode }) => mode % 0o1000)).toStrictEqual([0o700, 0o600]);
  });
});

describe(backupFolder, () => {
  it("makes a folder name every system takes out of any project's", () => {
    expect.hasAssertions();

    const filePath = path.join(path.resolve("."), `a:b?${"x".repeat(100)}`, BOARD_FILE);
    const folder = path.basename(backupFolder({ filePath, registryPath: "/lists/projects.json" }));

    expect(folder).toMatch(/^a_b_x{56}-[0-9a-f]{16}$/v);
  });
});
