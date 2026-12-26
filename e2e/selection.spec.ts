import type { Page } from "@playwright/test";

import type { Row } from "../src/types.js";
import { expect, readJson, saved, seedRows, test } from "./fixtures.js";
import type { Board } from "./fixtures.js";

const FEATURES = [
  { f1: "Arena one", id: "fe1" },
  { f1: "Boss one", id: "fe2" },
  { f1: "Boss two", id: "fe3" },
  { f1: "Boss three", id: "fe4" },
  { f1: "Boss four", id: "fe5" },
  { f1: "Arena two", id: "fe6" },
];

const grip = (rowId: string): string => `#main tbody tr[data-row-id="${rowId}"] td.grip`;

/**
Sets the selected rows' state to "live" through the bulk bar and returns the saved Features rows.
*/
const setSelectedLive = async (board: Board, page: Page): Promise<Row[] | undefined> => {
  await page.locator("#bulk .states button", { hasText: "live" }).click();
  await saved(page);
  const data = await readJson(board);
  return data.sheets.find((sheet) => sheet.id === "features")?.rows;
};

test("a shift-click range in a filtered sheet selects only the rows it spans", async ({
  board,
  page,
}) => {
  await seedRows(board, { features: FEATURES });
  await page.goto(board.url);

  // The anchor is the last row of the full list, further down than the filtered list reaches.
  await page.locator(grip("fe6")).click();
  await expect(page.locator("#bulk .count")).toHaveText("1 selected");
  await page.getByRole("textbox", { name: "Filter Features" }).fill("arena");
  await expect(page.locator("#main tbody tr")).toHaveCount(2);

  await page.locator(grip("fe1")).click({ modifiers: ["Shift"] });
  await expect(page.locator("#main tbody tr.picked")).toHaveCount(2);
  await expect(page.locator("#bulk .count")).toHaveText("2 selected");
});

test("a row whose id is an Object.prototype name is selected only when it is picked", async ({
  board,
  page,
}) => {
  await seedRows(board, {
    features: [
      { f1: "Arena one", id: "fe1" },
      { f1: "Boss one", id: "constructor" },
    ],
  });
  await page.goto(board.url);

  await page.locator(grip("fe1")).click();
  await expect(page.locator("#bulk .count")).toHaveText("1 selected");
  await expect(page.locator("#main tbody tr.picked")).toHaveCount(1);

  expect(await setSelectedLive(board, page)).toEqual([
    { f1: "Arena one", f3: "live", id: "fe1" },
    { f1: "Boss one", id: "constructor" },
  ]);

  await page.locator(grip("constructor")).click();
  await expect(page.locator("#bulk .count")).toHaveText("2 selected");
  await expect(page.locator("#main tbody tr.picked")).toHaveCount(2);
});

test("a row whose id is __proto__ can be selected and bulk-edited alone", async ({
  board,
  page,
}) => {
  await seedRows(board, {
    features: [
      { f1: "Arena one", id: "fe1" },
      { f1: "Boss one", id: "__proto__" },
    ],
  });
  await page.goto(board.url);

  await page.locator(grip("__proto__")).click();
  await expect(page.locator("#bulk .count")).toHaveText("1 selected");
  await expect(page.locator("#main tbody tr.picked")).toHaveCount(1);
  await expect(page.locator('#main tbody tr.picked[data-row-id="__proto__"]')).toHaveCount(1);

  expect(await setSelectedLive(board, page)).toEqual([
    { f1: "Arena one", id: "fe1" },
    { f1: "Boss one", f3: "live", id: "__proto__" },
  ]);
});

test("a filter drops the selected rows it hides, so bulk actions touch only drawn rows", async ({
  board,
  page,
}) => {
  await seedRows(board, { features: FEATURES });
  await page.goto(board.url);

  await page.locator(grip("fe1")).click();
  await page.locator(grip("fe2")).click();
  await page.locator(grip("fe3")).click();
  await expect(page.locator("#bulk .count")).toHaveText("3 selected");
  await page.getByRole("textbox", { name: "Filter Features" }).fill("arena");
  await expect(page.locator("#main tbody tr")).toHaveCount(2);
  await expect(page.locator("#bulk .count")).toHaveText("1 selected");

  const rows = await setSelectedLive(board, page);
  expect(rows?.filter((row) => row["f3"] === "live").map((row) => row.id)).toEqual(["fe1"]);

  // Clearing the filter brings the hidden rows back unselected.
  await page.getByRole("button", { exact: true, name: "✕" }).click();
  await expect(page.locator("#main tbody tr.picked")).toHaveCount(1);
  await page.locator("#bulk button.danger").click();
  await saved(page);
  const data = await readJson(board);
  const left = data.sheets.find((sheet) => sheet.id === "features")?.rows;
  expect(left?.map((row) => row.id)).toEqual(["fe2", "fe3", "fe4", "fe5", "fe6"]);
});

test("a filter that matches nothing leaves no selection behind", async ({ board, page }) => {
  await seedRows(board, { features: FEATURES });
  await page.goto(board.url);

  await page.locator(grip("fe2")).click();
  await page.getByRole("textbox", { name: "Filter Features" }).fill("nothing like this");
  await expect(page.locator("#main tbody tr")).toHaveCount(0);
  await expect(page.locator("#bulk")).toHaveCount(0);
});
