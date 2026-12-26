import * as http from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { readdir, readFile, stat, writeFile } from "node:fs/promises";
import * as os from "node:os";
import path from "node:path";
import * as process from "node:process";

import { defaultTemplate } from "./template.js";
import {
  findProjectEntry,
  openedPathTag,
  projectIdForPath,
  projectNameForDirectory,
  readProjectRegistry,
  registerProject,
  resolveProjectRegistryPath,
  unregisterProject,
} from "./projects.js";
import {
  type BoardFileState,
  formatJson,
  InvalidBoardError,
  MissingBoardError,
  parseBoard,
  readBoardText,
  SaveFailedError,
  StaleBoardError,
  writeBoardTextAtomic,
} from "./store.js";
import type {
  BrowseDirectory,
  BrowseResponse,
  BrowseRoot,
  ErrorResponse,
  ProjectCreateResponse,
  ProjectEntry,
  ProjectListResponse,
  ProjectOverview,
  ProjectSummary,
} from "./types.js";

export interface GameplanServerOptions {
  appHtml: string;
  /**
  The board open at start. Launching the tool creates it; the server only ever reads it.
  */
  filePath: string;
  /** Tests point this at a temp file; the CLI forwards its own optional flag, so undefined is a
  value the caller can legitimately pass and means "use the real per-user registry". */
  registryPath?: string | undefined;
}

interface ActiveProject {
  filePath: string;
  id: string;
}

interface GameplanServerState {
  active: ActiveProject;
  launchPath: string;
  registryPath: string;
}

interface NodeErrorWithCode extends Error {
  code?: string;
}

const errorMessage = (error: unknown): string => {
  return error instanceof Error ? error.message : String(error);
};

const send = (
  response: ServerResponse,
  code: number,
  type: string,
  body: string,
  headers: Record<string, string> = {},
): void => {
  response.writeHead(code, { ...headers, "Cache-Control": "no-store", "Content-Type": type });
  response.end(body);
};

const PROJECT_HEADER = "Gameplan-Project";

const sendJsonError = (response: ServerResponse, code: number, message: string): void => {
  send(
    response,
    code,
    "application/json",
    JSON.stringify({ error: message } satisfies ErrorResponse),
  );
};

/**
The most a request body may hold. Far above any real board, and far below the string length at
which collecting it would crash the process.
*/
const MAX_BODY_BYTES = 64 * 1024 * 1024;

class BodyTooLargeError extends Error {
  constructor() {
    super("request body too large");
  }
}

// Refuses a declared length over the cap before reading a byte, and an undeclared one (chunked) as
// soon as the count passes it; what was collected is dropped either way.
const readRequestBody = async (request: IncomingMessage): Promise<string> =>
  new Promise((resolve, reject) => {
    if (Number(request.headers["content-length"]) > MAX_BODY_BYTES) {
      reject(new BodyTooLargeError());
      return;
    }

    let chunks: Buffer[] = [];
    let size = 0;
    const onData = (chunk: Buffer): void => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        request.off("data", onData);
        chunks = [];
        reject(new BodyTooLargeError());
        return;
      }

      chunks.push(chunk);
    };
    request.on("data", onData);
    request.on("end", () => {
      resolve(Buffer.concat(chunks).toString("utf8"));
    });
    request.on("error", (error: Error) => {
      reject(error);
    });
  });

const LOOPBACK_HOST = /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i;

// The server listens on 127.0.0.1, but a page served from any other name whose DNS is rebound to
// 127.0.0.1 counts as same-origin to the browser, and could then read and overwrite the board.
// The Host header is the one thing that still names the origin, so require a loopback one.
const isLoopbackHost = (host: string | undefined): boolean =>
  host !== undefined && LOOPBACK_HOST.test(host);

// A same-origin fetch from the served page sends no Origin, or a loopback one; anything else is a
// cross-site caller. Node folds repeated Origin headers into one comma-joined string, which is not
// a valid URL, so a forged pair lands in the catch and is refused like any other foreign origin.
const isLoopbackOrigin = (origin: string | undefined): boolean => {
  if (origin === undefined) {
    return true;
  }

  try {
    return isLoopbackHost(new URL(origin).host);
  } catch {
    return false;
  }
};

