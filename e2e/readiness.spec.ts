import type { Locator, Page } from "@playwright/test";

import type { Row, Sheet } from "../src/types.js";
import {
  expect,
  link,
  openTable,
  readJson,
  select,
  sheetOf,
  test,
  text,
  writeSheets,
} from "./fixtures.js";
import type { Board } from "./fixtures.js";

const TASK_COLUMNS = [
  text("Task"),
  select("State", "backlog", "doing", "needs you", "done"),
  link("After", "tasks"),
];

const taskSheet = (...rows: readonly Row[]): Sheet => sheetOf("Tasks", TASK_COLUMNS, rows);

const openSheets = async (board: Board, page: Page, ...sheets: readonly Sheet[]): Promise<void> => {
  await writeSheets(board, ...sheets);
  await openTable(page, board);
};

const overviewList = async (page: Page, title: string): Promise<Locator> => {
  await page.getByRole("button", { name: "◧ overview" }).click();
  const list = page.locator("#dash .list", { has: page.locator(".caps", { hasText: title }) });
  return list.locator(".items button .what");
};

test("a card that needs the user shows up under needs attention", async ({ board, page }) => {
  await openSheets(
    board,
    page,
    taskSheet({ id: "t1", state: "needs you", task: "Choose" }, { id: "t2", task: "Later" }),
  );

  await expect(await overviewList(page, "needs attention")).toHaveText(["ChooseTasks"]);
});

test("a done row is held up by nothing, in the overview, the table and the graph", async ({
  board,
  page,
}) => {
  await openSheets(
    board,
    page,
    taskSheet(
      { id: "t1", state: "doing", task: "Map" },
      { after: "Map", id: "t2", state: "done", task: "Shipped" },
      { after: "Map", id: "t3", state: "backlog", task: "Waiting" },
    ),
  );

  await expect(page.locator("#main tbody .refcell .dot")).toHaveCount(1);
  await page.getByRole("button", { name: "⋔ graph" }).click();
  await expect(page.locator('#graphwrap path[stroke="var(--block)"]')).toHaveCount(1);
  await expect(page.locator("#graphwrap path")).toHaveCount(2);
  await expect(await overviewList(page, "blocked")).toHaveText(["Waiting→ Map"]);
});

test("a link to a sheet whose rows are never done holds nothing up", async ({ board, page }) => {
  const people = sheetOf(
    "People",
    [text("Name"), select("Role", "hero", "villain")],
    [{ id: "p1", name: "Ada", role: "hero" }],
  );
  const quests = sheetOf(
    "Quests",
    [text("Quest"), link("Giver", "people")],
    [{ giver: "Ada", id: "q1", quest: "Fetch" }],
  );
  await openSheets(board, page, quests, people);

  await expect(page.locator("#main tbody .refcell")).toHaveCount(1);
  await expect(page.locator("#main tbody .refcell .dot")).toHaveCount(0);
  await expect(await overviewList(page, "blocked")).toHaveCount(0);
});

test("a blocker without a state gets a dot, as the overview counts it", async ({ board, page }) => {
  await openSheets(
    board,
    page,
    taskSheet({ id: "t1", task: "Map" }, { after: "Map", id: "t2", task: "Towns" }),
  );

  await expect(page.locator("#main tbody .refcell .dot")).toHaveCount(1);
  await expect(await overviewList(page, "blocked")).toHaveText(["Towns→ Map"]);
});

test("a column called Status is the state column, unless one is called State", async ({
  board,
  page,
}) => {
  const type = select("Type", "bug", "todo");
  const status = select("Status", "open", "done");
  await openSheets(
    board,
    page,
    sheetOf("One", [text("Task"), type, status]),
    sheetOf("Two", [text("Task"), status, select("State", "new", "old")]),
  );
  const lanes = page.locator("#board .bhead .label");

  await page.getByRole("button", { name: "▦ board" }).click();
  await expect(lanes).toHaveText(["open", "done"]);
  await page.locator("#tabs button", { hasText: "Two" }).click();
  await page.getByRole("button", { name: "▦ board" }).click();
  await expect(lanes).toHaveText(["new", "old"]);
});

