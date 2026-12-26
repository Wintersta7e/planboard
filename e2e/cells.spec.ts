import { writeFile } from "node:fs/promises";

import type { Locator } from "@playwright/test";

import type { Row } from "../src/types.js";
import { expect, readJson, saved, seedRows, test } from "./fixtures.js";
import type { Board } from "./fixtures.js";

const COST = "Cost";

/**
Seeds the Features sheet with these rows and a number column "Cost" (id `f6`), written the way the
server writes a board. Returns the bytes written.
*/
const seedCosts = async (board: Board, rows: readonly Row[]): Promise<string> => {
  const data = await readJson(board);
  for (const sheet of data.sheets) {
    sheet.rows = [];
    if (sheet.id !== "features") continue;
    sheet.columns.push({ id: "f6", name: COST, type: "number", w: 90 });
    sheet.rows = [...rows];
  }
  const bytes = `${JSON.stringify(data, undefined, 2)}\n`;
  await writeFile(board.file, bytes);
  return bytes;
};

const featureRows = async (board: Board): Promise<Row[] | undefined> => {
  const data = await readJson(board);
  return data.sheets.find((sheet) => sheet.id === "features")?.rows;
};

const firstRow = async (board: Board): Promise<Row | undefined> => {
  const rows = await featureRows(board);
  return rows?.[0];
};

const cost = (rowId: string): string =>
  `#main tbody tr[data-row-id="${rowId}"] td input[aria-label="${COST}"]`;

test("a text cell holding line breaks edits in a box that keeps them", async ({ board, page }) => {
  await seedRows(board, { features: [{ f1: "Combat", f5: "line one\nline two", id: "fe1" }] });
  await page.goto(board.url);

  const note = page.locator('#main tbody textarea[aria-label="Note"]');
  await expect(note).toHaveValue("line one\nline two");
  await note.click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type("!");
  await page.keyboard.press("Shift+Enter");
  await page.keyboard.type("three");
  await note.blur();
  await saved(page);

  expect(await featureRows(board)).toEqual([
    { f1: "Combat", f5: "line one\nline two!\nthree", id: "fe1" },
  ]);
  // A one-line cell stays a one-line input.
  await expect(page.getByRole("textbox", { exact: true, name: "Feature" })).toHaveJSProperty(
    "tagName",
    "INPUT",
  );
});

test("a day slot holding line breaks keeps them when edited", async ({ board, page }) => {
  await seedRows(board, {
    characters: [{ c1: "Ari", id: "ch1" }],
    schedules: [{ id: "sc1", s1: "Ari", s2: "weekday", s3: "Market\nthen home" }],
  });
  await page.goto(board.url);
  await page.getByRole("tab", { name: /Schedules/v }).click();
  await page.getByRole("button", { name: "◷ day" }).click();

  const morning = page.locator('#day textarea[aria-label="Ari · Morning"]');
  await expect(morning).toHaveValue("Market\nthen home");
  await morning.click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type(" late");
  await saved(page);

  const data = await readJson(board);
  expect(data.sheets.find((sheet) => sheet.id === "schedules")?.rows).toEqual([
    { id: "sc1", s1: "Ari", s2: "weekday", s3: "Market\nthen home late" },
  ]);
});

test("a number cell saves a number, keeps its value while the input is partial and clears to empty", async ({
  board,
  page,
}) => {
  await seedCosts(board, [
    { f1: "Arena", f6: "12", id: "fe1" },
    { f1: "Boss", f6: 7.5, id: "fe2" },
  ]);
  await page.goto(board.url);

  await expect(page.locator(cost("fe1"))).toHaveValue("12");
  await page.locator(cost("fe1")).fill("15");
  await page.locator(cost("fe1")).blur();
  await saved(page);
  expect(await firstRow(board)).toEqual({ f1: "Arena", f6: 15, id: "fe1" });

  // "7.5e" is not a number yet: the stored 7.5 stays, and the cell shows it again on leaving.
  await page.locator(cost("fe2")).click();
  await page.keyboard.press("End");
  await page.keyboard.type("e");
  await page.locator(cost("fe2")).blur();
  await expect(page.locator(cost("fe2"))).toHaveValue("7.5");

  await page.locator(cost("fe1")).fill("");
  await page.locator(cost("fe1")).blur();
  await saved(page);
  expect(await featureRows(board)).toEqual([
    { f1: "Arena", f6: "", id: "fe1" },
    { f1: "Boss", f6: 7.5, id: "fe2" },
  ]);
});

test("a number column shows a value that is not a number as text until it is edited", async ({
  board,
  page,
}) => {
  await seedCosts(board, [
    { f1: "Arena", f6: "12 gold", id: "fe1" },
    { f1: "Boss", f6: "7", id: "fe2" },
  ]);
  await page.goto(board.url);

  await expect(page.locator(cost("fe1"))).toHaveValue("12 gold");
  await expect(page.locator(cost("fe1"))).toHaveAttribute("type", "text");
  await expect(page.locator(cost("fe2"))).toHaveAttribute("type", "number");

  await page.locator(cost("fe1")).fill("12");
  await page.locator(cost("fe1")).blur();
  await saved(page);
  expect(await firstRow(board)).toEqual({ f1: "Arena", f6: 12, id: "fe1" });
  await expect(page.locator(cost("fe1"))).toHaveAttribute("type", "number");
});

