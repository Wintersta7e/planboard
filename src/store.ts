import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { chmod, mkdir, readFile, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { defaultTemplate } from "./template.js";

interface BoardStore {
  readonly filePath: string;
  readonly projectName: string;
}

interface BoardRead {
  /**
  The revision read: a quoted sha256 of the resolved board path and its bytes, sent back as
  `If-Match` on a save.
  */
  readonly etag: string;
  readonly text: string;
}

/**
A save named a revision the board file no longer has: another tab saved, the file was edited on
disk, or the save was meant for a project that is no longer the open one.
*/
class StaleBoardError extends Error {
  public override name = "StaleBoardError";

  public constructor() {
    super("board changed elsewhere");
  }
}

/**
The filesystem refused the save. The board on disk is unchanged and no temp file is left; the
cause carries the system's message, which names local paths and stays out of any reply.
*/
class SaveFailedError extends Error {
  public override name = "SaveFailedError";

  public constructor(cause: unknown) {
    super("could not save the board", { cause });
  }
}

/**
The board file holds text that is not a board: it will not parse, or it parses to something
without a sheets array. Serving it would load an empty page that the next save writes over.
*/
class InvalidBoardError extends Error {
  public override name = "InvalidBoardError";

  public constructor() {
    super("board file is not valid");
  }
}

/**
The board file is not there. Only launching the tool creates one: a read never does, so a project
whose folder was deleted or moved stays gone instead of coming back as an empty template.
*/
class MissingBoardError extends Error {
  public override name = "MissingBoardError";

  public constructor() {
    super("board file is missing");
  }
}

/**
JSON.parse after one leading byte-order mark, which Windows editors add and JSON.parse refuses.
*/
const parseJsonText = (text: string): unknown =>
  JSON.parse(text.startsWith("\u{FEFF}") ? text.slice(1) : text) as unknown;

const formatJson = (data: unknown): string => `${JSON.stringify(data, undefined, 2)}\n`;

// The file is part of the revision, not only its bytes: a board copied to another folder, or two
// fresh boards from folders of the same name, hold the same bytes, and a save tagged for one must
// not pass the check of the other. `realFile` is the resolved path, the same on read and write.
const etagOf = (realFile: string, bytes: Buffer | string): string =>
  `"${createHash("sha256").update(realFile).update("\0").update(bytes).digest("hex")}"`;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
The least a board can be and still load: an object with sheets. Structural on purpose -- column
types, row shapes, ids and version belong to the board, not to the store. This exists only to
stop a client replacing the plan with `null`, `[]` or `42` and losing it.
*/
const isBoardShaped = (data: unknown): data is { sheets: unknown[] } =>
  isRecord(data) && Array.isArray(data["sheets"]);

/**
Whether a failed call carries one of these system error codes.
*/
const isErrorCode = (error: unknown, ...codes: readonly string[]): boolean =>
  error instanceof Error &&
  "code" in error &&
  typeof error.code === "string" &&
  codes.includes(error.code);

// Windows refuses to read or replace a file that another process -- an editor, a virus scanner, or
// this server reading the board for the overview -- has open. The hold is brief, so the call is
// tried again: eight tries, 635 ms of waiting at most.
const FIRST_RETRY_DELAY_MS = 5;
const LAST_RETRY_DELAY_MS = 320;

const retryAfter = async <T>(attempt: () => Promise<T>, wait: number): Promise<T> => {
  if (wait > LAST_RETRY_DELAY_MS) {
    return attempt();
  }

  try {
    return await attempt();
  } catch (error) {
    if (!isErrorCode(error, "EACCES", "EBUSY", "EPERM")) {
      throw error;
    }
  }

  await delay(wait);
  return retryAfter(attempt, wait * 2);
};

/**
Run `attempt` until the file it needs is free, or throw its last error once waiting has not helped.
*/
const retryWhileHeld = async <T>(attempt: () => Promise<T>): Promise<T> =>
  retryAfter(attempt, FIRST_RETRY_DELAY_MS);

/**
Whether a failed call says there is no such file, rather than that it could not be reached.
*/
const isNoSuchPath = (error: unknown): boolean => isErrorCode(error, "ENOENT", "ENOTDIR");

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

// The nine permission bits are the lowest of a file's mode; those above them say what kind of file
// it is and how it runs.
const PERMISSIONS_END = 0o1000;

// The permissions a new version of the file must keep, or undefined when there is no file yet.
const permissionsOf = async (filePath: string): Promise<number | undefined> => {
  try {
    const { mode } = await stat(filePath);
    return mode % PERMISSIONS_END;
  } catch (error) {
    if (isNoSuchPath(error)) {
      return undefined;
    }

    throw error;
  }
};

// The umask narrows the mode a file is created with, so a group-writable board needs this too. A
// file system without permissions may refuse it; the file is then narrower, never wider, than the
// one it replaces, which is no reason to lose the save.
const widenTo = async (filePath: string, permissions: number): Promise<void> => {
  try {
    await chmod(filePath, permissions);
  } catch {
    // Kept as created.
  }
};

// `beforeReplace` runs right before every try to replace the file, and stops the write by throwing.
const writeTextAtomic = async (
  filePath: string,
  text: string,
  beforeReplace?: () => Promise<void>,
): Promise<void> => {
  const target = await resolveWriteTarget(filePath);
  await mkdir(path.dirname(target), { recursive: true });
  const permissions = await permissionsOf(target);
  const temporaryPath = `${target}.${String(process.pid)}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporaryPath, text, { encoding: "utf8", flag: "wx", mode: permissions });
    if (permissions !== undefined) {
      await widenTo(temporaryPath, permissions);
    }

    await retryWhileHeld(async () => {
      await beforeReplace?.();
      await rename(temporaryPath, target);
    });
  } catch (error) {
    await rm(temporaryPath, { force: true });
    throw error;
  }
};

// Bytes that are not UTF-8 -- a board saved in an older Windows encoding -- must not decode to
// replacement characters: the next save would write those over the user's text. The byte-order mark
// stays in the text, so a board is served with the bytes it has on disk.
const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

/**
The board a file's bytes hold and the text they spell, or undefined when they hold anything else.
*/
const parseBoard = (bytes: Buffer): { sheets: unknown[]; text: string } | undefined => {
  try {
    const text = utf8.decode(bytes);
    const data = parseJsonText(text);
    return isBoardShaped(data) ? { sheets: data.sheets, text } : undefined;
  } catch {
    // Bytes that are not UTF-8, or text that is not JSON: no board.
    return undefined;
  }
};

const writeJsonAtomic = async (filePath: string, data: unknown): Promise<void> => {
  await writeTextAtomic(filePath, formatJson(data));
};

/**
Whether a call found the board file already there or had to write it from the template.
*/
type BoardFileState = "created" | "existing";

const ensureBoardFile = async (store: BoardStore): Promise<BoardFileState> => {
  if (existsSync(store.filePath)) {
    return "existing";
  }

  await writeJsonAtomic(store.filePath, defaultTemplate(store.projectName));
  return "created";
};

// The board file's bytes and their revision now.
const readRevision = async (filePath: string): Promise<{ bytes: Buffer; etag: string }> => {
  try {
    const realFile = await realpath(filePath);
    const bytes = await readFile(realFile);
    return { bytes, etag: etagOf(realFile, bytes) };
  } catch (error) {
    throw isNoSuchPath(error) ? new MissingBoardError() : error;
  }
};

const readBoardText = async (filePath: string): Promise<BoardRead> => {
  const { bytes, etag } = await retryWhileHeld(async () => readRevision(filePath));
  const board = parseBoard(bytes);
  if (board === undefined) {
    throw new InvalidBoardError();
  }

  return { etag, text: board.text };
};

// One queue per file: a save's revision check and its write run with no other save in between.
// Each entry is the turn of the newest save: it settles, and never rejects, once that save is done.
const writeTurns = new Map<string, Promise<unknown>>();

/**
Run `task` once every earlier task queued for the same file in this process has settled, so a
read-modify-write of that file cannot interleave with another. Other processes are not held back.
*/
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
throws StaleBoardError, or MissingBoardError when the file is gone, and touches nothing. Any
filesystem failure throws SaveFailedError. Returns the revision of the bytes written.
*/
const writeBoardTextAtomic = async (
  filePath: string,
  text: string,
  ifMatch?: string,
): Promise<string> => {
  // Throws on malformed input -> 400, file untouched
  const data = parseJsonText(text);
  if (!isBoardShaped(data)) {
    throw new Error('board must be a JSON object with a "sheets" array');
  }

  const formatted = formatJson(data);
  try {
    // Queued by the file itself, so a save through a symlink waits behind one to its target.
    const target = await resolveWriteTarget(filePath);
    return await serializeByFile(target, async () => {
      const checkRevision = async (): Promise<void> => {
        if (ifMatch === undefined) {
          return;
        }

        const { etag } = await readRevision(target);
        if (etag !== ifMatch) {
          throw new StaleBoardError();
        }
      };

      // Asked before anything is written, so a deleted folder is not made again, and once more at
      // every try to replace the file: whoever holds it open may be about to change it.
      await retryWhileHeld(checkRevision);
      await writeTextAtomic(target, formatted, checkRevision);
      // A board written for the first time resolves only now that it exists.
      return etagOf(await realpath(target), formatted);
    });
  } catch (error) {
    const isAnswer = error instanceof StaleBoardError || error instanceof MissingBoardError;
    throw isAnswer ? error : new SaveFailedError(error);
  }
};

const resolveBoardPath = (cwd: string, fileName: string): string => path.resolve(cwd, fileName);

export {
  ensureBoardFile,
  formatJson,
  InvalidBoardError,
  isErrorCode,
  isNoSuchPath,
  isRecord,
  MissingBoardError,
  parseBoard,
  parseJsonText,
  readBoardText,
  resolveBoardPath,
  retryWhileHeld,
  SaveFailedError,
  serializeByFile,
  StaleBoardError,
  writeBoardTextAtomic,
  writeJsonAtomic,
};
/**
@internal Exported for the unit tests; the shipped entry reaches them through this module.
*/
export { isBoardShaped };
export type { BoardFileState, BoardRead };
