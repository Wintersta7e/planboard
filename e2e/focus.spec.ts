import { writeFile } from "node:fs/promises";

import type { Page } from "@playwright/test";

import {
  expect,
  field,
  number,
  openTable,
  readJson,
  saved,
  select,
  settled,
  sheetOf,
  test,
  text,
  writeSheets,
} from "./fixtures.js";
import type { Board } from "./fixtures.js";

const COLUMNS = [
  text("Task"),
  text("Note"),
  select("State", "next", "done"),
  { ...text("Ready"), type: "check" as const },
];

const open = async (page: Page, board: Board): Promise<void> => {
  await writeSheets(
    board,
    sheetOf("Tasks", COLUMNS, [
      { id: "a", state: "next", task: "Alpha" },
      { id: "b", task: "Beta" },
    ]),
    sheetOf("Other", COLUMNS),
  );
  await openTable(page, board);
  await field(page, "a", "task").click();
  await page.keyboard.type("X");
};

// Each is a press that lands while the cell typed in still has to commit.
test("the first click after typing in a cell reaches the button under it", async ({
  board,
  page,
}) => {
  await open(page, board);
  await page.getByRole("button", { name: "+ row" }).click({ delay: 60 });
  await expect(page.locator("#main tbody tr")).toHaveCount(3);

  await field(page, "a", "task").click();
  await page.keyboard.type("Y");
  await page.getByRole("tab", { name: /Other/v }).click({ delay: 60 });
  await expect(page.locator("#sub h1")).toHaveText("Other");
});

test("clicking another cell after typing puts the caret there", async ({ board, page }) => {
  await open(page, board);

  await field(page, "b", "task").click({ delay: 60 });
  // The redraw that must not take the caret away.
  await settled(page);
  await page.keyboard.type("Z");

  await expect(field(page, "b", "task")).toHaveValue(/Z/v);
  await expect(field(page, "b", "task")).toBeFocused();
});

test("Tab after typing moves on to the next cell, whatever its kind", async ({ board, page }) => {
  await open(page, board);
  await page.keyboard.press("Tab");
  await settled(page);
  await page.keyboard.type("core");
  await expect(field(page, "a", "note")).toHaveValue("core");

  await page.keyboard.press("Tab");
  await settled(page);
  await expect(field(page, "a", "state")).toBeFocused();
});

test("a box or a list changed by key keeps the focus, and undo still works from it", async ({
  board,
  page,
}) => {
  await open(page, board);
  const box = field(page, "a", "ready");
  const list = field(page, "a", "state");
  await box.focus();
  await page.keyboard.press("Space");
  await expect(box).toBeChecked();
  await expect(box).toBeFocused();
  await page.keyboard.press("Control+z");
  await expect(box).not.toBeChecked();

  await list.focus();
  await list.selectOption("done");
  await expect(list).toBeFocused();
});

test("an arrow key at the end of a number column leaves the number alone", async ({
  board,
  page,
}) => {
  await writeSheets(
    board,
    sheetOf(
      "Costs",
      [text("Item"), number("Days")],
      [
        { days: 5, id: "a" },
        { days: 7, id: "b" },
      ],
    ),
  );
  await page.goto(board.url);

  await field(page, "b", "days").focus();
  await page.keyboard.press("ArrowDown");
  await field(page, "a", "days").focus();
  await page.keyboard.press("ArrowUp");

  await expect(field(page, "b", "days")).toHaveValue("7");
  await expect(field(page, "a", "days")).toHaveValue("5");
});

test("one undo takes back a day slot edit, however many slots were visited since", async ({
  board,
  page,
}) => {
  const columns = [text("Who"), select("Day", "weekday"), text("Dawn"), text("Noon"), text("Dusk")];
  await writeSheets(
    board,
    sheetOf("Plan", columns, [{ dawn: "mill", day: "weekday", id: "a", who: "Mira" }]),
  );
  await page.goto(board.url);
  await page.getByRole("button", { name: "◷ day" }).click();
  await page.getByLabel("Mira · Dawn").fill("forge");
  await page.getByLabel("Mira · Noon").focus();
  await page.getByLabel("Mira · Dusk").focus();
  await page.locator("#sub h1").click();

  await page.keyboard.press("Control+z");

  await expect(page.getByLabel("Mira · Dawn")).toHaveValue("mill");
});

test("undo with shift, the key for redo, does not undo further", async ({ board, page }) => {
  await open(page, board);
  await field(page, "a", "ready").check();
  await field(page, "b", "ready").check();
  await page.keyboard.press("Control+z");
  await expect(field(page, "b", "ready")).not.toBeChecked();

  await page.keyboard.press("Control+Shift+z");
  await saved(page);

  const { sheets } = await readJson(board);
  expect(sheets[0]?.rows[0]?.["ready"]).toBe(true);
});

test("a number typed right after leaving an edited cell replaces the one there", async ({
  board,
  page,
}) => {
  const items = [text("Name"), number("Cost")];
  await writeSheets(board, sheetOf("Items", items, [{ cost: 12, id: "i", name: "Axe" }]));
  await page.goto(board.url);

  await field(page, "i", "name").click();
  await page.keyboard.press("End");
  await page.keyboard.type("s");
  await page.keyboard.press("Tab");
  await settled(page);
  await page.keyboard.type("5");
  await saved(page);

  const { sheets } = await readJson(board);
  expect(sheets[0]?.rows).toEqual([{ cost: 5, id: "i", name: "Axes" }]);
});

test("the caret stays in a cell whose row gets its first sub-row", async ({ board, page }) => {
  const rows = [{ id: "m", name: "Mira" }];
  await writeSheets(board, sheetOf("Cast", [text("Name")], rows));
  await page.goto(board.url);
  await field(page, "m", "name").click();
  await page.keyboard.press("End");

  const kid = { id: "k", name: "Kid", parentId: "m" };
  await writeSheets(board, sheetOf("Cast", [text("Name")], [...rows, kid]));
  await expect(field(page, "k", "name")).toBeVisible();
  await page.keyboard.type(" B");

  await expect(field(page, "m", "name")).toHaveValue("Mira B");
});

test("the caret stays in a row the file gives no id", async ({ board, page }) => {
  const write = async (rows: readonly object[]): Promise<void> =>
    writeFile(
      board.file,
      JSON.stringify({
        project: "test",
        sheets: [{ columns: [text("Name")], id: "cast", name: "Cast", rows }],
        version: 1,
      }),
    );
  await write([{ name: "Mira" }]);
  await page.goto(board.url);
  await page.locator("#main tbody input").first().click();
  await page.keyboard.press("End");

  await write([{ name: "Mira" }, { id: "z", name: "Zed" }]);
  await expect(field(page, "z", "name")).toBeVisible();
  await page.keyboard.type(" B");

  await expect(page.locator("#main tbody input").first()).toHaveValue("Mira B");
});
