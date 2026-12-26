import { writeFile } from "node:fs/promises";

import type { Locator, Page } from "@playwright/test";

import type { PlanboardFile, Row } from "../src/types.js";
import { expect, readJson, seedRows, test } from "./fixtures.js";
import type { Board } from "./fixtures.js";

/**
Opens the graph view of a Features sheet holding these rows.
*/
const openGraph = async (board: Board, page: Page, features: readonly Row[]): Promise<Locator> => {
  await seedRows(board, { features });
  await page.goto(board.url);
  await page.getByRole("button", { name: "⋔ graph" }).click();
  return page.locator("#graphwrap");
};

// A sheet that links to itself but has no select column, so it has no state to read. Its note
// column's id is the text a missing column id turns into when used as a key.
const STATELESS: PlanboardFile["sheets"][number] = {
  columns: [
    { id: "g1", name: "Task", type: "text" },
    { id: "g2", name: "After", ref: "tasks", type: "ref" },
    { id: "undefined", name: "Note", type: "text" },
  ],
  id: "tasks",
  name: "Tasks",
  rows: [
    { g1: "Build", id: "t1", undefined: "done" },
    { g1: "Ship", g2: "Build", id: "t2" },
  ],
};

test("the graph of a sheet without a state column marks every blocker as not done", async ({
  board,
  page,
}) => {
  const data = await readJson(board);
  data.sheets = [STATELESS];
  await writeFile(board.file, `${JSON.stringify(data, undefined, 2)}\n`);
  await page.goto(board.url);

  await page.getByRole("button", { name: "⋔ graph" }).click();
  const graph = page.locator("#graphwrap");
  await expect(graph.locator(".node .nm")).toHaveText(["Build", "Ship"]);
  const edges = graph.locator("svg path");
  await expect(edges).toHaveCount(1);
  await expect(edges).toHaveAttribute("stroke", "var(--block)");
});

test("Object.prototype names as row ids or blocker names do not move graph nodes", async ({
  board,
  page,
}) => {
  const graph = await openGraph(board, page, [
    { f1: "Build", id: "constructor" },
    { f1: "Ship", f4: "Build", id: "fe2" },
    { f1: "Polish", f4: "toString", id: "fe3" },
  ]);
  // Build and Polish start the chain (Polish names no row), Ship waits one step behind Build.
  const node = (name: string): Locator => graph.locator(".node", { hasText: name });
  await expect(node("Build")).toHaveCSS("left", "12px");
  await expect(node("Polish")).toHaveCSS("left", "12px");
  await expect(node("Polish")).toHaveCSS("top", "88px");
  await expect(node("Ship")).toHaveCSS("left", "262px");
  const edges = graph.locator("svg path");
  await expect(edges).toHaveCount(1);
  await expect(edges).toHaveAttribute("d", "M 206 41 C 234 41, 234 41, 262 41");
});

test("a row whose id is __proto__ takes its own place in the graph", async ({ board, page }) => {
  const graph = await openGraph(board, page, [
    { f1: "Build", id: "__proto__" },
    { f1: "Ship", f4: "Build", id: "fe2" },
    { f1: "Polish", f4: "Ship", id: "fe3" },
  ]);
  const node = (name: string): Locator => graph.locator(".node", { hasText: name });
  await expect(node("Build")).toHaveCSS("left", "12px");
  await expect(node("Ship")).toHaveCSS("left", "262px");
  await expect(node("Polish")).toHaveCSS("left", "512px");
  await expect(graph.locator("svg path")).toHaveCount(2);
});
