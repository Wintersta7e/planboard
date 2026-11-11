import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { defaultTemplate } from "./template.js";

export interface BoardStore {
  filePath: string;
  projectName: string;
}

export interface BoardRead {
  /**
  The revision read: a quoted sha256 of the resolved board path and its bytes, sent back as
  `If-Match` on a save.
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
The filesystem refused the save. The board on disk is unchanged and no temp file is left; the
cause carries the system's message, which names local paths and stays out of any reply.
*/
export class SaveFailedError extends Error {
  constructor(cause: unknown) {
    super("could not save the board", { cause });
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

// The file is part of the revision, not only its bytes: a board copied to another folder, or two
// fresh boards from folders of the same name, hold the same bytes, and a save tagged for one must
// not pass the check of the other. `realFile` is the resolved path, the same on read and write.
const etagOf = (realFile: string, bytes: Uint8Array | string): string =>
  `"${createHash("sha256").update(realFile).update("\0").update(bytes).digest("hex")}"`;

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

// Windows refuses to replace a file that another process -- an editor, a virus scanner, or this
// server reading the board for the overview -- has open. The hold is brief, so the rename is
// tried again: eight tries, 635 ms of waiting at most.
const RENAME_RETRY_DELAYS_MS = [5, 10, 20, 40, 80, 160, 320];
const RETRYABLE_RENAME_CODES = new Set(["EACCES", "EBUSY", "EPERM"]);

const renameWithRetry = async (from: string, to: string): Promise<void> => {
  for (const wait of RENAME_RETRY_DELAYS_MS) {
    try {
      await rename(from, to);
      return;
    } catch (error) {
      if (!RETRYABLE_RENAME_CODES.has(String((error as NodeJS.ErrnoException).code))) {
        throw error;
      }
    }

    await delay(wait);
  }

  await rename(from, to);
};

const isNoSuchPath = (error: unknown): boolean => {
  const { code } = error as NodeJS.ErrnoException;
  return code === "ENOENT" || code === "ENOTDIR";
};

// The file a path names, through any symlink: renaming onto a link replaces the link with a plain
// file and leaves the file it named behind, stale. A path with nothing there yet stays as given.
const resolveWriteTarget = async (filePath: string): Promise<string> => {
  try {
    return await realpath(filePath);
  } catch (error) {
    if (isNoSuchPath(error)) {
      return filePath;
    }

    throw error;
  }
};

const writeTextAtomic = async (filePath: string, text: string): Promise<void> => {
  const target = await resolveWriteTarget(filePath);
  await mkdir(path.dirname(target), { recursive: true });
  const temporaryPath = `${target}.${String(process.pid)}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporaryPath, text, { encoding: "utf8", flag: "wx" });
    await renameWithRetry(temporaryPath, target);
  } catch (error) {
    await rm(temporaryPath, { force: true });
    throw error;
  }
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

export const readBoardText = async (filePath: string): Promise<BoardRead> => {
  let realFile: string;
  let bytes: Buffer;
  try {
    realFile = await realpath(filePath);
    bytes = await readFile(realFile);
  } catch (error) {
    throw isNoSuchPath(error) ? new MissingBoardError() : error;
  }

  const text = bytes.toString("utf8");
  if (parseBoard(text) === undefined) {
    throw new InvalidBoardError();
  }

  return { etag: etagOf(realFile, bytes), text };
};

// The revision on disk now, or undefined when there is no file to have one. `filePath` is resolved.
const currentEtag = async (filePath: string): Promise<string | undefined> => {
  try {
    return etagOf(filePath, await readFile(filePath));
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

/**
Run `task` once every earlier task queued for the same file in this process has settled, so a
read-modify-write of that file cannot interleave with another. Other processes are not held back.
*/
export const serializeByFile = async <T>(filePath: string, task: () => Promise<T>): Promise<T> => {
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
throws StaleBoardError and touches nothing. Any filesystem failure throws SaveFailedError.
Returns the revision of the bytes written.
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
  try {
    // Queued by the file itself, so a save through a symlink waits behind one to its target.
    const target = await resolveWriteTarget(filePath);
    return await serializeByFile(target, async () => {
      if (ifMatch !== undefined && (await currentEtag(target)) !== ifMatch) {
        throw new StaleBoardError();
      }

      await writeTextAtomic(target, formatted);
      // A board written for the first time resolves only now that it exists.
      return etagOf(await realpath(target), formatted);
    });
  } catch (error) {
    throw error instanceof StaleBoardError ? error : new SaveFailedError(error);
  }
};

export const resolveBoardPath = (cwd: string, fileName: string): string =>
  path.resolve(cwd, fileName);
