import { readdir, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import type { ActiveProject } from "./project-list.js";
import { isErrorCode, isRecord } from "./store.js";
import type { BrowseDirectory, BrowseResponse, BrowseRoot } from "./types.js";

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

const isDirectoryPath = async (target: string): Promise<boolean> => {
  try {
    const info = await stat(target);
    return info.isDirectory();
  } catch {
    // A missing, empty or inaccessible drive or folder is nowhere to start or to jump to.
    return false;
  }
};

// Where the folder picker starts: the folder of the open board, or the nearest one above it that
// still exists -- the picker is how a user finds a project whose folder was moved. A drive that is
// gone has no such folder, so the picker then starts at home.
const nearestDirectory = async (directory: string): Promise<string> => {
  if (await isDirectoryPath(directory)) {
    return directory;
  }

  const parent = path.dirname(directory);
  return parent === directory ? os.homedir() : nearestDirectory(parent);
};

const readBrowseTarget = async (requestUrl: string, active: ActiveProject): Promise<string> => {
  if (!requestUrl.includes("?")) {
    return nearestDirectory(path.dirname(active.filePath));
  }

  const browseUrl = new URL(requestUrl, "http://127.0.0.1");
  const directoryValues = browseUrl.searchParams.getAll("dir");
  if (directoryValues.length === 0) {
    throw new Error("dir must be provided");
  }

  if (directoryValues.length !== 1) {
    throw new Error("dir must be a single string");
  }

  const directoryValue = directoryValues.join("");
  if (directoryValue.length === 0) {
    throw new Error("dir must be a non-empty string");
  }

  if (directoryValue.includes("\0")) {
    throw new Error("dir must not contain NUL bytes");
  }

  const directory = path.resolve(directoryValue);
  const target = await statIfExists(directory);
  if (target?.isDirectory() !== true) {
    throw new Error("dir must be an existing directory");
  }

  return directory;
};

const hasBoardFile = async (directory: string): Promise<boolean> => {
  try {
    const board = await stat(path.join(directory, "planboard.json"));
    return board.isFile();
  } catch {
    return false;
  }
};

const readBrowseEntry = async (
  directory: string,
  name: string,
): Promise<BrowseDirectory | undefined> => {
  const entryPath = path.join(directory, name);
  try {
    const entry = await stat(entryPath);
    if (!entry.isDirectory()) {
      return undefined;
    }
  } catch {
    return undefined;
  }

  const hasBoard = await hasBoardFile(entryPath);
  return { hasBoard, name, path: entryPath };
};

const compareBrowseEntries = (
  left: Readonly<BrowseDirectory>,
  right: Readonly<BrowseDirectory>,
): number =>
  left.name.toLowerCase().localeCompare(right.name.toLowerCase()) ||
  left.name.localeCompare(right.name);

const readBrowseEntries = async (directory: string): Promise<BrowseDirectory[]> => {
  let names: string[];
  try {
    names = await readdir(directory);
  } catch (error) {
    if (isErrorCode(error, "EACCES", "EPERM")) {
      throw new Error("dir is unreadable", { cause: error });
    }

    throw error;
  }

  const entries = await Promise.all(names.map(async (name) => readBrowseEntry(directory, name)));
  const directories = entries.filter((entry): entry is BrowseDirectory => entry !== undefined);
  directories.sort(compareBrowseEntries);
  return directories;
};

/**
Quick-jump targets for the folder picker: the drives on Windows, root and home elsewhere.

The platform and the existence check are arguments rather than read from `process` and `fs` here,
because the drive scan can never execute on the machine that tests it. Exported for that reason.
*/
const browseRootsFor = async (
  platform: NodeJS.Platform,
  isDirectory: (target: string) => Promise<boolean> = isDirectoryPath,
  homedir: string = os.homedir(),
): Promise<BrowseRoot[]> => {
  if (platform !== "win32") {
    return [
      { name: "/", path: "/" },
      { name: "~", path: homedir },
    ];
  }

  // Asked all at once, so drives that are slow to answer are waited for together, not in turn.
  const drives = Array.from("ABCDEFGHIJKLMNOPQRSTUVWXYZ", (letter) => `${letter}:\\`);
  const found = await Promise.all(drives.map(async (drive) => isDirectory(drive)));
  return drives
    .filter((_, index) => found[index] === true)
    .map((drive) => ({ name: drive, path: drive }));
};

const readBrowseRoots = async (): Promise<BrowseRoot[]> => browseRootsFor(process.platform);

const readBrowseResponse = async (
  requestUrl: string,
  active: ActiveProject,
): Promise<BrowseResponse> => {
  const directory = await readBrowseTarget(requestUrl, active);
  const { root } = path.parse(directory);
  return {
    dirs: await readBrowseEntries(directory),
    // eslint-disable-next-line unicorn/no-null -- JSON wire value: the browse reply must carry "parent": null at a root (C1)
    parent: directory === root ? null : path.dirname(directory),
    path: directory,
    roots: await readBrowseRoots(),
    sep: path.sep,
  };
};

const readProjectDirectory = async (body: unknown): Promise<string> => {
  const directoryValue = isRecord(body) ? body["dir"] : undefined;
  if (typeof directoryValue !== "string" || directoryValue.length === 0) {
    throw new Error("dir must be a non-empty string");
  }

  if (directoryValue.includes("\0")) {
    throw new Error("dir must not contain NUL bytes");
  }

  const directory = path.resolve(directoryValue);
  const directoryStat = await statIfExists(directory);
  if (directoryStat?.isDirectory() !== true) {
    throw new Error("dir must be an existing directory");
  }

  return directory;
};

export { readBrowseResponse, readProjectDirectory, statIfExists };
/**
@internal Exported for the unit tests; the server reaches them through readBrowseResponse.
*/
export { browseRootsFor, readBrowseTarget };
