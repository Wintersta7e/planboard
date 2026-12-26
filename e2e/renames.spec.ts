import type { Page } from "@playwright/test";

import {
  type Board,
  expect,
  field,
  link,
  number,
  readJson,
  saved,
  sheetOf,
  test,
  text,
  writeSheets,
} from "./fixtures.js";

const CAST = sheetOf("Cast", [text("Name")], [{ id: "m", name: "Mira" }]);
const scenes = (...rows: { id: string; who: string }[]) =>
  sheetOf("Scenes", [text("Title"), link("Who", "cast")], rows);

const cellsOf = async (board: Board, sheet: number, column: string): Promise<unknown[]> => {
  const { sheets } = await readJson(board);
  return (sheets[sheet]?.rows ?? []).map((row) => row[column]);
};

const typeName = async (page: Page, name: string): Promise<void> => {
  await field(page, "m", "name").click();
  await page.keyboard.press("Control+a");
  await page.keyboard.type(name);
};

test("a rename saved while the caret is still in the cell has its links with it", async ({
  board,
  page,
}) => {
  await writeSheets(board, CAST, scenes({ id: "s", who: "Mira" }));
  await page.goto(board.url);

  await typeName(page, "Mirabel");
  await saved(page);

  await expect.poll(() => cellsOf(board, 1, "who")).toEqual(["Mirabel"]);
  await typeName(page, "Mirabelle");
  await saved(page);
  await expect.poll(() => cellsOf(board, 1, "who")).toEqual(["Mirabelle"]);
});

test("a name that is another row's on the way is saved only once it is finished", async ({
  board,
  page,
}) => {
  const cast = { ...CAST, rows: [...CAST.rows, { id: "a", name: "Act 1" }] };
  await writeSheets(board, cast, scenes({ id: "s", who: "Mira" }, { id: "t", who: "Act 1" }));
  await page.clock.install();
  await page.goto(board.url);

  await typeName(page, "Act 1");
  await page.clock.runFor(1000); // past the pause after which the page saves
  expect(await cellsOf(board, 0, "name")).toEqual(["Mira", "Act 1"]);
  await page.keyboard.type("0");
  await field(page, "m", "name").blur();
  await page.clock.runFor(1000);
  await saved(page);

  await expect.poll(() => cellsOf(board, 1, "who")).toEqual(["Act 10", "Act 1"]);
});

test("a refresh after a saved rename leaves the page saving", async ({ board, page }) => {
  await writeSheets(board, CAST, scenes({ id: "s", who: "Mira" }));
  await page.goto(board.url);
  await typeName(page, "Mirabel");
  await expect.poll(() => cellsOf(board, 1, "who")).toEqual(["Mirabel"]);
  await saved(page);

  const data = await readJson(board);
  const rows = [
    { id: "m", name: "Mirabel" },
    { id: "n", name: "Nils" },
  ];
  await writeSheets(board, { ...CAST, rows }, ...data.sheets.slice(1));

  await expect(field(page, "n", "name")).toBeVisible();
  await expect(field(page, "m", "name")).toBeFocused();
  await page.keyboard.type("le");
  await saved(page);
  await expect.poll(() => cellsOf(board, 1, "who")).toEqual(["Mirabelle"]);
});

test("undoing the row Enter added leaves the rename before it whole", async ({ board, page }) => {
  await writeSheets(board, CAST, scenes({ id: "s", who: "Mira" }));
  await page.goto(board.url);
  await typeName(page, "Nils");
  await page.keyboard.press("Enter");
  await expect(page.locator("#main tbody tr")).toHaveCount(2);

  await page.locator("#sub h1").click();
  await page.keyboard.press("Control+z");
  await expect(page.locator("#main tbody tr")).toHaveCount(1);
  await saved(page);

  await expect.poll(() => cellsOf(board, 1, "who")).toEqual(["Nils"]);
  expect(await cellsOf(board, 0, "name")).toEqual(["Nils"]);
});

test("a rename goes on through a sheet that is named by the link itself", async ({
  board,
  page,
}) => {
  const pairs = sheetOf("Pairs", [link("Who", "cast")], [{ id: "p", who: "Mira" }]);
  const notes = sheetOf(
    "Notes",
    [text("Note"), link("Pair", "pairs")],
    [{ id: "n", pair: "Mira" }],
  );
  const cast = { ...CAST, rows: [...CAST.rows, { id: "o", name: "Oda" }] };
  await writeSheets(board, cast, pairs, notes);
  await page.goto(board.url);

  await typeName(page, "Nils");
  await field(page, "m", "name").blur();
  await saved(page);
  await expect.poll(() => cellsOf(board, 2, "pair")).toEqual(["Nils"]);

  // Picking another link there renames that row as well.
  await page.getByRole("tab", { name: /Pairs/ }).click();
  await field(page, "p", "who").focus();
  await field(page, "p", "who").selectOption("Oda");
  await saved(page);
  await expect.poll(() => cellsOf(board, 2, "pair")).toEqual(["Oda"]);
});

test("a row named by the number 0 can be linked to", async ({ board, page }) => {
  const levels = sheetOf("Levels", [number("Level")], [{ id: "z", level: 0 }]);
  const rooms = sheetOf("Rooms", [text("Room"), link("On", "levels")], [{ id: "r", on: "0" }]);
  await writeSheets(board, rooms, levels);
  await page.goto(board.url);

  await expect(page.locator(".refchip")).toHaveClass("refchip");
  await page.getByRole("tab", { name: /Levels/ }).click();
  await expect(page.locator(".backlink")).toHaveText("↰ 1");
});

test("a half-typed number renames its row to the number that is stored", async ({
  board,
  page,
}) => {
  const levels = sheetOf("Levels", [number("Level")], [{ id: "z", level: 5 }]);
  const rooms = sheetOf("Rooms", [text("Room"), link("On", "levels")], [{ id: "r", on: "5" }]);
  await writeSheets(board, levels, rooms);
  await page.goto(board.url);

  await field(page, "z", "level").click();
  await page.keyboard.press("Control+a");
  await page.keyboard.type("12e");
  await field(page, "z", "level").blur();
  await saved(page);

  await expect.poll(() => cellsOf(board, 1, "on")).toEqual(["12"]);
});

test("a column change that moves what links go by says so", async ({ board, page }) => {
  const levels = sheetOf("Levels", [number("Level")], [{ id: "z", level: 5 }]);
  const rooms = sheetOf("Rooms", [text("Room"), link("On", "levels")], [{ id: "r", on: "5" }]);
  await writeSheets(board, levels, rooms);
  await page.goto(board.url);

  await page.getByRole("button", { name: "+ column" }).click();
  await page.locator("#colName").fill("Title");
  await page.locator("#colSave").click();

  await expect(page.locator("#status")).toHaveText("links to Levels now go by its column “Title”");
});
