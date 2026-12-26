import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import { readdir, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import {
  BodyTooLargeError,
  HTTP_STATUS,
  JSON_TYPE,
  readRequestBody,
  send,
  sendJson,
  sendJsonError,
  sendText,
} from "./http-messages.js";
import {
  listedActiveId,
  ProjectListError,
  readProjectOverviews,
  readProjects,
  updateProjects,
} from "./project-list.js";
import type { ActiveProject } from "./project-list.js";
import { defaultTemplate } from "./template.js";
import {
  findProjectEntry,
  openedPathTag,
  projectIdForPath,
  projectNameForDirectory,
  registerProject,
  resolveProjectRegistryPath,
  unregisterProject,
} from "./projects.js";
import {
  formatJson,
  InvalidBoardError,
  isErrorCode,
  isRecord,
  MissingBoardError,
  readBoardText,
  SaveFailedError,
  StaleBoardError,
  writeBoardTextAtomic,
} from "./store.js";
import type { BoardFileState, BoardRead } from "./store.js";
import type {
  BrowseDirectory,
  BrowseResponse,
  BrowseRoot,
  ErrorResponse,
  ProjectCreateResponse,
  ProjectListResponse,
} from "./types.js";

interface GameplanServerOptions {
  readonly appHtml: string;
  /**
  The board open at start. Launching the tool creates it; the server only ever reads it.
  */
  readonly filePath: string;
  /** Tests point this at a temp file; the CLI forwards its own optional flag, so undefined is a
  value the caller can legitimately pass and means "use the real per-user registry". */
  readonly registryPath?: string | undefined;
}

interface GameplanServerState {
  /**
  The board every tab shares. Asked for at the moment of use: any request may switch it.
  */
  readonly active: () => ActiveProject;
  readonly appHtml: string;
  readonly launchPath: string;
  readonly registryPath: string;
  readonly switchTo: (project: ActiveProject) => void;
}

const errorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

const HTML_TYPE = "text/html; charset=utf-8";
const PROJECT_HEADER = "Gameplan-Project";

const LOOPBACK_HOST = /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/v;

// The server listens on 127.0.0.1, but a page served from any other name whose DNS is rebound to
// 127.0.0.1 counts as same-origin to the browser, and could then read and overwrite the board.
// The Host header is the one thing that still names the origin, so require a loopback one.
const isLoopbackHost = (host: string | undefined): boolean =>
  host !== undefined && LOOPBACK_HOST.test(host.toLowerCase());

// A same-origin fetch from the served page sends no Origin, or a loopback one; anything else is a
// cross-site caller. Node folds repeated Origin headers into one comma-joined string, which is not
// a valid URL, so a forged pair lands in the catch and is refused like any other foreign origin.
const isLoopbackOrigin = (origin: string | undefined): boolean => {
  if (origin === undefined) {
    return true;
  }

  try {
    const { host } = new URL(origin);
    return isLoopbackHost(host);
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
  return mediaType?.trim().toLowerCase() === JSON_TYPE;
};

const parseJsonBody = (body: string): unknown => JSON.parse(body) as unknown;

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
    if (isErrorCode(error, "EACCES", "EPERM")) {
      throw new Error("dir is not writable", { cause: error });
    }

    throw new Error("could not create gameplan.json", { cause: error });
  }
};

interface RouteContext {
  readonly request: IncomingMessage;
  readonly requestUrl: string;
  readonly response: ServerResponse;
  readonly state: GameplanServerState;
}

type RouteHandler = (context: RouteContext) => Promise<void>;

interface BodyRouteContext extends RouteContext {
  readonly body: string;
}

type BodyRouteHandler = (context: BodyRouteContext) => Promise<void>;

// application/json is not a CORS-simple content type, so browser CSRF writes must preflight.
// Every route that takes a body comes through here, so this is also where the body is read.
const requireJson =
  (handler: BodyRouteHandler): RouteHandler =>
  async (context) => {
    if (!hasJsonContentType(context.request)) {
      sendText(context.response, HTTP_STATUS.unsupportedMediaType, "unsupported media type");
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
      send(context.response, {
        body: JSON.stringify({ error: error.message } satisfies ErrorResponse),
        headers: { Connection: "close" },
        status: HTTP_STATUS.contentTooLarge,
        type: JSON_TYPE,
      });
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
    sendJsonError(response, HTTP_STATUS.badRequest, errorMessage(error));
    return undefined;
  }

  const bodyId = isRecord(body) ? body["id"] : undefined;
  return typeof bodyId === "string" ? bodyId : "";
};

const sendProjectList = async ({ response, state }: RouteContext): Promise<void> => {
  const projects = await readProjectOverviews(state.registryPath);
  sendJson(response, HTTP_STATUS.ok, {
    activeId: listedActiveId(projects, state.active()),
    projects,
  } satisfies ProjectListResponse);
};

// The page asks again every few seconds with the revision it holds, so an unchanged board answers
// without its bytes. The project is named because all tabs share one active board: a tab opened on
// another project must not take this one for a newer revision of its own.
const readData: RouteHandler = async ({ request, response, state }) => {
  // Taken once: another tab can switch the project while the file is being read.
  const { filePath } = state.active();
  let board: BoardRead;
  try {
    board = await readBoardText(filePath);
  } catch (error) {
    if (error instanceof MissingBoardError) {
      sendJsonError(response, HTTP_STATUS.notFound, error.message);
    } else if (error instanceof InvalidBoardError) {
      sendJsonError(response, HTTP_STATUS.unprocessable, error.message);
    } else {
      // The system's message can name the board's full path.
      sendJsonError(response, HTTP_STATUS.serverError, "could not read the board");
    }

    return;
  }

  const isUnchanged = request.headers["if-none-match"] === board.etag;
  send(response, {
    body: isUnchanged ? "" : board.text,
    headers: { ETag: board.etag, [PROJECT_HEADER]: openedPathTag(filePath) },
    status: isUnchanged ? HTTP_STATUS.notModified : HTTP_STATUS.ok,
    type: JSON_TYPE,
  });
};

