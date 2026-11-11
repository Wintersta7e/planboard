import { expect, readJson, saved, seedRows, test } from "./fixtures.js";

test("a nested row collapses, stays collapsed across a reload, and expands", async ({
  board,
  page,
}) => {
  await seedRows(board, { features: [{ f1: "Combat", id: "fe1" }] });
  await page.goto(board.url);
  const names = page.getByRole("textbox", { exact: true, name: "Feature" });

  await page.getByRole("button", { exact: true, name: "Add sub-row" }).click();
  await names.nth(1).fill("Combo chains");
  await names.nth(1).blur();
  await saved(page);
  await expect(names).toHaveCount(2);
  const added = await readJson(board);
  const child = added.sheets[0]?.rows[1];
  expect(child).toEqual({ f1: "Combo chains", id: expect.any(String), parentId: "fe1" });

  await page.getByRole("button", { exact: true, name: "Collapse 1 sub-row" }).click();
  await saved(page);
  await expect(names).toHaveCount(1);
  await expect(names).toHaveValue("Combat");
  const collapsed = await readJson(board);
  expect(collapsed.sheets[0]?.rows[0]).toEqual({
    collapsed: true,
    f1: "Combat",
    id: "fe1",
  });

  await page.reload();
  const expand = page.getByRole("button", { exact: true, name: "Expand 1 sub-row" });
  await expect(expand).toHaveAttribute("aria-expanded", "false");
  await expect(names).toHaveCount(1);

  await expand.click();
  await saved(page);
  await expect(names).toHaveCount(2);
  await expect(names.nth(1)).toHaveValue("Combo chains");
  await expect(page.getByRole("button", { exact: true, name: "Collapse 1 sub-row" })).toBeVisible();
  const expanded = await readJson(board);
  expect(expanded.sheets[0]?.rows[0]).toEqual({ f1: "Combat", id: "fe1" });
});
