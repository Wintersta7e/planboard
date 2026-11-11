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
import { tempDir } from "./helpers.js";

const parseJson = (text: string): unknown => JSON.parse(text) as unknown;

const emptyBoard = { project: "DemoGame", sheets: [], version: 1 };

describe("JSON store", () => {
  it("creates a missing board from the default template", async () => {
    const dir = await tempDir();
    const filePath = path.join(dir, "gameplan.json");

    await expect(ensureBoardFile({ filePath, projectName: "DemoGame" })).resolves.toBe("created");
    await expect(ensureBoardFile({ filePath, projectName: "DemoGame" })).resolves.toBe("existing");

    const board = parseJson(await readFile(filePath, "utf8"));
    expect(board).toMatchObject({ project: "DemoGame", version: 1 });
  });

  it("reads a missing board after creating it", async () => {
    const dir = await tempDir();
    const filePath = path.join(dir, "gameplan.json");

    const board = await readBoardText({ filePath, projectName: "ReadGame" });

    expect(board.created).toBe(true);
    expect(parseJson(board.text)).toMatchObject({ project: "ReadGame", version: 1 });
  });

  it("writes valid JSON through a temp file and rename", async () => {
    const dir = await tempDir();
    const filePath = path.join(dir, "gameplan.json");

    await writeBoardTextAtomic(filePath, JSON.stringify(emptyBoard));

    expect(parseJson(await readFile(filePath, "utf8"))).toEqual(emptyBoard);
    expect((await readdir(dir)).filter((name) => name.endsWith(".tmp"))).toEqual([]);
  });

  it("rejects malformed JSON without corrupting the existing board", async () => {
    const dir = await tempDir();
    const filePath = path.join(dir, "gameplan.json");
    const original = '{\n  "sheets": []\n}\n';
    await writeFile(filePath, original, "utf8");

    await expect(writeBoardTextAtomic(filePath, "{ nope")).rejects.toThrow(SyntaxError);

    await expect(readFile(filePath, "utf8")).resolves.toBe(original);
    expect((await readdir(dir)).filter((name) => name.endsWith(".tmp"))).toEqual([]);
  });

  it("creates the parent directory a nested board asks for", async () => {
    const dir = await tempDir();
    const filePath = path.join(dir, "plan", "chapters", "story.json");

    await expect(ensureBoardFile({ filePath, projectName: "Nested" })).resolves.toBe("created");

    expect(parseJson(await readFile(filePath, "utf8"))).toMatchObject({ project: "Nested" });
  });
});

describe("board shape guard", () => {
  it.each<[string, unknown]>([
    ["null", null],
    ["an array", []],
    ["a string", "board"],
    ["a number", 42],
    ["a boolean", true],
    ["an object with no sheets", {}],
    ["sheets that are not an array", { sheets: "nope" }],
  ])("refuses %s", (_name, data) => {
    expect(isBoardShaped(data)).toBe(false);
  });

  it("accepts any object carrying a sheets array, whatever else it holds", () => {
    expect(isBoardShaped({ sheets: [] })).toBe(true);
    expect(isBoardShaped({ project: "x", sheets: [{ rows: [] }], version: 1 })).toBe(true);
    expect(isBoardShaped({ sheets: [], somethingTheRedesignAdded: true })).toBe(true);
  });

  it("leaves the board byte-for-byte intact when a write is refused", async () => {
    const dir = await tempDir();
    const filePath = path.join(dir, "gameplan.json");
    const original = '{\n  "sheets": []\n}\n';
    await writeFile(filePath, original, "utf8");

    await expect(writeBoardTextAtomic(filePath, "null")).rejects.toThrow('"sheets"');

    await expect(readFile(filePath, "utf8")).resolves.toBe(original);
    expect((await readdir(dir)).filter((name) => name.endsWith(".tmp"))).toEqual([]);
  });
});

describe("resolveBoardPath", () => {
  it("resolves a bare file name against the working directory", () => {
    expect(resolveBoardPath("/work/game", "gameplan.json")).toBe("/work/game/gameplan.json");
  });

  it("resolves a nested file name against the working directory", () => {
    expect(resolveBoardPath("/work/game", "plan/story.json")).toBe("/work/game/plan/story.json");
  });

  it("keeps an absolute file name as given", () => {
    expect(resolveBoardPath("/work/game", "/elsewhere/board.json")).toBe("/elsewhere/board.json");
  });

  it("normalises a path that climbs out of the working directory", () => {
    expect(resolveBoardPath("/work/game", "../shared/board.json")).toBe("/work/shared/board.json");
  });
});
