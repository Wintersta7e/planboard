import { writeFile } from "node:fs/promises";

import type { Locator } from "@playwright/test";

import { expect, readJson, saved, seedRows, test } from "./fixtures.js";

const FEATURES = [
  { f1: "beta", f3: "live", id: "fe1" },
  { f1: "Alpha", f3: "idea", f4: "gamma", id: "fe2" },
  { f1: "gamma", f3: "building", f4: "nowhere", id: "fe3" },
  { f1: "delta", f4: "beta", id: "fe4" },
];

// The grip shows each row's position in the sheet, so the grips read top to bottom give the order.
const order = "#main tbody td.grip";

test("a column header sorts by option order for a select and by text otherwise", async ({
  board,
  page,
}) => {
  await seedRows(board, { features: FEATURES });
  await page.goto(board.url);
  const header = (name: string): Locator => page.locator("#main thead th", { hasText: name });

  await header("State").click();
  await expect(page.locator(order)).toHaveText(["2", "3", "1", "4"]);
  await header("State").click();
  await expect(page.locator(order)).toHaveText(["4", "1", "3", "2"]);

  await header("Feature").click();
  await expect(page.locator(order)).toHaveText(["2", "1", "4", "3"]);
});

test("a link chip names a missing target, an unfinished blocker or the sheet it opens", async ({
  board,
  page,
}) => {
  await seedRows(board, { features: FEATURES });
  await page.goto(board.url);
  const chip = (rowId: string): Locator =>
    page.locator(`#main tbody tr[data-row-id="${rowId}"] .refchip`);

  await expect(chip("fe3")).toHaveClass("refchip dangling");
  await expect(chip("fe3")).toHaveAttribute("title", "“nowhere” not found in Features");
  await expect(chip("fe2")).toHaveClass("refchip");
  await expect(chip("fe2")).toHaveAttribute("title", "blocked · building");
  await expect(chip("fe4")).toHaveAttribute("title", "open in Features");
  await expect(chip("fe1")).toHaveClass("refchip unset");
  await expect(chip("fe1")).toHaveAttribute("title", "open in Features");
});

test("a link to a sheet whose columns were all deleted draws with nothing to pick", async ({
  board,
  page,
}) => {
  await seedRows(board, {
    characters: [{ c1: "Ari", id: "ch1" }],
    interactions: [{ i1: "Ari", i2: "Talk", id: "in1" }],
  });
  const data = await readJson(board);
  for (const sheet of data.sheets) if (sheet.id === "characters") sheet.columns = [];
  await writeFile(board.file, `${JSON.stringify(data, undefined, 2)}\n`);
  await page.goto(board.url);

  await page.getByRole("tab", { name: /Interactions/v }).click();
  await expect(page.getByRole("textbox", { exact: true, name: "Action" })).toHaveValue("Talk");
  const link = page.getByRole("combobox", { exact: true, name: "Character" });
  await expect(link.locator("option")).toHaveText(["—"]);
  await expect(page.locator("#main tbody .refchip")).toHaveClass("refchip dangling");
});

test("a link picker lists its sheet's rows only once it is focused", async ({ board, page }) => {
  const names = ["N0", "N1", "N2", "N3", "N4"];
  await seedRows(board, {
    features: names.map((name, index) => ({
      f1: name,
      f4: names[index - 1] ?? "",
      id: `fe${String(index)}`,
    })),
  });
  await page.goto(board.url);
  const link = (rowId: string): Locator =>
    page.locator(`#main tbody tr[data-row-id="${rowId}"] select[aria-label="Blocked by"]`);

  // Until then each picker holds only what it shows, so a render costs one option per cell.
  await expect(link("fe0").locator("option")).toHaveText(["—"]);
  await expect(link("fe4").locator("option")).toHaveText(["—", "N3"]);
  await expect(link("fe4")).toHaveValue("N3");

  await link("fe4").focus();
  await expect(link("fe4").locator("option")).toHaveText(["—", ...names]);
  await expect(link("fe4")).toHaveValue("N3");
  await link("fe4").selectOption("N1");
  await saved(page);
  const data = await readJson(board);
  const rows = data.sheets.find((sheet) => sheet.id === "features")?.rows;
  expect(rows?.map((row) => row["f4"])).toEqual(["", "N0", "N1", "N2", "N1"]);
});
