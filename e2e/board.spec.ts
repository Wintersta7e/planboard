import { expect, readJson, saved, seedRows, test } from "./fixtures.js";

test("a card added under a filter clears the filter so the new card is drawn", async ({
  board,
  page,
}) => {
  await seedRows(board, {
    features: [
      { f1: "Arena", f3: "idea", id: "fe1" },
      { f1: "Boss", f3: "idea", id: "fe2" },
      { f1: "Camp", f3: "live", id: "fe3" },
    ],
  });
  await page.goto(board.url);
  await page.getByRole("button", { name: "▦ board" }).click();
  const filter = page.getByRole("textbox", { name: "Filter Features" });
  await filter.fill("boss");
  await expect(page.locator("#board .card")).toHaveCount(1);

  const idea = page.locator("#board .bcol", { has: page.locator(".label", { hasText: "idea" }) });
  await idea.getByRole("button", { name: "+" }).click();

  await expect(filter).toHaveValue("");
  await expect(page.locator("#board .card")).toHaveCount(4);
  await expect(idea.locator(".card")).toHaveCount(3);
  await saved(page);
  const data = await readJson(board);
  expect(data.sheets.find((sheet) => sheet.id === "features")?.rows).toHaveLength(4);
});
