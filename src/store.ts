import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile, rename, writeFile } from "node:fs/promises";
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

export const formatJson = (data: unknown): string => `${JSON.stringify(data, null, 2)}\n`;

export const writeJsonAtomic = async (filePath: string, data: unknown): Promise<void> => {
  const tmpPath = `${filePath}.${String(process.pid)}.${randomUUID()}.tmp`;
  await writeFile(tmpPath, formatJson(data), { encoding: "utf8", flag: "wx" });
  await rename(tmpPath, filePath);
};

export const ensureBoardFile = async (store: BoardStore): Promise<boolean> => {
  if (existsSync(store.filePath)) {
    return false;
  }

  await writeJsonAtomic(store.filePath, defaultTemplate(store.projectName));
  return true;
};

export const readBoardText = async (store: BoardStore): Promise<BoardRead> => {
  const created = await ensureBoardFile(store);
  const text = await readFile(store.filePath, "utf8");
  return { created, text };
};

// Write via a temp file + rename, so a crash mid-save cannot leave a truncated
// board behind. This file is the only copy of the plan.
export const writeBoardTextAtomic = async (filePath: string, text: string): Promise<void> => {
  const data = parseJson(text); // throws on malformed input -> 400, file untouched
  await writeJsonAtomic(filePath, data);
};

export const resolveBoardPath = (cwd: string, fileName: string): string =>
  path.resolve(cwd, fileName);
