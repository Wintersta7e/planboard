import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

import type { Locator, Page } from "@playwright/test";

import type { Row } from "../src/types.js";

import {
  expect,
  registerFolder,
  saved,
  select,
  sheetOf,
  test,
  text,
  writeSheets,
} from "./fixtures.js";
import type { Board } from "./fixtures.js";

const ROWS: readonly Row[] = [
  { id: "a", state: "todo", task: "Print" },
  { id: "b", state: "todo", task: "Fold" },
  { id: "c", state: "todo", task: "Post" },
];

const writeTasks = async (board: Board, rows: readonly Row[]): Promise<void> => {
  const columns = [text("Task"), select("State", "todo", "done"), text("Note")];
  await writeSheets(board, sheetOf("Tasks", columns, rows));
};

const openTasks = async (page: Page, board: Board, rows: readonly Row[] = ROWS): Promise<void> => {
  await writeTasks(board, rows);
  await page.goto(board.url);
  await expect(page.locator("#board .card")).not.toHaveCount(0);
  // Off the cards: one under the mouse counts as looked at
  await page.locator("header").hover();
};

const changed = (id: string, change: Readonly<Partial<Row>>): Row[] =>
  ROWS.map((row) => (row.id === id ? { ...row, ...change } : row));

const card = (page: Page, name: string): Locator => page.locator("#board .card", { hasText: name });

test("a card changed or added on disk says so until it is looked at", async ({ board, page }) => {
  await openTasks(page, board);
  await expect(page.locator(".news")).toHaveCount(0);

  await writeTasks(board, [
    ...changed("b", { note: "in half" }),
    { id: "d", state: "todo", task: "Wait" },
  ]);

  await expect(card(page, "Fold").locator(".news")).toHaveText("changed");
  await expect(card(page, "Wait").locator(".news")).toHaveText("new");
  await expect(page.locator(".news")).toHaveCount(2);

  await card(page, "Fold").hover();
  await expect(page.locator(".news")).toHaveText(["new"]);

  // Still seen after the next change
  await writeTasks(board, [
    ...changed("b", { note: "in half" }).slice(0, 2),
    { id: "c", state: "done", task: "Post" },
    { id: "d", state: "todo", task: "Wait" },
  ]);
  await expect(card(page, "Post").locator(".news")).toHaveText("changed");
  await expect(card(page, "Wait").locator(".news")).toHaveText("new");
  await expect(card(page, "Fold").locator(".news")).toHaveCount(0);
});

test("reaching a card by keyboard counts as looking at it", async ({ board, page }) => {
  await openTasks(page, board);
  await writeTasks(board, changed("b", { note: "in half" }));
  await expect(page.locator(".news")).toHaveCount(1);
  await card(page, "Fold").focus();
  await expect(page.locator(".news")).toHaveCount(0);
});

test("what the user changes here, or folds elsewhere, is no news", async ({ board, page }) => {
  await openTasks(page, board);
  await card(page, "Print").click();
  await page.getByRole("complementary").getByLabel("Note").fill("mine");
  await saved(page);
  await page.keyboard.press("Escape");
  await page.locator("header").hover();
  await writeTasks(board, [
    { collapsed: true, id: "a", note: "mine", state: "todo", task: "Print" },
    ...changed("b", { note: "in half" }).slice(1),
  ]);
  await expect(card(page, "Fold").locator(".news")).toHaveText("changed");
  await expect(page.locator(".news")).toHaveCount(1);
});

test("a card finished on disk shows in a shortened done column", async ({ board, page }) => {
  const done = Array.from({ length: 6 }, (_none, index) => {
    const id = String(index);
    return { id, state: "done", task: `Done ${id}` };
  });
  await openTasks(page, board, [...ROWS, ...done]);
  await expect(page.locator(".bcol").nth(1).locator(".card")).toHaveCount(5);

  await writeTasks(board, [...changed("a", { state: "done" }), ...done]);

  await expect(page.locator(".bcol").nth(1).locator(".card")).toHaveCount(6);
  await expect(page.locator(".bcol").nth(1).locator(".card").first()).toContainText("Print");
  await expect(page.getByRole("button", { name: "show 1 earlier" })).toBeVisible();
});

test("news of one project is none of the next, even with the same rows", async ({
  board,
  page,
}, testInfo) => {
  await openTasks(page, board);
  await writeTasks(board, changed("b", { note: "in half" }));
  await expect(page.locator(".news")).toHaveCount(1);

  const other = testInfo.outputPath("Other");
  await mkdir(other, { recursive: true });
  const json = await board.readBoard();
  const copy = json.replace('"test"', '"Other"');
  await writeFile(path.join(other, "planboard.json"), copy);
  const id = await registerFolder(page, board, other);
  expect(id).not.toBe("");
  await page.locator("#overview").click();
  await page.locator(".pcard", { hasText: "Other" }).first().click();

  await expect(page.locator("#proj")).toHaveText("Other");
  await expect(page.locator("#board .card")).toHaveCount(ROWS.length);
  await expect(page.locator(".news")).toHaveCount(0);
});
