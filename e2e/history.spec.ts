import type { Page } from "@playwright/test";

import { expect, readJson, saved, seedRows, test } from "./fixtures.js";
import type { Board } from "./fixtures.js";

const FEATURES = [
  { f1: "Combat", f3: "building", id: "fe1" },
  { f1: "Boss fight", f4: "Combat", id: "fe2" },
  { f1: "Arena", id: "fe3" },
];

/**
Opens the seeded board with its first load held back, and returns what lets the load through.
*/
const openWithLoadHeld = async (board: Board, page: Page): Promise<() => void> => {
  await seedRows(board, { features: FEATURES });
  const { promise: held, resolve } = Promise.withResolvers<boolean>();
  await page.route("**/api/data", async (route) => {
    await held;
    await route.continue();
  });
  const loading = page.waitForRequest("**/api/data");
  await page.goto(board.url, { waitUntil: "domcontentloaded" });
  await loading;
  return () => {
    resolve(true);
  };
};

test("the command palette filters rows and runs a command", async ({ board, page }) => {
  await seedRows(board, { features: FEATURES });
  await page.goto(board.url);
  const palette = page.locator("#palDlg");
  const query = page.locator("#palQ");
  // The palette lists the loaded board, so the first shortcut waits until the board is drawn.
  await expect(page.getByRole("tab", { name: /Features/v })).toBeVisible();

  await page.keyboard.press("Control+k");
  await expect(palette).toBeVisible();
  await query.fill("boss");
  const hits = palette.getByRole("button");
  await expect(hits).toHaveCount(1);
  await expect(hits).toContainText("Boss fight");
  await hits.click();
  await expect(palette).toBeHidden();
  await expect(page.getByRole("textbox", { exact: true, name: "Feature" })).toHaveValue(
    "Boss fight",
  );

  await page.keyboard.press("Control+k");
  await query.fill("go to bugs");
  await expect(palette.getByRole("button")).toHaveText([/Go to Bugs/v]);
  await query.press("Enter");
  await expect(palette).toBeHidden();
  await expect(page.getByRole("tab", { name: /Bugs/v })).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Bugs");
});

test("the palette waits for the board instead of failing", async ({ board, page }) => {
  const release = await openWithLoadHeld(board, page);
  const palette = page.locator("#palDlg");

  // Before the board arrives the shortcut and the button do nothing, as undo does.
  await page.keyboard.press("Control+k");
  await page.locator("#search").click();
  await expect(palette).toBeHidden();

  release();
  await expect(page.getByRole("tab", { name: /Features/v })).toBeVisible();
  await page.keyboard.press("Control+k");
  await expect(palette).toBeVisible();
  await expect(palette.getByRole("button", { name: /New row/v })).toBeVisible();
});

test("the theme and overview buttons wait for the board instead of failing", async ({
  board,
  page,
}) => {
  const release = await openWithLoadHeld(board, page);
  const root = page.locator("html");
  const overview = page.locator("#overview");

  // Before the board arrives both buttons do nothing, as the palette and undo do.
  await page.locator("#theme").click();
  await overview.click();
  await expect(root).not.toHaveAttribute("data-theme");
  await expect(overview).not.toHaveClass(/\bon\b/v);

  release();
  await expect(page.getByRole("tab", { name: /Features/v })).toBeVisible();
  await page.locator("#theme").click();
  await expect(root).toHaveAttribute("data-theme", /^(?:dark|light)$/v);
  await overview.click();
  await expect(overview).toHaveClass(/\bon\b/v);
});

test("undo puts the previous value back on screen and on disk", async ({ board, page }) => {
  await seedRows(board, { features: FEATURES });
  await page.goto(board.url);
  const state = page.getByRole("combobox", { exact: true, name: "State" }).first();

  await state.selectOption("live");
  await state.blur();
  await saved(page);
  await expect(state).toHaveValue("live");
  const edited = await readJson(board);
  expect(edited.sheets[0]?.rows[0]).toEqual({
    f1: "Combat",
    f3: "live",
    id: "fe1",
  });

  await page.keyboard.press("Control+z");
  await saved(page);
  await expect(state).toHaveValue("building");
  const undone = await readJson(board);
  expect(undone.sheets[0]?.rows).toEqual(FEATURES);
});

