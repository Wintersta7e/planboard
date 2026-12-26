import type { Locator } from "@playwright/test";

import type { Row } from "../src/types.js";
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

  await page.getByRole("tab", { name: /Characters/v }).click();
  const character = page.getByRole("textbox", { exact: true, name: "Character" });
  await character.fill("Mira");
  await character.blur();
  await saved(page);
  await page.getByRole("tab", { name: /Interactions/v }).click();
  await expect(page.getByRole("combobox", { exact: true, name: "Character" })).toHaveValue("Mira");

  const { sheets } = await readJson(board);
  const rowsOf = (id: string): Row[] | undefined => sheets.find((sheet) => sheet.id === id)?.rows;
  expect(rowsOf("features")).toEqual([
    { f1: "Melee", id: "fe1" },
    { f1: "Boss fight", f4: "Melee", id: "fe2" },
    { f1: "Arena", f4: "Melee", id: "fe3" },
  ]);
  expect(rowsOf("characters")).toEqual([{ c1: "Mira", id: "ch1" }]);
  expect(rowsOf("interactions")).toEqual([{ i1: "Mira", i2: "Talk", id: "in1" }]);
});

test("Enter after an edit adds a row and the keys typed next land in it", async ({
  board,
  page,
}) => {
  await seedRows(board, { features: [{ f1: "Combat", id: "fe1" }] });
  await page.goto(board.url);

  await page.getByRole("textbox", { exact: true, name: "Note" }).click();
  await page.keyboard.type("tuned");
  await page.keyboard.press("Enter");
  const added = page.locator("#main tbody tr").nth(1);
  await expect(added.getByRole("textbox", { exact: true, name: "Feature" })).toBeFocused();
  await page.keyboard.type("Arena");
  await added.getByRole("textbox", { exact: true, name: "Feature" }).blur();
  await saved(page);

  const data = await readJson(board);
  const rows = data.sheets.find((sheet) => sheet.id === "features")?.rows ?? [];
  expect(rows.map(({ f1, f5 }) => [f1, f5])).toEqual([
    ["Combat", "tuned"],
    ["Arena", undefined],
  ]);
});

test("the arrow keys after an edit move to the cell above or below", async ({ board, page }) => {
  await seedRows(board, {
    features: [
      { f1: "Combat", id: "fe1" },
      { f1: "Arena", id: "fe2" },
    ],
  });
  await page.goto(board.url);
  const notes = page.getByRole("textbox", { exact: true, name: "Note" });

  await notes.first().click();
  await page.keyboard.type("first");
  await page.keyboard.press("ArrowDown");
  await expect(notes.nth(1)).toBeFocused();
  await page.keyboard.type("second");
  await page.keyboard.press("ArrowUp");
  await expect(notes.first()).toBeFocused();
  // The move selects the cell's text, so typing replaces it.
  await page.keyboard.type("again");
  await notes.first().blur();
  await saved(page);

  const data = await readJson(board);
  const features = data.sheets.find((sheet) => sheet.id === "features");
  expect(features?.rows).toEqual([
    { f1: "Combat", f5: "again", id: "fe1" },
    { f1: "Arena", f5: "second", id: "fe2" },
  ]);
});

test("renaming one of two rows that share a name leaves the links and says why", async ({
  board,
  page,
}) => {
  await seedRows(board, {
    features: [
      { f1: "Guard", id: "fe1" },
      { f1: "Guard", id: "fe2" },
      { f1: "North gate", f4: "Guard", id: "fe3" },
      { f1: "South gate", f4: "Guard", id: "fe4" },
    ],
  });
  await page.goto(board.url);
  const name = (rowId: string): Locator =>
    page.locator(`#main tbody tr[data-row-id="${rowId}"] [aria-label="Feature"]`);

  await name("fe1").fill("North guard");
  await name("fe1").blur();
  await saved(page);
  let data = await readJson(board);
  expect(data.sheets.find((sheet) => sheet.id === "features")?.rows).toEqual([
    { f1: "North guard", id: "fe1" },
    { f1: "Guard", id: "fe2" },
    { f1: "North gate", f4: "Guard", id: "fe3" },
    { f1: "South gate", f4: "Guard", id: "fe4" },
  ]);
  await expect(page.getByRole("status")).toHaveText(
    '2 links still point at "Guard" (another row has that name)',
  );

  // The name is unique now, so renaming the other row carries its links along.
  await name("fe2").fill("South guard");
  await name("fe2").blur();
  await saved(page);
  await expect(page.getByRole("status")).toHaveText("");
  data = await readJson(board);
  expect(data.sheets.find((sheet) => sheet.id === "features")?.rows).toEqual([
    { f1: "North guard", id: "fe1" },
    { f1: "South guard", id: "fe2" },
    { f1: "North gate", f4: "South guard", id: "fe3" },
    { f1: "South gate", f4: "South guard", id: "fe4" },
  ]);
});

test("renaming a shared name that one link points at says so in the singular", async ({
  board,
  page,
}) => {
  await seedRows(board, {
    features: [
      { f1: "Guard", id: "fe1" },
      { f1: "Guard", id: "fe2" },
      { f1: "North gate", f4: "Guard", id: "fe3" },
    ],
  });
  await page.goto(board.url);
  const name = page.locator('#main tbody tr[data-row-id="fe1"] [aria-label="Feature"]');

  await name.fill("North guard");
  await name.blur();
  await saved(page);
  await expect(page.getByRole("status")).toHaveText(
    '1 link still points at "Guard" (another row has that name)',
  );
});
