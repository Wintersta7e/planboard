import type { Page } from "@playwright/test";

import type { Row, Sheet } from "../src/types.js";
import {
  expect,
  field,
  link,
  number,
  readJson,
  saved,
  settled,
  sheetOf,
  test,
  text,
  writeSheets,
} from "./fixtures.js";
import type { Board } from "./fixtures.js";

const CAST = sheetOf("Cast", [text("Name")], [{ id: "m", name: "Mira" }]);
const scenes = (...rows: readonly Row[]): Sheet =>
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

const typeAndTakeBack = async (page: Page, back: string): Promise<void> => {
  await field(page, "m", "name").click();
  await page.keyboard.press("End");
  await page.keyboard.type("x");
  await page.keyboard.press(back);
  await saved(page);
};

test("a rename saved while the caret is still in the cell has its links with it", async ({
  board,
  page,
}) => {
  await writeSheets(board, CAST, scenes({ id: "s", who: "Mira" }));
  await page.goto(board.url);

  await typeName(page, "Mirabel");
  await saved(page);

  await expect.poll(async () => cellsOf(board, 1, "who")).toEqual(["Mirabel"]);
  await typeName(page, "Mirabelle");
  await saved(page);
  await expect.poll(async () => cellsOf(board, 1, "who")).toEqual(["Mirabelle"]);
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
  // Past the pause after which the page saves.
  await page.clock.runFor(1000);
  expect(await cellsOf(board, 0, "name")).toEqual(["Mira", "Act 1"]);
  await page.keyboard.type("0");
  await field(page, "m", "name").blur();
  await page.clock.runFor(1000);
  await saved(page);

  await expect.poll(async () => cellsOf(board, 1, "who")).toEqual(["Act 10", "Act 1"]);
});

test("a refresh after a saved rename leaves the page saving", async ({ board, page }) => {
  await writeSheets(board, CAST, scenes({ id: "s", who: "Mira" }));
  await page.goto(board.url);
  await typeName(page, "Mirabel");
  await expect.poll(async () => cellsOf(board, 1, "who")).toEqual(["Mirabel"]);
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
  await expect.poll(async () => cellsOf(board, 1, "who")).toEqual(["Mirabelle"]);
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

  await expect.poll(async () => cellsOf(board, 1, "who")).toEqual(["Nils"]);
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
  await expect.poll(async () => cellsOf(board, 2, "pair")).toEqual(["Nils"]);

  // Picking another link there renames that row as well.
  await page.getByRole("tab", { name: /Pairs/v }).click();
  await field(page, "p", "who").focus();
  await field(page, "p", "who").selectOption("Oda");
  await saved(page);
  await expect.poll(async () => cellsOf(board, 2, "pair")).toEqual(["Oda"]);
});

test("a row named by the number 0 can be linked to", async ({ board, page }) => {
  const levels = sheetOf("Levels", [number("Level")], [{ id: "z", level: 0 }]);
  const rooms = sheetOf("Rooms", [text("Room"), link("On", "levels")], [{ id: "r", on: "0" }]);
  await writeSheets(board, rooms, levels);
  await page.goto(board.url);

  await expect(page.locator(".refchip")).toHaveClass("refchip");
  await page.getByRole("tab", { name: /Levels/v }).click();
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

  await expect.poll(async () => cellsOf(board, 1, "on")).toEqual(["12"]);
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

test("a name typed and put back leaves the next rename its own links", async ({ board, page }) => {
  const oda = { id: "o", name: "Oda" };
  const links = scenes({ id: "s", who: "Mira" }, { id: "t", who: "Oda" });
  await writeSheets(board, { ...CAST, rows: [...CAST.rows, oda] }, links);
  await page.goto(board.url);

  await typeAndTakeBack(page, "Backspace");
  await field(page, "o", "name").click();
  await page.keyboard.press("Control+a");
  await page.keyboard.type("Odette");
  await page.keyboard.press("Tab");

  await expect.poll(async () => cellsOf(board, 1, "who")).toEqual(["Mira", "Odette"]);
});

test("a name put back before a refresh leaves the rename after it whole", async ({
  board,
  page,
}) => {
  const links = scenes({ id: "s", who: "Mira" });
  await writeSheets(board, CAST, links);
  await page.goto(board.url);
  await typeAndTakeBack(page, "Control+z");
  await page.locator("#sub h1").click();

  await writeSheets(board, { ...CAST, rows: [...CAST.rows, { id: "z", name: "Zed" }] }, links);
  await expect(field(page, "z", "name")).toBeVisible();
  await typeName(page, "Milo");
  await page.keyboard.press("Tab");

  await expect.poll(async () => cellsOf(board, 1, "who")).toEqual(["Milo"]);
});

test("a rename that passes through a name other links hold leaves those links alone", async ({
  board,
  page,
}) => {
  await writeSheets(board, CAST, scenes({ id: "s", who: "Mira" }, { id: "t", who: "Act 1" }));
  await page.clock.install();
  await page.goto(board.url);

  await typeName(page, "Act 1");
  await page.clock.runFor(1000);
  expect(await cellsOf(board, 1, "who")).toEqual(["Mira", "Act 1"]);
  await page.keyboard.type("0");
  await page.keyboard.press("Tab");
  await page.clock.runFor(1000);
  await saved(page);

  await expect.poll(async () => cellsOf(board, 1, "who")).toEqual(["Act 10", "Act 1"]);
});

test("the system changing its theme does not finish a name being typed", async ({
  board,
  page,
}) => {
  const act = { id: "a", name: "Act 1" };
  const links = scenes({ id: "s", who: "Mira" }, { id: "t", who: "Act 1" });
  await writeSheets(board, { ...CAST, rows: [...CAST.rows, act] }, links);
  await page.emulateMedia({ colorScheme: "dark" });
  await page.goto(board.url);

  await typeName(page, "Act 1");
  await page.emulateMedia({ colorScheme: "light" });
  await settled(page);
  await page.keyboard.type("0");
  await page.keyboard.press("Tab");
  await saved(page);

  await expect.poll(async () => cellsOf(board, 0, "name")).toEqual(["Act 10", "Act 1"]);
  await expect.poll(async () => cellsOf(board, 1, "who")).toEqual(["Act 10", "Act 1"]);
});

test("picking another link for a row says which links it leaves behind", async ({
  board,
  page,
}) => {
  await writeSheets(
    board,
    sheetOf(
      "Pairs",
      [link("Who", "cast")],
      [
        { id: "p", who: "Mira" },
        { id: "q", who: "Mira" },
      ],
    ),
    { ...CAST, rows: [...CAST.rows, { id: "o", name: "Oda" }] },
    sheetOf("Notes", [text("Note"), link("Pair", "pairs")], [{ id: "n", pair: "Mira" }]),
  );
  await page.goto(board.url);

  await field(page, "p", "who").focus();
  await field(page, "p", "who").selectOption("Oda");

  await expect(page.locator("#status")).toContainText('1 link still points at "Mira"');
});
