import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";

import { projectIdForPath, projectNameForPath, resolveProjectRegistryPath } from "./projects.js";
import { isNoSuchPath, retryWhileHeld, writeBoardTextAtomic } from "./store.js";

/**
A board file, and the project list whose folder holds its backups: the user's own when undefined.
*/
interface BoardOnDisk {
  readonly filePath: string;
  readonly registryPath: string | undefined;
}

// The page saves at every pause in typing. One backup an hour spans days of work, where one a save
// would hold the last minute twenty times.
const BETWEEN_BACKUPS_MS = 3_600_000;
const BACKUPS_KEPT = 20;

// The time in UTC, without the colons Windows allows in no name.
const backupName = (time: number): string => {
  const date = new Date(time);
  return `${date.toISOString().replaceAll(":", "-")}.json`;
};
const BACKUP_NAME = /^(?<day>\d{4}-\d{2}-\d{2}T\d{2})-(?<minute>\d{2})-(?<rest>[\d.]+Z)\.json$/v;

// When a file was made by its name, or NaN when that is not the name of a backup.
const timeOf = (name: string): number =>
  Date.parse(name.replace(BACKUP_NAME, "$<day>:$<minute>:$<rest>"));

// Of the project's name, what every system allows in a folder's, and no more than fits.
const UNSAFE = /[\p{Cc}"*\/:<>?\\\|]/gv;
const NAME_LENGTH = 60;

/**
The folder a board's backups are in. Named after the project for whoever looks for one, and by its
id, which tells two projects of one name apart.
*/
const backupFolder = ({ filePath, registryPath }: BoardOnDisk): string => {
  const list = registryPath ?? resolveProjectRegistryPath();
  const name = projectNameForPath(filePath).replaceAll(UNSAFE, "_").slice(0, NAME_LENGTH);
  return path.join(path.dirname(list), "backups", `${name}-${projectIdForPath(filePath)}`);
};

// When the backups there were made, the oldest first.
const backupTimes = async (folder: string): Promise<number[]> => {
  try {
    const names = await readdir(folder);
    const times = names.map((name) => timeOf(name)).filter((time) => !Number.isNaN(time));
    return times.toSorted((one, other) => one - other);
  } catch (error) {
    if (isNoSuchPath(error)) return [];
    throw error;
  }
};

// One from the future was made before the clock was set back; waiting for that hour to come again
// could take years.
const isDue = (newest: number | undefined, now: number): boolean =>
  newest === undefined || newest > now || now - newest >= BETWEEN_BACKUPS_MS;

const backUp = async (board: BoardOnDisk): Promise<void> => {
  const folder = backupFolder(board);
  const times = await backupTimes(folder);
  const now = Date.now();
  if (!isDue(times.at(-1), now)) return;
  const bytes = await retryWhileHeld(async () => readFile(board.filePath));
  // A board can be private; its copies must not be easier to read than it is.
  await mkdir(folder, { mode: 0o700, recursive: true });
  await writeFile(path.join(folder, backupName(now)), bytes, { mode: 0o600 });
  const old = times.slice(0, Math.max(0, times.length + 1 - BACKUPS_KEPT));
  await Promise.all(
    old.map(async (time) => rm(path.join(folder, backupName(time)), { force: true })),
  );
};

/**
Writes a board as `writeBoardTextAtomic` does, after keeping a copy of the file it replaces when the
last copy is an hour old. A copy that cannot be made is reported and stops no save.
*/
const saveBoard = async (board: BoardOnDisk, text: string, ifMatch?: string): Promise<string> => {
  try {
    await backUp(board);
  } catch (error) {
    // A board that is not there has nothing to keep; the save says what that means.
    if (!isNoSuchPath(error))
      process.stderr.write(`planboard: no backup made of ${board.filePath}: ${String(error)}\n`);
  }

  return writeBoardTextAtomic(board.filePath, text, ifMatch);
};

export { saveBoard };
export type { BoardOnDisk };
/**
@internal Exported for the unit tests, which look at what was kept.
*/
export { backupFolder };
