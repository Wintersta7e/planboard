import { expect, seedRows, test } from "./fixtures.js";

test("the overview counts progress, blockers and rows that need attention", async ({
  board,
  page,
}) => {
  await seedRows(board, {
    features: [
      { f1: "Combat", f3: "live", id: "fe1" },
      { f1: "Boss fight", f3: "building", f4: "Combat", id: "fe2" },
      { f1: "Arena", f3: "dead", f4: "Boss fight", id: "fe3" },
    ],
  });
  await page.goto(board.url);
  await page.getByRole("button", { name: "◧ overview" }).click();
  const dash = page.locator("#dash");

  await expect(dash.locator(".pcard")).toHaveClass("pcard on");
  // One of the three features is live; no other sheet has rows.
  await expect(dash.locator(".overall .ring i")).toHaveText("33%");
  await expect(dash.locator(".tile .k")).toHaveText([
    "sheets",
    "items",
    "blocked",
    "needs attention",
  ]);
  await expect(dash.locator(".tile .v")).toHaveText(["6", "3", "1", "1"]);

  const features = dash.locator(".scard", { hasText: "Features" });
  await expect(features.locator(".pct")).toHaveText("33%");
  await expect(features.locator(".segs div")).toHaveCount(3);
  const titles = await features
    .locator(".segs div")
    .evaluateAll((segs) => segs.map((seg) => seg.getAttribute("title")));
  expect(titles).toEqual(["building · 1", "live · 1", "dead · 1"]);
  await expect(features.locator(".rows")).toHaveText("3 rows");
  await expect(dash.locator(".scard", { hasText: "Characters" }).locator(".pct")).toHaveText("—");

  const lists = dash.locator(".list");
  await expect(lists.locator(".caps")).toHaveText(["blocked", "needs attention"]);
  await expect(lists.first().locator(".items button .what")).toHaveText("Arena→ Boss fight");
  await expect(lists.first().locator(".items .chip")).toHaveText("building");
  await expect(lists.nth(1).locator(".items button .what")).toHaveText("ArenaFeatures");
  await expect(lists.nth(1).locator(".items .chip")).toHaveText("dead");

  await features.click();
  await expect(page.locator("#main tbody tr")).toHaveCount(3);
});
