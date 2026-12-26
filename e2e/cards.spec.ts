import type { Locator, Page } from "@playwright/test";

import type { Row } from "../src/types.js";

import {
  expect,
  field,
  link,
  number,
  readJson,
  saved,
  select,
  sheetOf,
  test,
  text,
  writeSheets,
} from "./fixtures.js";
import type { Board } from "./fixtures.js";

const ROWS: readonly Row[] = [
  { blocker: "Ink the coast", hours: 2, id: "a", note: "Two\nlines", state: "todo", task: "Print" },
  { id: "b", state: "doing", task: "Ink the coast" },
  { blocker: "Buy paper", id: "c", state: "todo", task: "Fold" },
  { id: "d", state: "done", task: "Buy paper" },
];

const openTasks = async (page: Page, board: Board): Promise<void> => {
  const columns = [
    text("Task"),
    select("State", "todo", "doing", "done"),
    link("Blocker", "tasks"),
    number("Hours"),
    text("Note"),
  ];
  await writeSheets(board, sheetOf("Tasks", columns, ROWS));
  await page.goto(board.url);
};

const card = (page: Page, name: string): Locator =>
  page.locator("#board .card", { has: page.locator(".title", { hasText: name }) });

const panelOf = (page: Page): Locator => page.getByRole("complementary", { name: "Card" });

const printRow = async (board: Board): Promise<Row | undefined> => {
  const { sheets } = await readJson(board);
  return sheets[0]?.rows.find((row) => row.id === "a");
};

test("a card opens every field of its row beside the board", async ({ board, page }) => {
  await openTasks(page, board);
  await expect(panelOf(page)).toHaveCount(0);

  await card(page, "Print").click();

  const panel = panelOf(page);
  await expect(panel.getByLabel("Task")).toHaveValue("Print");
  await expect(panel.getByLabel("State")).toHaveValue("todo");
  await expect(panel.getByLabel("Blocker")).toHaveValue("Ink the coast");
  await expect(panel.getByLabel("Hours")).toHaveValue("2");
  await expect(panel.getByLabel("Note")).toHaveValue("Two\nlines");
  await expect(card(page, "Print")).toHaveAttribute("aria-expanded", "true");

  await card(page, "Fold").click();
  await expect(panel.getByLabel("Task")).toHaveValue("Fold");
  await expect(page.locator("#board .card.open")).toHaveCount(1);
});

test("what is typed into an open card reaches the file and the board", async ({ board, page }) => {
  await openTasks(page, board);
  await card(page, "Print").click();
  const panel = panelOf(page);

  await panel.getByLabel("Note").fill("First");
  await panel.getByLabel("Note").press("Enter");
  await page.keyboard.type("Second");
  await panel.getByLabel("State").selectOption("doing");
  await saved(page);

  expect(await printRow(board)).toMatchObject({ note: "First\nSecond", state: "doing" });
  const doing = page.locator("#board .bcol", { has: page.getByText("doing", { exact: true }) });
  await expect(doing.locator(".card")).toHaveCount(2);
  await expect(panel.getByLabel("Note")).toHaveValue("First\nSecond");
});

test("Enter in an open card's name or number adds no row", async ({ board, page }) => {
  await openTasks(page, board);
  await card(page, "Print").click();
  const panel = panelOf(page);

  await panel.getByLabel("Task").fill("Print it");
  await panel.getByLabel("Task").press("Enter");
  await panel.getByLabel("Hours").fill("5");
  await panel.getByLabel("Hours").press("Enter");
  await saved(page);

  expect(await printRow(board)).toMatchObject({ hours: 5, task: "Print it" });
  await expect(page.locator("#board .card")).toHaveCount(ROWS.length);
});

test("renaming an open card takes the links to it along", async ({ board, page }) => {
  await openTasks(page, board);
  await card(page, "Ink the coast").first().click();
  const panel = panelOf(page);
  await expect(panel.getByRole("button", { name: "↰ 1" })).toBeVisible();

  await panel.getByLabel("Task").fill("Ink the river");
  // Closing commits the name, as leaving the field does
  await page.keyboard.press("Escape");
  await saved(page);

  expect(await printRow(board)).toMatchObject({ blocker: "Ink the river" });
  await expect(card(page, "Print").locator(".waits")).toHaveText("waits for Ink the river");
});

test("the keyboard opens a card, closes it, and is back on that card", async ({ board, page }) => {
  await openTasks(page, board);
  await card(page, "Fold").focus();
  await page.keyboard.press("Enter");
  await expect(panelOf(page).getByRole("button", { name: "Close card" })).toBeFocused();

  await page.keyboard.press("Escape");

  await expect(panelOf(page)).toHaveCount(0);
  await expect(card(page, "Fold")).toBeFocused();
});

test("Escape in a dialog on top leaves the card open", async ({ board, page }) => {
  await openTasks(page, board);
  await card(page, "Fold").click();
  await page.keyboard.press("ControlOrMeta+k");
  await expect(page.locator("#palDlg")).toBeVisible();

  await page.keyboard.press("Escape");

  await expect(page.locator("#palDlg")).toBeHidden();
  await expect(panelOf(page)).toBeVisible();
});

test("a change on disk shows in the open card and leaves the caret in its field", async ({
  board,
  page,
}) => {
  await openTasks(page, board);
  await card(page, "Print").click();
  const note = panelOf(page).getByLabel("Note");
  await note.focus();

  const data = await readJson(board);
  const columns = data.sheets[0]?.columns ?? [];
  const rows = ROWS.map((row) => (row.id === "a" ? { ...row, note: "Changed" } : row));
  await writeSheets(board, sheetOf("Tasks", columns, rows));

  await expect(note).toHaveValue("Changed");
  await expect(note).toBeFocused();
});

test("an open card goes with its row and stays behind with its sheet", async ({ board, page }) => {
  const columns = [text("Task"), select("State", "todo")];
  const rows = [{ id: "a", state: "todo", task: "Print" }];
  await writeSheets(board, sheetOf("Tasks", columns, rows), sheetOf("Bugs", columns, rows));
  await page.goto(board.url);
  await card(page, "Print").click();
  await expect(panelOf(page)).toBeVisible();

  // The other sheet has a row of the same id
  await page.getByRole("tab", { name: /Bugs/v }).click();
  await expect(card(page, "Print")).toBeVisible();
  await expect(panelOf(page)).toHaveCount(0);

  await card(page, "Print").click();
  await writeSheets(board, sheetOf("Tasks", columns, rows), sheetOf("Bugs", columns));
  await expect(panelOf(page)).toHaveCount(0);
});

test("a card says what it waits for until that is done", async ({ board, page }) => {
  await openTasks(page, board);

  await expect(card(page, "Print").locator(".waits")).toHaveText("waits for Ink the coast");
  await expect(card(page, "Fold").locator(".waits")).toHaveCount(0);

  await card(page, "Ink the coast").first().click();
  await panelOf(page).getByLabel("State").selectOption("done");
  await expect(page.locator("#board .waits")).toHaveCount(0);
});

test("Enter in the table still adds a row", async ({ board, page }) => {
  await openTasks(page, board);
  await page.getByRole("button", { name: "☰ table" }).click();
  await field(page, "b", "task").press("Enter");
  await expect(page.locator("#main tbody tr")).toHaveCount(ROWS.length + 1);
});
