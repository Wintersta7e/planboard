import type { Locator, Page } from "@playwright/test";

import { expect, readJson, saved, select, sheetOf, test, text, writeSheets } from "./fixtures.js";
import type { Board } from "./fixtures.js";

// Of the column "next": a, c, e; of "doing": b, d.
const openTasks = async (page: Page, board: Board): Promise<void> => {
  const columns = [text("Task"), select("State", "next", "doing", "later")];
  const rows = ["a", "b", "c", "d", "e"].map((task, index) => ({
    id: task,
    state: index % 2 === 0 ? "next" : "doing",
    task: `Card ${task}`,
  }));
  await writeSheets(board, sheetOf("Tasks", columns, rows));
  await page.goto(board.url);
};

const card = (page: Page, id: string): Locator =>
  page.locator("#board .card", { hasText: `Card ${id}` });

const column = (page: Page, name: string): Locator =>
  page.locator(".bcol", { has: page.locator(".label", { hasText: name }) });

type Half = "lower" | "upper";

// Drags a card onto one half of another one.
const drag = async (
  page: Page,
  id: string,
  [half, target]: readonly [Half, string],
): Promise<void> => {
  const box = await card(page, target).boundingBox();
  const height = box?.height ?? 0;
  const targetPosition = { x: 40, y: half === "upper" ? 4 : height - 4 };
  await card(page, id).dragTo(card(page, target), { targetPosition });
};

// Moves the held mouse to this height of an element. The browser tells of a drag from the second
// move on.
const moveOver = async (page: Page, target: Locator, height: number): Promise<void> => {
  const { x, y } = (await target.boundingBox()) ?? { x: 0, y: 0 };
  await page.mouse.move(x + 40, y + height + 2);
  await page.mouse.move(x + 40, y + height);
};

const order = async (board: Board): Promise<string> => {
  const { sheets } = await readJson(board);
  return sheets[0]?.rows.map((row) => row.id).join("") ?? "";
};

test("a card dropped on the upper half of another goes in front of it", async ({ board, page }) => {
  await openTasks(page, board);

  await drag(page, "e", ["upper", "a"]);

  await expect(column(page, "next").locator(".title")).toHaveText(["Card e", "Card a", "Card c"]);
  await saved(page);
  expect(await order(board)).toBe("eabcd");
  await page.reload();
  await expect(column(page, "next").locator(".title")).toHaveText(["Card e", "Card a", "Card c"]);
});

test("a card dropped on the lower half of another goes behind it", async ({ board, page }) => {
  await openTasks(page, board);

  await drag(page, "a", ["lower", "c"]);

  await expect(column(page, "next").locator(".title")).toHaveText(["Card c", "Card a", "Card e"]);
});

test("a card from another column takes its state and the place it is dropped on", async ({
  board,
  page,
}) => {
  await openTasks(page, board);

  await drag(page, "a", ["upper", "d"]);

  await expect(column(page, "doing").locator(".title")).toHaveText(["Card b", "Card a", "Card d"]);
  await saved(page);
  expect(await order(board)).toBe("bcade");
});

test("a card put back where it was moves no row", async ({ board, page }) => {
  await openTasks(page, board);
  const before = await board.readBoard();

  // Behind a, in front of e: where c already is, although rows of the other column lie between
  await drag(page, "c", ["upper", "e"]);
  await drag(page, "c", ["lower", "a"]);
  // Shows that a save would have come
  await card(page, "b").click();
  await page.getByRole("complementary").getByLabel("Task").fill("Card b!");
  await saved(page);

  expect(await board.readBoard()).toBe(before.replace("Card b", "Card b!"));
});

test("while a card is dragged, a line shows where it would go", async ({ board, page }) => {
  await openTasks(page, board);
  await card(page, "e").hover();
  await page.mouse.down();

  await moveOver(page, card(page, "a"), 4);
  await expect(card(page, "a")).toHaveClass(/before/v);

  await moveOver(page, column(page, "next"), 400);
  await expect(card(page, "c")).toHaveClass(/last/v);

  await page.mouse.up();
  await expect(page.locator(".before, .last")).toHaveCount(0);
});
