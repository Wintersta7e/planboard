import * as http from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { readdir, readFile, stat, writeFile } from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import * as process from "node:process";

import { defaultTemplate } from "./template.js";
import {
  projectIdForPath,
  readProjectRegistry,
  registerProject,
  resolveProjectRegistryPath,
  unregisterProject,
} from "./projects.js";
import type { ProjectEntry } from "./projects.js";
import { formatJson, readBoardText, writeBoardTextAtomic } from "./store.js";

export interface GameplanServerOptions {
  appHtml: string;
  filePath: string;
  onCreated?: (filePath: string) => void;
  projectName: string;
  /** Tests point this at a temp file; the CLI forwards its own optional flag, so undefined is a
   * value the caller can legitimately pass and means "use the real per-user registry". */
  registryPath?: string | undefined;
}

interface ActiveProject {
  filePath: string;
  id: string;
  projectName: string;
}

interface GameplanServerState {
  active: ActiveProject;
  registryPath: string;
}

interface ProjectSummary {
  items: number;
  missing: boolean;
  sheets: number;
}

interface ProjectOverview extends ProjectEntry, ProjectSummary {}

interface NodeErrorWithCode extends Error {
  code?: string;
}

interface BrowseRoot {
  name: string;
  path: string;
}

interface BrowseDir {
  hasBoard: boolean;
  name: string;
  path: string;
}

interface BrowseResponse {
  dirs: BrowseDir[];
  parent: string | null;
  path: string;
  roots: BrowseRoot[];
  sep: string;
}

const errorMessage = (error: unknown): string => {
  if (error instanceof Error) {
    return error.message;
  }

  return String(error);
};

const send = (response: ServerResponse, code: number, type: string, body: string): void => {
  response.writeHead(code, { "Cache-Control": "no-store", "Content-Type": type });
  response.end(body);
};

const sendJsonError = (response: ServerResponse, code: number, message: string): void => {
  send(response, code, "application/json", JSON.stringify({ error: message }));
};

