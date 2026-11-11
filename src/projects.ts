import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";

import { writeJsonAtomic } from "./store.js";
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

export const projectIdForPath = (filePath: string): string =>
  createHash("sha256").update(path.resolve(filePath)).digest("hex").slice(0, 16);

/**
@internal Exported for the unit tests; the shipped entry reaches it through this module.
*/
export const projectNameForPath = (filePath: string): string =>
  path.basename(path.dirname(path.resolve(filePath)));

export const readProjectRegistry = async (
  registryPath = resolveProjectRegistryPath(),
): Promise<ProjectRegistry> => {
  try {
    const data = JSON.parse(await readFile(registryPath, "utf8")) as unknown;
    return isProjectRegistry(data) ? data : emptyRegistry();
  } catch {
    return emptyRegistry();
  }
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
*/
export const unregisterProject = async (
  id: string,
  registryPath = resolveProjectRegistryPath(),
): Promise<ProjectEntry | undefined> => {
  const registry = await readProjectRegistry(registryPath);
  const removed = registry.projects.find((project) => project.id === id);
  if (removed === undefined) {
    return;
  }

  const projects = registry.projects.filter((project) => project.id !== id);
  await writeProjectRegistry(registryPath, { projects, version: 1 });
  return removed;
};

export const registerProject = async (
  filePath: string,
  registryPath = resolveProjectRegistryPath(),
): Promise<ProjectEntry> => {
  const absolutePath = path.resolve(filePath);
  const entry = {
    id: projectIdForPath(absolutePath),
    name: projectNameForPath(absolutePath),
    path: absolutePath,
  };
  const registry = await readProjectRegistry(registryPath);
  const existing = registry.projects.find(
    (project) => project.id === entry.id || path.resolve(project.path) === absolutePath,
  );

  if (existing !== undefined) {
    return existing;
  }

  await writeProjectRegistry(registryPath, {
    projects: [...registry.projects, entry],
    version: 1,
  });
  return entry;
};
