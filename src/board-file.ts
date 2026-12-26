import { lstat, stat, writeFile } from "node:fs/promises";
import path from "node:path";

import { formatJson, isErrorCode } from "./store.js";
import type { BoardFileState } from "./store.js";
import { defaultTemplate } from "./template.js";

const BOARD_FILE = "planboard.json";
// What the tool was called before. A board made then keeps its name: other programs, notes and
// version histories know it by that.
const FORMER_BOARD_FILE = "gameplan.json";

// Whatever has the name counts, a folder or a link that leads nowhere too: the caller then says
// what is wrong with it, where a new board beside it would hide that.
const isTaken = async (target: string): Promise<boolean> => {
  try {
    await lstat(target);
    return true;
  } catch {
    return false;
  }
};

/**
The path of a folder's board, there or yet to be made.
*/
const boardFileIn = async (directory: string): Promise<string> => {
  const current = path.join(directory, BOARD_FILE);
  const former = path.join(directory, FORMER_BOARD_FILE);
  return !(await isTaken(current)) && (await isTaken(former)) ? former : current;
};

/**
The board a command is for: the file it names, or else the board of the folder it runs in.
*/
const boardPathFor = async (cwd: string, fileName: string | undefined): Promise<string> =>
  fileName === undefined ? boardFileIn(cwd) : path.resolve(cwd, fileName);

type FileStatus = Awaited<ReturnType<typeof stat>>;

// ENOTDIR and ENAMETOOLONG say no such path can exist, the same as ENOENT. A refused stat() answers
// a named error: the system's message would hand the client raw errno text.
const statIfExists = async (targetPath: string): Promise<FileStatus | undefined> => {
  try {
    return await stat(targetPath);
  } catch (error) {
    if (isErrorCode(error, "ENOENT", "ENOTDIR", "ENAMETOOLONG")) {
      return undefined;
    }

    if (isErrorCode(error, "EACCES", "EPERM")) {
      throw new Error("dir is unreadable", { cause: error });
    }

    throw error;
  }
};

const createBoardIfMissing = async (
  filePath: string,
  projectName: string,
): Promise<BoardFileState> => {
  const existing = await statIfExists(filePath);
  if (existing !== undefined) {
    if (!existing.isFile()) {
      throw new Error(`${path.basename(filePath)} must be a file`);
    }

    return "existing";
  }

  try {
    await writeFile(filePath, formatJson(defaultTemplate(projectName)), {
      encoding: "utf8",
      flag: "wx",
    });
    return "created";
  } catch (error) {
    if (isErrorCode(error, "EEXIST")) {
      return "existing";
    }

    // The system's message names the board's full path; the reply carries a named error instead.
    if (isErrorCode(error, "EACCES", "EPERM")) {
      throw new Error("dir is not writable", { cause: error });
    }

    throw new Error(`could not create ${path.basename(filePath)}`, { cause: error });
  }
};

export { boardFileIn, boardPathFor, createBoardIfMissing, statIfExists };
