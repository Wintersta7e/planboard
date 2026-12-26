import { readFile } from "node:fs/promises";

import { boardProblem } from "./app/intake.js";
import { openWork } from "./app/states.js";
import { findProjectEntry, readProjectRegistry } from "./projects.js";
import { isRecord, parseBoard } from "./store.js";
import type { ProjectEntry, ProjectOverview, ProjectSummary, Sheet } from "./types.js";

/**
The board the server has open.
*/
interface ActiveProject {
  readonly filePath: string;
  readonly id: string;
}

/**
The project list is there and cannot be read or written. Answered by name on every route: an empty
list would tell the user their projects are gone, and the system's message names a local path.
*/
class ProjectListError extends Error {
  public override name = "ProjectListError";

  public constructor(verb: "read" | "update", options: Readonly<ErrorOptions>) {
    super(`could not ${verb} the project list`, options);
  }
}

const readProjects = async (registryPath: string): Promise<readonly ProjectEntry[]> => {
  try {
    const { projects } = await readProjectRegistry(registryPath);
    return projects;
  } catch (error) {
    throw new ProjectListError("read", { cause: error });
  }
};

const updateProjects = async <T>(update: Readonly<Promise<T>>): Promise<T> => {
  try {
    return await update;
  } catch (error) {
    throw new ProjectListError("update", { cause: error });
  }
};

const rowCount = (sheet: unknown): number => {
  const rows = isRecord(sheet) ? sheet["rows"] : undefined;
  return Array.isArray(rows) ? rows.length : 0;
};

interface HeldSheets {
  readonly sheets: readonly Sheet[];
}

// The server takes any file with a list of sheets for a board; the page and the counts below need
// whole ones.
const isWhole = (board: { readonly sheets: readonly unknown[] }): board is HeldSheets =>
  boardProblem(board) === undefined;

const NOTHING = { items: 0, needsYou: 0, open: 0, sheets: 0 };

// A file that cannot be read at all counts as missing; one that reads but holds no board, invalid.
const readProjectSummary = async (filePath: string): Promise<ProjectSummary> => {
  let bytes: Buffer;
  try {
    bytes = await readFile(filePath);
  } catch {
    return { ...NOTHING, invalid: false, missing: true };
  }

  const board = parseBoard(bytes);
  if (board === undefined) {
    return { ...NOTHING, invalid: true, missing: false };
  }

  let rows = 0;
  for (const sheet of board.sheets) {
    rows += rowCount(sheet);
  }

  const work = isWhole(board) ? openWork(board.sheets) : { needsYou: 0, open: 0 };
  return { ...work, invalid: false, items: rows, missing: false, sheets: board.sheets.length };
};

const readProjectOverviews = async (registryPath: string): Promise<ProjectOverview[]> => {
  const projects = await readProjects(registryPath);
  return Promise.all(
    projects.map(async (project) => ({
      ...project,
      ...(await readProjectSummary(project.path)),
    })),
  );
};

/**
A board to start with when none was named: the first on the list whose file holds one.
*/
const firstReadableBoard = async (registryPath: string): Promise<string | undefined> => {
  const projects = await readProjectOverviews(registryPath);
  return projects.find(({ invalid, missing }) => !invalid && !missing)?.path;
};

/**
The open board's id as the registry lists it. At launch the id is derived from the path, but an
entry stored before ids came from the normalized path keeps its own, so it is found by path. The
open id picks among entries for this one board; it may also belong to an entry for another.
*/
const listedActiveId = (projects: readonly ProjectEntry[], active: ActiveProject): string => {
  const sameId = projects.filter((project) => project.id === active.id);
  const listed =
    findProjectEntry(sameId, active.filePath) ?? findProjectEntry(projects, active.filePath);
  return listed?.id ?? active.id;
};

export {
  firstReadableBoard,
  listedActiveId,
  ProjectListError,
  readProjectOverviews,
  readProjects,
  updateProjects,
};
export type { ActiveProject };
