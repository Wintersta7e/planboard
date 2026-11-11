import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";

import { defaultTemplate } from "./template.js";

export interface BoardStore {
  filePath: string;
  projectName: string;
}

export interface BoardRead {
  /**
  The revision of the bytes read: a quoted sha256 of them, sent back as `If-Match` on a save.
  */
  etag: string;
  text: string;
}

/**
A save named a revision the board file no longer has: another tab saved, the file was edited on
disk, or the save was meant for a project that is no longer the open one.
*/
export class StaleBoardError extends Error {
  constructor() {
    super("board changed elsewhere");
  }
}

/**
The board file holds text that is not a board: it will not parse, or it parses to something
without a sheets array. Serving it would load an empty page that the next save writes over.
*/
export class InvalidBoardError extends Error {
  constructor() {
    super("board file is not valid");
  }
}

/**
The board file is not there. Only launching the tool creates one: a read never does, so a project
whose folder was deleted or moved stays gone instead of coming back as an empty template.
*/
export class MissingBoardError extends Error {
  constructor() {
    super("board file is missing");
  }
}

/**
JSON.parse after one leading byte-order mark, which Windows editors add and JSON.parse refuses.
*/
export const parseJsonText = (text: string): unknown =>
  JSON.parse(text.startsWith("\u{FEFF}") ? text.slice(1) : text) as unknown;

export const formatJson = (data: unknown): string => `${JSON.stringify(data, undefined, 2)}\n`;

const etagOf = (bytes: Uint8Array | string): string =>
  `"${createHash("sha256").update(bytes).digest("hex")}"`;

/**
The least a board can be and still load: an object with sheets. Structural on purpose -- column
types, row shapes, ids and version belong to the board, not to the store. This exists only to
stop a client replacing the plan with `null`, `[]` or `42` and losing it.
@internal Exported for the unit tests; the shipped entry reaches it through this module.
*/
export const isBoardShaped = (data: unknown): data is { sheets: unknown[] } =>
  typeof data === "object" &&
  data !== null &&
  !Array.isArray(data) &&
  "sheets" in data &&
  Array.isArray(data.sheets);

const writeTextAtomic = async (filePath: string, text: string): Promise<void> => {
  await mkdir(path.dirname(filePath), { recursive: true });
  const temporaryPath = `${filePath}.${String(process.pid)}.${randomUUID()}.tmp`;
  await writeFile(temporaryPath, text, { encoding: "utf8", flag: "wx" });
  await rename(temporaryPath, filePath);
};

/**
The board a file's text holds, or undefined when it holds anything else.
*/
export const parseBoard = (text: string): { sheets: unknown[] } | undefined => {
  try {
    const data = parseJsonText(text);
    return isBoardShaped(data) ? data : undefined;
  } catch {
    return;
  }
};

export const writeJsonAtomic = async (filePath: string, data: unknown): Promise<void> => {
  await writeTextAtomic(filePath, formatJson(data));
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

const isNoSuchPath = (error: unknown): boolean => {
  const { code } = error as NodeJS.ErrnoException;
  return code === "ENOENT" || code === "ENOTDIR";
};

export const readBoardText = async (filePath: string): Promise<BoardRead> => {
  let bytes: Buffer;
  try {
    bytes = await readFile(filePath);
  } catch (error) {
    throw isNoSuchPath(error) ? new MissingBoardError() : error;
  }

  const text = bytes.toString("utf8");
  if (parseBoard(text) === undefined) {
    throw new InvalidBoardError();
  }

  return { etag: etagOf(bytes), text };
};

// The revision on disk now, or undefined when there is no file to have one.
const currentEtag = async (filePath: string): Promise<string | undefined> => {
  try {
    return etagOf(await readFile(filePath));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return;
    }

    throw error;
  }
};

// One queue per file: a save's revision check and its write run with no other save in between.
// Each entry is the turn of the newest save: it settles, and never rejects, once that save is done.
const writeTurns = new Map<string, Promise<unknown>>();

const serializeByFile = async <T>(filePath: string, task: () => Promise<T>): Promise<T> => {
  const previous = writeTurns.get(filePath);
  const run = async (): Promise<T> => {
    await previous;
    return task();
  };
  const current = run();
  const turn = Promise.allSettled([current]);
  writeTurns.set(filePath, turn);
  try {
    return await current;
  } finally {
    if (writeTurns.get(filePath) === turn) {
      writeTurns.delete(filePath);
    }
  }
};

/**
Write via a temp file + rename, so a crash mid-save cannot leave a truncated board behind. This
file is the only copy of the plan.

With `ifMatch`, the write happens only while the file still holds that revision; otherwise it
throws StaleBoardError and touches nothing. Returns the revision of the bytes written.
*/
export const writeBoardTextAtomic = async (
  filePath: string,
  text: string,
  ifMatch?: string,
): Promise<string> => {
  const data = parseJsonText(text); // throws on malformed input -> 400, file untouched
  if (!isBoardShaped(data)) {
    throw new Error('board must be a JSON object with a "sheets" array');
  }

  const formatted = formatJson(data);
  return serializeByFile(filePath, async () => {
    if (ifMatch !== undefined && (await currentEtag(filePath)) !== ifMatch) {
      throw new StaleBoardError();
    }

    await writeTextAtomic(filePath, formatted);
    return etagOf(formatted);
  });
};

export const resolveBoardPath = (cwd: string, fileName: string): string =>
  path.resolve(cwd, fileName);
