import type { Column } from "../src/types.js";
import { expect, readJson, saved, seedRows, test } from "./fixtures.js";

test("renaming a sheet from its footer renames its tab and the saved sheet", async ({
  board,
  page,
}) => {
  await page.goto(board.url);

  await page.getByRole("button", { exact: true, name: "rename sheet" }).click();
  await page.locator("#promptVal").fill("Systems");
  await page.getByRole("button", { exact: true, name: "ok" }).click();
  await saved(page);

  await expect(page.getByRole("tab").first()).toContainText("Systems");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Systems");
  const renamed = await readJson(board);
  const [first] = renamed.sheets;
  expect(first?.id).toBe("features");
  expect(first?.name).toBe("Systems");
});

test("a duplicated sheet has the same columns, no rows, and draws its header", async ({
  board,
  page,
}) => {
  await seedRows(board, { characters: [{ c1: "Ari", id: "ch1" }] });
  await page.goto(board.url);
  await page.getByRole("tab", { name: /Characters/v }).click();

  await page.getByRole("button", { exact: true, name: "duplicate sheet" }).click();
  await expect(page.locator("#promptVal")).toHaveValue("Characters copy");
  await page.getByRole("button", { exact: true, name: "ok" }).click();
  await saved(page);

  const tab = page.getByRole("tab", { name: /Characters copy/v });
  await expect(tab).toHaveAttribute("aria-selected", "true");
  await expect(tab).toContainText("0");
  const headers = page.locator("#main thead th");
  for (const name of ["Character", "Art", "Events", "Schedule", "Voice", "State", "Note"]) {
    await expect(headers.filter({ hasText: name })).toHaveCount(1);
  }
  await expect(page.getByText("this sheet is empty")).toBeVisible();

  const { sheets } = await readJson(board);
  const source = sheets.find((sheet) => sheet.id === "characters");
  const copy = sheets.at(-1);
  expect(sheets).toHaveLength(7);
  expect(copy?.name).toBe("Characters copy");
  expect(copy?.rows).toEqual([]);
  const shape = (columns: readonly Column[] = source?.columns ?? []): Partial<Column>[] =>
    columns.map(({ name, options, type }) => ({ name, options, type }));
  expect(shape(copy?.columns)).toEqual(shape(source?.columns));
  const sourceIds = new Set(source?.columns.map((column) => column.id));
  expect(copy?.columns.filter((column) => sourceIds.has(column.id))).toEqual([]);
  expect(source?.rows).toEqual([{ c1: "Ari", id: "ch1" }]);
});

test("selected rows copy into another sheet by column name", async ({ board, page }) => {
  await seedRows(board, {
    characters: [
      { c1: "Ari", c6: "building", c7: "lead", id: "ch1" },
      { c1: "Bo", c6: "idea", id: "ch2" },
      { c1: "Cy", c6: "done", id: "ch3" },
    ],
  });
  const seeded = await readJson(board);
  const before = JSON.stringify(seeded.sheets[1]);
  await page.goto(board.url);
  await page.getByRole("tab", { name: /Characters/v }).click();

  const grips = page.getByTitle("select row · shift-click for range");
  await grips.nth(0).click();
  await grips.nth(1).click();
  await expect(page.locator("#bulk")).toContainText("2 selected");
  await page.getByRole("button", { exact: true, name: "copy to…" }).click();
  await expect(page.locator("#copyTitle")).toHaveText("Copy 2 rows to…");
  await page
    .locator("#copyDlg")
    .getByRole("button", { name: /^Interactions/v })
    .click();
  await saved(page);

  await expect(page.getByRole("tab", { name: /Interactions/v })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  const pickers = page.getByRole("combobox", { exact: true, name: "Character" });
  await expect(pickers).toHaveCount(2);
  await expect(pickers.nth(0)).toHaveValue("Ari");
  await expect(pickers.nth(1)).toHaveValue("Bo");
  await expect(page.getByRole("textbox", { exact: true, name: "Note" }).first()).toHaveValue(
    "lead",
  );

  const { sheets } = await readJson(board);
  expect(JSON.stringify(sheets[1])).toBe(before);
  const copied = sheets.find((sheet) => sheet.id === "interactions")?.rows ?? [];
  expect(copied).toEqual([
    { i1: "Ari", i6: "building", i7: "lead", id: expect.any(String) },
    { i1: "Bo", i6: "idea", id: expect.any(String) },
  ]);
  expect(copied.map((row) => row.id).filter((id) => /^ch\d$/v.test(id))).toEqual([]);
});
