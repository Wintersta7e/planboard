import type { Locator, Page } from "@playwright/test";

import type { Row } from "../src/types.js";
import {
  expect,
  field,
  link,
  openTable,
  readJson,
  saved,
  select,
  sheetOf,
  test,
  text,
  writeSheets,
} from "./fixtures.js";
import type { Board } from "./fixtures.js";

const COLUMNS = [
  text("Task"),
  select("State", "next", "doing", "done"),
  link("Blocked", "tasks"),
  text("Note"),
];

const openTasks = async (page: Page, board: Board, rows: readonly Row[]): Promise<void> => {
  await writeSheets(
    board,
    sheetOf("Tasks", COLUMNS, rows),
    sheetOf("Extra", COLUMNS, [{ id: "a", task: "zebra" }]),
  );
  await openTable(page, board);
};

const show = async (page: Page, view: string): Promise<void> =>
  page.locator("#views button", { hasText: view }).click();

const column = (page: Page, name: string): Locator =>
  page.locator(".bcol").filter({ hasText: name });

test("a card can be dropped anywhere under a short column", async ({ board, page }) => {
  const names = ["one", "two", "three", "four", "five"];
  await openTasks(
    page,
    board,
    names.map((task) => ({ id: task, state: "next", task })),
  );
  await show(page, "board");

  const target = await column(page, "doing").boundingBox();
  await page
    .locator(".card", { hasText: "five" })
    .dragTo(column(page, "doing"), { targetPosition: { x: 60, y: (target?.height ?? 0) - 10 } });
  await saved(page);

  expect(target?.height).toBeGreaterThan(300);
  await expect(column(page, "doing").locator(".card")).toHaveText(/five/v);
});

test("the board stays scrolled where it was when a card is dropped", async ({ board, page }) => {
  await page.setViewportSize({ height: 600, width: 660 });
  await openTasks(page, board, [{ id: "a", state: "doing", task: "Alpha" }]);
  await show(page, "board");
  // Scrolled to the end, where the card and the column it goes to both show.
  await page.locator("#board").evaluate((node) => {
    node.scrollLeft = node.scrollWidth;
  });
  // Read at the drop itself: the drag scrolls the board to reach both ends.
  await page.evaluate(() => {
    addEventListener(
      "drop",
      () => {
        document.body.dataset["left"] = String(document.querySelector("#board")?.scrollLeft);
      },
      true,
    );
  });

  await page.locator(".card").dragTo(column(page, "done").locator(".bhead"));
  await expect(column(page, "done").locator(".card")).toHaveCount(1);

  const [before, after] = await page.evaluate(() => [
    Number(document.body.dataset["left"]),
    document.querySelector("#board")?.scrollLeft,
  ]);
  expect(before).toBeGreaterThan(0);
  expect(after).toBe(before);
});

test("a state saved as a number stands in the column of that name", async ({ board, page }) => {
  await writeSheets(
    board,
    sheetOf("Tasks", [text("Task"), select("State", "1", "2")], [{ id: "a", state: 2, task: "A" }]),
  );
  await openTable(page, board);

  await expect(field(page, "a", "state")).toHaveValue("2");
  await show(page, "board");
  await expect(page.locator(".bcol")).toHaveCount(2);
  await expect(page.locator(".bcol").nth(1).locator(".card")).toHaveCount(1);
});

test("a filter does not find a row by the word its tick box is saved as", async ({
  board,
  page,
}) => {
  const columns = [text("Task"), { ...text("Ready"), type: "check" as const }];
  await writeSheets(
    board,
    sheetOf("Tasks", columns, [
      { id: "a", ready: true, task: "Alpha" },
      { id: "b", ready: "false", task: "a true story" },
    ]),
  );
  await openTable(page, board);
  await expect(field(page, "b", "ready")).not.toBeChecked();

  await page.getByRole("textbox", { name: "Filter Tasks" }).fill("true");

  await expect(page.locator("#main tbody tr")).toHaveCount(1);
});

test("a graph whose links a filter hides says it is the filter", async ({ board, page }) => {
  await openTasks(page, board, [
    { id: "a", task: "Alpha" },
    { blocked: "Alpha", id: "b", note: "zebra", task: "Beta" },
  ]);
  await show(page, "graph");
  await expect(page.locator(".node")).toHaveCount(2);

  await page.getByRole("textbox", { name: "Filter Tasks" }).fill("zebra");

  await expect(page.locator("#main")).toContainText("filter");
  await expect(page.locator("#main")).not.toContainText("no dependencies yet");
});

test("another sheet opens without the filter and the selection of the last one", async ({
  board,
  page,
}) => {
  page.on("dialog", (dialog) => {
    void dialog.accept();
  });
  await openTasks(page, board, [{ id: "a", task: "Alpha" }]);
  await page.locator("#main td.grip").first().click();
  await expect(page.locator("#bulk")).toBeVisible();

  await page.getByRole("button", { exact: true, name: "◧ overview" }).click();
  await page.locator(".scard", { hasText: "Extra" }).click();
  await expect(page.locator("#main tbody tr")).toHaveCount(1);
  await expect(page.locator("#bulk")).toHaveCount(0);

  await page.getByRole("textbox", { name: "Filter Extra" }).fill("zebra");
  await page.getByRole("button", { name: "delete sheet" }).click();
  await expect(field(page, "a", "task")).toHaveValue("Alpha");
});