const hasJsonContentType = (request: IncomingMessage): boolean => {
  const contentType = request.headers["content-type"];
  if (typeof contentType !== "string") {
    return false;
  }

  const [mediaType] = contentType.split(";", 1);
  return mediaType?.trim().toLowerCase() === "application/json";
};

const parseJsonBody = (body: string): unknown => JSON.parse(body) as unknown;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isUnknownArray = (value: unknown): value is unknown[] => Array.isArray(value);

const isErrorCode = (error: unknown, code: string): error is NodeErrorWithCode =>
  error instanceof Error && (error as NodeErrorWithCode).code === code;

// ENOTDIR and ENAMETOOLONG say no such path can exist, the same as ENOENT. A refused stat() answers
// a named error: the system's message would hand the client raw errno text.
const statIfExists = async (
  targetPath: string,
): Promise<Awaited<ReturnType<typeof stat>> | undefined> => {
  try {
    return await stat(targetPath);
  } catch (error) {
    if (
      isErrorCode(error, "ENOENT") ||
      isErrorCode(error, "ENOTDIR") ||
      isErrorCode(error, "ENAMETOOLONG")
    ) {
      return;
    }

    if (isErrorCode(error, "EACCES") || isErrorCode(error, "EPERM")) {
      throw new Error("dir is unreadable", { cause: error });
    }

    throw error;
  }
};

// A file that cannot be read at all counts as missing; one that reads but holds no board, invalid.
const readProjectSummary = async (filePath: string): Promise<ProjectSummary> => {
  let bytes: Buffer;
  try {
    bytes = await readFile(filePath);
  } catch {
    return { invalid: false, items: 0, missing: true, sheets: 0 };
  }

  const board = parseBoard(bytes);
  if (board === undefined) {
    return { invalid: true, items: 0, missing: false, sheets: 0 };
  }

  let items = 0;
  for (const sheet of board.sheets) {
    const rowsValue = isRecord(sheet) ? sheet["rows"] : undefined;
    if (isUnknownArray(rowsValue)) {
      items += rowsValue.length;
    }
  }

  return { invalid: false, items, missing: false, sheets: board.sheets.length };
};

/**
The project list is there and cannot be read or written. Answered by name on every route: an empty
list would tell the user their projects are gone, and the system's message names a local path.
*/
class ProjectListError extends Error {
  constructor(verb: "read" | "update", cause: unknown) {
    super(`could not ${verb} the project list`, { cause });
  }
}

const readProjects = async (registryPath: string): Promise<ProjectEntry[]> => {
  try {
    const { projects } = await readProjectRegistry(registryPath);
    return projects;
  } catch (error) {
    throw new ProjectListError("read", error);
  }
};

const updateProjects = async <T>(update: Promise<T>): Promise<T> => {
  try {
    return await update;
  } catch (error) {
    throw new ProjectListError("update", error);
  }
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

const isDirectoryPath = async (target: string): Promise<boolean> => {
  try {
    const info = await stat(target);
    return info.isDirectory();
  } catch {
    // A missing, empty or inaccessible drive or folder is nowhere to start or to jump to.
    return false;
  }
};

// Where the folder picker starts: beside the open board, or as near to it as still exists -- the
// picker is how a user finds a project whose folder was moved. A drive that is gone has no such
// folder, so the picker then starts at home.
const nearestDirectory = async (filePath: string): Promise<string> => {
  let directory = path.dirname(filePath);
  while (!(await isDirectoryPath(directory))) {
    const parent = path.dirname(directory);
    if (parent === directory) {
      return os.homedir();
    }

    directory = parent;
  }

  return directory;
};

/**
@internal Exported for the unit tests; the shipped entry reaches it through this module.
*/
export const readBrowseTarget = async (
  requestUrl: string,
  active: ActiveProject,
): Promise<string> => {
  if (!requestUrl.includes("?")) {
    return nearestDirectory(active.filePath);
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
    const board = await stat(path.join(directory, "gameplan.json"));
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
      return;
    }
  } catch {
    return;
  }

  return { hasBoard: await hasBoardFile(entryPath), name, path: entryPath };
};

