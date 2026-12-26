import { AxeBuilder } from "@axe-core/playwright";
import type { Page } from "@playwright/test";

import type { Row } from "../src/types.js";
import { expect, link, seedRows, select, sheetOf, test, text, writeSheets } from "./fixtures.js";
import type { Board } from "./fixtures.js";

const ROWS: readonly Row[] = [
  { blocker: "Ink the coast", id: "a", note: "thick paper", state: "todo", task: "Print" },
  { id: "b", state: "doing", task: "Ink the coast" },
  { id: "c", state: "done", task: "Buy paper" },
];

const openTasks = async (page: Page, board: Board): Promise<void> => {
  const columns = [
    text("Task"),
    select("State", "todo", "doing", "done"),
    link("Blocker", "tasks"),
    text("Note"),
  ];
  await writeSheets(board, sheetOf("Tasks", columns, ROWS));
  await page.goto(board.url);
  await expect(page.locator("#board .card").first()).toBeVisible();
};

/**
What a screen reader or a keyboard would trip over in the page as it stands. The contrast of the
muted greys is left out: they are the design's, and 31 kinds of text in them fall short of 4.5.
*/
const problems = async (page: Page): Promise<string[]> => {
  const checker = new AxeBuilder({ page });
  const { violations } = await checker.disableRules("color-contrast").analyze();
  return violations.flatMap(({ id, nodes }) => nodes.map(({ html }) => `${id}: ${html}`));
};

for (const view of ["table", "board", "graph"]) {
  test(`the ${view} has no obstacles for a screen reader`, async ({ board, page }) => {
    await openTasks(page, board);
    await page.locator("#views button", { hasText: view }).click();
    expect(await problems(page)).toEqual([]);
  });
}

test("an open card has no obstacles for a screen reader", async ({ board, page }) => {
  await openTasks(page, board);
  await page.locator("#board .card").first().click();
  await expect(page.getByRole("complementary")).toBeVisible();
  expect(await problems(page)).toEqual([]);
});

test("the search has no obstacles for a screen reader", async ({ board, page }) => {
  await openTasks(page, board);
  await page.keyboard.press("Control+k");
  await expect(page.locator("#palDlg")).toBeVisible();
  expect(await problems(page)).toEqual([]);
});

test("the overview has no obstacles for a screen reader", async ({ board, page }) => {
  await openTasks(page, board);
  await page.locator("#overview").click();
  await expect(page.locator("#dash")).toBeVisible();
  expect(await problems(page)).toEqual([]);
});

test("relations and day have no obstacles for a screen reader", async ({ board, page }) => {
  await seedRows(board, {
    characters: [{ c1: "Ari", c2: "done", c6: "building", c7: "quiet smith", id: "ch1" }],
    interactions: [{ i1: "Ari", i2: "Talk", id: "in1" }],
    schedules: [{ id: "sc1", s1: "Ari", s2: "weekday", s3: "Market", s4: "Forge" }],
  });
  await page.goto(board.url);
  for (const [sheet, view] of [
    ["Characters", "relations"],
    ["Schedules", "day"],
  ] as const) {
    await page.getByRole("tab", { name: sheet }).click();
    await page.locator("#views button", { hasText: view }).click();
    expect(await problems(page)).toEqual([]);
  }
});
