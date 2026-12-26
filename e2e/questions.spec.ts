import {
  answer,
  expect,
  field,
  question,
  readJson,
  saved,
  select,
  sheetOf,
  test,
  text,
  writeSheets,
} from "./fixtures.js";

const COLUMNS = [text("Name"), select("Mood", "calm", "cross")];
const FAMILY = [
  { id: "a", name: "Ada" },
  { id: "b", name: "Ben", parentId: "a" },
  { id: "c", name: "Cy" },
];

test("a row with sub-rows goes only once the page has asked", async ({ board, page }) => {
  await writeSheets(board, sheetOf("People", COLUMNS, FAMILY));
  await page.goto(board.url);
  const remove = page.locator('tr[data-row-id="a"]').getByRole("button", { name: /delete/iv });

  await remove.click();
  await expect(question(page)).toContainText("Delete this row and 1 nested sub-row?");
  await page.keyboard.press("Escape");
  await expect(question(page)).toBeHidden();
  await expect(field(page, "b", "name")).toHaveValue("Ben");

  await remove.click();
  await page.keyboard.press("Enter");
  await expect(page.locator("#main tbody tr")).toHaveCount(1);
  await saved(page);
  const { sheets } = await readJson(board);
  expect(sheets[0]?.rows.map((row) => row.id)).toEqual(["c"]);
});

test("the last sheet stays, and the page says so", async ({ board, page }) => {
  await writeSheets(board, sheetOf("People", COLUMNS, FAMILY));
  await page.goto(board.url);

  await page.getByRole("button", { name: "delete sheet" }).click();
  await expect(question(page)).toContainText("The last sheet stays.");
  await expect(question(page).getByRole("button")).toHaveCount(1);
  await answer(page, "ok");
  await expect(question(page)).toBeHidden();
  await expect(page.getByRole("tab")).toHaveCount(1);
});

test("deleting a column asks over its dialog, and a no leads back to it", async ({
  board,
  page,
}) => {
  await writeSheets(board, sheetOf("People", COLUMNS, FAMILY));
  await page.goto(board.url);
  const head = page.locator("#main thead th").filter({ hasText: "Mood" });
  await head.hover();
  await head.getByTitle("edit column").click();
  const dialog = page.locator("#colDlg");

  await dialog.getByRole("button", { name: "delete" }).click();
  await expect(question(page)).toContainText("Delete column “Mood” and its data?");
  await answer(page, "cancel");
  await expect(dialog).toBeVisible();
  await expect(head).toHaveCount(1);

  await dialog.getByRole("button", { name: "delete" }).click();
  await answer(page, "delete");
  await expect(dialog).toBeHidden();
  await expect(head).toHaveCount(0);
});