test.describe("an edit undone saves the board byte for byte", () => {
  test("on the template the server first wrote", async ({ board, page }) => {
    await page.goto(board.url);
    const original = await board.readBoard();

    await page.getByRole("button", { exact: true, name: "+ add first row" }).click();
    const name = page.getByRole("textbox", { exact: true, name: "Feature" });
    await name.fill("Combat");
    await name.blur();
    await saved(page);
    expect(await board.readBoard()).not.toBe(original);

    await page.keyboard.press("Control+z");
    await page.keyboard.press("Control+z");
    await saved(page);
    await expect(page.getByText("this sheet is empty")).toBeVisible();
    expect(await board.readBoard()).toBe(original);
  });

  test("on a board with rows, in the server's own format", async ({ board, page }) => {
    await seedRows(board, { features: FEATURES });
    const original = await board.readBoard();
    expect(original).toBe(`${JSON.stringify(JSON.parse(original), undefined, 2)}\n`);
    await page.goto(board.url);

    const note = page.getByRole("textbox", { exact: true, name: "Note" }).nth(1);
    await note.fill("phase two");
    await note.blur();
    await saved(page);
    expect(await board.readBoard()).not.toBe(original);

    await page.keyboard.press("Control+z");
    await saved(page);
    await expect(note).toHaveValue("");
    expect(await board.readBoard()).toBe(original);
  });
});

test("undo and redo keys do nothing to the board while a dialog is open", async ({
  board,
  page,
}) => {
  await seedRows(board, { features: FEATURES });
  await page.goto(board.url);
  const state = page.getByRole("combobox", { exact: true, name: "State" }).first();
  await state.selectOption("live");
  await state.blur();
  await saved(page);

  await page.locator("#main thead th", { hasText: "Note" }).locator(".pencil").click();
  const editor = page.locator("#colDlg");
  await editor.locator("#colName").fill("Notes");
  // Picking a type redraws the type buttons, which leaves the focus on the page body.
  await editor.locator("#colTypes button", { hasText: "text" }).click();
  // Undo last: the browser's own undo would take back the name typed into the dialog.
  for (const key of ["Control+Shift+z", "Control+y", "Meta+z", "Control+z"]) {
    await page.keyboard.press(key);
  }
  await expect(state).toHaveValue("live");
  await expect(editor.locator("#colName")).toHaveValue("Notes");
  await editor.locator("#colSave").click();
  await saved(page);

  const data = await readJson(board);
  const features = data.sheets.find((sheet) => sheet.id === "features");
  expect(features?.columns.find((column) => column.id === "f5")?.name).toBe("Notes");
  expect(features?.rows[0]).toEqual({ f1: "Combat", f3: "live", id: "fe1" });
});

test("the palette shortcut does not open over another dialog", async ({ board, page }) => {
  await seedRows(board, { features: FEATURES });
  await page.goto(board.url);

  await page.getByRole("button", { exact: true, name: "rename sheet" }).click();
  const prompt = page.locator("#promptDlg");
  await expect(prompt).toBeVisible();
  await page.keyboard.press("Control+k");
  await expect(page.locator("#palDlg")).toBeHidden();
  await expect(prompt.locator("#promptTitle")).toHaveText("Rename sheet");
});

test("one undo takes back a row added and left blank", async ({ board, page }) => {
  await seedRows(board, { features: FEATURES });
  const original = await board.readBoard();
  await page.goto(board.url);
  const rows = page.locator("#main tbody tr");

  await page.getByRole("button", { exact: true, name: "+ row" }).click();
  await expect(rows).toHaveCount(4);
  // Leave the new row's field without typing, so the shortcut reaches the board.
  await page.locator("h1").click();
  await page.keyboard.press("Control+z");
  await expect(rows).toHaveCount(3);
  await saved(page);
  expect(await board.readBoard()).toBe(original);
});
