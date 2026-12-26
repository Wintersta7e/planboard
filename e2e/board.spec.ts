import type { Locator, Page } from "@playwright/test";

import type { Row } from "../src/types.js";

import { expect, readJson, saved, seedRows, test } from "./fixtures.js";
import type { Board } from "./fixtures.js";

// Drops the card with this row id at the end of a board column, the way the browser ends a drag: a drop
// event whose payload names the row.
const dropCard = async (page: Page, rowId: string, column: Locator): Promise<void> => {
  const dataTransfer = await page.evaluateHandle((id) => {
    const transfer = new DataTransfer();
    transfer.setData("text/plain", id);
    return transfer;
  }, rowId);
  await column.dispatchEvent("drop", { clientY: Number.MAX_SAFE_INTEGER, dataTransfer });
};

// Seeds the Schedules sheet with these rows and opens it in the day view.
const showSchedules = async (page: Page, board: Board, rows: readonly Row[]): Promise<void> => {
  await seedRows(board, { schedules: rows });
  await page.goto(board.url);
  await page.getByRole("tab", { name: /Schedules/v }).click();
  await page.getByRole("button", { name: "◷ day" }).click();
};

const featureStates = async (board: Board): Promise<unknown[]> => {
  const data = await readJson(board);
  return data.sheets.find((sheet) => sheet.id === "features")?.rows.map((row) => row["f3"]) ?? [];
};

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
  await page.locator("#promptVal").fill("Dam");
  await page.keyboard.press("Enter");

  await expect(filter).toHaveValue("");
  await expect(page.locator("#board .card")).toHaveCount(4);
  await expect(idea.locator(".card")).toHaveCount(3);
  await saved(page);
  const data = await readJson(board);
  expect(data.sheets.find((sheet) => sheet.id === "features")?.rows).toHaveLength(4);
});

test("cards whose state is empty or not an option sit in a trailing column", async ({
  board,
  page,
}) => {
  await seedRows(board, {
    features: [
      { f1: "Arena", f3: "idea", id: "fe1" },
      { f1: "Boss", id: "fe2" },
      { f1: "Camp", f3: "doing", id: "fe3" },
    ],
  });
  await page.goto(board.url);
  await page.getByRole("button", { name: "▦ board" }).click();

  const labels = page.locator("#board .bhead .label");
  await expect(labels).toHaveText(["idea", "spec'd", "building", "live", "dead", "—"]);
  const other = page.locator("#board .bcol").last();
  await expect(other.locator(".card .title")).toHaveText(["Boss", "Camp"]);
  await expect(other.locator(".bhead .n")).toHaveText("2");
  await expect(page.locator("#board .card")).toHaveCount(3);

  // A card dropped back on the column it sits in keeps its state, even one no option names.
  await dropCard(page, "fe3", other);
  await dropCard(page, "fe2", page.locator("#board .bcol").first());
  await saved(page);
  expect(await featureStates(board)).toEqual(["idea", "idea", "doing"]);

  // Once every card has an option's state, the column goes.
  await dropCard(page, "fe3", page.locator("#board .bcol").first());
  await expect(labels).toHaveText(["idea", "spec'd", "building", "live", "dead"]);
  await saved(page);
  expect(await featureStates(board)).toEqual(["idea", "idea", "idea"]);
});

test("rows with no day or a day that is not an option are listed as unscheduled", async ({
  board,
  page,
}) => {
  await showSchedules(page, board, [
    { id: "sc1", s1: "Ari", s2: "weekday", s3: "Market" },
    { id: "sc2", s1: "Bo", s3: "Docks" },
    { id: "sc3", s1: "Cy", s2: "holiday", s3: "Shrine" },
  ]);

  const sections = page.locator("#day .dsec");
  await expect(sections.locator(".dhead .chip")).toHaveText(["weekday", "unscheduled"]);
  await expect(sections.last().locator(".name")).toHaveText(["Bo", "Cy"]);
  await expect(page.getByRole("textbox", { name: "Cy · Morning" })).toHaveValue("Shrine");

  // An unscheduled row's slots are edited like any other.
  await page.getByRole("textbox", { name: "Bo · Noon" }).fill("Tavern");
  await saved(page);
  const data = await readJson(board);
  const rows = data.sheets.find((sheet) => sheet.id === "schedules")?.rows;
  expect(rows?.find((row) => row.id === "sc2")).toEqual({
    id: "sc2",
    s1: "Bo",
    s3: "Docks",
    s4: "Tavern",
  });
});

test("the day view has no unscheduled section when every row has a day", async ({
  board,
  page,
}) => {
  await showSchedules(page, board, [{ id: "sc1", s1: "Ari", s2: "weekend", s3: "Market" }]);

  await expect(page.locator("#day .dsec .dhead .chip")).toHaveText(["weekend"]);
});
