import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";

import { test as base, expect } from "@playwright/test";
import type { Locator, Page } from "@playwright/test";

import type { CellType, Column, PlanboardFile, Row, Sheet } from "../src/types.js";
import {
  checked,
  isNumber,
  isRecord,
  isString,
  listOf,
  optional,
  parseChecked,
  shapeOf,
} from "../test/shapes.js";
import { countPageRuns } from "./page-counts.js";

/**
One test's own server: its address, the board file it serves, and that file's bytes.
*/
interface Board {
  readonly url: string;
  readonly file: string;
  readonly readBoard: () => Promise<string>;
}

const BIN = path.join(import.meta.dirname, "..", "bin", "planboard.js");
const READY_TIMEOUT_MS = 15_000;
// The port the user's own planboard runs on. A test server there would block it.
const RESERVED_PORT = 7777;
// How many starts may lose their port to another process before the failure is reported.
const MAX_START_ATTEMPTS = 5;

const listenOnAnyPort = async (): Promise<number> =>
  new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();
      const port = typeof address === "object" && address !== null ? address.port : 0;
      probe.close(() => {
        resolve(port);
      });
    });
  });

const freePort = async (): Promise<number> => {
  let port: number;
  do {
    port = await listenOnAnyPort();
  } while (port === 0 || port === RESERVED_PORT);
  return port;
};

// Resolves once the server has printed its address, which it does only after the board file
// exists and the project is registered -- listening alone is not ready.
const waitUntilReady = async (child: ChildProcess, url: string): Promise<void> =>
  new Promise((resolve, reject) => {
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      reject(new Error(`planboard did not start within ${String(READY_TIMEOUT_MS)} ms: ${stderr}`));
    }, READY_TIMEOUT_MS);
    child.stdout?.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
      if (!stdout.includes(`planboard  ${url}\n`)) {
        return;
      }

      clearTimeout(timer);
      resolve();
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });
    // "close", not "exit": it fires once stderr is drained, so the reason is in the message.
    child.once("close", (code) => {
      clearTimeout(timer);
      reject(new Error(`planboard exited with ${String(code)} before it was ready: ${stderr}`));
    });
  });

const stop = async (child: ChildProcess): Promise<void> => {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = once(child, "exit");
  child.kill("SIGTERM");
  await exited;
};

/**
A running planboard and the address it serves.
*/
interface Started {
  child: ChildProcess;
  url: string;
}

const spawnPlanboard = (directory: string, file: string, port: number): ChildProcess =>
  // The registry lives under these; pointing all three into the temp dir keeps the user's
  // real project list out of reach on every platform.
  spawn(process.execPath, [BIN, "--no-open", "--port", String(port), "--file", file], {
    cwd: directory,
    env: {
      ...process.env,
      APPDATA: path.join(directory, "appdata"),
      HOME: path.join(directory, "home"),
      XDG_CONFIG_HOME: path.join(directory, "config"),
    },
    stdio: ["ignore", "pipe", "pipe"],
  });

/**
Starts a planboard serving `file`, on a port taken from `nextPort`.

A picked port is free only until the probe closes; another process can bind it before the server
does. The CLI cannot bind port 0 and report the port it got, so a start that loses that race is
retried on a fresh port, a bounded number of times.
*/
const startPlanboard = async (
  directory: string,
  file: string,
  nextPort: () => Promise<number> = freePort,
): Promise<Started> => {
  for (let attempt = 1; ; attempt += 1) {
    const port = await nextPort();
    const url = `http://127.0.0.1:${String(port)}`;
    const child = spawnPlanboard(directory, file, port);
    try {
      await waitUntilReady(child, url);
      return { child, url };
    } catch (error) {
      await stop(child);
      // The CLI's one-line report for a taken --port.
      const hasLostThePort =
        error instanceof Error && error.message.includes(`port ${String(port)} is already in use`);
      if (!hasLostThePort || attempt >= MAX_START_ATTEMPTS) throw error;
    }
  }
};

// Collects everything the page reports as broken. Read in the board fixture's teardown, so any
// uncaught exception or console.error fails the test that caused it.
const watchPageErrors = (page: Page): string[] => {
  const errors: string[] = [];
  page.on("pageerror", (error) => {
    errors.push(`pageerror: ${error.message}`);
  });
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(`console.error: ${message.text()}`);
  });
  return errors;
};

const test = base.extend<{ board: Board }>({
  board: async ({ page }, use) => {
    const errors = watchPageErrors(page);
    const directory = await mkdtemp(path.join(tmpdir(), "planboard-e2e-"));
    const file = path.join(directory, "planboard.json");
    try {
      const { child, url } = await startPlanboard(directory, file);
      try {
        const readBoard = async (): Promise<string> => readFile(file, "utf8");
        await use({ file, readBoard, url });
        expect(errors, "the page reported errors").toEqual([]);
      } finally {
        await stop(child);
      }
    } finally {
      await rm(directory, { force: true, recursive: true });
    }
  },
  context: async ({ context }, use) => {
    const tabs: (() => Promise<void>)[] = [];
    context.on("page", (page) => {
      tabs.push(countPageRuns(page));
    });
    await use(context);
    await Promise.all(tabs.map(async (leaveCounts) => leaveCounts()));
  },
});