test("the graph follows a name two rows share to the first, as the table does", async ({
  board,
  page,
}) => {
  await openSheets(
    board,
    page,
    taskSheet(
      { id: "t1", state: "done", task: "Map" },
      { id: "t2", state: "doing", task: "Map" },
      { after: "Map", id: "t3", state: "backlog", task: "Towns" },
    ),
  );

  await expect(page.locator("#main tbody .refcell .dot")).toHaveCount(0);
  await page.getByRole("button", { name: "⋔ graph" }).click();
  await expect(page.locator("#graphwrap path")).toHaveCount(1);
  await expect(page.locator("#graphwrap path")).toHaveAttribute("stroke", "var(--line2)");
});

test("nothing reads 100% while a row is still open", async ({ board, page }) => {
  const rows = Array.from({ length: 250 }, (_, index) => ({
    id: `t${String(index)}`,
    state: index === 0 ? "doing" : "done",
    task: `Task ${String(index)}`,
  }));
  await openSheets(board, page, taskSheet(...rows));

  await expect(page.locator("#sub .rowcount", { hasText: "%" })).toHaveText("99% · 249/250");
  await page.getByRole("button", { name: "◧ overview" }).click();
  await expect(page.locator("#dash .overall .ring i")).toHaveText("99%");
  await expect(page.locator("#dash .scard .pct")).toHaveText("99%");
});

test("a card added on the board gets its name there", async ({ board, page }) => {
  await openSheets(board, page, taskSheet({ id: "t1", state: "doing", task: "Map" }));
  await page.getByRole("button", { name: "▦ board" }).click();
  const doing = page.locator("#board .bcol", { hasText: "doing" });

  await doing.locator(".add").click();
  await page.locator("#promptVal").fill("Towns");
  await page.keyboard.press("Enter");
  await expect(doing.locator(".card .title")).toHaveText(["Map", "Towns"]);

  // Cancelled, it leaves no nameless card behind.
  await doing.locator(".add").click();
  await page.locator("#promptCancel").click();
  await expect(doing.locator(".card")).toHaveCount(2);
  await expect
    .poll(async () => {
      const { sheets } = await readJson(board);
      return sheets[0]?.rows.at(-1);
    })
    .toMatchObject({ state: "doing", task: "Towns" });
});

// Contrast of the text against its own tint over the surface behind it, by the WCAG formula.
const contrastOf = async (pill: Locator): Promise<number> =>
  pill.evaluate((node) => {
    const canvas = document.createElement("canvas");
    const pen = canvas.getContext("2d");
    if (!pen) throw new Error("no canvas");
    const luminance = (...layers: readonly string[]): number => {
      for (const layer of layers) {
        pen.fillStyle = layer;
        pen.fillRect(0, 0, 1, 1);
      }
      const [red = 0, green = 0, blue = 0] = [...pen.getImageData(0, 0, 1, 1).data].map((byte) => {
        const part = byte / 255;
        return part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
    };
    const style = getComputedStyle(node);
    const surface = getComputedStyle(document.documentElement).getPropertyValue("--raised");
    const back = luminance(surface, style.backgroundColor);
    const front = luminance(surface, style.backgroundColor, style.color);
    return (Math.max(front, back) + 0.05) / (Math.min(front, back) + 0.05);
  });

const themes = ["light", "dark"] as const;
for (const theme of themes) {
  test(`a state can be read in the ${theme} theme`, async ({ board, page }) => {
    await page.emulateMedia({ colorScheme: theme });
    const states = ["needs you", "plan", "done", "doing", "blocked", "ugly", "weekend"];
    const rows = states.map((state, index) => ({ id: `t${String(index)}`, state, task: state }));
    await openSheets(
      board,
      page,
      sheetOf("Tasks", [text("Task"), select("State", ...states)], rows),
    );
    const pills = page.locator("#main tbody .pill");
    await expect(pills).toHaveCount(states.length);

    const all = await pills.all();
    const contrasts = await Promise.all(all.map(async (pill) => contrastOf(pill)));
    expect(Math.min(...contrasts)).toBeGreaterThanOrEqual(4.5);
  });
}
