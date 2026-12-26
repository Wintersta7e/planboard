import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import { expect } from "vitest";

import { createPlanboardServer } from "../src/http.js";
import { registerProject } from "../src/projects.js";
import { ensureBoardFile, formatJson } from "../src/store.js";
import type { ProjectEntry } from "../src/types.js";
import { BOARD_FILE, listenOnEphemeralPort, temporaryDirectory } from "./helpers.js";

const APP_HTML = "<!doctype html><title>planboard</title><main>board</main>";

interface Harness {
  dir: string;
  filePath: string;
  port: number;
  registryPath: string;
  url: string;
}

// The board is written from the template first, as launching the tool does: the server itself
// never creates one.
const startServer = async (): Promise<Harness> => {
  const directory = await temporaryDirectory();
  const filePath = path.join(directory, BOARD_FILE);
  const registryPath = path.join(directory, "registry", "projects.json");
  await ensureBoardFile({ filePath, projectName: "DemoGame" });
  await registerProject(filePath, registryPath);
  const server = createPlanboardServer({ appHtml: APP_HTML, filePath, registryPath });

  const running = await listenOnEphemeralPort(server);
  return { dir: directory, filePath, registryPath, ...running };
};

const expectMissingBoard = async (response: Response): Promise<void> => {
  expect(response.status).toBe(404);
  await expect(response.json()).resolves.toStrictEqual({ error: "board file is missing" });
};

const leftoverTemporaryFiles = async (directory: string): Promise<string[]> => {
  const names = await readdir(directory);
  return names.filter((name) => name.includes(".tmp"));
};

const putBoard = async (url: string, body: string): Promise<Response> =>
  fetch(`${url}/api/data`, {
    body,
    headers: { "Content-Type": "application/json" },
    method: "PUT",
  });

const putActiveProject = async (url: string, id: string): Promise<Response> =>
  fetch(`${url}/api/projects/active`, {
    body: JSON.stringify({ id }),
    headers: { "Content-Type": "application/json" },
    method: "PUT",
  });

const deleteProject = async (url: string, id: unknown): Promise<Response> =>
  fetch(`${url}/api/projects`, {
    body: JSON.stringify({ id }),
    headers: { "Content-Type": "application/json" },
    method: "DELETE",
  });

const sampleBoard = { project: "DemoGame", sheets: [], version: 1 };

// The board's resolved path and its bytes, as the server tags a revision.
const etagOf = (filePath: string, bytes: Buffer | string): string =>
  `"${createHash("sha256").update(realpathSync(filePath)).update("\0").update(bytes).digest("hex")}"`;

// A server whose board already holds the sample, plus that board's bytes to compare against.
const startServerWithBoard = async (): Promise<Harness & { before: Buffer }> => {
  const harness = await startServer();
  await putBoard(harness.url, JSON.stringify(sampleBoard));
  return { ...harness, before: await readFile(harness.filePath) };
};

// A server and a plain file beside its board, for paths that must name a directory.
const startServerWithPlainFile = async (): Promise<Harness & { plainFile: string }> => {
  const harness = await startServer();
  const plainFile = path.join(harness.dir, "not-a-dir");
  await writeFile(plainFile, "x", "utf8");
  return { ...harness, plainFile };
};

/**
Register a second board next to the launch one and return its entry.
*/
const secondProject = async (directory: string, registryPath: string): Promise<ProjectEntry> => {
  const boardPath = path.join(directory, "Second Game", BOARD_FILE);
  await mkdir(path.dirname(boardPath));
  await writeFile(boardPath, formatJson(sampleBoard), "utf8");
  return registerProject(boardPath, registryPath);
};

export {
  APP_HTML,
  deleteProject,
  etagOf,
  expectMissingBoard,
  leftoverTemporaryFiles,
  putActiveProject,
  putBoard,
  sampleBoard,
  secondProject,
  startServer,
  startServerWithBoard,
  startServerWithPlainFile,
};
export type { Harness };