test("a row added to one a filter found under a folded row is drawn", async ({ board, page }) => {
  await openTasks(page, board, [
    { collapsed: true, id: "a", task: "Alpha" },
    { id: "b", parentId: "a", task: "Beta" },
    { id: "c", parentId: "b", task: "Gamma" },
  ]);
  await expect(page.locator("#main tbody tr")).toHaveCount(1);
  await page.getByRole("textbox", { name: "Filter Tasks" }).fill("beta");

  await page.locator('tr[data-row-id="b"]').getByRole("button", { name: "Add sub-row" }).click();

  await expect(page.locator("#main tbody tr")).toHaveCount(4);
});

test("the palette keeps its highlighted line in view and opens onto the row it names", async ({
  board,
  page,
}) => {
  await openTasks(page, board, [{ id: "a", state: "doing", task: "Fix login" }]);
  await page.keyboard.press("Control+k");
  const lines = page.locator("#palList button");
  for (let step = await lines.count(); step > 1; step -= 1) await page.keyboard.press("ArrowDown");
  await expect(lines.last()).toHaveClass(/\bon\b/v);
  await expect(lines.last()).toBeInViewport({ ratio: 0.9 });

  // Found by two of its columns, neither of which holds both words.
  await page.keyboard.type("login doing");
  await page.keyboard.press("Enter");
  await expect(field(page, "a", "task")).toBeVisible();
});

test("a new row asked for in the palette over the overview is shown", async ({ board, page }) => {
  await openTasks(page, board, []);
  await page.getByRole("button", { exact: true, name: "◧ overview" }).click();
  await page.keyboard.press("Control+k");
  await page.keyboard.type("new row");
  await page.keyboard.press("Enter");

  await expect(page.locator("#main tbody tr")).toHaveCount(1);
});

test("renaming a column keeps an option that holds a comma", async ({ board, page }) => {
  const options = ["next", "waiting, external", "done"];
  await writeSheets(board, sheetOf("Tasks", [text("Task"), select("State", ...options)]));
  await openTable(page, board);

  await page.locator("thead th", { hasText: "State" }).locator(".pencil").click();
  await page.locator("#colName").fill("Stage");
  // Beside the type buttons, where a label would press the first of them.
  await page.locator("#colTypes").click({ position: { x: 1, y: 1 } });
  await page.locator("#colSave").click();
  await saved(page);

  const { sheets } = await readJson(board);
  const renamed = { id: "state", name: "Stage", type: "select" };
  expect(sheets[0]?.columns[1]).toEqual({ ...renamed, options });
});

test("pills take the colours of the theme the system changes to", async ({ board, page }) => {
  await page.emulateMedia({ colorScheme: "dark" });
  await openTasks(page, board, [{ id: "a", state: "doing", task: "Alpha" }]);
  const colour = async (): Promise<string> =>
    page
      .locator(".pill")
      .first()
      .evaluate((node) => getComputedStyle(node).color);
  const dark = await colour();

  await page.emulateMedia({ colorScheme: "light" });
  await expect.poll(colour).not.toBe(dark);
  const light = await colour();
  await openTable(page, board);

  expect(await colour()).toBe(light);
});

test("a low or narrow window still shows a row, and a long project name fits the header", async ({
  board,
  page,
}) => {
  await openTasks(page, board, [{ id: "a", task: "Alpha" }]);
  await page.locator("#main td.grip").first().click();
  for (const size of [
    { height: 500, width: 390 },
    { height: 400, width: 1280 },
  ]) {
    await page.setViewportSize(size);
    const panel = await page.locator("#main .panel").evaluate((node) => node.clientHeight);
    expect(panel).toBeGreaterThan(60);
  }

  await page.setViewportSize({ height: 720, width: 1280 });
  await page.locator("#proj").evaluate((node) => {
    node.textContent = "a-project-folder-with-a-name-that-goes-on-".repeat(3);
  });
  const width = await page.evaluate(() => document.documentElement.scrollWidth);
  expect(width).toBeLessThanOrEqual(1280);
});

test("a sheet that goes away takes its filter with it", async ({ board, page }) => {
  const tasks = sheetOf("Tasks", COLUMNS, [{ id: "a", task: "Alpha" }]);
  await writeSheets(board, tasks, sheetOf("Extra", COLUMNS, [{ id: "b", task: "zebra" }]));
  await openTable(page, board);
  await page.getByRole("tab", { name: "Extra" }).click();
  await page.locator("#filter input").fill("zebra");
  await page.locator("#sub h1").click();

  await writeSheets(board, tasks);

  await expect(page.locator("#sub h1")).toHaveText("Tasks");
  await expect(field(page, "a", "task")).toHaveValue("Alpha");
});

test("undoing a new sheet drops the filter set in it", async ({ board, page }) => {
  await openTasks(page, board, [{ id: "a", task: "Alpha" }]);
  await page.locator("#tabs .add").click();
  await page.locator("#promptVal").fill("New");
  await page.locator("#promptOk").click();
  await page.locator("#filter input").fill("zebra");
  await page.locator("#sub h1").click();

  await page.keyboard.press("Control+z");

  await expect(page.locator("#sub h1")).toHaveText("Tasks");
  await expect(field(page, "a", "task")).toHaveValue("Alpha");
});
