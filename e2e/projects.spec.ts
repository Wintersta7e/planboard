import { access, mkdir, readFile } from "node:fs/promises";
import * as path from "node:path";

import type { Page } from "@playwright/test";

import type { ProjectRegistry } from "../src/projects.js";
import { type Board, expect, test } from "./fixtures.js";

// The fixture points both of these into the test's own temp dir; which one the server reads
// depends on the platform it runs on. The file holds the list; which project is open lives in
// the server, so that is read from the api.
const readRegistry = async (board: Board): Promise<ProjectRegistry> => {
  const directory = path.dirname(board.file);
  const base =
    process.platform === "win32" ? path.join(directory, "appdata") : path.join(directory, "config");
  return JSON.parse(
    await readFile(path.join(base, "gameplan", "projects.json"), "utf8"),
  ) as ProjectRegistry;
};

const activeId = async (board: Board, page: Page): Promise<string> => {
  const response = await page.request.get(`${board.url}/api/projects`);
  const body = (await response.json()) as {
    activeId: string;
  };
  return body.activeId;
};

test("a project is added through the picker, switched to and back, and removed", async ({
  board,
  page,
}) => {
  const home = path.basename(path.dirname(board.file));
  const second = path.join(path.dirname(board.file), "second");
  await mkdir(second);
  await page.goto(board.url);
  const chip = page.locator("#proj");
  await expect(chip).toHaveText(home);

  await page.getByRole("button", { exact: true, name: "◧ overview" }).click();
  await page.getByRole("button", { exact: true, name: "+ new project" }).click();
  const picker = page.locator("#pickDlg");
  await picker.getByRole("button", { name: /second/ }).click();
  await expect(picker.getByRole("textbox", { name: "Folder path" })).toHaveValue(second);
  await picker.getByRole("button", { exact: true, name: "use this folder" }).click();

  await expect(picker).toBeHidden();
  await expect(chip).toHaveText("second");
  await expect(page.getByRole("tab")).toHaveCount(6);
  await access(path.join(second, "gameplan.json"));
  let registry = await readRegistry(board);
  expect(registry.projects.map((project) => project.name)).toEqual([home, "second"]);
  expect(await activeId(board, page)).toBe(registry.projects[1]?.id);

  await page.getByRole("button", { exact: true, name: "◧ overview" }).click();
  await page.getByRole("button", { name: new RegExp(`^${home}`) }).click();
  await expect(chip).toHaveText(home);
  expect(await activeId(board, page)).toBe(registry.projects[0]?.id);

  await page.getByRole("button", { exact: true, name: "◧ overview" }).click();
  page.once("dialog", (dialog) => void dialog.accept());
  await page.getByRole("button", { exact: true, name: "Remove second from the list" }).click();
  await expect(page.locator("#dash .pcard")).toHaveCount(1);
  registry = await readRegistry(board);
  expect(registry.projects.map((project) => project.name)).toEqual([home]);
  await access(path.join(second, "gameplan.json"));
});

test("the picker's up button goes to the folder above the one it shows", async ({
  board,
  page,
}) => {
  const home = path.dirname(board.file);
  const second = path.join(home, "second");
  await mkdir(path.join(second, "inner"), { recursive: true });
  await page.goto(board.url);

  await page.getByRole("button", { exact: true, name: "◧ overview" }).click();
  await page.getByRole("button", { exact: true, name: "+ new project" }).click();
  const picker = page.locator("#pickDlg");
  const folder = picker.getByRole("textbox", { name: "Folder path" });
  await expect(folder).toHaveValue(home);
  await picker.getByRole("button", { name: /second/ }).click();
  await expect(folder).toHaveValue(second);
  await picker.getByRole("button", { name: /inner/ }).click();
  await expect(folder).toHaveValue(path.join(second, "inner"));

  await picker.locator("#pickUp").click();
  await expect(folder).toHaveValue(second);
  await picker.locator("#pickUp").click();
  await expect(folder).toHaveValue(home);
});
