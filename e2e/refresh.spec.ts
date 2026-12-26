import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

import type { Page } from "@playwright/test";

import type { Row } from "../src/types.js";
import {
  type Board,
  expect,
  readJson,
  saved,
  seedRows,
  test,
  watchPageErrors,
} from "./fixtures.js";

// Past the page's two seconds between looks at the board file.
const REFRESH_DELAY = 2100;
const COMBAT: Row = { f1: "Combat", id: "fe1" };
const ARENA: Row = { f1: "Arena", id: "fe2" };

const featureName = (page: Page, rowId: string) =>
  page.locator(`#main tbody tr[data-row-id="${rowId}"] [aria-label="Feature"]`);

const open = async (page: Page, board: Board): Promise<void> => {
  await seedRows(board, { features: [COMBAT] });
  await page.clock.install(); // the page looks at the file only when a test runs its clock
  await page.goto(board.url);
  await expect(featureName(page, "fe1")).toBeVisible();
};

/**
Runs the clock past one look at the board file, and waits for the look to be answered.
*/
const look = async (page: Page): Promise<void> => {
  const answered = page.waitForResponse(
    (response) => response.url().endsWith("/api/data") && response.request().method() === "GET",
  );
  await page.clock.runFor(REFRESH_DELAY);
  await answered;
};

test("a row another program writes to the file shows up without a reload", async ({
  board,
  page,
}) => {
  await open(page, board);

  await seedRows(board, { features: [COMBAT, ARENA] });
  await look(page);

  await expect(featureName(page, "fe2")).toHaveValue("Arena");
  await expect(page.locator("#status")).toHaveText("updated from disk");
});

test("a cell with the caret in it keeps the caret, and typing on saves over the newer board", async ({
  board,
  page,
}) => {
  await open(page, board);
  await featureName(page, "fe1").focus();
  await page.keyboard.press("Home");

  await seedRows(board, { features: [COMBAT, ARENA] });
  await look(page);
  await expect(featureName(page, "fe2")).toBeVisible();
  await expect(featureName(page, "fe1")).toBeFocused();
  await page.keyboard.type("Close ");
  await page.clock.runFor(REFRESH_DELAY);
  await saved(page);

  const { sheets } = await readJson(board);
  expect(sheets[0]?.rows).toEqual([{ ...COMBAT, f1: "Close Combat" }, ARENA]);
});

test("undo does not take back what another program wrote", async ({ board, page }) => {
  await open(page, board);
  await featureName(page, "fe1").fill("Melee");
  await featureName(page, "fe1").blur();
  await page.clock.runFor(REFRESH_DELAY);
  await saved(page);

  await seedRows(board, { features: [{ ...COMBAT, f1: "Melee" }, ARENA] });
  await look(page);
  await expect(featureName(page, "fe2")).toBeVisible();
  const bytes = await board.readBoard();
  await page.keyboard.press("Control+z");
  await page.clock.runFor(REFRESH_DELAY);

  await expect(featureName(page, "fe2")).toBeVisible();
  expect(await board.readBoard()).toBe(bytes);
});

test("an open dialog holds the refresh back until it is closed", async ({ board, page }) => {
  await open(page, board);
  await page.keyboard.press("Control+k");
  // Out of its search field, which would hold the refresh back on its own.
  await page.locator("#palQ").blur();
  const looks: string[] = [];
  page.on("request", (request) => {
    looks.push(request.url());
  });

  await seedRows(board, { features: [COMBAT, ARENA] });
  await page.clock.runFor(REFRESH_DELAY);
  await page.clock.runFor(REFRESH_DELAY);
  expect(looks).toEqual([]);
  await expect(page.locator("#palDlg")).toBeVisible();

  await page.keyboard.press("Escape");
  await look(page);
  await expect(featureName(page, "fe2")).toBeVisible();
});

test("an unsaved edit is never replaced by the newer board", async ({ board, page }) => {
  const tab = await page.context().newPage();
  const errors = watchPageErrors(tab); // the refused save is logged, so not the fixture's page
  await open(tab, board);
  await featureName(tab, "fe1").fill("Melee");

  await seedRows(board, { features: [COMBAT, ARENA] });
  await tab.clock.runFor(REFRESH_DELAY);
  await expect(tab.locator("#saved")).toHaveText("changed elsewhere — reload");
  await tab.clock.runFor(REFRESH_DELAY);

  await expect(featureName(tab, "fe1")).toHaveValue("Melee");
  await expect(featureName(tab, "fe2")).toHaveCount(0);
  expect(errors).toEqual([expect.stringContaining("status of 412")]);
});

test("a project another tab switched to does not replace this tab's board", async ({
  board,
  page,
}) => {
  await open(page, board);
  const directory = path.join(path.dirname(board.file), "second");
  await mkdir(directory);
  const added = await page.request.post(`${board.url}/api/projects`, { data: { dir: directory } });
  const { id } = (await added.json()) as { id: string };
  await page.request.put(`${board.url}/api/projects/active`, { data: { id } });

  await look(page);
  await look(page);

  await expect(featureName(page, "fe1")).toHaveValue("Combat");
});

test("a file that cannot be read for a moment leaves the board on the page", async ({
  board,
  page,
}) => {
  const tab = await page.context().newPage();
  const errors = watchPageErrors(tab);
  await open(tab, board);

  await seedRows(board, { features: [COMBAT, ARENA] });
  const newer = await board.readBoard();
  await writeFile(board.file, newer.slice(0, 40));
  await look(tab);
  await expect(featureName(tab, "fe1")).toHaveValue("Combat");

  await writeFile(board.file, newer);
  await look(tab);
  await expect(featureName(tab, "fe2")).toBeVisible();
  expect(errors).toEqual([expect.stringContaining("status of 422")]);
});
