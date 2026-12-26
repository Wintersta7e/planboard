import { expect, seedRows, test } from "./fixtures.js";

test("a relations card shows progress, state, aspects, where it appears and its note", async ({
  board,
  page,
}) => {
  await seedRows(board, {
    characters: [
      { c1: "Ari", c2: "done", c3: "partial", c6: "building", c7: "quiet smith", id: "ch1" },
      { c1: "Bo", id: "ch2" },
    ],
    interactions: [
      { i1: "Ari", i2: "Talk", id: "in1" },
      { i1: "Ari", i2: "Talk", id: "in2" },
      { i1: "Ari", i2: "Trade", id: "in3" },
    ],
  });
  await page.goto(board.url);
  await page.getByRole("tab", { name: /Characters/v }).click();
  await page.getByRole("button", { name: "⬡ relations" }).click();

  const cards = page.locator("#cast .ccard");
  await expect(cards.locator(".name")).toHaveText(["Ari", "Bo"]);
  // Done 1 + partial ½ + none + none, over four aspects: 38%.
  await expect(cards.locator(".ring i")).toHaveText(["38%", "0%"]);
  await expect(cards.locator(".statepill")).toHaveText(["building"]);

  const ari = cards.first();
  await expect(ari.locator(".aspect .lbl")).toHaveText(["Art", "Events", "Schedule", "Voice"]);
  await expect(ari.locator(".aspect .val")).toHaveText(["done", "partial", "none", "none"]);
  await expect(ari.locator(".aspect .bar i").nth(1)).toHaveAttribute("style", /width: 50%/v);
  // The two "Talk" rows read the same, so they are one link.
  const links = ari.locator(".appears button");
  await expect(links).toHaveText(["InteractionsTalk", "InteractionsTrade"]);
  await expect(links.first()).toHaveAttribute("title", "open in Interactions");
  await expect(cards.locator(".desc")).toHaveText(["quiet smith"]);
  await expect(cards.nth(1).locator(".appears")).toHaveCount(0);
});
