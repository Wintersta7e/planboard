import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";

import type { Locator, Page } from "@playwright/test";

import { checked } from "../test/shapes.js";
import {
  answer,
  expect,
  isBoard,
  question,
  registerFolder,
  saved,
  seedRows,
  test,
  watchPageErrors,
} from "./fixtures.js";
import type { Board } from "./fixtures.js";

const STALE = "changed elsewhere — reload";
const CONFIRM = "Your last change was not saved. Switch anyway and lose it?";
// Past the page's 550 ms wait between an edit and its save.
const SAVE_DELAY = 600;

/**
Opens the board in a second tab of the same browser and waits until it is drawn. The tab's own
error list is returned: a save the server refuses is logged by the browser, so a test that
expects one checks that list itself instead of leaving it to the board fixture.
*/
const openTab = async (page: Page, board: Board): Promise<{ tab: Page; errors: string[] }> => {
  const tab = await page.context().newPage();
  const errors = watchPageErrors(tab);
  // Its saves fall due only when a test runs its clock.
  await tab.clock.install();
  await tab.goto(board.url);
  await expect(tab.getByRole("tab", { name: /Features/v })).toBeVisible();
  return { errors, tab };
};

/**
Adds a folder beside the board as a second project, and returns its id and board file.
*/
const addSecondProject = async (
  page: Page,
  board: Board,
): Promise<{ id: string; file: string }> => {
  const directory = path.join(path.dirname(board.file), "second");
  await mkdir(directory);
  const id = await registerFolder(page, board, directory);
  return { file: path.join(directory, "planboard.json"), id };
};

const featureName = (page: Page, rowId: string): Locator =>
  page.locator(`#main tbody tr[data-row-id="${rowId}"] [aria-label="Feature"]`);

test("a tab whose board another tab saved stops saving and says to reload", async ({
  board,
  page,
}) => {
  await seedRows(board, {
    features: [
      { f1: "Combat", id: "fe1" },
      { f1: "Arena", id: "fe2" },
    ],
  });
  const { errors, tab } = await openTab(page, board);
  await page.goto(board.url);
  await featureName(page, "fe1").fill("Combat from the other tab");
  await featureName(page, "fe1").blur();
  await saved(page);
  const bytes = await board.readBoard();
  const puts: string[] = [];
  tab.on("request", (request) => {
    if (request.method() === "PUT") puts.push(request.url());
  });

  await featureName(tab, "fe2").fill("Arena from this tab");
  await featureName(tab, "fe2").blur();
  await tab.clock.runFor(SAVE_DELAY);
  await expect(tab.locator("#saved")).toHaveText(STALE);
  await expect(tab.locator("#saved")).toHaveClass("failed");

  // A later edit stays in the page: the notice stands and no further save is tried.
  await featureName(tab, "fe2").fill("Arena again");
  await featureName(tab, "fe2").blur();
  await expect(tab.locator("#saved")).toHaveText(STALE);
  await tab.clock.runFor(SAVE_DELAY);
  expect(puts).toHaveLength(1);
  expect(await board.readBoard()).toBe(bytes);
  expect(errors).toEqual([expect.stringContaining("status of 412")]);

  // The edit is unsaved, so closing the tab still warns.
  const leaving = tab.waitForEvent("dialog");
  await tab.close({ runBeforeUnload: true });
  const warning = await leaving;
  expect(warning.type()).toBe("beforeunload");
  await warning.dismiss();
});

test("a save after another tab opened a different project lands in the tab's own board", async ({
  board,
  page,
}) => {
  await seedRows(board, { features: [{ f1: "Combat", id: "fe1" }] });
  const { errors, tab } = await openTab(page, board);
  const second = await addSecondProject(page, board);
  const secondBytes = await readFile(second.file, "utf8");
  await page.request.put(`${board.url}/api/projects/active`, { data: { id: second.id } });

  await featureName(tab, "fe1").fill("Combat edited");
  await featureName(tab, "fe1").blur();
  await tab.clock.runFor(SAVE_DELAY);
  await expect(tab.locator("#saved")).toHaveText("saved");
  expect(await readFile(second.file, "utf8")).toBe(secondBytes);
  expect(await board.readBoard()).toContain("Combat edited");
  expect(errors).toEqual([]);
});

interface SentSave {
  readonly name: string;
  readonly ifMatch: string | undefined;
}

/**
What the page sent as its saves: each one's Feature text and the revision it carried, and the
revision each was answered with.
*/
interface HeldSaves {
  readonly sent: readonly SentSave[];
  readonly answered: readonly string[];
  readonly arrived: Promise<boolean>;
  readonly release: () => void;
}

/**
Lets every save through to the server, but holds the answer to the first one until released.
*/
const holdFirstAnswer = async (page: Page): Promise<HeldSaves> => {
  const sent: SentSave[] = [];
  const answered: string[] = [];
  const { promise: arrived, resolve: arrive } = Promise.withResolvers<boolean>();
  const { promise: held, resolve: letGo } = Promise.withResolvers<boolean>();
  await page.route("**/api/data", async (route) => {
    const request = route.request();
    if (request.method() !== "PUT") {
      await route.continue();
      return;
    }
    const body = checked(request.postDataJSON(), isBoard, "a board");
    sent.push({
      ifMatch: request.headers()["if-match"],
      name: String(body.sheets[0]?.rows[0]?.["f1"] ?? ""),
    });
    // The server has written it.
    const response = await route.fetch();
    answered.push(response.headers()["etag"] ?? "");
    if (sent.length === 1) {
      arrive(true);
      await held;
    }
    await route.fulfill({ response });
  });
  const release = (): void => {
    letGo(true);
  };
  return { answered, arrived, release, sent };
};

