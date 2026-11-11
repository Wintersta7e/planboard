import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { readFile, rename } from "node:fs/promises";
import * as os from "node:os";
import path from "node:path";

import { parseJsonText, serializeByFile, writeJsonAtomic } from "./store.js";
import type { ProjectEntry } from "./types.js";

export interface ProjectRegistry {
  version: 1;
  projects: ProjectEntry[];
}

export interface ProjectRegistryPathOptions {
  env?: NodeJS.ProcessEnv;
  homedir?: string;
  platform?: NodeJS.Platform;
}

const emptyRegistry = (): ProjectRegistry => ({ projects: [], version: 1 });

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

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

export const resolveProjectRegistryPath = (options: ProjectRegistryPathOptions = {}): string => {
  const environment = options.env ?? process.env;
  const homedir = options.homedir ?? os.homedir();
  const platform = options.platform ?? process.platform;

  if (platform === "win32") {
    const appData = environment["APPDATA"];
    const base =
      typeof appData === "string" && appData.length > 0
        ? appData
        : path.win32.join(homedir, "AppData", "Roaming");
    return path.win32.join(base, "gameplan", "projects.json");
  }

  const xdgConfigHome = environment["XDG_CONFIG_HOME"];
  const base =
    typeof xdgConfigHome === "string" && xdgConfigHome.length > 0
      ? xdgConfigHome
      : path.join(homedir, ".config");
  return path.join(base, "gameplan", "projects.json");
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

export const projectIdForPath = (
  filePath: string,
  platform: NodeJS.Platform = process.platform,
): string =>
  createHash("sha256").update(projectKeyForPath(filePath, platform)).digest("hex").slice(0, 16);

/**
The entry for a board however its path is spelled. An entry keeps the id it was stored with, which
may predate the normalized key, so the paths are compared as well as the ids.
*/
export const findProjectEntry = <T extends ProjectEntry>(
  projects: readonly T[],
  filePath: string,
  platform: NodeJS.Platform = process.platform,
): T | undefined => {
  const id = projectIdForPath(filePath, platform);
  const key = projectKeyForPath(filePath, platform);
  return projects.find(
    (project) => project.id === id || projectKeyForPath(project.path, platform) === key,
  );
};

/**
@internal Exported for the unit tests; the shipped entry reaches it through this module.
*/
export const projectNameForPath = (filePath: string): string =>
  path.basename(path.dirname(path.resolve(filePath)));

const parseRegistry = (text: string): ProjectRegistry | undefined => {
  try {
    const data = parseJsonText(text);
    return isProjectRegistry(data) ? data : undefined;
  } catch {
    return;
  }
};

/**
Move a registry that holds no readable list out of the way, so the next write cannot destroy it.
The bookmarks in it may still be worth recovering by hand.
*/
const keepUnreadableRegistry = async (registryPath: string): Promise<void> => {
  const stamp = new Date().toISOString().replaceAll(/[-:]|\.\d+/gu, "");
  const keptPath = `${registryPath}.corrupt-${stamp}`;
  try {
    await rename(registryPath, keptPath);
  } catch (error) {
    // Another request moved it first; anything else must not end in the file being written over.
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return;
    }

    throw error;
  }

  process.stderr.write(
    `gameplan: could not read the project list; kept it as ${keptPath} and started a new one\n`,
  );
};

export const readProjectRegistry = async (
  registryPath = resolveProjectRegistryPath(),
): Promise<ProjectRegistry> => {
  let text: string;
  try {
    text = await readFile(registryPath, "utf8");
  } catch {
    return emptyRegistry();
  }

  const registry = parseRegistry(text);
  if (registry !== undefined) {
    return registry;
  }

  await keepUnreadableRegistry(registryPath);
  return emptyRegistry();
};

/**
@internal Exported for the unit tests; the shipped entry reaches it through this module.
*/
export const writeProjectRegistry = async (
  registryPath: string,
  registry: ProjectRegistry,
): Promise<void> => {
  await writeJsonAtomic(registryPath, registry);
};

/**
Forget a board.

Only the registry entry goes. The gameplan.json it points at is the plan itself -- this list is a
bookmark, not an owner, and nothing here is allowed to delete somebody's work. An entry whose
file is already gone is removable too; clearing those out is most of the reason this exists.

Returns the entry it forgot, or undefined when no entry had that id.

Changes to one registry are queued in this process, so two at once cannot write over each other's
entry; another process changing the same registry at the same moment still can.
*/
export const unregisterProject = async (
  id: string,
  registryPath = resolveProjectRegistryPath(),
): Promise<ProjectEntry | undefined> =>
  serializeByFile(registryPath, async () => {
    const registry = await readProjectRegistry(registryPath);
    const removed = registry.projects.find((project) => project.id === id);
    if (removed === undefined) {
      return;
    }

    const projects = registry.projects.filter((project) => project.id !== id);
    await writeProjectRegistry(registryPath, { projects, version: 1 });
    return removed;
  });

/**
Bookmark a board, or return its entry when it already has one under any spelling of its path.
Queued like unregisterProject.
*/
export const registerProject = async (
  filePath: string,
  registryPath = resolveProjectRegistryPath(),
  platform: NodeJS.Platform = process.platform,
): Promise<ProjectEntry> => {
  const absolutePath = path.resolve(filePath);
  const entry = {
    id: projectIdForPath(absolutePath, platform),
    name: projectNameForPath(absolutePath),
    path: absolutePath,
  };
  return serializeByFile(registryPath, async () => {
    const registry = await readProjectRegistry(registryPath);
    const existing = findProjectEntry(registry.projects, absolutePath, platform);

    if (existing !== undefined) {
      return existing;
    }

    await writeProjectRegistry(registryPath, {
      projects: [...registry.projects, entry],
      version: 1,
    });
    return entry;
  });
};
