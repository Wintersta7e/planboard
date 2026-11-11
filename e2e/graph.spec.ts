import { writeFile } from "node:fs/promises";

import type { GameplanFile } from "../src/types.js";
import { expect, readJson, test } from "./fixtures.js";

// A sheet that links to itself but has no select column, so it has no state to read. Its note
// column's id is the text a missing column id turns into when used as a key.
const STATELESS: GameplanFile["sheets"][number] = {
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