const expectBothSaved = async (board: Board, page: Page, saves: HeldSaves): Promise<void> => {
  await expect.poll(async () => board.readBoard()).toContain('"f1": "first-second"');
  await saved(page);
  expect(saves.sent.map((save) => save.name)).toEqual(["first", "first-second"]);
  // Each save carries the revision the one before it was answered with.
  expect(saves.sent[1]?.ifMatch).toBe(saves.answered[0]);
};

test("an edit made while a save is on its way is saved after that save answers", async ({
  board,
  page,
}) => {
  await seedRows(board, { features: [{ f1: "start", id: "fe1" }] });
  const saves = await holdFirstAnswer(page);
  await page.goto(board.url);
  const name = featureName(page, "fe1");

  await name.fill("first");
  await saves.arrived;
  await name.press("End");
  await name.pressSequentially("-second");
  // Answered well inside the save delay the newer edit just started.
  saves.release();
  await name.blur();

  await expectBothSaved(board, page, saves);
});

test("a save that falls due while the one before it is unanswered waits for it", async ({
  board,
  page,
}) => {
  await seedRows(board, { features: [{ f1: "start", id: "fe1" }] });
  const saves = await holdFirstAnswer(page);
  await page.clock.install();
  await page.goto(board.url);
  const name = featureName(page, "fe1");

  await name.fill("first");
  await page.clock.runFor(SAVE_DELAY);
  await saves.arrived;
  await name.press("End");
  await name.pressSequentially("-second");
  await page.clock.runFor(SAVE_DELAY);
  saves.release();
  await name.blur();

  await expectBothSaved(board, page, saves);
});

test("a failed save asks before a project switch and never shows on the other project", async ({
  board,
  page,
}) => {
  await seedRows(board, { features: [{ f1: "Combat", id: "fe1" }] });
  const home = path.basename(path.dirname(board.file));
  const { errors, tab } = await openTab(page, board);
  await addSecondProject(page, board);
  const bytes = await board.readBoard();
  await tab.route("**/api/data", async (route) => {
    await (route.request().method() === "PUT"
      ? route.fulfill({
          body: '{"error":"disk full"}',
          contentType: "application/json",
          status: 500,
        })
      : route.continue());
  });
  const name = tab.getByRole("textbox", { exact: true, name: "Feature" });
  await name.fill("Combat edited");
  await name.blur();
  await tab.clock.runFor(SAVE_DELAY);
  await expect(tab.locator("#saved")).toHaveText("SAVE FAILED");

  const overview = tab.getByRole("button", { exact: true, name: "◧ overview" });
  const second = tab.getByRole("button", { name: /^second/v });
  await overview.click();
  await second.click();
  await expect(question(tab)).toContainText(CONFIRM);
  await answer(tab, "cancel");
  await expect(tab.locator("#proj")).toHaveText(home);
  await overview.click();
  await expect(name).toHaveValue("Combat edited");

  await overview.click();
  await second.click();
  await expect(question(tab)).toContainText(CONFIRM);
  await answer(tab, "switch");
  await expect(tab.locator("#proj")).toHaveText("second");
  await expect(tab.locator("#saved")).toHaveText("saved");
  expect(await board.readBoard()).toBe(bytes);
  expect(errors.filter((error) => !error.includes("status of 500"))).toEqual([]);
});

test("a question that comes up behind another one waits for its answer", async ({
  board,
  page,
}) => {
  await seedRows(board, { features: [{ f1: "Combat", id: "fe1" }] });
  const { tab } = await openTab(page, board);
  await addSecondProject(page, board);
  const held = Promise.withResolvers<undefined>();
  await tab.route("**/api/data", async (route) => {
    if (route.request().method() !== "PUT") return route.continue();
    await held.promise;
    return route.fulfill({ body: "{}", contentType: "application/json", status: 500 });
  });
  const name = tab.getByRole("textbox", { exact: true, name: "Feature" });
  await name.fill("Combat edited");
  await tab.getByRole("button", { exact: true, name: "◧ overview" }).click();
  // The switch waits for the save, and asks once that has failed.
  await tab.getByRole("button", { name: /^second/v }).click();
  await tab.getByRole("button", { exact: true, name: "Remove second from the list" }).click();
  await expect(question(tab)).toContainText("The board file stays where it is");

  held.resolve(undefined);
  await expect(tab.locator("#saved")).toHaveText("SAVE FAILED");
  await expect(question(tab)).toContainText("The board file stays where it is");
  await answer(tab, "cancel");
  await expect(question(tab)).toContainText(CONFIRM);
  await tab.keyboard.press("Escape");
  await expect(question(tab)).toBeHidden();
  await expect(tab.locator("#dash .pcard")).toHaveCount(2);
});
