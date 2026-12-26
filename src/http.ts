import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import { writeFile } from "node:fs/promises";
import path from "node:path";

import { readBrowseResponse, readProjectDirectory, statIfExists } from "./browse.js";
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
  listTag,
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
import type { ErrorResponse, ProjectCreateResponse, ProjectListResponse } from "./types.js";

interface PlanboardServerOptions {
  readonly appHtml: string;
  /**
  The board open at start. Launching the tool creates it; the server only ever reads it.
  */
  readonly filePath: string;
  /** Tests point this at a temp file; the CLI forwards its own optional flag, so undefined is a
  value the caller can legitimately pass and means "use the real per-user registry". */
  readonly registryPath?: string | undefined;
}

interface PlanboardServerState {
  /**
  The board for a caller that names none: the one opened last. Any request may switch it.
  */
  readonly active: () => ActiveProject;
  readonly appHtml: string;
  readonly launchPath: string;
  /**
  Every board opened since the start, by its tag: a tab keeps its board even after another tab
  took that board off the list.
  */
  readonly opened: ReadonlyMap<string, ActiveProject>;
  readonly registryPath: string;
  readonly switchTo: (project: ActiveProject) => void;
}

const errorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

const HTML_TYPE = "text/html; charset=utf-8";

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

const createBoardIfMissing = async (
  filePath: string,
  projectName: string,
): Promise<BoardFileState> => {
  const existing = await statIfExists(filePath);
  if (existing !== undefined) {
    if (!existing.isFile()) {
      throw new Error("planboard.json must be a file");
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

    throw new Error("could not create planboard.json", { cause: error });
  }
};

interface RouteContext {
  readonly request: IncomingMessage;
  readonly requestUrl: string;
  readonly response: ServerResponse;
  readonly state: PlanboardServerState;
}

type RouteHandler = (context: RouteContext) => Promise<void> | void;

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

const PROJECT_HEADER = "Planboard-Project";

// The project a request is about. Each tab names its own, by the tag its board came with, so tabs
// of one server can have different boards open. Only listed boards and ones opened before are
// found, so the header reaches no other file. Undefined when no such board is known.
const projectOf = async ({ request, state }: RouteContext): Promise<ActiveProject | undefined> => {
  const tag = request.headers[PROJECT_HEADER.toLowerCase()];
  if (tag === undefined) return state.active();
  const opened = state.opened.get(String(tag));
  if (opened !== undefined) return opened;
  const projects = await readProjects(state.registryPath);
  const listed = projects.find((project) => openedPathTag(project.path) === tag);
  return listed && { filePath: listed.path, id: listed.id };
};

const UNKNOWN_PROJECT = "unknown project";
const NOT_LISTED = "this project is no longer on the list; pick one in the overview";

const sendProjectList = async (context: RouteContext): Promise<void> => {
  const { response, state } = context;
  const own = await projectOf(context);
  const projects = await readProjectOverviews(state.registryPath);
  sendJson(response, HTTP_STATUS.ok, {
    // None is open in a page whose project is not known, so that it can open any
    activeId: own ? listedActiveId(projects, own) : "",
    projects,
  } satisfies ProjectListResponse);
};

// The page asks again every few seconds with the revision it holds, so an unchanged board answers
// without its bytes. Every answer names its project, a failure too, so that the page goes on asking
// for that one.
const readData: RouteHandler = async (context) => {
  const { request, response } = context;
  const project = await projectOf(context);
  if (project === undefined) {
    sendJsonError(response, HTTP_STATUS.notFound, NOT_LISTED);
    return;
  }

  const { filePath } = project;
  response.setHeader(PROJECT_HEADER, openedPathTag(filePath));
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
    headers: { ETag: board.etag },
    status: isUnchanged ? HTTP_STATUS.notModified : HTTP_STATUS.ok,
    type: JSON_TYPE,
  });
};

// If-Match is optional so scripts that PUT a board keep working; the page always sends it, and
// names its project. For a caller that names none, the file compared is the one active once the
// body has arrived, so a save meant for a project that was switched away from meanwhile fails the
// check instead of landing in the wrong board.
const writeData: BodyRouteHandler = async (context) => {
  const { body, request, response } = context;
  const project = await projectOf(context);
  if (project === undefined) {
    sendJsonError(response, HTTP_STATUS.notFound, NOT_LISTED);
    return;
  }

  try {
    const { filePath } = project;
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
const browse: RouteHandler = async (context) => {
  const { requestUrl, response, state } = context;
  try {
    const own = (await projectOf(context)) ?? state.active();
    const reply = await readBrowseResponse(requestUrl, own);
    sendJson(response, HTTP_STATUS.ok, reply);
  } catch (error) {
    sendJsonError(response, HTTP_STATUS.badRequest, errorMessage(error));
  }
};

const addProject: BodyRouteHandler = async ({ body, response, state }) => {
  try {
    const directory = await readProjectDirectory(parseJsonBody(body));
    const filePath = path.join(directory, "planboard.json");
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
    sendJsonError(response, HTTP_STATUS.notFound, UNKNOWN_PROJECT);
    return;
  }

  // The board open at start keeps the path it was started with. The list may spell that path
  // another way, and a tab that has the board open would take it for a different project.
  const isLaunchBoard = findProjectEntry([project], state.launchPath) !== undefined;
  const filePath = isLaunchBoard ? state.launchPath : project.path;
  state.switchTo({ filePath, id: project.id });
  // What the page names from here on, whatever another tab opens before it asks for the board.
  response.setHeader(PROJECT_HEADER, openedPathTag(filePath));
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
  const own = await projectOf(context);
  const projects = await readProjects(state.registryPath);
  if (own && id === listedActiveId(projects, own)) {
    sendJsonError(response, HTTP_STATUS.badRequest, "cannot remove the project that is open");
    return;
  }

  // This forgets the bookmark. The board file is the user's plan and is never touched.
  const removed = await updateProjects(unregisterProject(id, state.registryPath));
  if (removed === undefined) {
    sendJsonError(response, HTTP_STATUS.notFound, UNKNOWN_PROJECT);
    return;
  }

  await sendProjectList(context);
};

// How a second start recognises a server it can join instead of running beside it.
const describeServer: RouteHandler = ({ response, state }) => {
  sendJson(response, HTTP_STATUS.ok, { list: listTag(state.registryPath) });
};

// Keyed by method and path. Only /api/browse takes a query; every other API path matches exactly.
const ROUTES = new Map<string, RouteHandler>([
  ["GET /api/server", describeServer],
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

const createPlanboardServer = (options: PlanboardServerOptions): Server => {
  const filePath = path.resolve(options.filePath);
  let active: ActiveProject = { filePath, id: projectIdForPath(filePath) };
  const opened = new Map([[openedPathTag(filePath), active]]);
  const state: PlanboardServerState = {
    active: () => active,
    appHtml: options.appHtml,
    launchPath: filePath,
    opened,
    registryPath: options.registryPath ?? resolveProjectRegistryPath(),
    switchTo: (project) => {
      active = project;
      opened.set(openedPathTag(project.filePath), project);
    },
  };

  return createServer((request, response) => {
    const requestUrl = request.url ?? "/";
    void handleRequest({ request, requestUrl, response, state });
  });
};

export { createPlanboardServer };