// If-Match is optional so scripts that PUT a board keep working; the page always sends it. The
// file compared is the one active once the body has arrived, so a save meant for a project that
// was switched away from meanwhile fails the check instead of landing in the wrong board.
const writeData: BodyRouteHandler = async ({ body, request, response, state }) => {
  try {
    const { filePath } = state.active();
    const etag = await writeBoardTextAtomic(filePath, body, request.headers["if-match"]);
    send(response, {
      body: '{"ok":true}',
      headers: { ETag: etag },
      status: HTTP_STATUS.ok,
      type: JSON_TYPE,
    });
  } catch (error) {
    if (error instanceof StaleBoardError) {
      sendJsonError(response, HTTP_STATUS.preconditionFailed, error.message);
      return;
    }

    if (error instanceof MissingBoardError) {
      sendJsonError(response, HTTP_STATUS.notFound, error.message);
      return;
    }

    if (error instanceof SaveFailedError) {
      sendJsonError(response, HTTP_STATUS.serverError, error.message);
      return;
    }

    sendJsonError(response, HTTP_STATUS.badRequest, errorMessage(error));
  }
};

// A cross-site page can issue this GET, but the global Host/Origin guard still runs, the response
// carries no CORS opt-in, and this exposes directory names plus a board marker only: no file
// contents and no non-directory filenames.
const browse: RouteHandler = async ({ requestUrl, response, state }) => {
  try {
    const reply = await readBrowseResponse(requestUrl, state.active());
    sendJson(response, HTTP_STATUS.ok, reply);
  } catch (error) {
    sendJsonError(response, HTTP_STATUS.badRequest, errorMessage(error));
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
    const reply: ProjectCreateResponse = { ...project, created: wasCreated };
    sendJson(response, HTTP_STATUS.ok, reply);
  } catch (error) {
    sendJsonError(response, HTTP_STATUS.badRequest, errorMessage(error));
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
    sendJsonError(response, HTTP_STATUS.notFound, "unknown project");
    return;
  }

  // The board open at start keeps the path it was started with. The list may spell that path
  // another way, and a tab that has the board open would take it for a different project.
  const isLaunchBoard = findProjectEntry([project], state.launchPath) !== undefined;
  state.switchTo({ filePath: isLaunchBoard ? state.launchPath : project.path, id: project.id });
  sendJson(response, HTTP_STATUS.ok, { activeId: project.id });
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
  if (id === listedActiveId(projects, state.active())) {
    sendJsonError(response, HTTP_STATUS.badRequest, "cannot remove the project that is open");
    return;
  }

  // This forgets the bookmark. The board file is the user's plan and is never touched.
  const removed = await updateProjects(unregisterProject(id, state.registryPath));
  if (removed === undefined) {
    sendJsonError(response, HTTP_STATUS.notFound, "unknown project");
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

// Refuses a caller from elsewhere, then hands the request to its route.
const answer = async (context: RouteContext): Promise<void> => {
  const { request, requestUrl, response, state } = context;
  if (!isLoopbackHost(request.headers.host)) {
    sendText(response, HTTP_STATUS.forbidden, "forbidden");
    return;
  }

  // Origin is not the main boundary, but rejecting non-loopback origins blocks browser-originated
  // cross-site requests that still manage to name a loopback Host.
  if (!isLoopbackOrigin(request.headers.origin)) {
    sendText(response, HTTP_STATUS.forbidden, "forbidden");
    return;
  }

  if (requestUrl === "/" || requestUrl.startsWith("/?")) {
    send(response, { body: state.appHtml, status: HTTP_STATUS.ok, type: HTML_TYPE });
    return;
  }

  const handler = ROUTES.get(routeKey(requestUrl, request.method));
  if (handler === undefined) {
    sendText(response, HTTP_STATUS.notFound, "not found");
    return;
  }

  await handler(context);
};

const handleRequest = async (context: RouteContext): Promise<void> => {
  try {
    await answer(context);
  } catch (error) {
    if (error instanceof ProjectListError) {
      sendJsonError(context.response, HTTP_STATUS.serverError, error.message);
      return;
    }

    sendText(context.response, HTTP_STATUS.serverError, errorMessage(error));
  }
};

const createGameplanServer = (options: GameplanServerOptions): Server => {
  const filePath = path.resolve(options.filePath);
  let active: ActiveProject = { filePath, id: projectIdForPath(filePath) };
  const state: GameplanServerState = {
    active: () => active,
    appHtml: options.appHtml,
    launchPath: filePath,
    registryPath: options.registryPath ?? resolveProjectRegistryPath(),
    switchTo: (project) => {
      active = project;
    },
  };

  return createServer((request, response) => {
    const requestUrl = request.url ?? "/";
    void handleRequest({ request, requestUrl, response, state });
  });
};

export { createGameplanServer };
/**
@internal Exported for the unit tests; the shipped entry reaches them through this module.
*/
export { browseRootsFor, readBrowseTarget, readProjectDirectory };
