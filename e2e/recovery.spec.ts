import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";

import type { Page } from "@playwright/test";

import {
  type Board,
  expect,
  field,
  number,
  readJson,
  saved,
  seedRows,
  sheetOf,
  test,
  text,
  watchPageErrors,
  writeSheets,
} from "./fixtures.js";

// Past the page's two seconds between looks at the board file.
const REFRESH_DELAY = 2100;
const COMBAT = { f1: "Combat", id: "fe1" };
const ARENA = { f1: "Arena", id: "fe2" };

/**
Opens the board in a tab whose clock only the test runs. A refused request is logged by the browser,
so these tests use a tab of their own rather than the fixture's page.
*/
const openTab = async (page: Page, board: Board): Promise<Page> => {
  const tab = await page.context().newPage();
  await tab.clock.install();
  await tab.goto(board.url);
  return tab;
};

test("a file with half a board in it is refused, and one that turns up later is shown", async ({
  board,
  page,
}) => {
  await seedRows(board, { features: [COMBAT] });
  const good = await board.readBoard();
  await writeFile(board.file, '{"sheets":[{"id":"s","name":"Notes","columns":[]}]}\n');
  const tab = await openTab(page, board);
  await expect(tab.locator("#main [role=alert]")).toContainText(
    "board file is not valid: sheet “Notes” has no list of rows",
  );

  await writeFile(board.file, good);
  await tab.clock.runFor(REFRESH_DELAY);

  await expect(field(tab, "fe1", "f1")).toHaveValue("Combat");
});

test("half a board written under an open page leaves that page its board", async ({
  board,
  page,
}) => {
  await seedRows(board, { features: [COMBAT] });
  const tab = await openTab(page, board);
  const errors = watchPageErrors(tab);
  await expect(field(tab, "fe1", "f1")).toBeVisible();

  await writeFile(board.file, '{"sheets":[{"id":"features"}]}\n');
  const answered = tab.waitForResponse((response) => response.url().endsWith("/api/data"));
  await tab.clock.runFor(REFRESH_DELAY);
  await answered;
  await tab.locator("#theme").click();

  await expect(field(tab, "fe1", "f1")).toHaveValue("Combat");
  expect(errors).toEqual([]);
});

test("of two rows with one id, only the one edited changes", async ({ board, page }) => {
  await writeSheets(
    board,
    sheetOf(
      "Tasks",
      [text("Task"), { ...text("Ready"), type: "check" }],
      [
        { id: "a", task: "Alpha" },
        { id: "a", task: "Beta" },
      ],
    ),
  );
  page.on("dialog", (dialog) => void dialog.accept());
  await page.goto(board.url);

  await expect(page.locator("#main tbody tr")).toHaveCount(2);
  await page.locator("#main td.grip").nth(1).click();
  await expect(page.locator("#bulk .count")).toHaveText("1 selected");
  await page
    .locator("#bulk")
    .getByRole("button", { name: /delete/ })
    .click();
  await saved(page);

  const { sheets } = await readJson(board);
  expect(sheets[0]?.rows.map((row) => row["task"])).toEqual(["Alpha"]);
});

test("a save that failed is tried again until it is through", async ({ board, page }) => {
  await seedRows(board, { features: [COMBAT] });
  const tab = await openTab(page, board);
  await tab.route("**/api/data", (route) =>
    route.request().method() === "PUT" ? route.abort() : route.continue(),
  );
  await field(tab, "fe1", "f1").fill("Melee");
  await tab.clock.runFor(REFRESH_DELAY);
  await expect(tab.locator("#saved")).toHaveText("SAVE FAILED");

  await tab.unroute("**/api/data");
  await tab.clock.runFor(REFRESH_DELAY);
  await saved(tab);

  const { sheets } = await readJson(board);
  expect(sheets[0]?.rows[0]?.["f1"]).toBe("Melee");
});

test("a save whose board file was deleted says that", async ({ board, page }) => {
  await seedRows(board, { features: [COMBAT] });
  const tab = await openTab(page, board);
  await field(tab, "fe1", "f1").fill("Melee");
  await rm(board.file);
  await tab.clock.runFor(1000);

  await expect(tab.locator("#saved")).toHaveText("board file is missing");
});

test("a number half typed and a held button wait out a newer board", async ({ board, page }) => {
  const columns = [text("Item"), number("Days")];
  await writeSheets(board, sheetOf("Costs", columns, [{ days: 1234, id: "a" }]));
  const tab = await openTab(page, board);
  await field(tab, "a", "days").focus();
  await tab.keyboard.press("Home");
  await tab.keyboard.press("ArrowRight");

  await writeSheets(
    board,
    sheetOf("Costs", columns, [
      { days: 1234, id: "a" },
      { id: "b", item: "Paint" },
    ]),
  );
  await tab.clock.runFor(REFRESH_DELAY);
  await expect(field(tab, "b", "item")).toHaveCount(0);

  const button = await tab.getByRole("button", { name: "+ row" }).boundingBox();
  await tab.mouse.move((button?.x ?? 0) + 5, (button?.y ?? 0) + 5);
  await tab.mouse.down();
  await tab.clock.runFor(REFRESH_DELAY);
  await expect(field(tab, "b", "item")).toHaveCount(0);
  await tab.mouse.up();
  await expect(tab.locator("#main tbody tr")).toHaveCount(2);
});

test("a project that cannot be opened says why and leaves this one open", async ({
  board,
  page,
}) => {
  await seedRows(board, { features: [COMBAT, ARENA] });
  const directory = path.join(path.dirname(board.file), "second");
  await mkdir(directory);
  const added = await page.request.post(`${board.url}/api/projects`, { data: { dir: directory } });
  const { id } = (await added.json()) as { id: string };
  const tab = await openTab(page, board);
  await tab.getByRole("button", { exact: true, name: "◧ overview" }).click();
  const card = tab.locator("#dash .pcard").filter({ hasText: "second" });
  await expect(card).toBeVisible();

  await page.request.delete(`${board.url}/api/projects`, { data: { id } });
  await card.click();

  await expect(tab.locator("#status")).toHaveText("could not open that project: unknown project");
  await expect(card).toHaveCount(0);
  await tab.getByRole("button", { exact: true, name: "◧ overview" }).click();
  await expect(field(tab, "fe1", "f1")).toHaveValue("Combat");
});

test("a project list that cannot be read does not take the page down", async ({ board, page }) => {
  await seedRows(board, { features: [COMBAT] });
  const tab = await openTab(page, board);
  const errors = watchPageErrors(tab);
  await tab.route("**/api/projects", (route) =>
    route.fulfill({ json: { error: "could not read the project list" }, status: 500 }),
  );

  await tab.getByRole("button", { exact: true, name: "◧ overview" }).click();

  await expect(tab.locator("#dash .pcard").first()).toBeVisible();
  expect(errors.filter((error) => !error.includes("status of 500"))).toEqual([]);
});
