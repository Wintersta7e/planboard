import { existsSync } from "node:fs";
import { lstat, stat } from "node:fs/promises";

import { boardPathFor } from "./board-file.js";
import { StartupError } from "./ports.js";
import { firstReadableBoard } from "./project-list.js";

// A path that is missing or cannot be looked at is left to the board code, as before.
const isFolder = async (target: string): Promise<boolean> => {
  try {
    const found = await stat(target);
    return found.isDirectory();
  } catch {
    return false;
  }
};

const isLink = async (target: string): Promise<boolean> => {
  try {
    const found = await lstat(target);
    return found.isSymbolicLink();
  } catch {
    return false;
  }
};

interface Launch {
  readonly cwd: string;
  readonly fileName: string | undefined;
  /**
  True for a start on the list of projects instead of on the board of a folder.
  */
  readonly projects: boolean;
  readonly registryPath: string;
}

// The board to start with. With --projects that is any one on the list: the page opens on the
// overview, which leads to all of them.
const boardToStart = async ({ cwd, fileName, projects, registryPath }: Launch): Promise<string> => {
  if (!projects) return boardPathFor(cwd, fileName);
  const listed = await firstReadableBoard(registryPath);
  if (listed === undefined) {
    throw new StartupError("no projects on the list yet; start planboard in a project's folder");
  }

  return listed;
};

const assertStartable = async (filePath: string): Promise<void> => {
  // A folder would be served as a board that answers every read with EISDIR.
  if (await isFolder(filePath)) {
    throw new StartupError("--file must name a file, not a folder");
  }

  // The plan is on a drive or share that is not there right now. A new board would replace the
  // link, and the plan would be left behind once the drive is back.
  if (!existsSync(filePath) && (await isLink(filePath))) {
    throw new StartupError(`${filePath} is a link to a file that cannot be found`);
  }
};

/**
The path of the board a start is for, refused when it cannot be one.
*/
const launchBoard = async (launch: Launch): Promise<string> => {
  const filePath = await boardToStart(launch);
  await assertStartable(filePath);
  return filePath;
};

export { launchBoard };
