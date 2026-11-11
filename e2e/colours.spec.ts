import { expect, seedRows, test } from "./fixtures.js";

// The colour an unknown select value derives from its own text: the same hash the page uses.
const derivedBackground = (value: string): string => {
  let hue = 0;
  for (const ch of value.toLowerCase()) hue = (hue * 31 + (ch.codePointAt(0) ?? 0)) % 360;
  return `hsl(${String(hue)} 64% 50% / .16)`;
};

test("a select value named like a built-in object key still gets its own colour", async ({
  board,
  page,
}) => {
  await seedRows(board, { features: [{ f1: "Combat", f3: "constructor", id: "fe1" }] });
  await page.goto(board.url);

  const pill = page.locator("#main tbody .pill");
  await expect(pill).toContainText("constructor");
  const expected = await page.evaluate((background) => {
    const probe = document.createElement("span");
    probe.style.background = background;
    return probe.style.background;
  }, derivedBackground("constructor"));
  expect(expected).not.toBe("");
  await expect
    .poll(() => pill.evaluate((node) => (node instanceof HTMLElement ? node.style.background : "")))
    .toBe(expected);
});
