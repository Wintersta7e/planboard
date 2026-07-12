import { readdir, readFile, writeFile } from "node:fs/promises";
import * as path from "node:path";

import { describe, expect, it } from "vitest";

import {
  ensureBoardFile,
  readBoardText,
  resolveBoardPath,
  writeBoardTextAtomic,
} from "../src/store.js";
import { tempDir } from "./helpers.js";

const parseJson = (text: string): unknown => JSON.parse(text) as unknown;

describe("JSON store", () => {
  it("creates a missing board from the default template", async () => {
    const dir = await tempDir();
    const filePath = path.join(dir, "gameplan.json");

    await expect(ensureBoardFile({ filePath, projectName: "DemoGame" })).resolves.toBe(true);
    await expect(ensureBoardFile({ filePath, projectName: "DemoGame" })).resolves.toBe(false);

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

    await writeBoardTextAtomic(filePath, JSON.stringify({ ok: true }));

    expect(parseJson(await readFile(filePath, "utf8"))).toEqual({ ok: true });
    expect((await readdir(dir)).filter((name) => name.endsWith(".tmp"))).toEqual([]);
  });

  it("rejects malformed JSON without corrupting the existing board", async () => {
    const dir = await tempDir();
    const filePath = path.join(dir, "gameplan.json");
    const original = '{\n  "ok": true\n}\n';
    await writeFile(filePath, original, "utf8");

    await expect(writeBoardTextAtomic(filePath, "{ nope")).rejects.toThrow(SyntaxError);

    await expect(readFile(filePath, "utf8")).resolves.toBe(original);
    expect((await readdir(dir)).filter((name) => name.endsWith(".tmp"))).toEqual([]);
  });

  // Characterisation: nothing creates the parent directory, so `--file plan/story.json` only
  // works when `plan/` already exists. See the report.
  it("fails when the parent directory does not exist", async () => {
    const dir = await tempDir();
    const filePath = path.join(dir, "plan", "story.json");

    await expect(ensureBoardFile({ filePath, projectName: "NoDir" })).rejects.toThrow("ENOENT");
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
