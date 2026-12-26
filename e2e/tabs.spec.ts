import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

import type { Locator, Page } from "@playwright/test";

import type { Sheet } from "../src/types.js";
import {
  activeId,
  expect,
  field,
  openTab,
  registerFolder,
  select,
  sheetOf,
  test,
  text,
  writeSheets,
} from "./fixtures.js";
import type { Board } from "./fixtures.js";

// Past the page's two seconds between looks at the board file.
const REFRESH_DELAY = 2100;
const CAST = sheetOf("Cast", [text("Name")], [{ id: "m", name: "Mira" }]);

const writeProject = async (board: Board, name: string, sheet: Sheet): Promise<string> => {
  const file = path.join(path.dirname(board.file), name, "planboard.json");
  await writeFile(file, JSON.stringify({ project: name, sheets: [sheet], version: 1 }));
  return file;
};

/**
Adds a project beside the board under test, the way another tab would.
*/
const addProject = async (page: Page, board: Board, name: string): Promise<string> => {
  await mkdir(path.join(path.dirname(board.file), name));
  const file = await writeProject(board, name, CAST);
  return registerFolder(page, board, path.dirname(file));
};

const tasksIn = (...states: readonly string[]): Sheet =>
  sheetOf(
    "Tasks",
    [select("State", "backlog", "needs you", "done")],
    states.map((state, index) => ({ id: `t${String(index)}`, state })),
  );

const activate = async (page: Page, board: Board, id: string): Promise<void> => {
  await page.request.put(`${board.url}/api/projects/active`, { data: { id } });
};

const overview = async (tab: Page): Promise<void> =>
  tab.getByRole("button", { exact: true, name: "◧ overview" }).click();

const own = (tab: Page, board: Board): Locator =>
  tab.locator("#dash .pcard", { hasText: path.basename(path.dirname(board.file)) });

test("a page waiting for its broken board does not take another project's", async ({
  board,
  page,
}) => {
  const id = await addProject(page, board, "second");
  await writeFile(board.file, "not a board");
  const tab = await openTab(page, board);
  await expect(tab.locator("#main [role=alert]")).toBeVisible();

  await activate(page, board, id);
  const looked = tab.waitForResponse("**/api/data");
  await tab.clock.runFor(REFRESH_DELAY);
  await looked;
  await expect(tab.locator("#main [role=alert]")).toBeVisible();
  await expect(tab.getByRole("tab")).toHaveCount(0);

  await writeSheets(board, sheetOf("Places", [text("Name")], [{ id: "p", name: "Harbour" }]));
  await tab.clock.runFor(REFRESH_DELAY);
  await expect(field(tab, "p", "name")).toHaveValue("Harbour");
});

test("a board mended behind an open dialog is there once the dialog closes", async ({
  board,
  page,
}) => {
  await writeFile(board.file, "not a board");
  const tab = await openTab(page, board);
  await expect(tab.locator("#main [role=alert]")).toBeVisible();
  await overview(tab);
  await tab.getByRole("button", { name: "+ new project" }).click();
  await expect(tab.locator("#pickDlg")).toBeVisible();

  await writeSheets(board, CAST);
  const loaded = tab.waitForResponse("**/api/data");
  await tab.clock.runFor(REFRESH_DELAY);
  await loaded;
  await tab.locator("#pickCancel").click();

  await expect(tab.locator("#dash")).toContainText("Cast");
});

test("each tab keeps the project it has open, over a reload too", async ({ board, page }) => {
  await writeSheets(board, sheetOf("Places", [text("Name")], [{ id: "p", name: "Harbour" }]));
  await addProject(page, board, "second");
  await page.goto(board.url);
  await expect(field(page, "p", "name")).toBeVisible();
  const tab = await page.context().newPage();
  await tab.goto(board.url);
  await overview(tab);
  await tab.locator("#dash .pcard", { hasText: "second" }).click();
  await expect(field(tab, "m", "name")).toBeVisible();

  await page.reload();
  await expect(field(page, "p", "name")).toHaveValue("Harbour");
  await tab.reload();
  await expect(field(tab, "m", "name")).toHaveValue("Mira");

  await overview(page);
  await expect(own(page, board)).toHaveClass(/\bon\b/v);
  await expect(page.getByRole("button", { name: "Remove second from the list" })).toBeVisible();
});

