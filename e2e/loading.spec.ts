import { access, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";

import type { Locator, Page } from "@playwright/test";

import { expect, seedRows, test, watchPageErrors } from "./fixtures.js";
import type { Board } from "./fixtures.js";

// What a board file looks like after a merge left its conflict markers in.
const NOT_A_BOARD = '<<<<<<< HEAD\n{"version": 1}\n=======\n{"version": 2}\n>>>>>>> other\n';
// Past the page's 550 ms wait between an edit and its save.
const SAVE_DELAY = 600;

/**
Opens the board in a tab of its own, with its clock held, and counts the saves it sends. A board
the server refuses to serve is logged by the browser as a failed request, so the test checks that
tab's error list itself instead of leaving it to the board fixture.
*/
const openTab = async (
  page: Page,
  board: Board,
): Promise<{ tab: Page; errors: string[]; puts: string[] }> => {
  const tab = await page.context().newPage();
  const errors = watchPageErrors(tab);
  const puts: string[] = [];
  tab.on("request", (request) => {
    if (request.method() === "PUT" && request.url().endsWith("/api/data")) puts.push(request.url());
  });
  await tab.clock.install();
  await tab.goto(board.url);
  return { errors, puts, tab };
};

// Everything a user might reach for on a page that shows no board, then the save delay.
const pokeAround = async (tab: Page): Promise<void> => {
  await tab.locator("#main").click();
  await tab.keyboard.press("Control+z");
  await tab.keyboard.press("Control+k");
  await tab.keyboard.press("Escape");
  await tab.locator("#theme").click();
  await tab.clock.runFor(SAVE_DELAY);
};

const overviewCard = (tab: Page, name: string): Locator =>
  tab.locator("#dash .pcard").filter({ hasText: name }).locator(".meta");

// The fixture's project is named after the folder its board sits in.
const homeName = (board: Board): string => path.basename(path.dirname(board.file));

test("a board file that is not valid says so and is never saved over", async ({ board, page }) => {
  await writeFile(board.file, NOT_A_BOARD);
  const { errors, puts, tab } = await openTab(page, board);

  await expect(tab.locator("#main")).toContainText("board file is not valid");
  await pokeAround(tab);
  await tab.getByRole("button", { exact: true, name: "◧ overview" }).click();
  await expect(overviewCard(tab, homeName(board))).toHaveText("invalid");
  await tab.clock.runFor(SAVE_DELAY);

  expect(puts).toEqual([]);
  expect(await board.readBoard()).toBe(NOT_A_BOARD);
  expect(errors).toEqual([expect.stringContaining("status of 422")]);
});

test("a board file that is gone says so and is not made again", async ({ board, page }) => {
  await rm(board.file);
  const { errors, puts, tab } = await openTab(page, board);

  await expect(tab.locator("#main")).toContainText("board file is missing");
  await pokeAround(tab);
  await tab.getByRole("button", { exact: true, name: "◧ overview" }).click();
  await expect(overviewCard(tab, homeName(board))).toHaveText("file missing");

  expect(puts).toEqual([]);
  await expect(access(board.file)).rejects.toThrow();
  expect(errors).toEqual([expect.stringContaining("status of 404")]);
});

test("switching to a project whose board is not valid shows why and saves nothing", async ({
  board,
  page,
}) => {
  await seedRows(board, { features: [{ f1: "Combat", id: "fe1" }] });
  const directory = path.join(path.dirname(board.file), "second");
  await mkdir(directory);
  const secondFile = path.join(directory, "planboard.json");
  await writeFile(secondFile, NOT_A_BOARD);
  await page.request.post(`${board.url}/api/projects`, { data: { dir: directory } });
  const firstBytes = await board.readBoard();
  const { errors, puts, tab } = await openTab(page, board);
  await expect(tab.getByRole("tab", { name: /Features/v })).toBeVisible();

  await tab.getByRole("button", { exact: true, name: "◧ overview" }).click();
  await expect(overviewCard(tab, "second")).toHaveText("invalid");
  await tab.locator("#dash .pcard").filter({ hasText: "second" }).click();

  await expect(tab.locator("#proj")).toHaveText("second");
  await expect(tab.locator("#main")).toContainText("board file is not valid");
  // The board left behind is not drawn, so none of it can be edited into the other project.
  await expect(tab.locator("#main tbody tr")).toHaveCount(0);
  await expect(tab.getByRole("tab")).toHaveCount(0);
  await pokeAround(tab);

  expect(puts).toEqual([]);
  expect(await readFile(secondFile, "utf8")).toBe(NOT_A_BOARD);
  expect(await board.readBoard()).toBe(firstBytes);
  expect(errors).toEqual([expect.stringContaining("status of 422")]);
});
