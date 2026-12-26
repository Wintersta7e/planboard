import { createHash, randomBytes, randomUUID } from "node:crypto";
import { existsSync, realpathSync, statSync } from "node:fs";
import { readFile, rename } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import {
  isErrorCode,
  isNoSuchPath,
  isRecord,
  parseJsonText,
  retryWhileHeld,
  serializeByFile,
  writeJsonAtomic,
} from "./store.js";
import type { ProjectEntry } from "./types.js";

interface ProjectRegistry {
  readonly version: 1;
  readonly projects: readonly ProjectEntry[];
}

interface ProjectRegistryPathOptions {
  readonly env?: Readonly<NodeJS.ProcessEnv>;
  readonly homedir?: string;
  readonly platform?: NodeJS.Platform;
}

const emptyRegistry = (): ProjectRegistry => ({ projects: [], version: 1 });

const isProjectEntry = (value: unknown): value is ProjectEntry =>
  isRecord(value) &&
  typeof value["id"] === "string" &&
  typeof value["name"] === "string" &&
  typeof value["path"] === "string";

const isProjectRegistry = (value: unknown): value is ProjectRegistry =>
  isRecord(value) &&
  value["version"] === 1 &&
  Array.isArray(value["projects"]) &&
  value["projects"].every(isProjectEntry);

const FOLDER = "planboard";
// What the tool was called before
const FORMER_FOLDER = "gameplan";

const resolveProjectRegistryPath = (options: ProjectRegistryPathOptions = {}): string => {
  const environment = options.env ?? process.env;
  const homedir = options.homedir ?? os.homedir();
  const platform = options.platform ?? process.platform;

  if (platform === "win32") {
    const appData = environment["APPDATA"];
    const base =
      typeof appData === "string" && appData.length > 0
        ? appData
        : path.win32.join(homedir, "AppData", "Roaming");
    return path.win32.join(base, FOLDER, "projects.json");
  }

  const xdgConfigHome = environment["XDG_CONFIG_HOME"];
  const base =
    typeof xdgConfigHome === "string" && xdgConfigHome.length > 0
      ? xdgConfigHome
      : path.join(homedir, ".config");
  return path.join(base, FOLDER, "projects.json");
};

/**
What every spelling of one board has in common: the path through any symlink, and on Windows,
where paths ignore case, folded to lower case. A path with nothing there yet keys as spelled.
*/
const projectKeyForPath = (filePath: string, platform: NodeJS.Platform): string => {
  const absolutePath = path.resolve(filePath);
  let key = absolutePath;
  try {
    key = realpathSync.native(absolutePath);
  } catch {
    // Not there (yet): the spelling is all there is to go on.
  }

  return platform === "win32" ? key.toLowerCase() : key;
};

// A project id is this many hex digits.
const ID_LENGTH = 16;
const HEX_DIGITS_PER_BYTE = 2;

const shortHash = (text: string): string =>
  createHash("sha256").update(text).digest("hex").slice(0, ID_LENGTH);

const projectIdForPath = (filePath: string, platform: NodeJS.Platform = process.platform): string =>
  shortHash(projectKeyForPath(filePath, platform));

/**
Names a board by its folder, however that is spelled, and its file name there. Not by the file that
name leads to: an editor that saves by replacing the file turns a symlinked board into a plain one,
and it is still the same project.
*/
const openedPathTag = (filePath: string, platform: NodeJS.Platform = process.platform): string => {
  const { base, dir } = path.parse(path.resolve(filePath));
  const name = platform === "win32" ? base.toLowerCase() : base;
  return shortHash(path.join(projectKeyForPath(dir, platform), name));
};

const NO_FILE_NUMBER = 0n;

// The file itself, whatever path leads to it. A Windows folder seen from WSL ignores case although
// the platform does not, so its spellings differ in path and agree only here. Undefined when there
// is no file, or when its file system numbers none (0).
const fileIdentity = (filePath: string): string | undefined => {
  try {
    const { dev, ino } = statSync(filePath, { bigint: true });
    return ino === NO_FILE_NUMBER ? undefined : `${String(dev)}:${String(ino)}`;
  } catch {
    // No file there, or none that can be looked at.
    return undefined;
  }
};

/**
The entry for a board however its path is spelled: the one whose path leads to the same place, else
the one that is the same file. An entry keeps the id it was stored with, and its path may lead to
another board by now, so the id decides only for an entry whose own path is gone.
*/
const findProjectEntry = <T extends ProjectEntry>(
  projects: readonly T[],
  filePath: string,
  platform: NodeJS.Platform = process.platform,
): T | undefined => {
  const key = projectKeyForPath(filePath, platform);
  const byPath = projects.find((project) => projectKeyForPath(project.path, platform) === key);
  if (byPath !== undefined) {
    return byPath;
  }

  const identity = fileIdentity(filePath);
  const byFile = projects.find(
    (project) => identity !== undefined && fileIdentity(project.path) === identity,
  );
  const id = shortHash(key);
  return byFile ?? projects.find((project) => project.id === id && !existsSync(project.path));
};

/**
What a project in this folder is called: the folder's name, or its path at the root of a drive,
which has no name.
*/
const projectNameForDirectory = (directory: string): string =>
  path.basename(directory) || directory;

const projectNameForPath = (filePath: string): string =>
  projectNameForDirectory(path.dirname(path.resolve(filePath)));

const parseRegistry = (text: string): ProjectRegistry | undefined => {
  try {
    const data = parseJsonText(text);
    return isProjectRegistry(data) ? data : undefined;
  } catch {
    // Text that is not JSON holds no list.
    return undefined;
  }
};