const compareBrowseEntries = (left: BrowseDirectory, right: BrowseDirectory): number =>
  left.name.toLowerCase().localeCompare(right.name.toLowerCase()) ||
  left.name.localeCompare(right.name);

const readBrowseEntries = async (directory: string): Promise<BrowseDirectory[]> => {
  let names: string[];
  try {
    names = await readdir(directory);
  } catch (error) {
    if (isErrorCode(error, "EACCES") || isErrorCode(error, "EPERM")) {
      throw new Error("dir is unreadable", { cause: error });
    }

    throw error;
  }

  const entries = await Promise.all(names.map((name) => readBrowseEntry(directory, name)));
  const directories = entries.filter((entry): entry is BrowseDirectory => entry !== undefined);
  directories.sort(compareBrowseEntries);
  return directories;
};

/**
Quick-jump targets for the folder picker: the drives on Windows, root and home elsewhere.

The platform and the existence check are arguments rather than read from `process` and `fs` here,
because the drive scan can never execute on the machine that tests it. Exported for that reason.
@internal Exported for the unit tests; the shipped entry reaches it through this module.
*/
export const browseRootsFor = async (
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

  const roots: BrowseRoot[] = [];
  for (const letter of "ABCDEFGHIJKLMNOPQRSTUVWXYZ") {
    const root = `${letter}:\\`;
    if (await isDirectory(root)) {
      roots.push({ name: root, path: root });
    }
  }

  return roots;
};

const readBrowseRoots = async (): Promise<BrowseRoot[]> => browseRootsFor(process.platform);

const readBrowseResponse = async (
  requestUrl: string,
  active: ActiveProject,
): Promise<BrowseResponse> => {
  const directory = await readBrowseTarget(requestUrl, active);
  const root = path.parse(directory).root;
  return {
    dirs: await readBrowseEntries(directory),
    // eslint-disable-next-line unicorn/no-null -- JSON wire value: the browse reply must carry "parent": null at a root (C1)
    parent: directory === root ? null : path.dirname(directory),
    path: directory,
    roots: await readBrowseRoots(),
    sep: path.sep,
  };
};