const readRequestBody = async (request: IncomingMessage): Promise<string> =>
  new Promise((resolve, reject) => {
    let body = "";
    request.setEncoding("utf8");
    request.on("data", (chunk: string) => {
      body += chunk;
    });
    request.on("end", () => {
      resolve(body);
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

const hasApplicationJsonContentType = (request: IncomingMessage): boolean => {
  const contentType = request.headers["content-type"];
  if (typeof contentType !== "string") {
    return false;
  }

  const [mediaType] = contentType.split(";");
  return mediaType?.trim().toLowerCase() === "application/json";
};

const parseJsonBody = async (request: IncomingMessage): Promise<unknown> =>
  JSON.parse(await readRequestBody(request)) as unknown;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isUnknownArray = (value: unknown): value is unknown[] => Array.isArray(value);

const isErrorCode = (error: unknown, code: string): error is NodeErrorWithCode =>
  error instanceof Error && (error as NodeErrorWithCode).code === code;

const statIfExists = async (
  targetPath: string,
): Promise<Awaited<ReturnType<typeof stat>> | null> => {
  try {
    return await stat(targetPath);
  } catch (error) {
    if (isErrorCode(error, "ENOENT")) {
      return null;
    }

    throw error;
  }
};

const readProjectSummary = async (filePath: string): Promise<ProjectSummary> => {
  try {
    const data = JSON.parse(await readFile(filePath, "utf8")) as unknown;
    const sheetsValue = isRecord(data) ? data["sheets"] : undefined;
    if (!isUnknownArray(sheetsValue)) {
      return { items: 0, missing: true, sheets: 0 };
    }

    let items = 0;
    for (const sheet of sheetsValue) {
      const rowsValue = isRecord(sheet) ? sheet["rows"] : undefined;
      if (isUnknownArray(rowsValue)) {
        items += rowsValue.length;
      }
    }

    return { items, missing: false, sheets: sheetsValue.length };
  } catch {
    return { items: 0, missing: true, sheets: 0 };
  }
};

const readProjectOverviews = async (registryPath: string): Promise<ProjectOverview[]> => {
  const registry = await readProjectRegistry(registryPath);
  return Promise.all(
    registry.projects.map(async (project) => ({
      ...project,
      ...(await readProjectSummary(project.path)),
    })),
  );
};

const readBrowseTargetDir = async (requestUrl: string, active: ActiveProject): Promise<string> => {
  if (!requestUrl.includes("?")) {
    return path.dirname(active.filePath);
  }

  const browseUrl = new URL(requestUrl, "http://127.0.0.1");
  const dirValues = browseUrl.searchParams.getAll("dir");
  if (dirValues.length === 0) {
    throw new Error("dir must be provided");
  }

  if (dirValues.length !== 1) {
    throw new Error("dir must be a single string");
  }

  const dirValue = dirValues.join("");
  if (dirValue.length === 0) {
    throw new Error("dir must be a non-empty string");
  }

  if (dirValue.includes("\0")) {
    throw new Error("dir must not contain NUL bytes");
  }

  const dir = path.resolve(dirValue);
  try {
    if ((await stat(dir)).isDirectory()) {
      return dir;
    }
  } catch (error) {
    if (isErrorCode(error, "ENOENT") || isErrorCode(error, "ENOTDIR")) {
      throw new Error("dir must be an existing directory", { cause: error });
    }

    if (isErrorCode(error, "EACCES") || isErrorCode(error, "EPERM")) {
      throw new Error("dir is unreadable", { cause: error });
    }

    throw error;
  }

  throw new Error("dir must be an existing directory");
};

const readHasBoard = async (dir: string): Promise<boolean> => {
  try {
    return (await stat(path.join(dir, "gameplan.json"))).isFile();
  } catch {
    return false;
  }
};

const readBrowseEntry = async (dir: string, name: string): Promise<BrowseDir | null> => {
  const entryPath = path.join(dir, name);
  try {
    if (!(await stat(entryPath)).isDirectory()) {
      return null;
    }
  } catch {
    return null;
  }

  return { hasBoard: await readHasBoard(entryPath), name, path: entryPath };
};

const compareBrowseDirs = (left: BrowseDir, right: BrowseDir): number =>
  left.name.toLowerCase().localeCompare(right.name.toLowerCase()) ||
  left.name.localeCompare(right.name);

const readBrowseDirs = async (dir: string): Promise<BrowseDir[]> => {
  let names: string[];
  try {
    names = await readdir(dir);
  } catch (error) {
    if (isErrorCode(error, "EACCES") || isErrorCode(error, "EPERM")) {
      throw new Error("dir is unreadable", { cause: error });
    }

    throw error;
  }

  const dirs = (await Promise.all(names.map((name) => readBrowseEntry(dir, name)))).filter(
    (entry): entry is BrowseDir => entry !== null,
  );
  dirs.sort(compareBrowseDirs);
  return dirs;
};

const isDirectoryPath = async (target: string): Promise<boolean> => {
  try {
    return (await stat(target)).isDirectory();
  } catch {
    // A missing, empty or inaccessible drive is not a useful jump target.
    return false;
  }
};

/**
 * Quick-jump targets for the folder picker: the drives on Windows, root and home elsewhere.
 *
 * The platform and the existence check are arguments rather than read from `process` and `fs` here,
 * because the drive scan can never execute on the machine that tests it. Exported for that reason.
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
  const dir = await readBrowseTargetDir(requestUrl, active);
  const root = path.parse(dir).root;
  return {
    dirs: await readBrowseDirs(dir),
    parent: dir === root ? null : path.dirname(dir),
    path: dir,
    roots: await readBrowseRoots(),
    sep: path.sep,
  };
};

const readProjectDir = async (body: unknown): Promise<string> => {
  const dirValue = isRecord(body) ? body["dir"] : undefined;
  if (typeof dirValue !== "string" || dirValue.length === 0) {
    throw new Error("dir must be a non-empty string");
  }

  if (dirValue.includes("\0")) {
    throw new Error("dir must not contain NUL bytes");
  }

  const dir = path.resolve(dirValue);
  const dirStat = await statIfExists(dir);
  if (dirStat?.isDirectory() !== true) {
    throw new Error("dir must be an existing directory");
  }

  return dir;
};

const createBoardIfMissing = async (filePath: string, projectName: string): Promise<boolean> => {
  if ((await statIfExists(filePath)) !== null) {
    return false;
  }

  try {
    await writeFile(filePath, formatJson(defaultTemplate(projectName)), {
      encoding: "utf8",
      flag: "wx",
    });
    return true;
  } catch (error) {
    if (isErrorCode(error, "EEXIST")) {
      return false;
    }

    throw error;
  }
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

    if (requestUrl === "/api/data" && request.method === "GET") {
      const board = await readBoardText({
        filePath: state.active.filePath,
        projectName: state.active.projectName,
      });
      if (board.created) {
        options.onCreated?.(state.active.filePath);
      }
      send(response, 200, "application/json", board.text);
      return;
    }

    if (requestUrl === "/api/data" && request.method === "PUT") {
      // application/json is not a CORS-simple content type, so browser CSRF writes must preflight.
      if (!hasApplicationJsonContentType(request)) {
        send(response, 415, "text/plain", "unsupported media type");
        return;
      }

      const body = await readRequestBody(request);
      try {
        await writeBoardTextAtomic(state.active.filePath, body);
        send(response, 200, "application/json", '{"ok":true}');
      } catch (error) {
        send(response, 400, "application/json", JSON.stringify({ error: errorMessage(error) }));
      }
      return;
    }

    if (
      (requestUrl === "/api/browse" || requestUrl.startsWith("/api/browse?")) &&
      request.method === "GET"
    ) {
      // A cross-site page can issue this GET, but the global Host/Origin guard above still runs,
      // the response carries no CORS opt-in, and this exposes directory names plus a board marker
      // only: no file contents and no non-directory filenames.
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
      return;
    }

    if (requestUrl === "/api/projects" && request.method === "GET") {
      send(
        response,
        200,
        "application/json",
        JSON.stringify({
          activeId: state.active.id,
          projects: await readProjectOverviews(state.registryPath),
        }),
      );
      return;
    }

    if (requestUrl === "/api/projects" && request.method === "POST") {
      // application/json is not a CORS-simple content type, so browser CSRF writes must preflight.
      if (!hasApplicationJsonContentType(request)) {
        send(response, 415, "text/plain", "unsupported media type");
        return;
      }

      try {
        const dir = await readProjectDir(await parseJsonBody(request));
        const filePath = path.join(dir, "gameplan.json");
        const name = path.basename(dir);
        const created = await createBoardIfMissing(filePath, name);
        const project = await registerProject(filePath, state.registryPath);
        send(response, 200, "application/json", JSON.stringify({ ...project, created }));
      } catch (error) {
        sendJsonError(response, 400, errorMessage(error));
      }
      return;
    }

    if (requestUrl === "/api/projects/active" && request.method === "PUT") {
      // application/json is not a CORS-simple content type, so browser CSRF writes must preflight.
      if (!hasApplicationJsonContentType(request)) {
        send(response, 415, "text/plain", "unsupported media type");
        return;
      }

      let body: unknown;
      try {
        body = await parseJsonBody(request);
      } catch (error) {
        sendJsonError(response, 400, errorMessage(error));
        return;
      }

      const bodyId = isRecord(body) ? body["id"] : undefined;
      const id = typeof bodyId === "string" ? bodyId : "";
      const registry = await readProjectRegistry(state.registryPath);
      const project = registry.projects.find((entry) => entry.id === id);
      if (project === undefined) {
        sendJsonError(response, 404, "unknown project");
        return;
      }

      state.active = {
        filePath: project.path,
        id: project.id,
        projectName: project.name,
      };
      send(response, 200, "application/json", JSON.stringify({ activeId: project.id }));
      return;
    }

    if (requestUrl === "/api/projects" && request.method === "DELETE") {
      // application/json is not a CORS-simple content type, so browser CSRF writes must preflight.
      if (!hasApplicationJsonContentType(request)) {
        send(response, 415, "text/plain", "unsupported media type");
        return;
      }

      let body: unknown;
      try {
        body = await parseJsonBody(request);
      } catch (error) {
        sendJsonError(response, 400, errorMessage(error));
        return;
      }

      const bodyId = isRecord(body) ? body["id"] : undefined;
      const id = typeof bodyId === "string" ? bodyId : "";

      // Dropping the board that is open would leave the header naming a project the switcher no
      // longer lists, and nothing to switch back to. Make them move off it first.
      if (id === state.active.id) {
        sendJsonError(response, 400, "cannot remove the project that is open");
        return;
      }

      // This forgets the bookmark. The board file is the user's plan and is never touched.
      if (!(await unregisterProject(id, state.registryPath))) {
        sendJsonError(response, 404, "unknown project");
        return;
      }

      send(
        response,
        200,
        "application/json",
        JSON.stringify({
          activeId: state.active.id,
          projects: await readProjectOverviews(state.registryPath),
        }),
      );
      return;
    }

    send(response, 404, "text/plain", "not found");
  } catch (error) {
    send(response, 500, "text/plain", errorMessage(error));
  }
};

export const createGameplanServer = (options: GameplanServerOptions): http.Server => {
  const activePath = path.resolve(options.filePath);
  const state: GameplanServerState = {
    active: {
      filePath: activePath,
      id: projectIdForPath(activePath),
      projectName: options.projectName,
    },
    registryPath: options.registryPath ?? resolveProjectRegistryPath(),
  };

  return http.createServer((request, response) => {
    void handleRequest(request, response, options, state);
  });
};
