import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import * as path from "node:path";

import { defaultTemplate } from "./template.js";

export interface BoardStore {
  filePath: string;
  projectName: string;
}

export interface BoardRead {
  created: boolean;
  text: string;
}

const parseJson = (text: string): unknown => JSON.parse(text) as unknown;

export const formatJson = (data: unknown): string => `${JSON.stringify(data, undefined, 2)}\n`;

/**
The least a board can be and still load: an object with sheets. Structural on purpose -- column
types, row shapes, ids and version belong to the board, not to the store. This exists only to
stop a client replacing the plan with `null`, `[]` or `42` and losing it.
@internal Exported for the unit tests; the shipped entry reaches it through this module.
*/
export const isBoardShaped = (data: unknown): boolean =>
  typeof data === "object" &&
  data !== null &&
  !Array.isArray(data) &&
  "sheets" in data &&
  Array.isArray(data.sheets);

export const writeJsonAtomic = async (filePath: string, data: unknown): Promise<void> => {
  await mkdir(path.dirname(filePath), { recursive: true });
  const temporaryPath = `${filePath}.${String(process.pid)}.${randomUUID()}.tmp`;
  await writeFile(temporaryPath, formatJson(data), { encoding: "utf8", flag: "wx" });
  await rename(temporaryPath, filePath);
};

/**
Whether a call found the board file already there or had to write it from the template.
*/
export type BoardFileState = "created" | "existing";

export const ensureBoardFile = async (store: BoardStore): Promise<BoardFileState> => {
  if (existsSync(store.filePath)) {
    return "existing";
  }

  await writeJsonAtomic(store.filePath, defaultTemplate(store.projectName));
  return "created";
};

export const readBoardText = async (store: BoardStore): Promise<BoardRead> => {
  const state = await ensureBoardFile(store);
  const text = await readFile(store.filePath, "utf8");
  return { created: state === "created", text };
};

// Write via a temp file + rename, so a crash mid-save cannot leave a truncated
// board behind. This file is the only copy of the plan.
export const writeBoardTextAtomic = async (filePath: string, text: string): Promise<void> => {
  const data = parseJson(text); // throws on malformed input -> 400, file untouched
  if (!isBoardShaped(data)) {
    throw new Error('board must be a JSON object with a "sheets" array');
  }

  await writeJsonAtomic(filePath, data);
};

export const resolveBoardPath = (cwd: string, fileName: string): string =>
  path.resolve(cwd, fileName);
