import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import { test as base, expect, type Page } from "@playwright/test";

import type { GameplanFile, Row } from "../src/types.js";

/**
One test's own server: its address, the board file it serves, and that file's bytes.
*/
export interface Board {
  url: string;
  file: string;
  readBoard(): Promise<string>;
}

const BIN = fileURLToPath(new URL("../bin/gameplan.js", import.meta.url));
const READY_TIMEOUT_MS = 15_000;
// The port the user's own gameplan runs on. A test server there would block it.
const RESERVED_PORT = 7777;

const listenOnAnyPort = (): Promise<number> =>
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
const waitUntilReady = (child: ChildProcess, url: string): Promise<void> =>
  new Promise((resolve, reject) => {
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      reject(new Error(`gameplan did not start within ${String(READY_TIMEOUT_MS)} ms: ${stderr}`));
    }, READY_TIMEOUT_MS);
    child.stdout?.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
      if (!stdout.includes(`gameplan  ${url}\n`)) {
        return;
      }

      clearTimeout(timer);
      resolve();
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });
    child.once("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`gameplan exited with ${String(code)} before it was ready: ${stderr}`));
    });
  });

const stop = async (child: ChildProcess): Promise<void> => {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = once(child, "exit");
  child.kill("SIGTERM");
  await exited;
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

export const test = base.extend<{ board: Board }>({
  board: async ({ page }, use) => {
    const errors = watchPageErrors(page);
    const directory = await mkdtemp(path.join(tmpdir(), "gameplan-e2e-"));
    const file = path.join(directory, "gameplan.json");
    const port = await freePort();
    const url = `http://127.0.0.1:${String(port)}`;
    // The registry lives under these; pointing all three into the temp dir keeps the user's
    // real project list out of reach on every platform.
    const child = spawn(
      process.execPath,
      [BIN, "--no-open", "--port", String(port), "--file", file],
      {
        cwd: directory,
        env: {
          ...process.env,
          APPDATA: path.join(directory, "appdata"),
          HOME: path.join(directory, "home"),
          XDG_CONFIG_HOME: path.join(directory, "config"),
        },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    try {
      await waitUntilReady(child, url);
      await use({ file, readBoard: () => readFile(file, "utf8"), url });
      expect(errors, "the page reported errors").toEqual([]);
    } finally {
      await stop(child);
      await rm(directory, { force: true, recursive: true });
    }
  },
});

/**
The served board, parsed.
*/
export const readJson = async (board: Board): Promise<GameplanFile> =>
  JSON.parse(await board.readBoard()) as GameplanFile;

/**
Gives the named sheets these rows, written the way the server writes a board (two-space JSON
and a final newline). Call it before `page.goto`: the page reads the board when it loads.
*/
export const seedRows = async (board: Board, rows: Record<string, Row[]>): Promise<void> => {
  const data = await readJson(board);
  for (const sheet of data.sheets) sheet.rows = rows[sheet.id] ?? [];
  await writeFile(board.file, `${JSON.stringify(data, undefined, 2)}\n`);
};

/**
Waits until the page's debounced save has reached the server.
*/
export const saved = (page: Page): Promise<void> =>
  expect(page.locator("#saved")).toHaveText("saved");

export { expect } from "@playwright/test";