/**
Move a registry that holds no readable list out of the way, so the next write cannot destroy it.
The bookmarks in it may still be worth recovering by hand.
*/
const keepUnreadableRegistry = async (registryPath: string): Promise<void> => {
  const now = new Date();
  const stamp = now.toISOString().replaceAll(/[\-:]|\.\d+/gv, "");
  // Unique, since two can be kept within one second and a rename replaces what has the name.
  const keptPath = `${registryPath}.corrupt-${stamp}-${randomUUID()}`;
  try {
    await rename(registryPath, keptPath);
  } catch (error) {
    // Another process moved it first; anything else must not end in the file being written over.
    if (isErrorCode(error, "ENOENT")) {
      return;
    }

    throw error;
  }

  process.stderr.write(
    `planboard: could not read the project list; kept it as ${keptPath} and started a new one\n`,
  );
};

const readIfThere = async (filePath: string): Promise<string | undefined> => {
  try {
    return await retryWhileHeld(async () => readFile(filePath, "utf8"));
  } catch (error) {
    if (isNoSuchPath(error)) {
      return undefined;
    }

    throw error;
  }
};

// The list from before the tool was renamed stands in until the first change writes one under the
// new name. It is only ever read, so a tool of the old name keeps working with it.
const loadFormerRegistry = async (registryPath: string): Promise<ProjectRegistry> => {
  const { base, dir } = path.parse(registryPath);
  const formerPath = path.join(path.dirname(dir), FORMER_FOLDER, base);
  const text = path.basename(dir) === FOLDER ? await readIfThere(formerPath) : undefined;
  return (text === undefined ? undefined : parseRegistry(text)) ?? emptyRegistry();
};

// Only a list that does not exist is an empty one. A list that cannot be read must stop the caller:
// taken for empty, the next change would write it over with nothing but itself.
// For a task already queued on the registry; anything else goes through readProjectRegistry.
const loadRegistry = async (registryPath: string): Promise<ProjectRegistry> => {
  const text = await readIfThere(registryPath);
  if (text === undefined) {
    return loadFormerRegistry(registryPath);
  }

  const registry = parseRegistry(text);
  if (registry !== undefined) {
    return registry;
  }

  await keepUnreadableRegistry(registryPath);
  return emptyRegistry();
};

/**
The project list, or an error when there is one that cannot be read. Queued like the changes to it:
a read may move an unreadable list aside, and must not take a list just written for that one.
*/
const readProjectRegistry = async (registryPath?: string): Promise<ProjectRegistry> => {
  const target = registryPath ?? resolveProjectRegistryPath();
  return serializeByFile(target, async () => loadRegistry(target));
};

const writeProjectRegistry = async (
  registryPath: string,
  registry: ProjectRegistry,
): Promise<void> => {
  await writeJsonAtomic(registryPath, registry);
};

/**
Forget a board.

Only the registry entry goes. The planboard.json it points at is the plan itself -- this list is a
bookmark, not an owner, and nothing here is allowed to delete somebody's work. An entry whose
file is already gone is removable too; clearing those out is most of the reason this exists.

Returns the entry it forgot, or undefined when no entry had that id.

Changes to one registry are queued in this process, so two at once cannot write over each other's
entry; another process changing the same registry at the same moment still can.
*/
const unregisterProject = async (
  id: string,
  registryPath = resolveProjectRegistryPath(),
): Promise<ProjectEntry | undefined> =>
  serializeByFile(registryPath, async () => {
    const registry = await loadRegistry(registryPath);
    const removed = registry.projects.find((project) => project.id === id);
    if (removed !== undefined) {
      const projects = registry.projects.filter((project) => project.id !== id);
      await writeProjectRegistry(registryPath, { projects, version: 1 });
    }

    return removed;
  });

/**
Bookmark a board, or return its entry when it already has one under any spelling of its path. An
entry whose own path is gone takes the path given, or the board could not be opened from it.
Queued like unregisterProject.
*/
const registerProject = async (
  filePath: string,
  registryPath = resolveProjectRegistryPath(),
  platform: NodeJS.Platform = process.platform,
): Promise<ProjectEntry> => {
  const absolutePath = path.resolve(filePath);
  const name = projectNameForPath(absolutePath);
  return serializeByFile(registryPath, async () => {
    const { projects } = await loadRegistry(registryPath);
    const existing = findProjectEntry(projects, absolutePath, platform);
    if (existing !== undefined && (existsSync(existing.path) || !existsSync(absolutePath))) {
      return existing;
    }

    // Projects are opened and removed by id, and an entry whose path leads elsewhere by now may
    // still hold the one this path would get.
    const pathId = projectIdForPath(absolutePath, platform);
    const isTaken = projects.some((project) => project.id === pathId);
    const id =
      existing?.id ??
      (isTaken ? randomBytes(ID_LENGTH / HEX_DIGITS_PER_BYTE).toString("hex") : pathId);
    const entry = { id, name, path: absolutePath };
    await writeProjectRegistry(registryPath, {
      projects:
        existing === undefined
          ? [...projects, entry]
          : projects.map((project) => (project === existing ? entry : project)),
      version: 1,
    });
    return entry;
  });
};

/**
Names the project list a server works with, without telling where it is. Two planboards with the same
list serve the same user, so one of them is enough.
*/
const listTag = (registryPath: string): string => projectIdForPath(registryPath);

export {
  findProjectEntry,
  listTag,
  openedPathTag,
  projectIdForPath,
  projectNameForDirectory,
  projectNameForPath,
  readProjectRegistry,
  registerProject,
  resolveProjectRegistryPath,
  unregisterProject,
};
/**
@internal Exported for the unit tests; the shipped entry reaches them through this module.
*/
export { writeProjectRegistry };
/**
@internal Exported for the unit tests; the shipped entry reaches them through this module.
*/
export type { ProjectRegistry };