const CELL_TYPES: ReadonlySet<unknown> = new Set<CellType>([
  "check",
  "number",
  "ref",
  "select",
  "text",
]);

const isCellType = (value: unknown): value is CellType => CELL_TYPES.has(value);

const isColumn = shapeOf<Column>({
  id: isString,
  name: isString,
  options: optional(listOf(isString)),
  ref: optional(isString),
  type: isCellType,
  w: optional(isNumber),
});

const isCell = (value: unknown): value is Row[string] =>
  value === undefined || value === null || ["boolean", "number", "string"].includes(typeof value);

const isRow = (value: unknown): value is Row =>
  isRecord(value) && isString(value["id"]) && Object.values(value).every((cell) => isCell(cell));

const isSheet = shapeOf<Sheet>({
  columns: listOf(isColumn),
  id: isString,
  name: isString,
  rows: listOf(isRow),
});

const isBoard = shapeOf<PlanboardFile>({
  project: isString,
  sheets: listOf(isSheet),
  version: (value) => value === 1,
});

/**
The served board, parsed.
*/
const readJson = async (board: Board): Promise<PlanboardFile> =>
  parseChecked(await board.readBoard(), isBoard, "a board");

/**
Gives the named sheets these rows, written the way the server writes a board (two-space JSON
and a final newline). Call it before `page.goto`: the page reads the board when it loads.
*/
const seedRows = async (
  board: Board,
  rows: Readonly<Record<string, readonly Row[]>>,
): Promise<void> => {
  const data = await readJson(board);
  for (const sheet of data.sheets) sheet.rows = [...(rows[sheet.id] ?? [])];
  await writeFile(board.file, `${JSON.stringify(data, undefined, 2)}\n`);
};

/**
Columns and a sheet by name alone: each one's id is its name in lower case.
*/
const text = (name: string): Column => {
  const type = "text";
  return { id: name.toLowerCase(), name, type };
};
const number = (name: string): Column => ({ ...text(name), type: "number" });
const select = (name: string, ...options: readonly string[]): Column => ({
  ...text(name),
  options: [...options],
  type: "select",
});
const link = (name: string, target: string): Column => ({
  ...text(name),
  ref: target,
  type: "ref",
});
const sheetOf = (
  name: string,
  someColumns: readonly Column[],
  someRows: readonly Row[] = [],
): Sheet => {
  const columns = [...someColumns];
  const id = name.toLowerCase();
  const rows = [...someRows];
  return { columns, id, name, rows };
};

/**
Replaces the whole board file with these sheets, as another program would.
*/
const writeSheets = async (board: Board, ...sheets: readonly Sheet[]): Promise<void> => {
  const data: PlanboardFile = { project: "test", sheets: [...sheets], version: 1 };
  await writeFile(board.file, `${JSON.stringify(data, undefined, 2)}\n`);
};

/**
Opens the board in its table: one with a task list opens on that list's cards.
*/
const openTable = async (page: Page, board: Board): Promise<void> => {
  await page.goto(board.url);
  await page.locator("#views button", { hasText: "table" }).click();
};

/**
Opens the board in a tab whose clock only the test runs. A refused request is logged by the browser,
so tests that provoke one use a tab of their own rather than the fixture's page.
*/
const openTab = async (page: Page, board: Board): Promise<Page> => {
  const tab = await page.context().newPage();
  await tab.clock.install();
  await tab.goto(board.url);
  return tab;
};

/**
Adds a folder as a project, the way another tab would, and returns the project's id.
*/
const registerFolder = async (page: Page, board: Board, directory: string): Promise<string> => {
  const added = await page.request.post(`${board.url}/api/projects`, { data: { dir: directory } });
  return checked(await added.json(), shapeOf<{ id: string }>({ id: isString }), "a project").id;
};

/**
The id of the project the server has open.
*/
const activeId = async (page: Page, board: Board): Promise<string> => {
  const list = await page.request.get(`${board.url}/api/projects`);
  const isList = shapeOf<{ activeId: string }>({ activeId: isString });
  return checked(await list.json(), isList, "a project list").activeId;
};

/**
The input, list or box of one table cell.
*/
const field = (page: Page, rowId: string, colId: string): Locator =>
  page
    .locator(`#main tbody tr[data-row-id="${rowId}"] td[data-col-id="${colId}"]`)
    .locator("input, select, textarea");

/**
Lets the page run what it put off until after the input event at hand.
*/
const settled = async (page: Page): Promise<void> =>
  page.evaluate(
    async () =>
      new Promise((resolve) => {
        setTimeout(resolve, 0);
      }),
  );

/**
Waits until the page's debounced save has reached the server.
*/
/**
The question the page asks before it goes on, and its answers.
*/
const question = (page: Page): Locator => page.locator("#sureDlg");
const answer = async (page: Page, name: string): Promise<void> =>
  question(page).getByRole("button", { exact: true, name }).click();

const saved = async (page: Page): Promise<void> =>
  expect(page.locator("#saved")).toHaveText("saved");

export {
  activeId,
  answer,
  field,
  freePort,
  isBoard,
  link,
  number,
  openTab,
  openTable,
  question,
  readJson,
  registerFolder,
  saved,
  seedRows,
  select,
  settled,
  sheetOf,
  startPlanboard,
  stop,
  test,
  text,
  watchPageErrors,
  writeSheets,
};
export type { Board };
export { expect } from "@playwright/test";
