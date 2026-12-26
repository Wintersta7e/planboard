import type { Locator, Page } from "@playwright/test";

import { expect, saved, select, sheetOf, test, text, writeSheets } from "./fixtures.js";
import type { Board } from "./fixtures.js";

const COLUMNS = [text("Task"), select("State", "todo", "done")];

const openTasks = async (page: Page, board: Board, howMany: number): Promise<void> => {
  const done = Array.from({ length: howMany }, (_none, index) => {
    const id = `d${String(index + 1)}`;
    return { id, state: "done", task: `Done ${String(index + 1)}` };
  });
  const rows = [{ id: "t", state: "todo", task: "Open one" }, ...done];
  await writeSheets(board, sheetOf("Tasks", COLUMNS, rows), sheetOf("Bugs", COLUMNS, rows));
  await page.goto(board.url);
};

const doneColumn = (page: Page): Locator => page.locator(".bcol").nth(1);

const LAST_FIVE = ["Done 3", "Done 4", "Done 5", "Done 6", "Done 7"];

test("a long done column shows its last five cards and the rest on demand", async ({
  board,
  page,
}) => {
  await openTasks(page, board, 7);
  const done = doneColumn(page);

  await expect(done.locator(".title")).toHaveText(LAST_FIVE);
  await expect(done.locator(".n")).toHaveText("7");

  await done.getByRole("button", { name: "show 2 earlier" }).click();
  await expect(done.locator(".card")).toHaveCount(7);

  await done.getByRole("button", { name: "show fewer" }).click();
  await expect(done.locator(".title")).toHaveText(LAST_FIVE);
});

test("five done cards are all shown, and so are more in any other column", async ({
  board,
  page,
}) => {
  await openTasks(page, board, 5);
  await expect(doneColumn(page).locator(".card")).toHaveCount(5);
  await expect(page.locator(".alldone")).toHaveCount(0);

  const rows = Array.from({ length: 7 }, (_none, id) => ({ id: String(id), state: "todo" }));
  await writeSheets(board, sheetOf("Tasks", COLUMNS, rows));
  await expect(page.locator(".bcol").first().locator(".card")).toHaveCount(7);
});

test("a filter finds the done cards that are left out", async ({ board, page }) => {
  await openTasks(page, board, 7);
  await page.getByRole("textbox", { name: "Filter Tasks" }).fill("done");
  await expect(doneColumn(page).locator(".card")).toHaveCount(7);
});

test("another sheet starts with its done column short again", async ({ board, page }) => {
  await openTasks(page, board, 7);
  await page.getByRole("button", { name: "show 2 earlier" }).click();
  await page.getByRole("tab", { name: /Bugs/v }).click();
  await expect(doneColumn(page).locator(".card")).toHaveCount(5);
});

test("a card dropped on a shortened column stays in sight, at its end", async ({ board, page }) => {
  await openTasks(page, board, 7);

  await page
    .locator(".card", { hasText: "Open one" })
    .dragTo(doneColumn(page).locator(".card").first(), { targetPosition: { x: 40, y: 4 } });
  await saved(page);

  await expect(doneColumn(page).locator(".title")).toHaveText([...LAST_FIVE.slice(1), "Open one"]);
});
