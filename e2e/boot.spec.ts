import { writeFile } from "node:fs/promises";

import { expect, test } from "./fixtures.js";

interface SeedSheet {
  id: string;
  rows: Record<string, string>[];
}

interface SeedBoard {
  sheets: SeedSheet[];
}

const TEMPLATE_TABS = [
  "Features",
  "Characters",
  "Interactions",
  "Level guards",
  "Schedules",
  "Bugs",
];

// Rows that give each template sheet the shape its view needs: a blocker chain for the
// graph, three selects for relations, a day column with text slots for the day view.
const SEED_ROWS: Record<string, Record<string, string>[]> = {
  characters: [
    { c1: "Ari", c2: "done", c3: "partial", c4: "none", c5: "none", c6: "building", id: "ch1" },
  ],
  features: [
    { f1: "Combat", f3: "live", id: "fe1" },
    { f1: "Boss fight", f3: "building", f4: "Combat", id: "fe2" },
  ],
  schedules: [
    {
      id: "sc1",
      s1: "Ari",
      s2: "weekday",
      s3: "Market",
      s4: "Forge",
      s5: "Docks",
      s6: "Inn",
      s7: "Home",
    },
  ],
};

test("a fresh directory boots into the template's six sheets", async ({ board, page }) => {
  await page.goto(board.url);

  const tabs = page.getByRole("tab");
  await expect(tabs).toHaveCount(TEMPLATE_TABS.length);
  for (const [index, name] of TEMPLATE_TABS.entries()) {
    await expect(tabs.nth(index)).toContainText(name);
  }
  await expect(tabs.first()).toHaveAttribute("aria-selected", "true");

  const headers = page.locator("#main thead th");
  for (const name of ["Feature", "System", "State", "Blocked by", "Note"]) {
    await expect(headers.filter({ hasText: name })).toHaveCount(1);
  }
  await expect(page.getByText("this sheet is empty")).toBeVisible();

  const onDisk = JSON.parse(await board.readBoard()) as SeedBoard;
  expect(onDisk.sheets.map((sheet) => sheet.id)).toEqual([
    "features",
    "characters",
    "interactions",
    "guards",
    "schedules",
    "bugs",
  ]);
});

test.describe("every view renders for a sheet shaped for it", () => {
  test.beforeEach(async ({ board, page }) => {
    const seeded = JSON.parse(await board.readBoard()) as SeedBoard;
    for (const sheet of seeded.sheets) {
      sheet.rows = SEED_ROWS[sheet.id] ?? [];
    }
    await writeFile(board.file, `${JSON.stringify(seeded, undefined, 2)}\n`);
    await page.goto(board.url);
  });

  test("table", async ({ page }) => {
    await page.getByRole("tab", { name: /Features/ }).click();
    await expect(page.locator("#main tbody tr")).toHaveCount(2);
    await expect(page.getByRole("textbox", { exact: true, name: "Feature" }).first()).toHaveValue(
      "Combat",
    );
  });

  test("board", async ({ page }) => {
    await page.getByRole("tab", { name: /Features/ }).click();
    await page.getByRole("button", { name: "▦ board" }).click();
    const cards = page.locator("#board .card .title");
    await expect(cards).toHaveText(["Boss fight", "Combat"]);
  });

  test("day", async ({ page }) => {
    await page.getByRole("tab", { name: /Schedules/ }).click();
    await page.getByRole("button", { name: "◷ day" }).click();
    const day = page.locator("#day");
    await expect(day.locator(".name")).toHaveText(["Ari"]);
    await expect(day.getByRole("textbox", { name: "Ari · Morning" })).toHaveValue("Market");
  });

  test("relations", async ({ page }) => {
    await page.getByRole("tab", { name: /Characters/ }).click();
    await page.getByRole("button", { name: "⬡ relations" }).click();
    await expect(page.locator("#cast .ccard .name")).toHaveText(["Ari"]);
  });

  test("graph", async ({ page }) => {
    await page.getByRole("tab", { name: /Features/ }).click();
    await page.getByRole("button", { name: "⋔ graph" }).click();
    const graph = page.locator("#graphwrap");
    await expect(graph.locator(".node .nm")).toHaveText(["Combat", "Boss fight"]);
    await expect(graph.locator("svg path")).not.toHaveCount(0);
  });

  test("overview", async ({ page }) => {
    await page.getByRole("button", { name: "◧ overview" }).click();
    const dash = page.locator("#dash");
    await expect(dash).toBeVisible();
    await expect(dash.locator(".sheetgrid")).toContainText("Features");
    await expect(page.getByRole("tab")).toHaveCount(0);
  });
});