test("number values stored as text sort by their number among real numbers", async ({
  board,
  page,
}) => {
  await seedCosts(board, [
    { f1: "Arena", f6: "12", id: "fe1" },
    { f1: "Boss", f6: 7.5, id: "fe2" },
    { f1: "Camp", f6: "3", id: "fe3" },
    { f1: "Docks", f6: 100, id: "fe4" },
  ]);
  await page.goto(board.url);

  await page.locator("#main thead th", { hasText: COST }).click();
  // The grip shows each row's place in the sheet.
  await expect(page.locator("#main tbody td.grip")).toHaveText(["3", "2", "1", "4"]);
});

test("a board saved without editing its number cells keeps their bytes", async ({
  board,
  page,
}) => {
  const bytes = await seedCosts(board, [
    { f1: "Arena", f5: "two\nlines", f6: "12", id: "fe1" },
    { f1: "Boss", f6: 7.5, id: "fe2" },
    { f1: "Camp", f6: "about 5", id: "fe3" },
    { f1: "Docks", id: "fe4" },
  ]);
  await page.goto(board.url);

  // A partial number and a visit to each cell change nothing.
  await page.locator(cost("fe2")).click();
  await page.keyboard.press("End");
  await page.keyboard.type("e");
  await page.locator(cost("fe3")).click();
  await page.locator('#main tbody tr[data-row-id="fe1"] [aria-label="Note"]').click();
  // An edit elsewhere, undone by hand, makes the page save the board as it stands.
  const name = page.getByRole("textbox", { exact: true, name: "Feature" }).last();
  await name.click();
  await page.keyboard.press("End");
  await page.keyboard.type("x");
  await page.keyboard.press("Backspace");
  await name.blur();
  await saved(page);

  expect(await board.readBoard()).toBe(bytes);
});

test("the arrow keys move between lines of a multi-line cell and leave it from its edges", async ({
  board,
  page,
}) => {
  await seedRows(board, {
    features: [
      { f1: "Combat", f5: "one", id: "fe1" },
      { f1: "Arena", f5: "two\nthree", id: "fe2" },
      { f1: "Boss", f5: "four", id: "fe3" },
    ],
  });
  await page.goto(board.url);
  const note = (rowId: string): Locator =>
    page.locator(`#main tbody tr[data-row-id="${rowId}"] [aria-label="Note"]`);

  await note("fe2").click();
  await page.keyboard.press("Control+Home");
  await page.keyboard.press("ArrowDown");
  await expect(note("fe2")).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(note("fe3")).toBeFocused();

  await note("fe2").click();
  await page.keyboard.press("Control+End");
  await page.keyboard.press("ArrowUp");
  await expect(note("fe2")).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await expect(note("fe1")).toBeFocused();

  // Enter without Shift still adds a row from a multi-line cell.
  await note("fe2").click();
  await page.keyboard.press("Enter");
  await expect(page.locator("#main tbody tr")).toHaveCount(4);
  await saved(page);
  expect(await featureRows(board)).toContainEqual({ f1: "Arena", f5: "two\nthree", id: "fe2" });
});

test("a link to a sheet named by numbers resolves and follows a rename", async ({
  board,
  page,
}) => {
  // The only column of Levels is a number column, so it names its rows and holds JSON numbers,
  // while the link that points at a level stores the text it was picked as.
  const data = await readJson(board);
  for (const sheet of data.sheets) {
    sheet.rows = [];
    if (sheet.id !== "features") continue;
    sheet.columns.push({ id: "f6", name: "Level", ref: "levels", type: "ref", w: 120 });
    sheet.rows = [{ f1: "Combat", f6: "12", id: "fe1" }];
  }
  data.sheets.push({
    columns: [{ id: "l1", name: "Level", type: "number", w: 90 }],
    id: "levels",
    name: "Levels",
    rows: [{ id: "lv1", l1: 12 }],
  });
  await writeFile(board.file, `${JSON.stringify(data, undefined, 2)}\n`);
  await page.goto(board.url);
  const chip = page.locator('#main tbody tr[data-row-id="fe1"] td[data-col-id="f6"] .refchip');

  await expect(chip).toHaveClass("refchip");
  await page.getByRole("tab", { name: /Levels/v }).click();
  await expect(page.locator('#main tbody tr[data-row-id="lv1"] .backlink')).toHaveText("↰ 1");
  const level = page.locator('#main tbody tr[data-row-id="lv1"] input[aria-label="Level"]');
  await level.fill("13");
  await level.blur();
  await saved(page);

  const after = await readJson(board);
  expect(after.sheets.find((sheet) => sheet.id === "levels")?.rows).toEqual([
    { id: "lv1", l1: 13 },
  ]);
  expect(await featureRows(board)).toEqual([{ f1: "Combat", f6: "13", id: "fe1" }]);
  await page.getByRole("tab", { name: /Features/v }).click();
  await expect(chip).toHaveClass("refchip");
  await expect(chip).toHaveText("13");
});
