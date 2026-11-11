import { expect, readJson, saved, seedRows, test } from "./fixtures.js";

test("an edited text cell shows the new text and is saved to disk", async ({ board, page }) => {
  await seedRows(board, { features: [{ f1: "Combat", id: "fe1" }] });
  await page.goto(board.url);

  const note = page.getByRole("textbox", { exact: true, name: "Note" });
  await note.fill("needs a second pass");
  await note.blur();
  await saved(page);

  await expect(page.getByRole("textbox", { exact: true, name: "Note" })).toHaveValue(
    "needs a second pass",
  );
  const data = await readJson(board);
  const features = data.sheets.find((sheet) => sheet.id === "features");
  expect(features?.rows).toEqual([{ f1: "Combat", f5: "needs a second pass", id: "fe1" }]);
});

test("renaming a row carries the new name into every link to it", async ({ board, page }) => {
  await seedRows(board, {
    characters: [{ c1: "Ari", id: "ch1" }],
    features: [
      { f1: "Combat", id: "fe1" },
      { f1: "Boss fight", f4: "Combat", id: "fe2" },
      { f1: "Arena", f4: "Combat", id: "fe3" },
    ],
    interactions: [{ i1: "Ari", i2: "Talk", id: "in1" }],
  });
  await page.goto(board.url);

  const name = page.getByRole("textbox", { exact: true, name: "Feature" }).first();
  await name.fill("Melee");
  await name.blur();
  await saved(page);

  const links = page.getByRole("combobox", { exact: true, name: "Blocked by" });
  await expect(links.nth(1)).toHaveValue("Melee");
  await expect(links.nth(2)).toHaveValue("Melee");
  await expect(page.locator("#main tbody")).not.toContainText("Combat");

  await page.getByRole("tab", { name: /Characters/ }).click();
  const character = page.getByRole("textbox", { exact: true, name: "Character" });
  await character.fill("Mira");
  await character.blur();
  await saved(page);
  await page.getByRole("tab", { name: /Interactions/ }).click();
  await expect(page.getByRole("combobox", { exact: true, name: "Character" })).toHaveValue("Mira");

  const { sheets } = await readJson(board);
  const rowsOf = (id: string) => sheets.find((sheet) => sheet.id === id)?.rows;
  expect(rowsOf("features")).toEqual([
    { f1: "Melee", id: "fe1" },
    { f1: "Boss fight", f4: "Melee", id: "fe2" },
    { f1: "Arena", f4: "Melee", id: "fe3" },
  ]);
  expect(rowsOf("characters")).toEqual([{ c1: "Mira", id: "ch1" }]);
  expect(rowsOf("interactions")).toEqual([{ i1: "Mira", i2: "Talk", id: "in1" }]);
});
