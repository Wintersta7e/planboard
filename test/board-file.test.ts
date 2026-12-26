import { mkdir, symlink, writeFile } from "node:fs/promises";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { boardFileIn, boardPathFor } from "../src/board-file.js";
import { BOARD_FILE, FORMER_BOARD_FILE, isWindows, temporaryDirectory } from "./helpers.js";

describe(boardFileIn, () => {
  it.each<[string, readonly string[], string]>([
    ["names a new board after the tool", [], BOARD_FILE],
    ["keeps a board that has the name from before", [FORMER_BOARD_FILE], FORMER_BOARD_FILE],
    ["takes the current name when both are there", [FORMER_BOARD_FILE, BOARD_FILE], BOARD_FILE],
  ])("%s", async (_name, files, expected) => {
    expect.hasAssertions();

    const directory = await temporaryDirectory();
    await Promise.all(files.map(async (file) => writeFile(path.join(directory, file), "{}")));

    await expect(boardFileIn(directory)).resolves.toBe(path.join(directory, expected));
  });

  // A new board beside either would hide the plan that belongs there.
  it("does not step around a former board that is a folder", async () => {
    expect.hasAssertions();

    const former = path.join(await temporaryDirectory(), FORMER_BOARD_FILE);
    await mkdir(former);

    await expect(boardFileIn(path.dirname(former))).resolves.toBe(former);
  });

  it.skipIf(isWindows)("does not step around a former board on a missing drive", async () => {
    expect.hasAssertions();

    const former = path.join(await temporaryDirectory(), FORMER_BOARD_FILE);
    await symlink(path.join(path.dirname(former), "unplugged", "plan.json"), former);

    await expect(boardFileIn(path.dirname(former))).resolves.toBe(former);
  });
});

describe(boardPathFor, () => {
  it("takes the folder's board when no file is named", async () => {
    expect.hasAssertions();

    const directory = await temporaryDirectory();

    await expect(boardPathFor(directory, undefined)).resolves.toBe(
      path.join(directory, BOARD_FILE),
    );
  });

  it.each<[string, string, string]>([
    ["a bare name", BOARD_FILE, "/work/game/planboard.json"],
    ["a nested name", "plan/story.json", "/work/game/plan/story.json"],
    ["a whole path", "/elsewhere/board.json", "/elsewhere/board.json"],
    ["a name that climbs out", "../shared/board.json", "/work/shared/board.json"],
  ])("resolves %s against the working directory", async (_name, file, expected) => {
    expect.hasAssertions();
    await expect(boardPathFor("/work/game", file)).resolves.toBe(path.resolve(expected));
  });
});
