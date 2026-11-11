import { readdir, readFile, writeFile } from "node:fs/promises";
import * as path from "node:path";

import { describe, expect, it } from "vitest";

import {
  ensureBoardFile,
  isBoardShaped,
  readBoardText,
  resolveBoardPath,
  writeBoardTextAtomic,
} from "../src/store.js";
import { temporaryDirectory } from "./helpers.js";

const parseJson = (text: string): unknown => JSON.parse(text) as unknown;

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

  it("reads a missing board after creating it", async () => {
    expect.hasAssertions();

    const directory = await temporaryDirectory();
    const filePath = path.join(directory, "gameplan.json");

    const board = await readBoardText({ filePath, projectName: "ReadGame" });

    expect(board.created).toBe(true);
    expect(parseJson(board.text)).toMatchObject({ project: "ReadGame", version: 1 });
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

    const directory = await temporaryDirectory();
    const filePath = path.join(directory, "gameplan.json");
    const original = '{\n  "sheets": []\n}\n';
    await writeFile(filePath, original, "utf8");

    await expect(writeBoardTextAtomic(filePath, "{ nope")).rejects.toThrow(SyntaxError);

    await expect(readFile(filePath, "utf8")).resolves.toBe(original);

    const names = await readdir(directory);

    expect(names.filter((name) => name.endsWith(".tmp"))).toStrictEqual([]);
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

    const directory = await temporaryDirectory();
    const filePath = path.join(directory, "gameplan.json");
    const original = '{\n  "sheets": []\n}\n';
    await writeFile(filePath, original, "utf8");

    await expect(writeBoardTextAtomic(filePath, "null")).rejects.toThrow('"sheets"');

    await expect(readFile(filePath, "utf8")).resolves.toBe(original);

    const names = await readdir(directory);

    expect(names.filter((name) => name.endsWith(".tmp"))).toStrictEqual([]);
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
