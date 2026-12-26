import { access, mkdir, readFile } from "node:fs/promises";
import path from "node:path";

import type { Route } from "@playwright/test";

import type { ProjectRegistry } from "../src/projects.js";
import type { ProjectEntry } from "../src/types.js";
import { isString, listOf, parseChecked, shapeOf } from "../test/shapes.js";
import { activeId, expect, test } from "./fixtures.js";
import type { Board } from "./fixtures.js";

const isRegistry = shapeOf<ProjectRegistry>({
  projects: listOf(shapeOf<ProjectEntry>({ id: isString, name: isString, path: isString })),
  version: (value) => value === 1,
});

// The fixture points both of these into the test's own temp dir; which one the server reads
// depends on the platform it runs on. The file holds the list; which project is open lives in
// the server, so that is read from the API.
const readRegistry = async (board: Board): Promise<ProjectRegistry> => {
  const directory = path.dirname(board.file);
  const base =
    process.platform === "win32" ? path.join(directory, "appdata") : path.join(directory, "config");
  const text = await readFile(path.join(base, "gameplan", "projects.json"), "utf8");
  return parseChecked(text, isRegistry, "a project list");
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
  await picker.getByRole("button", { name: /second/v }).click();
  await expect(picker.getByRole("textbox", { name: "Folder path" })).toHaveValue(second);
  await picker.getByRole("button", { exact: true, name: "use this folder" }).click();

  await expect(picker).toBeHidden();
  await expect(chip).toHaveText("second");
  await expect(page.getByRole("tab")).toHaveCount(6);
  await access(path.join(second, "gameplan.json"));
  let registry = await readRegistry(board);
  expect(registry.projects.map((project) => project.name)).toEqual([home, "second"]);
  expect(await activeId(page, board)).toBe(registry.projects[1]?.id);

  await page.getByRole("button", { exact: true, name: "◧ overview" }).click();
  await page.getByRole("button", { name: new RegExp(`^${home}`, "v") }).click();
  await expect(chip).toHaveText(home);
  expect(await activeId(page, board)).toBe(registry.projects[0]?.id);

  await page.getByRole("button", { exact: true, name: "◧ overview" }).click();
  page.once("dialog", (dialog) => {
    void dialog.accept();
  });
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
  await picker.getByRole("button", { name: /second/v }).click();
  await expect(folder).toHaveValue(second);
  await picker.getByRole("button", { name: /inner/v }).click();
  await expect(folder).toHaveValue(path.join(second, "inner"));

  await picker.locator("#pickUp").click();
  await expect(folder).toHaveValue(second);
  await picker.locator("#pickUp").click();
  await expect(folder).toHaveValue(home);
});

// A reply that fails to parse takes the picker's error path without an HTTP error status,
// which the browser would log and the board fixture would fail the test on.
const lateAnswers: [string, (route: Route) => Promise<void>][] = [
  ["listing", async (route) => route.continue()],
  [
    "broken listing",
    async (route) => route.fulfill({ body: "{", contentType: "application/json" }),
  ],
];

for (const [answer, reply] of lateAnswers) {
  test(`the picker keeps the folder clicked last when an earlier ${answer} answers late`, async ({
    board,
    page,
  }) => {
    const home = path.dirname(board.file);
    const slow = path.join(home, "aaa-slow");
    const fast = path.join(home, "bbb-fast");
    await mkdir(path.join(slow, "inside-slow"), { recursive: true });
    await mkdir(fast);
    const { promise: held, resolve: release } = Promise.withResolvers<boolean>();
    await page.route(
      (url) => url.pathname === "/api/browse" && url.searchParams.get("dir") === slow,
      async (route) => {
        await held;
        await reply(route);
      },
    );
    // Marks the page once it has read the late reply's body. The picker acts on it in the same
    // turn, so by the time the mark is seen, whatever that reply would draw is drawn.
    await page.addInitScript(() => {
      Object.assign(Response.prototype, {
        async json(this: Response): Promise<unknown> {
          const text = await this.text();
          try {
            return JSON.parse(text) as unknown;
          } finally {
            if (this.url.includes("aaa-slow")) document.documentElement.dataset["lateRead"] = "1";
          }
        },
      });
    });
    await page.goto(board.url);

    await page.getByRole("button", { exact: true, name: "◧ overview" }).click();
    await page.getByRole("button", { exact: true, name: "+ new project" }).click();
    const picker = page.locator("#pickDlg");
    const folder = picker.getByRole("textbox", { name: "Folder path" });
    await expect(folder).toHaveValue(home);
    await picker.getByRole("button", { name: /a{3}-slow/v }).click();
    await picker.getByRole("button", { name: /b{3}-fast/v }).click();
    await expect(folder).toHaveValue(fast);

    release(true);
    await expect(page.locator("html")).toHaveAttribute("data-late-read", "1");
    await expect(folder).toHaveValue(fast);
    await expect(picker.locator("#pickList")).toHaveText("no sub-folders here");
    await expect(picker.locator("#pickNote")).toHaveText("");
  });
}
