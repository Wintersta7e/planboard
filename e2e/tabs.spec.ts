import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

import type { Page } from "@playwright/test";

import {
  type Board,
  expect,
  field,
  openTab,
  sheetOf,
  test,
  text,
  writeSheets,
} from "./fixtures.js";

// Past the page's two seconds between looks at the board file.
const REFRESH_DELAY = 2100;
const CAST = sheetOf("Cast", [text("Name")], [{ id: "m", name: "Mira" }]);

/**
Adds a project beside the board under test, the way another tab would.
*/
const addProject = async (page: Page, board: Board, name: string): Promise<string> => {
  const directory = path.join(path.dirname(board.file), name);
  await mkdir(directory);
  const file = path.join(directory, "gameplan.json");
  await writeFile(file, JSON.stringify({ project: name, sheets: [CAST], version: 1 }));
  const added = await page.request.post(`${board.url}/api/projects`, { data: { dir: directory } });
  const { id } = (await added.json()) as { id: string };
  return id;
};

const activate = async (page: Page, board: Board, id: string): Promise<void> => {
  await page.request.put(`${board.url}/api/projects/active`, { data: { id } });
};

const activeId = async (page: Page, board: Board): Promise<string> => {
  const list = await page.request.get(`${board.url}/api/projects`);
  const { activeId: id } = (await list.json()) as { activeId: string };
  return id;
};

const overview = (tab: Page): Promise<void> =>
  tab.getByRole("button", { exact: true, name: "◧ overview" }).click();

const own = (tab: Page, board: Board) =>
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
  const listed = tab.waitForResponse("**/api/projects");
  await tab.clock.runFor(REFRESH_DELAY);
  await listed;
  await expect(tab.locator("#main [role=alert]")).toBeVisible();
  await expect(tab.getByRole("tab")).toHaveCount(0);

  await writeSheets(board, CAST);
  await overview(tab);
  await own(tab, board).click();
  await expect(field(tab, "m", "name")).toHaveValue("Mira");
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

test("a page can open its own project again after another tab opened a different one", async ({
  board,
  page,
}) => {
  await writeSheets(board, CAST);
  const home = await activeId(page, board);
  const id = await addProject(page, board, "second");
  const tab = await openTab(page, board);
  await expect(field(tab, "m", "name")).toBeVisible();

  await activate(page, board, id);
  await overview(tab);
  await expect(own(tab, board)).toHaveClass(/\bon\b/);
  await own(tab, board).click();

  await expect.poll(() => activeId(page, board)).toBe(home);
});

test("the open project is marked once a list that failed at the start is there", async ({
  board,
  page,
}) => {
  await writeSheets(board, CAST);
  const tab = await page.context().newPage();
  await tab.route("**/api/projects", (route) => route.fulfill({ status: 500 }), { times: 1 });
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