test("the address of all projects opens the overview, whose counts keep up with the files", async ({
  board,
  page,
}) => {
  await writeSheets(board, CAST);
  await addProject(page, board, "second");
  await writeProject(board, "second", tasksIn("backlog", "needs you", "done"));
  await page.clock.install();
  await page.goto(`${board.url}/?projects`);
  const meta = page.locator("#dash .pcard", { hasText: "second" }).locator(".meta");
  await expect(meta).toHaveText("1 needs you · 2 open · 3 items");
  await expect(own(page, board).locator(".meta")).toHaveText("1 items");

  await writeProject(board, "second", tasksIn("done", "done", "done"));
  await page.clock.runFor(REFRESH_DELAY);
  await expect(meta).toHaveText("3 items");
});

test("a project with a task list opens on its cards, from the overview and by its address", async ({
  board,
  page,
}) => {
  const jobs = [{ id: "t", state: "doing", task: "Draw the map" }];
  const columns = [text("Task"), select("State", "doing", "done")];
  await writeSheets(board, CAST, sheetOf("Tasks", columns, jobs));
  await addProject(page, board, "second");
  const card = page.locator(".bcol", { hasText: "doing" }).locator(".card");
  await page.goto(board.url);
  await expect(card).toContainText("Draw the map");
  await expect(page.locator("#sub h1")).toHaveText("Tasks");

  await overview(page);
  await page.locator("#dash .pcard", { hasText: "second" }).click();
  await expect(field(page, "m", "name")).toBeVisible();
  await overview(page);
  await own(page, board).click();
  await expect(card).toBeVisible();
  await expect(page).toHaveURL(/\?project=/v);
  await page.reload();
  await expect(card).toBeVisible();
});

test("the project that is open opens from the overview too", async ({ board, page }) => {
  const jobs = [{ id: "t", state: "doing", task: "Draw the map" }];
  await writeSheets(
    board,
    CAST,
    sheetOf("Tasks", [text("Task"), select("State", "doing", "done")], jobs),
  );
  await page.goto(`${board.url}/?projects`);
  await own(page, board).click();
  await expect(page.locator(".bcol .card")).toContainText("Draw the map");

  await writeSheets(board, CAST);
  await page.goto(`${board.url}/?projects`);
  await own(page, board).click();
  await expect(field(page, "m", "name")).toBeVisible();
});

test("an address whose project is not on the list says so and leads to the others", async ({
  board,
  page,
}) => {
  await writeSheets(board, CAST);
  // The browser logs the refused request, so not the fixture's page.
  const tab = await page.context().newPage();
  await tab.goto(`${board.url}/?project=0000`);
  await expect(tab.locator("#main [role=alert]")).toContainText("no longer on the list");

  await overview(tab);
  await own(tab, board).click();
  await expect(field(tab, "m", "name")).toHaveValue("Mira");
});

test("the open project is marked once a list that failed at the start is there", async ({
  board,
  page,
}) => {
  await writeSheets(board, CAST);
  const tab = await page.context().newPage();
  await tab.route("**/api/projects", async (route) => route.fulfill({ status: 500 }), { times: 1 });
  await tab.goto(board.url);
  await expect(field(tab, "m", "name")).toBeVisible();

  await overview(tab);

  await expect(tab.locator("#dash .pcard.on")).toHaveCount(1);
  await expect(tab.locator("#dash .pdel")).toHaveCount(0);
});

test("a second pick that fails leaves the page on the project the first one opened", async ({
  board,
  page,
}) => {
  await writeSheets(board, CAST);
  const second = await addProject(page, board, "second");
  const third = await addProject(page, board, "third");
  const tab = await page.context().newPage();
  await tab.goto(board.url);
  await overview(tab);
  await expect(tab.locator("#dash .pcard")).toHaveCount(3);
  await page.request.delete(`${board.url}/api/projects`, { data: { id: third } });
  const held = Promise.withResolvers<undefined>();
  // The server has the first pick at once; the page hears of it only after the second one.
  await tab.route(
    "**/api/projects/active",
    async (route) => {
      const response = await route.fetch();
      await held.promise;
      await route.fulfill({ response });
    },
    { times: 1 },
  );

  await tab.locator("#dash .pcard", { hasText: "second" }).click();
  await tab.locator("#dash .pcard", { hasText: "third" }).click();
  held.resolve(undefined);

  await expect(tab.locator("#status")).toContainText("could not open that project");
  await expect(tab.locator("#proj")).toHaveText("second");
  expect(await activeId(page, board)).toBe(second);
});
