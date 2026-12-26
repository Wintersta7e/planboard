import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import {
  chmod,
  lstat,
  mkdir,
  readdir,
  readFile,
  readlink,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import * as process from "node:process";

import { describe, expect, it } from "vitest";

import {
  ensureBoardFile,
  formatJson,
  InvalidBoardError,
  isBoardShaped,
  MissingBoardError,
  readBoardText,
  resolveBoardPath,
  SaveFailedError,
  StaleBoardError,
  writeBoardTextAtomic,
} from "../src/store.js";
import { temporaryDirectory } from "./helpers.js";

const parseJson = (text: string): unknown => JSON.parse(text) as unknown;

// A refused write must leave the board's bytes as they were and no temp file behind.
const expectRefusedWriteKeepsBoard = async (
  text: string,
  error: string | (new (...arguments_: never[]) => Error),
): Promise<void> => {
  const directory = await temporaryDirectory();
  const filePath = path.join(directory, "gameplan.json");
  const original = '{\n  "sheets": []\n}\n';
  await writeFile(filePath, original, "utf8");

  await expect(writeBoardTextAtomic(filePath, text)).rejects.toThrow(error);

  await expect(readFile(filePath, "utf8")).resolves.toBe(original);

  const names = await readdir(directory);

  expect(names.filter((name) => name.endsWith(".tmp"))).toStrictEqual([]);
};

const emptyBoard = { project: "DemoGame", sheets: [], version: 1 };

describe("jSON store", () => {
  it("creates a missing board from the default template", async () => {
    expect.hasAssertions();

    const directory = await temporaryDirectory();
    const filePath = path.join(directory, "gameplan.json");

    await expect(ensureBoardFile({ filePath, projectName: "DemoGame" })).resolves.toBe("created");
    await expect(ensureBoardFile({ filePath, projectName: "DemoGame" })).resolves.toBe("existing");

    const board = parseJson(await readFile(filePath, "utf8"));

    expect(board).toMatchObject({ project: "DemoGame", version: 1 });
  });

  it("refuses to read a missing board, and creates nothing in its place", async () => {
    expect.hasAssertions();

    const directory = await temporaryDirectory();

    await expect(readBoardText(path.join(directory, "gone", "gameplan.json"))).rejects.toThrow(
      MissingBoardError,
    );
    await expect(readdir(directory)).resolves.toStrictEqual([]);
  });

  it("counts a board whose folder became a file as missing", async () => {
    expect.hasAssertions();

    const directory = await temporaryDirectory();
    await writeFile(path.join(directory, "plan"), "not a folder", "utf8");

    await expect(readBoardText(path.join(directory, "plan", "gameplan.json"))).rejects.toThrow(
      MissingBoardError,
    );
  });

  it("writes valid JSON through a temp file and rename", async () => {
    expect.hasAssertions();

    const directory = await temporaryDirectory();
    const filePath = path.join(directory, "gameplan.json");

    await writeBoardTextAtomic(filePath, JSON.stringify(emptyBoard));

    expect(parseJson(await readFile(filePath, "utf8"))).toStrictEqual(emptyBoard);

    const names = await readdir(directory);

    expect(names.filter((name) => name.endsWith(".tmp"))).toStrictEqual([]);
  });

  it("rejects malformed JSON without corrupting the existing board", async () => {
    expect.hasAssertions();

    await expectRefusedWriteKeepsBoard("{ nope", SyntaxError);
  });

  it("creates the parent directory a nested board asks for", async () => {
    expect.hasAssertions();

    const directory = await temporaryDirectory();
    const filePath = path.join(directory, "plan", "chapters", "story.json");

    await expect(ensureBoardFile({ filePath, projectName: "Nested" })).resolves.toBe("created");

    expect(parseJson(await readFile(filePath, "utf8"))).toMatchObject({ project: "Nested" });
  });
});

describe("board shape guard", () => {
  it.each<[string, unknown]>([
    // The value a file holding the JSON literal null parses to.
    ["null", JSON.parse("null")],
    ["an array", []],
    ["a string", "board"],
    ["a number", 42],
    ["a boolean", true],
    ["an object with no sheets", {}],
    ["sheets that are not an array", { sheets: "nope" }],
  ])("refuses %s", (_name, data) => {
    expect.hasAssertions();
    expect(isBoardShaped(data)).toBe(false);
  });

  it("accepts any object carrying a sheets array, whatever else it holds", () => {
    expect.hasAssertions();
    expect(isBoardShaped({ sheets: [] })).toBe(true);
    expect(isBoardShaped({ project: "x", sheets: [{ rows: [] }], version: 1 })).toBe(true);
    expect(isBoardShaped({ sheets: [], somethingTheRedesignAdded: true })).toBe(true);
  });

  it("leaves the board byte-for-byte intact when a write is refused", async () => {
    expect.hasAssertions();

    await expectRefusedWriteKeepsBoard("null", '"sheets"');
  });
});

// The board's resolved path and its bytes, as the server tags a revision.
const etagOf = (filePath: string, bytes: Buffer | string): string =>
  `"${createHash("sha256").update(realpathSync(filePath)).update("\0").update(bytes).digest("hex")}"`;

// A board on disk in bytes the store would never write itself, and the revision of those bytes.
const boardOnDisk = async (): Promise<{ etag: string; filePath: string; original: string }> => {
  const directory = await temporaryDirectory();
  const filePath = path.join(directory, "gameplan.json");
  const original = '{"sheets":[] }';
  await writeFile(filePath, original, "utf8");
  return { etag: etagOf(filePath, original), filePath, original };
};

describe("board revisions", () => {
  it("tags a read with the hash of the bytes on disk", async () => {
    expect.hasAssertions();

    const { etag, filePath, original } = await boardOnDisk();

    await expect(readBoardText(filePath)).resolves.toStrictEqual({
      etag,
      text: original,
    });
  });

  it("tags the same bytes in two files with two revisions", async () => {
    expect.hasAssertions();

    const { filePath, original } = await boardOnDisk();
    const copyPath = path.join(path.dirname(filePath), "copy.json");
    await writeFile(copyPath, original, "utf8");

    const [board, copy] = await Promise.all([readBoardText(filePath), readBoardText(copyPath)]);

    expect(copy.text).toBe(board.text);
    expect(copy.etag).not.toBe(board.etag);
  });

  it("writes against the current revision and returns the revision it wrote", async () => {
    expect.hasAssertions();

    const { etag, filePath } = await boardOnDisk();

    const written = await writeBoardTextAtomic(filePath, JSON.stringify(emptyBoard), etag);

    expect(written).toBe(etagOf(filePath, await readFile(filePath)));
    expect(written).toBe(etagOf(filePath, formatJson(emptyBoard)));
  });

  it("refuses a stale revision and leaves the board as it was", async () => {
    expect.hasAssertions();

    const { filePath, original } = await boardOnDisk();

    await expect(
      writeBoardTextAtomic(filePath, JSON.stringify(emptyBoard), etagOf(filePath, "older bytes")),
    ).rejects.toThrow(StaleBoardError);
    await expect(readFile(filePath, "utf8")).resolves.toBe(original);
  });

  // Gone is not changed: a page told to reload would drop the last copy of the plan, its own.
  it.each<[string, string]>([
    ["file", "gameplan.json"],
    ["folder", path.join("gone", "gameplan.json")],
  ])("calls the board missing once its %s is gone, and writes nothing", async (_what, name) => {
    expect.hasAssertions();

    const directory = await temporaryDirectory();
    const filePath = path.join(directory, name);

    await expect(
      writeBoardTextAtomic(filePath, JSON.stringify(emptyBoard), '"any revision"'),
    ).rejects.toThrow(MissingBoardError);
    await expect(readdir(directory)).resolves.toStrictEqual([]);
  });

  it("names any other failure to read the current revision a failed save", async () => {
    expect.hasAssertions();

    const directory = await temporaryDirectory();
    const save = writeBoardTextAtomic(directory, JSON.stringify(emptyBoard), '"any revision"');

    await expect(save).rejects.toBeInstanceOf(SaveFailedError);
    await expect(save).rejects.toMatchObject({ cause: { code: "EISDIR" } });
  });

  it("lets only one of two concurrent writes against the same revision land", async () => {
    expect.hasAssertions();

    const { etag, filePath } = await boardOnDisk();
    const boards = ["Left", "Right"].map((project) => ({ ...emptyBoard, project }));

    const results = await Promise.allSettled(
      boards.map(async (board) => writeBoardTextAtomic(filePath, JSON.stringify(board), etag)),
    );

    expect(
      results.map((result) => result.status).toSorted((left, right) => left.localeCompare(right)),
    ).toStrictEqual(["fulfilled", "rejected"]);

    const winner = boards[results.findIndex((result) => result.status === "fulfilled")];
    const loser = results.find((result) => result.status === "rejected");

    expect(loser?.reason).toBeInstanceOf(StaleBoardError);
    await expect(readFile(filePath, "utf8")).resolves.toBe(formatJson(winner));
  });
});

describe(resolveBoardPath, () => {
  it("resolves a bare file name against the working directory", () => {
    expect.hasAssertions();
    expect(resolveBoardPath("/work/game", "gameplan.json")).toBe("/work/game/gameplan.json");
  });

  it("resolves a nested file name against the working directory", () => {
    expect.hasAssertions();
    expect(resolveBoardPath("/work/game", "plan/story.json")).toBe("/work/game/plan/story.json");
  });

  it("keeps an absolute file name as given", () => {
    expect.hasAssertions();
    expect(resolveBoardPath("/work/game", "/elsewhere/board.json")).toBe("/elsewhere/board.json");
  });

  it("normalises a path that climbs out of the working directory", () => {
    expect.hasAssertions();
    expect(resolveBoardPath("/work/game", "../shared/board.json")).toBe("/work/shared/board.json");
  });
});

// The link is the user's choice -- a board kept in another folder, or in a synced one -- and a
// save must reach the file it names instead of replacing the link with a copy.
const linkedBoard = async (): Promise<{ link: string; target: string }> => {
  const directory = await temporaryDirectory();
  const target = path.join(directory, "real", "gameplan.json");
  const link = path.join(directory, "board", "gameplan.json");
  await mkdir(path.dirname(target));
  await mkdir(path.dirname(link));
  await writeFile(target, formatJson(emptyBoard), "utf8");
  await symlink(target, link);
  return { link, target };
};

describe("a symlinked board", () => {
  it("saves into the file the link names and keeps the link", async () => {
    expect.hasAssertions();

    const { link, target } = await linkedBoard();
    const edited = { ...emptyBoard, project: "Edited" };

    await writeBoardTextAtomic(link, JSON.stringify(edited));

    const stats = await lstat(link);

    expect(stats.isSymbolicLink()).toBe(true);
    await expect(readlink(link)).resolves.toBe(target);
    await expect(readFile(target, "utf8")).resolves.toBe(formatJson(edited));
    await expect(readdir(path.dirname(link))).resolves.toStrictEqual(["gameplan.json"]);
  });

  it("queues a save through the link behind one to the file itself", async () => {
    expect.hasAssertions();

    const { link, target } = await linkedBoard();
    const { etag } = await readBoardText(target);
    const boards = ["Link", "Target"].map((project) => ({ ...emptyBoard, project }));

    const results = await Promise.allSettled(
      [link, target].map(async (filePath, index) =>
        writeBoardTextAtomic(filePath, JSON.stringify(boards[index]), etag),
      ),
    );

    expect(
      results.map((result) => result.status).toSorted((left, right) => left.localeCompare(right)),
    ).toStrictEqual(["fulfilled", "rejected"]);
    expect(results.find((result) => result.status === "rejected")?.reason).toBeInstanceOf(
      StaleBoardError,
    );
  });

  it("refuses a link that loops rather than write over it", async () => {
    expect.hasAssertions();

    const directory = await temporaryDirectory();
    const link = path.join(directory, "gameplan.json");
    await symlink(link, link);
    const save = writeBoardTextAtomic(link, JSON.stringify(emptyBoard));

    await expect(save).rejects.toBeInstanceOf(SaveFailedError);
    await expect(save).rejects.toMatchObject({ cause: { code: "ELOOP" } });
    await expect(readlink(link)).resolves.toBe(link);
  });
});

// "Café" as an older Windows editor saves it: one byte for the last letter, which UTF-8 never uses
// alone. Read leniently it becomes a replacement character, and the next save writes that instead.
describe("a board that is not UTF-8", () => {
  it("is refused instead of read with its letters replaced", async () => {
    expect.hasAssertions();

    const filePath = path.join(await temporaryDirectory(), "gameplan.json");
    await writeFile(filePath, Buffer.from('{"project":"Caf\u{E9}","sheets":[]}', "latin1"));

    await expect(readBoardText(filePath)).rejects.toThrow(InvalidBoardError);
  });

  it("is told apart from one with a byte-order mark, which keeps every byte", async () => {
    expect.hasAssertions();

    const filePath = path.join(await temporaryDirectory(), "gameplan.json");
    const text = '\u{FEFF}{"project":"Caf\u{E9}","sheets":[]}\r\n';
    await writeFile(filePath, text, "utf8");

    await expect(readBoardText(filePath)).resolves.toMatchObject({ text });
  });
});

// Windows has no such permissions to keep.
describe.skipIf(process.platform === "win32")("a saved board's permissions", () => {
  // 664 is wider than the usual umask allows a new file to be.
  it.each(["600", "664", "640"])("stay as they were (%s)", async (permissions) => {
    expect.hasAssertions();

    const filePath = path.join(await temporaryDirectory(), "gameplan.json");
    await writeFile(filePath, formatJson(emptyBoard), "utf8");
    await chmod(filePath, permissions);

    await writeBoardTextAtomic(filePath, JSON.stringify({ ...emptyBoard, project: "Edited" }));

    const { mode } = await stat(filePath);

    expect((mode % 0o1000).toString(8)).toBe(permissions);
    await expect(readFile(filePath, "utf8")).resolves.toContain("Edited");
  });
});
