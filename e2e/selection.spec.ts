import { expect, seedRows, test } from "./fixtures.js";

const FEATURES = [
  { f1: "Arena one", id: "fe1" },
  { f1: "Boss one", id: "fe2" },
  { f1: "Boss two", id: "fe3" },
  { f1: "Boss three", id: "fe4" },
  { f1: "Boss four", id: "fe5" },
  { f1: "Arena two", id: "fe6" },
];

const grip = (rowId: string): string => `#main tbody tr[data-row-id="${rowId}"] td.grip`;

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