/**
@internal Exported for the unit tests; the shipped entry reaches it through this module.
*/
export const readProjectDirectory = async (body: unknown): Promise<string> => {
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

const createBoardIfMissing = async (
  filePath: string,
  projectName: string,
): Promise<BoardFileState> => {
  const existing = await statIfExists(filePath);
  if (existing !== undefined) {
    if (!existing.isFile()) {
      throw new Error("gameplan.json must be a file");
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
    if (isErrorCode(error, "EACCES") || isErrorCode(error, "EPERM")) {
      throw new Error("dir is not writable", { cause: error });
    }

    throw new Error("could not create gameplan.json", { cause: error });
  }
};

interface RouteContext {
  request: IncomingMessage;
  requestUrl: string;
  response: ServerResponse;
  state: GameplanServerState;
}

type RouteHandler = (context: RouteContext) => Promise<void>;

interface BodyRouteContext extends RouteContext {
  body: string;
}

type BodyRouteHandler = (context: BodyRouteContext) => Promise<void>;

// application/json is not a CORS-simple content type, so browser CSRF writes must preflight.
// Every route that takes a body comes through here, so this is also where the body is read.
const requireJson =
  (handler: BodyRouteHandler): RouteHandler =>
  async (context) => {
    if (!hasJsonContentType(context.request)) {
      send(context.response, 415, "text/plain", "unsupported media type");
      return;
    }

    let body: string;
    try {
      body = await readRequestBody(context.request);
    } catch (error) {
      if (!(error instanceof BodyTooLargeError)) {
        throw error;
      }

      // Close rather than drain whatever the client is still sending.
      send(
        context.response,
        413,
        "application/json",
        JSON.stringify({ error: error.message } satisfies ErrorResponse),
        { Connection: "close" },
      );
      return;
    }

    await handler({ ...context, body });
  };

// The id a projects request names, or undefined once a body that is not JSON has been answered.
const readBodyId = ({ body: text, response }: BodyRouteContext): string | undefined => {
  let body: unknown;
  try {
    body = parseJsonBody(text);
  } catch (error) {
    sendJsonError(response, 400, errorMessage(error));
    return;
  }

  const bodyId = isRecord(body) ? body["id"] : undefined;
  return typeof bodyId === "string" ? bodyId : "";
};

// The open board's id as the registry lists it. At launch the id is derived from the path, but an
// entry stored before ids came from the normalized path keeps its own, so it is found by path. The
// open id picks among entries for this one board; it may also belong to an entry for another.
const listedActiveId = (projects: readonly ProjectEntry[], active: ActiveProject): string => {
  const sameId = projects.filter((project) => project.id === active.id);
  const listed =
    findProjectEntry(sameId, active.filePath) ?? findProjectEntry(projects, active.filePath);
  return listed?.id ?? active.id;
};

const sendProjectList = async ({ response, state }: RouteContext): Promise<void> => {
  const projects = await readProjectOverviews(state.registryPath);
  send(
    response,
    200,
    "application/json",
    JSON.stringify({
      activeId: listedActiveId(projects, state.active),
      projects,
    } satisfies ProjectListResponse),
  );
};

// The page asks again every few seconds with the revision it holds, so an unchanged board answers
// without its bytes. The project is named because all tabs share one active board: a tab opened on
// another project must not take this one for a newer revision of its own.
const readData: RouteHandler = async ({ request, response, state }) => {
  // Taken once: another tab can switch the project while the file is being read.
  const { filePath } = state.active;
  let board: Awaited<ReturnType<typeof readBoardText>>;
  try {
    board = await readBoardText(filePath);
  } catch (error) {
    if (error instanceof MissingBoardError) {
      sendJsonError(response, 404, error.message);
    } else if (error instanceof InvalidBoardError) {
      sendJsonError(response, 422, error.message);
    } else {
      // The system's message can name the board's full path.
      sendJsonError(response, 500, "could not read the board");
    }

    return;
  }

  const headers = {
    ETag: board.etag,
    [PROJECT_HEADER]: openedPathTag(filePath),
  };
  const isUnchanged = request.headers["if-none-match"] === board.etag;
  send(
    response,
    isUnchanged ? 304 : 200,
    "application/json",
    isUnchanged ? "" : board.text,
    headers,
  );
};

// If-Match is optional so scripts that PUT a board keep working; the page always sends it. The
// file compared is the one active once the body has arrived, so a save meant for a project that
// was switched away from meanwhile fails the check instead of landing in the wrong board.
const writeData: BodyRouteHandler = async ({ body, request, response, state }) => {
  try {
    const etag = await writeBoardTextAtomic(
      state.active.filePath,
      body,
      request.headers["if-match"],
    );
    send(response, 200, "application/json", '{"ok":true}', { ETag: etag });
  } catch (error) {
    if (error instanceof StaleBoardError) {
      sendJsonError(response, 412, error.message);
      return;
    }

    if (error instanceof MissingBoardError) {
      sendJsonError(response, 404, error.message);
      return;
    }

    if (error instanceof SaveFailedError) {
      sendJsonError(response, 500, error.message);
      return;
    }

    send(response, 400, "application/json", JSON.stringify({ error: errorMessage(error) }));
  }
};

// A cross-site page can issue this GET, but the global Host/Origin guard still runs, the response
// carries no CORS opt-in, and this exposes directory names plus a board marker only: no file
// contents and no non-directory filenames.
const browse: RouteHandler = async ({ requestUrl, response, state }) => {
  try {
    send(
      response,
      200,
      "application/json",
      JSON.stringify(await readBrowseResponse(requestUrl, state.active)),
    );
  } catch (error) {
    sendJsonError(response, 400, errorMessage(error));
  }
};

const addProject: BodyRouteHandler = async ({ body, response, state }) => {
  try {
    const directory = await readProjectDirectory(parseJsonBody(body));
    const filePath = path.join(directory, "gameplan.json");
    // Read first, so that a list which cannot be read leaves no new board behind. One that cannot be
    // written does; adding the folder again then takes that board as it is.
    await readProjects(state.registryPath);
    const name = projectNameForDirectory(directory);
    const wasCreated = (await createBoardIfMissing(filePath, name)) === "created";
    const project = await updateProjects(registerProject(filePath, state.registryPath));
    send(
      response,
      200,
      "application/json",
      JSON.stringify({ ...project, created: wasCreated } satisfies ProjectCreateResponse),
    );
  } catch (error) {
    sendJsonError(response, 400, errorMessage(error));
  }
};

const switchProject: BodyRouteHandler = async (context) => {
  const id = readBodyId(context);
  if (id === undefined) {
    return;
  }

  const { response, state } = context;
  const projects = await readProjects(state.registryPath);
  const project = projects.find((entry) => entry.id === id);
  if (project === undefined) {
    sendJsonError(response, 404, "unknown project");
    return;
  }

  // The board open at start keeps the path it was started with. The list may spell that path
  // another way, and a tab that has the board open would take it for a different project.
  const isLaunchBoard = findProjectEntry([project], state.launchPath) !== undefined;
  state.active = { filePath: isLaunchBoard ? state.launchPath : project.path, id: project.id };
  send(response, 200, "application/json", JSON.stringify({ activeId: project.id }));
};

const removeProject: BodyRouteHandler = async (context) => {
  const id = readBodyId(context);
  if (id === undefined) {
    return;
  }

  const { response, state } = context;
  // Dropping the board that is open would leave the header naming a project the switcher no
  // longer lists, and nothing to switch back to. Make them move off it first.
  const projects = await readProjects(state.registryPath);
  if (id === listedActiveId(projects, state.active)) {
    sendJsonError(response, 400, "cannot remove the project that is open");
    return;
  }

  // This forgets the bookmark. The board file is the user's plan and is never touched.
  const removed = await updateProjects(unregisterProject(id, state.registryPath));
  if (removed === undefined) {
    sendJsonError(response, 404, "unknown project");
    return;
  }

  await sendProjectList(context);
};

// Keyed by method and path. Only /api/browse takes a query; every other API path matches exactly.
const ROUTES = new Map<string, RouteHandler>([
  ["GET /api/data", readData],
  ["PUT /api/data", requireJson(writeData)],
  ["GET /api/browse", browse],
  ["GET /api/projects", sendProjectList],
  ["POST /api/projects", requireJson(addProject)],
  ["PUT /api/projects/active", requireJson(switchProject)],
  ["DELETE /api/projects", requireJson(removeProject)],
]);

const routeKey = (requestUrl: string, method = ""): string => {
  const routePath = requestUrl.startsWith("/api/browse?") ? "/api/browse" : requestUrl;
  return `${method} ${routePath}`;
};

const handleRequest = async (
  request: IncomingMessage,
  response: ServerResponse,
  options: GameplanServerOptions,
  state: GameplanServerState,
): Promise<void> => {
  const requestUrl = request.url ?? "/";

  try {
    if (!isLoopbackHost(request.headers.host)) {
      send(response, 403, "text/plain", "forbidden");
      return;
    }

    // Origin is not the main boundary, but rejecting non-loopback origins blocks browser-originated
    // cross-site requests that still manage to name a loopback Host.
    if (!isLoopbackOrigin(request.headers.origin)) {
      send(response, 403, "text/plain", "forbidden");
      return;
    }

    if (requestUrl === "/" || requestUrl.startsWith("/?")) {
      send(response, 200, "text/html; charset=utf-8", options.appHtml);
      return;
    }

    const handler = ROUTES.get(routeKey(requestUrl, request.method));
    if (handler === undefined) {
      send(response, 404, "text/plain", "not found");
      return;
    }

    await handler({ request, requestUrl, response, state });
  } catch (error) {
    if (error instanceof ProjectListError) {
      sendJsonError(response, 500, error.message);
      return;
    }

    send(response, 500, "text/plain", errorMessage(error));
  }
};

export const createGameplanServer = (options: GameplanServerOptions): http.Server => {
  const activePath = path.resolve(options.filePath);
  const state: GameplanServerState = {
    active: { filePath: activePath, id: projectIdForPath(activePath) },
    launchPath: activePath,
    registryPath: options.registryPath ?? resolveProjectRegistryPath(),
  };

  return http.createServer((request, response) => {
    void handleRequest(request, response, options, state);
  });
};
