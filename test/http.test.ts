import { chmod, mkdir, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import * as process from "node:process";

import { describe, expect, it, onTestFinished } from "vitest";

import { browseRootsFor, createGameplanServer } from "../src/http.js";
import { projectIdForPath, registerProject } from "../src/projects.js";
import type { ProjectEntry } from "../src/projects.js";
import { formatJson } from "../src/store.js";
import { abortMidRequest, listenOnEphemeralPort, rawRequest, tempDir } from "./helpers.js";

const APP_HTML = "<!doctype html><title>gameplan</title><main>board</main>";

interface Harness {
  /** Every path handed to onCreated, in order. */
  created: string[];
  dir: string;
  filePath: string;
  port: number;
  registryPath: string;
  url: string;
}

interface ProjectOverview {
  id: string;
  items: number;
  missing: boolean;
  name: string;
  path: string;
  sheets: number;
}

interface ProjectListBody {
  activeId: string;
  projects: ProjectOverview[];
}

interface ProjectCreateBody {
  created: boolean;
  id: string;
  name: string;
  path: string;
}

interface BrowseDir {
  hasBoard: boolean;
  name: string;
  path: string;
}

interface BrowseRoot {
  name: string;
  path: string;
}

interface BrowseBody {
  dirs: BrowseDir[];
  parent: string | null;
  path: string;
  roots: BrowseRoot[];
  sep: string;
}

const parseJson = (text: string): unknown => JSON.parse(text) as unknown;

const startServer = async (): Promise<Harness> => {
  const dir = await tempDir();
  const filePath = path.join(dir, "gameplan.json");
  const registryPath = path.join(dir, "registry", "projects.json");
  const created: string[] = [];
  await registerProject(filePath, registryPath);
  const server = createGameplanServer({
    appHtml: APP_HTML,
    filePath,
    onCreated: (createdPath) => {
      created.push(createdPath);
    },
    projectName: "DemoGame",
    registryPath,
  });

  const running = await listenOnEphemeralPort(server);
  return { created, dir, filePath, registryPath, ...running };
};

const leftoverTmpFiles = async (dir: string): Promise<string[]> =>
  (await readdir(dir)).filter((name) => name.includes(".tmp"));

const putBoard = async (url: string, body: string): Promise<Response> =>
  fetch(`${url}/api/data`, {
    body,
    headers: { "Content-Type": "application/json" },
    method: "PUT",
  });

const postProject = async (url: string, dir: string): Promise<Response> =>
  fetch(`${url}/api/projects`, {
    body: JSON.stringify({ dir }),
    headers: { "Content-Type": "application/json" },
    method: "POST",
  });

const putActiveProject = async (url: string, id: string): Promise<Response> =>
  fetch(`${url}/api/projects/active`, {
    body: JSON.stringify({ id }),
    headers: { "Content-Type": "application/json" },
    method: "PUT",
  });

const deleteProject = async (url: string, id: unknown): Promise<Response> =>
  fetch(`${url}/api/projects`, {
    body: JSON.stringify({ id }),
    headers: { "Content-Type": "application/json" },
    method: "DELETE",
  });

const browse = async (url: string, dir: string | undefined): Promise<Response> => {
  const suffix = dir === undefined ? "" : `?dir=${encodeURIComponent(dir)}`;
  return fetch(`${url}/api/browse${suffix}`);
};

/** Post a body the JSON.stringify-based helpers cannot express: a non-object, or a bad `dir`. */
const postRawBody = async (url: string, body: string): Promise<Response> =>
  fetch(`${url}/api/projects`, {
    body,
    headers: { "Content-Type": "application/json" },
    method: "POST",
  });

const putActiveRawBody = async (url: string, body: string): Promise<Response> =>
  fetch(`${url}/api/projects/active`, {
    body,
    headers: { "Content-Type": "application/json" },
    method: "PUT",
  });

/** Symlinks and unwritable directories are POSIX facts; Windows does not reproduce them. */
const onPosix = it.skipIf(process.platform === "win32");

/** HTTP/1.0 keeps the response unchunked, so the raw body is the body. Pass null to omit Host. */
const rawGet = (target: string, host: string | null = "127.0.0.1"): string =>
  host === null
    ? `GET ${target} HTTP/1.0\r\n\r\n`
    : `GET ${target} HTTP/1.0\r\nHost: ${host}\r\n\r\n`;

const expectBrowseRoots = (roots: BrowseRoot[]): void => {
  if (process.platform === "win32") {
    expect(roots.every((root) => /^[A-Z]:\\$/u.test(root.name) && root.path === root.name)).toBe(
      true,
    );
    expect(roots.map((root) => root.name)).toEqual(
      [...roots.map((root) => root.name)].sort((left, right) => left.localeCompare(right)),
    );
    return;
  }

  expect(roots).toEqual([
    { name: "/", path: "/" },
    { name: "~", path: os.homedir() },
  ]);
};

const expectJsonError = async (response: Response, status = 400): Promise<void> => {
  expect(response.status).toBe(status);
  const body = (await response.json()) as Record<string, unknown>;
  expect(Object.keys(body)).toEqual(["error"]);
  expect(typeof body["error"]).toBe("string");
};

const sampleBoard = { project: "DemoGame", sheets: [], version: 1 };

describe("GET /", () => {
  it("serves the app html", async () => {
    const { url } = await startServer();

    const response = await fetch(url);

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(response.headers.get("cache-control")).toBe("no-store");
    await expect(response.text()).resolves.toBe(APP_HTML);
  });

  it("serves the app html for a query string", async () => {
    const { url } = await startServer();

    const response = await fetch(`${url}/?sheet=bugs`);

    expect(response.status).toBe(200);
    await expect(response.text()).resolves.toBe(APP_HTML);
  });

  it("answers HEAD with headers and no body", async () => {
    const { url } = await startServer();

    const response = await fetch(url, { method: "HEAD" });

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("text/html; charset=utf-8");
    await expect(response.text()).resolves.toBe("");
  });
});

describe("GET /api/data", () => {
  it("creates the board from the template when the file does not exist", async () => {
    const { created, filePath, url } = await startServer();

    const response = await fetch(`${url}/api/data`);
    const text = await response.text();

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/json");
    expect(parseJson(text)).toMatchObject({ project: "DemoGame", version: 1 });
    expect(created).toEqual([filePath]);
    await expect(readFile(filePath, "utf8")).resolves.toBe(text);
  });

  it("does not re-create the board on later reads", async () => {
    const { created, url } = await startServer();

    const first = await (await fetch(`${url}/api/data`)).text();
    const second = await (await fetch(`${url}/api/data`)).text();

    expect(second).toBe(first);
    expect(created).toHaveLength(1);
  });

  it("re-creates the board if the file disappears while the server runs", async () => {
    const { created, filePath, url } = await startServer();
    await fetch(`${url}/api/data`);
    await rm(filePath);

    const response = await fetch(`${url}/api/data`);

    expect(response.status).toBe(200);
    expect(created).toEqual([filePath, filePath]);
  });

  it("serves the board when no onCreated hook is supplied", async () => {
    const dir = await tempDir();
    const filePath = path.join(dir, "gameplan.json");
    const server = createGameplanServer({
      appHtml: APP_HTML,
      filePath,
      projectName: "NoHook",
    });
    const { url } = await listenOnEphemeralPort(server);

    const response = await fetch(`${url}/api/data`);

    expect(response.status).toBe(200);
    expect(parseJson(await response.text())).toMatchObject({ project: "NoHook" });
  });

  it("routes on the exact path: /api/data?x=1 is not the api", async () => {
    const { url } = await startServer();

    const response = await fetch(`${url}/api/data?x=1`);

    expect(response.status).toBe(404);
  });

  it("answers 500, not a crash, when the board cannot be read", async () => {
    const dir = await tempDir();
    const server = createGameplanServer({
      appHtml: APP_HTML,
      filePath: dir, // a directory: readFile fails with EISDIR
      projectName: "Broken",
    });
    const { url } = await listenOnEphemeralPort(server);

    const response = await fetch(`${url}/api/data`);

    expect(response.status).toBe(500);
    expect(response.headers.get("content-type")).toBe("text/plain");
    await expect(response.text()).resolves.toContain("EISDIR");
  });
});

describe("GET /api/browse", () => {
  it("defaults to the directory containing the active project's board", async () => {
    const { dir, url } = await startServer();

    const response = await browse(url, undefined);
    const body = (await response.json()) as BrowseBody;

    expect(response.status).toBe(200);
    expect(body.path).toBe(dir);
    expect(body.parent).toBe(path.dirname(dir));
    expect(body.sep).toBe(path.sep);
    expectBrowseRoots(body.roots);
    expect(body.dirs).toContainEqual({
      hasBoard: false,
      name: "registry",
      path: path.join(dir, "registry"),
    });
  });

  it("lists only child directories, sorted by name, and marks direct boards", async () => {
    const { dir, url } = await startServer();
    const browseDir = path.join(dir, "Browse Me");
    const alpha = path.join(browseDir, "Alpha");
    const beta = path.join(browseDir, "beta");
    const zeta = path.join(browseDir, "zeta");
    await mkdir(alpha, { recursive: true });
    await mkdir(beta);
    await mkdir(zeta);
    await writeFile(path.join(browseDir, "aardvark.txt"), "not a directory", "utf8");
    await writeFile(path.join(alpha, "gameplan.json"), "{}", "utf8");

    const response = await browse(url, browseDir);
    const body = (await response.json()) as BrowseBody;

    expect(response.status).toBe(200);
    expect(body).toMatchObject({
      parent: dir,
      path: browseDir,
      sep: path.sep,
    });
    expectBrowseRoots(body.roots);
    expect(body.dirs).toEqual([
      { hasBoard: true, name: "Alpha", path: alpha },
      { hasBoard: false, name: "beta", path: beta },
      { hasBoard: false, name: "zeta", path: zeta },
    ]);
  });

  it("reports no parent at a filesystem root", async () => {
    const { dir, url } = await startServer();
    const root = path.parse(dir).root;

    const response = await browse(url, root);
    const body = (await response.json()) as BrowseBody;

    expect(response.status).toBe(200);
    expect(body.path).toBe(path.resolve(root));
    expect(body.parent).toBeNull();
  });

  it("rejects a query that omits dir with 400", async () => {
    const { url } = await startServer();

    const response = await fetch(`${url}/api/browse?x=1`);

    await expectJsonError(response);
  });

  it("rejects repeated dir parameters as a non-string value with 400", async () => {
    const { dir, url } = await startServer();
    const encodedDir = encodeURIComponent(dir);

    const response = await fetch(`${url}/api/browse?dir=${encodedDir}&dir=${encodedDir}`);

    await expectJsonError(response);
  });

  it("rejects an empty dir with 400", async () => {
    const { url } = await startServer();

    const response = await fetch(`${url}/api/browse?dir=`);

    await expectJsonError(response);
  });

  it("rejects a NUL byte in dir with 400", async () => {
    const { dir, url } = await startServer();

    const response = await browse(url, `${dir}\0bad`);

    await expectJsonError(response);
  });

  it("rejects a nonexistent dir with 400", async () => {
    const { dir, url } = await startServer();

    const response = await browse(url, path.join(dir, "missing"));

    await expectJsonError(response);
  });

  it("rejects a dir nested inside a file with 400", async () => {
    const { dir, url } = await startServer();
    const filePath = path.join(dir, "not-a-dir");
    await writeFile(filePath, "x", "utf8");

    const response = await browse(url, path.join(filePath, "under"));

    await expectJsonError(response);
  });

  it("rejects a file path with 400", async () => {
    const { dir, url } = await startServer();
    const filePath = path.join(dir, "not-a-dir");
    await writeFile(filePath, "x", "utf8");

    const response = await browse(url, filePath);

    await expectJsonError(response);
  });

  onPosix("rejects an unreadable directory with 400", async () => {
    const { dir, url } = await startServer();
    const unreadableDir = path.join(dir, "Unreadable");
    await mkdir(unreadableDir, { mode: 0o000 });
    onTestFinished(async () => {
      await chmod(unreadableDir, 0o755);
    });

    try {
      await readdir(unreadableDir);
      return;
    } catch {
      // The route must translate this same filesystem denial into a client error.
    }

    const response = await browse(url, unreadableDir);

    await expectJsonError(response);
  });

  onPosix("skips dangling entries inside an otherwise listable directory", async () => {
    const { dir, url } = await startServer();
    const browseDir = path.join(dir, "Loose Entries");
    const goodDir = path.join(browseDir, "Good");
    await mkdir(goodDir, { recursive: true });
    await symlink(path.join(browseDir, "missing"), path.join(browseDir, "Dangling"));

    const response = await browse(url, browseDir);
    const body = (await response.json()) as BrowseBody;

    expect(response.status).toBe(200);
    expect(body.dirs).toEqual([{ hasBoard: false, name: "Good", path: goodDir }]);
  });

  onPosix("lists a symlink that points at a directory", async () => {
    const { dir, url } = await startServer();
    const browseDir = path.join(dir, "Links");
    const realDir = path.join(dir, "Real Game");
    const linkedDir = path.join(browseDir, "Linked Game");
    await mkdir(browseDir);
    await mkdir(realDir);
    await writeFile(path.join(realDir, "gameplan.json"), "{}", "utf8");
    await symlink(realDir, linkedDir);

    const response = await browse(url, browseDir);
    const body = (await response.json()) as BrowseBody;

    expect(response.status).toBe(200);
    expect(body.dirs).toEqual([{ hasBoard: true, name: "Linked Game", path: linkedDir }]);
  });

  // Two names that differ only in case collide once lower-cased, so the comparator has to fall
  // through to a stable tiebreak rather than leaving their order up to the filesystem.
  onPosix("orders siblings that differ only by case", async () => {
    const { dir, url } = await startServer();
    const browseDir = path.join(dir, "cased");
    await mkdir(browseDir);
    await mkdir(path.join(browseDir, "alpha"));
    await mkdir(path.join(browseDir, "Alpha"));
    await mkdir(path.join(browseDir, "beta"));

    const body = (await (await browse(url, browseDir)).json()) as BrowseBody;

    // Deterministic, and grouped: the case-insensitive pass keeps the two Alphas adjacent, and the
    // tiebreak settles them (localeCompare puts lowercase first).
    expect(body.dirs.map((entry) => entry.name)).toEqual(["alpha", "Alpha", "beta"]);
  });

  onPosix("reports an unreadable parent as unreadable rather than missing", async () => {
    const { dir, url } = await startServer();
    const locked = path.join(dir, "locked");
    await mkdir(locked);
    const hidden = path.join(locked, "inside");
    await mkdir(hidden);
    await chmod(locked, 0o000);
    onTestFinished(async () => {
      await chmod(locked, 0o755);
    });

    // stat() of a path *below* an unsearchable directory fails with EACCES, not ENOENT.
    const response = await browse(url, hidden);

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "dir is unreadable" });
  });
});

describe("browseRootsFor", () => {
  it("offers root and home away from Windows", async () => {
    await expect(browseRootsFor("linux", undefined, "/home/ada")).resolves.toEqual([
      { name: "/", path: "/" },
      { name: "~", path: "/home/ada" },
    ]);
  });

  // The drive scan cannot run on the machine testing it, hence the injected probe.
  it("offers every drive that exists on Windows", async () => {
    const seen: string[] = [];
    const isDirectory = async (target: string): Promise<boolean> => {
      seen.push(target);
      return await Promise.resolve(target === "C:\\" || target === "E:\\");
    };

    await expect(browseRootsFor("win32", isDirectory)).resolves.toEqual([
      { name: "C:\\", path: "C:\\" },
      { name: "E:\\", path: "E:\\" },
    ]);
    expect(seen).toHaveLength(26);
    expect(seen[0]).toBe("A:\\");
  });

  // With the real probe on a machine that has no drive letters, every candidate simply misses.
  onPosix("finds no Windows drives on a POSIX filesystem", async () => {
    await expect(browseRootsFor("win32")).resolves.toEqual([]);
  });
});

describe("PUT /api/data", () => {
  it("persists the board and serves it back", async () => {
    const { url } = await startServer();

    const response = await putBoard(url, JSON.stringify(sampleBoard));

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/json");
    await expect(response.text()).resolves.toBe('{"ok":true}');
    expect(parseJson(await (await fetch(`${url}/api/data`)).text())).toEqual(sampleBoard);
  });

  it("writes a pretty-printed file so the board stays diffable", async () => {
    const { filePath, url } = await startServer();

    await putBoard(url, JSON.stringify(sampleBoard));

    await expect(readFile(filePath, "utf8")).resolves.toBe(formatJson(sampleBoard));
  });

  it("leaves no temp file behind on the success path", async () => {
    const { dir, url } = await startServer();

    await putBoard(url, JSON.stringify(sampleBoard));

    await expect(leftoverTmpFiles(dir)).resolves.toEqual([]);
  });

  it("rejects malformed JSON with 400 and leaves the file byte-for-byte intact", async () => {
    const { dir, filePath, url } = await startServer();
    await putBoard(url, JSON.stringify(sampleBoard));
    const before = await readFile(filePath);

    const response = await putBoard(url, '{"sheets": [ nope');

    expect(response.status).toBe(400);
    expect(response.headers.get("content-type")).toBe("application/json");
    expect(parseJson(await response.text())).toHaveProperty("error");
    expect((await readFile(filePath)).equals(before)).toBe(true);
    await expect(leftoverTmpFiles(dir)).resolves.toEqual([]);
  });

  it("rejects an empty body with 400", async () => {
    const { filePath, url } = await startServer();
    await putBoard(url, JSON.stringify(sampleBoard));
    const before = await readFile(filePath);

    const response = await putBoard(url, "");

    expect(response.status).toBe(400);
    expect((await readFile(filePath)).equals(before)).toBe(true);
  });

  // Valid JSON that is not a board would destroy the plan. The file is its only copy.
  it.each(["null", "[]", '"a board"', "42", "true", "{}", '{"sheets":"nope"}', '{"sheets":null}'])(
    "rejects %s with 400: it is JSON, but it is not a board",
    async (body) => {
      const { dir, filePath, url } = await startServer();
      await putBoard(url, JSON.stringify(sampleBoard));
      const before = await readFile(filePath);

      const response = await putBoard(url, body);

      expect(response.status).toBe(400);
      expect(parseJson(await response.text())).toHaveProperty("error");
      expect((await readFile(filePath)).equals(before)).toBe(true);
      await expect(leftoverTmpFiles(dir)).resolves.toEqual([]);
    },
  );

  // The guard is structural, not a schema: version, project, columns and rows stay the board's
  // business, so the redesign can change them without touching the server.
  it("accepts any object with a sheets array", async () => {
    const { filePath, url } = await startServer();

    const response = await putBoard(url, '{"sheets":[],"anything":"else"}');

    expect(response.status).toBe(200);
    expect(parseJson(await readFile(filePath, "utf8"))).toEqual({ anything: "else", sheets: [] });
  });

  it("round-trips a multi-megabyte board", async () => {
    const { url } = await startServer();
    const board = {
      project: "Big",
      sheets: [
        {
          columns: [{ id: "c1", name: "Note", type: "text" }],
          id: "s1",
          name: "Sheet",
          rows: Array.from({ length: 30000 }, (_, index) => ({
            c1: "x".repeat(120),
            id: `r${String(index)}`,
          })),
        },
      ],
      version: 1,
    };
    const body = JSON.stringify(board);
    expect(body.length).toBeGreaterThan(4_000_000);

    const response = await putBoard(url, body);

    expect(response.status).toBe(200);
    expect(parseJson(await (await fetch(`${url}/api/data`)).text())).toEqual(board);
  });

  it("keeps the file whole under concurrent writes: last write wins, never interleaved", async () => {
    const { dir, filePath, url } = await startServer();
    const payloads = Array.from({ length: 20 }, (_, writer) => ({
      project: "Race",
      sheets: [
        {
          columns: [{ id: "c1", name: "Note", type: "text" }],
          id: "s1",
          name: "Sheet",
          rows: Array.from({ length: 400 }, (_, index) => ({
            c1: "y".repeat(200),
            id: `r${String(index)}`,
          })),
        },
      ],
      version: 1,
      writer,
    }));

    const responses = await Promise.all(
      payloads.map((payload) => putBoard(url, JSON.stringify(payload))),
    );

    expect(responses.map((response) => response.status)).toEqual(payloads.map(() => 200));
    const written = await readFile(filePath, "utf8");
    const whole = payloads.map((payload) => formatJson(payload));
    expect(
      whole.includes(written),
      "the board on disk is not one complete payload: writes interleaved or truncated",
    ).toBe(true);
    await expect(leftoverTmpFiles(dir)).resolves.toEqual([]);
  });

  it("survives a client that dies mid-PUT", async () => {
    const { dir, filePath, port, url } = await startServer();
    await putBoard(url, JSON.stringify(sampleBoard));
    const before = await readFile(filePath);

    await abortMidRequest(
      port,
      [
        "PUT /api/data HTTP/1.1",
        "Host: 127.0.0.1",
        // Without this the content-type guard answers 415 before the body is ever read, and this
        // test would silently stop exercising the interrupted-write path it exists to cover.
        "Content-Type: application/json",
        "Content-Length: 4096",
        "Connection: close",
        "",
        '{"version":1,"project":"truncated"',
      ].join("\r\n"),
    );

    const response = await fetch(`${url}/api/data`);
    expect(response.status).toBe(200);
    expect((await readFile(filePath)).equals(before)).toBe(true);
    await expect(leftoverTmpFiles(dir)).resolves.toEqual([]);
  });
});

describe("GET /api/projects", () => {
  it("lists registered projects with counts and marks stale or unreadable entries missing", async () => {
    const { filePath, registryPath, url } = await startServer();
    await fetch(`${url}/api/data`);
    const countedDir = path.join(path.dirname(filePath), "Counted");
    const corruptDir = path.join(path.dirname(filePath), "Corrupt");
    await mkdir(countedDir);
    await mkdir(corruptDir);
    const countedBoardPath = path.join(countedDir, "gameplan.json");
    const corruptBoardPath = path.join(corruptDir, "gameplan.json");
    const missingBoardPath = path.join(path.dirname(filePath), "Missing", "gameplan.json");
    const countedBoard = {
      project: "Counted",
      sheets: [
        { id: "s1", rows: [{ id: "r1" }, { id: "r2" }] },
        { id: "s2", rows: [{ id: "r3" }] },
        { id: "s3", rows: "not rows" },
      ],
      version: 1,
    };
    await writeFile(countedBoardPath, formatJson(countedBoard), "utf8");
    await writeFile(corruptBoardPath, "{ nope", "utf8");
    const counted = await registerProject(countedBoardPath, registryPath);
    const corrupt = await registerProject(corruptBoardPath, registryPath);
    const missing = await registerProject(missingBoardPath, registryPath);

    const response = await fetch(`${url}/api/projects`);
    const body = (await response.json()) as ProjectListBody;

    expect(response.status).toBe(200);
    expect(body.activeId).toBe(projectIdForPath(filePath));
    expect(
      body.projects.find((project) => project.id === projectIdForPath(filePath)),
    ).toMatchObject({
      items: 0,
      missing: false,
      sheets: 6,
    });
    expect(body.projects.find((project) => project.id === counted.id)).toEqual({
      ...counted,
      items: 3,
      missing: false,
      sheets: 3,
    });
    expect(body.projects.find((project) => project.id === corrupt.id)).toEqual({
      ...corrupt,
      items: 0,
      missing: true,
      sheets: 0,
    });
    expect(body.projects.find((project) => project.id === missing.id)).toEqual({
      ...missing,
      items: 0,
      missing: true,
      sheets: 0,
    });
  });

  it("does not throw when the registry itself is corrupt", async () => {
    const { registryPath, url } = await startServer();
    await writeFile(registryPath, "{ nope", "utf8");

    const response = await fetch(`${url}/api/projects`);
    const body = (await response.json()) as ProjectListBody;

    expect(response.status).toBe(200);
    expect(body.projects).toEqual([]);
  });

  // Well-formed JSON that is not a board: the summary is a read of someone else's file, so it has
  // to survive anything that happens to be sitting at that path.
  it.each([
    ["a top-level array", "[]"],
    ["a top-level scalar", '"not a board"'],
    ["an object with no sheets", '{"project":"x"}'],
    ["an object whose sheets is not an array", '{"sheets":"nope"}'],
  ])("marks %s as missing instead of throwing", async (_label, contents) => {
    const { dir, registryPath, url } = await startServer();
    const oddDir = path.join(dir, "Odd");
    const oddBoardPath = path.join(oddDir, "gameplan.json");
    await mkdir(oddDir);
    await writeFile(oddBoardPath, contents, "utf8");
    const odd = await registerProject(oddBoardPath, registryPath);

    const response = await fetch(`${url}/api/projects`);
    const body = (await response.json()) as ProjectListBody;

    expect(response.status).toBe(200);
    expect(body.projects.find((project) => project.id === odd.id)).toEqual({
      ...odd,
      items: 0,
      missing: true,
      sheets: 0,
    });
  });

  it("counts only the sheets that actually carry rows", async () => {
    const { dir, registryPath, url } = await startServer();
    const raggedDir = path.join(dir, "Ragged");
    const raggedBoardPath = path.join(raggedDir, "gameplan.json");
    await mkdir(raggedDir);
    await writeFile(
      raggedBoardPath,
      // A sheet that is not an object at all, one with no rows key, and one with real rows.
      '{"sheets":["nope",{"id":"s1"},{"id":"s2","rows":[{"id":"r1"},{"id":"r2"}]}]}',
      "utf8",
    );
    const ragged = await registerProject(raggedBoardPath, registryPath);

    const response = await fetch(`${url}/api/projects`);
    const body = (await response.json()) as ProjectListBody;

    expect(body.projects.find((project) => project.id === ragged.id)).toEqual({
      ...ragged,
      items: 2,
      missing: false,
      sheets: 3,
    });
  });
});

describe("POST /api/projects", () => {
  it("creates gameplan.json inside an existing directory and registers it", async () => {
    const { dir, url } = await startServer();
    const projectDir = path.join(dir, "New Game");
    const boardPath = path.join(projectDir, "gameplan.json");
    await mkdir(projectDir);

    const response = await postProject(url, projectDir);
    const body = (await response.json()) as ProjectCreateBody;

    expect(response.status).toBe(200);
    expect(body).toEqual({
      created: true,
      id: projectIdForPath(boardPath),
      name: "New Game",
      path: boardPath,
    });
    expect(parseJson(await readFile(boardPath, "utf8"))).toMatchObject({
      project: "New Game",
      version: 1,
    });
    const projects = ((await (await fetch(`${url}/api/projects`)).json()) as ProjectListBody)
      .projects;
    expect(projects).toContainEqual({
      id: body.id,
      items: 0,
      missing: false,
      name: body.name,
      path: body.path,
      sheets: 6,
    });
  });

  it("registers an existing gameplan.json without overwriting it", async () => {
    const { dir, url } = await startServer();
    const projectDir = path.join(dir, "Existing Game");
    const boardPath = path.join(projectDir, "gameplan.json");
    const existingBoard = {
      project: "Hand Made",
      sheets: [{ id: "s1", rows: [{ id: "r1" }] }],
      version: 1,
    };
    await mkdir(projectDir);
    await writeFile(boardPath, formatJson(existingBoard), "utf8");
    const before = await readFile(boardPath);

    const response = await postProject(url, projectDir);
    const body = (await response.json()) as ProjectCreateBody;

    expect(response.status).toBe(200);
    expect(body).toEqual({
      created: false,
      id: projectIdForPath(boardPath),
      name: "Existing Game",
      path: boardPath,
    });
    expect((await readFile(boardPath)).equals(before)).toBe(true);
  });

  it("rejects a nonexistent directory with 400", async () => {
    const { dir, url } = await startServer();

    const response = await postProject(url, path.join(dir, "missing"));

    expect(response.status).toBe(400);
    expect(parseJson(await response.text())).toHaveProperty("error");
  });

  it("rejects a file path instead of a directory with 400", async () => {
    const { dir, url } = await startServer();
    const filePath = path.join(dir, "not-a-dir");
    await writeFile(filePath, "x", "utf8");

    const response = await postProject(url, filePath);

    expect(response.status).toBe(400);
    expect(parseJson(await response.text())).toHaveProperty("error");
  });

  it("rejects a NUL byte in the directory path with 400", async () => {
    const { dir, url } = await startServer();

    const response = await postProject(url, `${dir}\0bad`);

    expect(response.status).toBe(400);
    expect(parseJson(await response.text())).toHaveProperty("error");
  });

  it.each([
    ["a body that is not an object", "[]"],
    ["a dir that is not a string", '{"dir":42}'],
    ["an empty dir", '{"dir":""}'],
    ["no dir at all", "{}"],
  ])("rejects %s with 400", async (_label, body) => {
    const { url } = await startServer();

    const response = await postRawBody(url, body);

    expect(response.status).toBe(400);
    expect(parseJson(await response.text())).toHaveProperty("error");
  });

  it("rejects malformed JSON with 400", async () => {
    const { url } = await startServer();

    const response = await postRawBody(url, "{ nope");

    expect(response.status).toBe(400);
    expect(parseJson(await response.text())).toHaveProperty("error");
  });

  // stat() fails with ENOTDIR, not ENOENT: the "does it exist?" probe has to answer 400 rather
  // than let an unexpected errno escape as a 500.
  it("rejects a directory nested inside a file with 400", async () => {
    const { dir, url } = await startServer();
    const filePath = path.join(dir, "a-file");
    await writeFile(filePath, "x", "utf8");

    const response = await postRawBody(url, JSON.stringify({ dir: path.join(filePath, "under") }));

    expect(response.status).toBe(400);
    expect(parseJson(await response.text())).toHaveProperty("error");
  });

  // A planted symlink is the one way the exclusive create loses to a file stat() cannot see:
  // stat() follows the dangling link and reports ENOENT, but O_EXCL still refuses it. The board
  // must be registered as-is, and the link's target must never be written through.
  onPosix("does not write through a symlink planted at gameplan.json", async () => {
    const { dir, url } = await startServer();
    const projectDir = path.join(dir, "Symlinked");
    const boardPath = path.join(projectDir, "gameplan.json");
    const target = path.join(dir, "elsewhere.json");
    await mkdir(projectDir);
    await symlink(target, boardPath);

    const response = await postProject(url, projectDir);
    const body = (await response.json()) as ProjectCreateBody;

    expect(response.status).toBe(200);
    expect(body).toMatchObject({ created: false, name: "Symlinked", path: boardPath });
    await expect(readFile(target, "utf8")).rejects.toThrow("ENOENT");
  });

  onPosix("rejects a directory it cannot write into with 400", async () => {
    const { dir, url } = await startServer();
    const projectDir = path.join(dir, "ReadOnly");
    await mkdir(projectDir, { mode: 0o555 });
    // Restore write access afterwards so the temp-dir cleanup can remove it.
    onTestFinished(async () => {
      await chmod(projectDir, 0o755);
    });

    const response = await postProject(url, projectDir);

    expect(response.status).toBe(400);
    expect(parseJson(await response.text())).toHaveProperty("error");
  });
});

describe("PUT /api/projects/active", () => {
  it("switches the active project and /api/data follows it", async () => {
    const { dir, registryPath, url } = await startServer();
    const projectDir = path.join(dir, "Second Game");
    const boardPath = path.join(projectDir, "gameplan.json");
    const secondBoard = {
      project: "Second Game",
      sheets: [{ id: "s1", rows: [{ id: "r1" }] }],
      version: 1,
    };
    await mkdir(projectDir);
    await writeFile(boardPath, formatJson(secondBoard), "utf8");
    const second = await registerProject(boardPath, registryPath);

    const response = await putActiveProject(url, second.id);

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ activeId: second.id });
    expect(parseJson(await (await fetch(`${url}/api/data`)).text())).toEqual(secondBoard);
  });

  it("rejects an unknown project id with 404", async () => {
    const { url } = await startServer();

    const response = await putActiveProject(url, "missing");

    expect(response.status).toBe(404);
    await expect(response.json()).resolves.toEqual({ error: "unknown project" });
  });

  it.each([
    ["a body that is not an object", "[]"],
    ["an id that is not a string", '{"id":42}'],
    ["no id at all", "{}"],
  ])("refuses to switch on %s and keeps the active board", async (_label, body) => {
    const { filePath, url } = await startServer();
    await putBoard(url, JSON.stringify(sampleBoard));

    const response = await putActiveRawBody(url, body);

    expect(response.status).toBe(404);
    await expect(response.json()).resolves.toEqual({ error: "unknown project" });
    expect(parseJson(await (await fetch(`${url}/api/data`)).text())).toEqual(sampleBoard);
    await expect(readFile(filePath, "utf8")).resolves.toBe(formatJson(sampleBoard));
  });

  it("rejects malformed JSON with 400", async () => {
    const { url } = await startServer();

    const response = await putActiveRawBody(url, "{ nope");

    expect(response.status).toBe(400);
    expect(parseJson(await response.text())).toHaveProperty("error");
  });
});

describe("DELETE /api/projects", () => {
  /** Register a second board next to the launch one and return its entry. */
  const secondProject = async (dir: string, registryPath: string): Promise<ProjectEntry> => {
    const boardPath = path.join(dir, "Second Game", "gameplan.json");
    await mkdir(path.dirname(boardPath));
    await writeFile(boardPath, formatJson(sampleBoard), "utf8");
    return await registerProject(boardPath, registryPath);
  };

  it("forgets the project and hands back the list it is left with", async () => {
    const { dir, filePath, registryPath, url } = await startServer();
    const second = await secondProject(dir, registryPath);

    const response = await deleteProject(url, second.id);

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      activeId: projectIdForPath(filePath),
      projects: [
        expect.objectContaining({ id: projectIdForPath(filePath), name: path.basename(dir) }),
      ],
    });
  });

  // The registry is a bookmark list. Nothing in it is allowed to delete somebody's plan.
  it("leaves the board file untouched on disk", async () => {
    const { dir, registryPath, url } = await startServer();
    const second = await secondProject(dir, registryPath);

    await deleteProject(url, second.id);

    await expect(readFile(second.path, "utf8")).resolves.toBe(formatJson(sampleBoard));
  });

  // Clearing out an entry whose board has moved or been deleted is the main reason to remove one.
  it("removes an entry whose board file is gone", async () => {
    const { dir, registryPath, url } = await startServer();
    const stale = await registerProject(path.join(dir, "Vanished", "gameplan.json"), registryPath);

    const response = await deleteProject(url, stale.id);

    expect(response.status).toBe(200);
    const body = (await response.json()) as { projects: { id: string }[] };
    expect(body.projects.map((entry) => entry.id)).not.toContain(stale.id);
  });

  // Removing the open board would leave the header naming a project the switcher no longer lists.
  it("refuses to remove the project that is open, and keeps serving it", async () => {
    const { filePath, url } = await startServer();
    await putBoard(url, JSON.stringify(sampleBoard));

    const response = await deleteProject(url, projectIdForPath(filePath));

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({
      error: "cannot remove the project that is open",
    });
    expect(parseJson(await (await fetch(`${url}/api/data`)).text())).toEqual(sampleBoard);
  });

  it.each([
    ["an unknown id", "nosuchid"],
    ["an id that is not a string", 42],
    ["no id at all", undefined],
  ])("rejects %s with 404", async (_label, id) => {
    const { url } = await startServer();

    const response = await deleteProject(url, id);

    expect(response.status).toBe(404);
    await expect(response.json()).resolves.toEqual({ error: "unknown project" });
  });

  it("rejects malformed JSON with 400", async () => {
    const { url } = await startServer();

    const response = await fetch(`${url}/api/projects`, {
      body: "{ nope",
      headers: { "Content-Type": "application/json" },
      method: "DELETE",
    });

    expect(response.status).toBe(400);
    expect(parseJson(await response.text())).toHaveProperty("error");
  });

  it("refuses a body that is not application/json", async () => {
    const { dir, registryPath, url } = await startServer();
    const second = await secondProject(dir, registryPath);

    const response = await fetch(`${url}/api/projects`, {
      body: JSON.stringify({ id: second.id }),
      headers: { "Content-Type": "text/plain" },
      method: "DELETE",
    });

    expect(response.status).toBe(415);
    // The entry survives: the guard runs before anything is written.
    const listed = (await (await fetch(`${url}/api/projects`)).json()) as {
      projects: { id: string }[];
    };
    expect(listed.projects.map((entry) => entry.id)).toContain(second.id);
  });
});

describe("mutating request guards", () => {
  it("rejects text/plain on PUT /api/data with 415", async () => {
    const { filePath, url } = await startServer();
    await putBoard(url, JSON.stringify(sampleBoard));
    const before = await readFile(filePath);

    const response = await fetch(`${url}/api/data`, {
      body: JSON.stringify({ project: "Pwned", sheets: [], version: 1 }),
      headers: { "Content-Type": "text/plain" },
      method: "PUT",
    });

    expect(response.status).toBe(415);
    expect((await readFile(filePath)).equals(before)).toBe(true);
  });

  it("rejects text/plain on POST /api/projects with 415", async () => {
    const { dir, url } = await startServer();
    const projectDir = path.join(dir, "Blocked");
    await mkdir(projectDir);

    const response = await fetch(`${url}/api/projects`, {
      body: JSON.stringify({ dir: projectDir }),
      headers: { "Content-Type": "text/plain" },
      method: "POST",
    });

    expect(response.status).toBe(415);
    await expect(readFile(path.join(projectDir, "gameplan.json"), "utf8")).rejects.toThrow(
      "ENOENT",
    );
  });

  it("rejects text/plain on PUT /api/projects/active with 415", async () => {
    const { url } = await startServer();
    await putBoard(url, JSON.stringify(sampleBoard));

    const response = await fetch(`${url}/api/projects/active`, {
      body: JSON.stringify({ id: "anything" }),
      headers: { "Content-Type": "text/plain" },
      method: "PUT",
    });

    expect(response.status).toBe(415);
    expect(parseJson(await (await fetch(`${url}/api/data`)).text())).toEqual(sampleBoard);
  });

  // fetch() always attaches a Content-Type to a body, so the header can only go missing at this
  // level. A mutating request that names no type at all must be refused just like a wrong one.
  it("rejects a write that carries no Content-Type at all with 415", async () => {
    const { filePath, port, url } = await startServer();
    await putBoard(url, JSON.stringify(sampleBoard));
    const before = await readFile(filePath);
    const body = '{"project":"pwned","sheets":[],"version":1}';

    const response = await rawRequest(
      port,
      [
        "PUT /api/data HTTP/1.0",
        "Host: 127.0.0.1",
        `Content-Length: ${String(body.length)}`,
        "",
        body,
      ].join("\r\n"),
    );

    expect(response.status).toBe(415);
    expect((await readFile(filePath)).equals(before)).toBe(true);
  });

  it("accepts application/json with a charset suffix", async () => {
    const { url } = await startServer();

    const response = await fetch(`${url}/api/data`, {
      body: JSON.stringify(sampleBoard),
      headers: { "Content-Type": "application/json; charset=utf-8" },
      method: "PUT",
    });

    expect(response.status).toBe(200);
  });

  it("rejects a non-loopback Origin before project creation side effects", async () => {
    const { dir, url } = await startServer();
    const projectDir = path.join(dir, "Origin Blocked");
    await mkdir(projectDir);

    const response = await fetch(`${url}/api/projects`, {
      body: JSON.stringify({ dir: projectDir }),
      headers: { "Content-Type": "application/json", Origin: "http://evil.example" },
      method: "POST",
    });

    expect(response.status).toBe(403);
    await expect(readFile(path.join(projectDir, "gameplan.json"), "utf8")).rejects.toThrow(
      "ENOENT",
    );
  });

  it("allows a loopback Origin", async () => {
    const { port, url } = await startServer();

    const response = await fetch(`${url}/api/data`, {
      body: JSON.stringify(sampleBoard),
      headers: {
        "Content-Type": "application/json",
        Origin: `http://127.0.0.1:${String(port)}`,
      },
      method: "PUT",
    });

    expect(response.status).toBe(200);
  });

  it("refuses an Origin that is not a URL at all", async () => {
    const { url } = await startServer();

    const response = await fetch(`${url}/api/data`, {
      headers: { Origin: "not a url" },
    });

    expect(response.status).toBe(403);
    await expect(response.text()).resolves.toBe("forbidden");
  });

  // Node folds repeated Origin headers into one comma-joined value. That is not a parseable URL,
  // so a caller cannot smuggle a loopback origin past the guard by sending a second one.
  it("refuses a forged pair of Origin headers", async () => {
    const { port } = await startServer();

    const response = await rawRequest(
      port,
      [
        "GET /api/data HTTP/1.0",
        "Host: 127.0.0.1",
        "Origin: http://evil.example",
        `Origin: http://127.0.0.1:${String(port)}`,
        "",
        "",
      ].join("\r\n"),
    );

    expect(response.status).toBe(403);
    expect(response.body).toBe("forbidden");
  });
});

describe("routing", () => {
  it("answers 404 for an unknown route", async () => {
    const { url } = await startServer();

    const response = await fetch(`${url}/nope`);

    expect(response.status).toBe(404);
    expect(response.headers.get("content-type")).toBe("text/plain");
    await expect(response.text()).resolves.toBe("not found");
  });

  it.each(["POST", "DELETE", "PATCH"])(
    "answers 404, not 500, for %s on /api/data",
    async (method) => {
      const { filePath, url } = await startServer();
      await putBoard(url, JSON.stringify(sampleBoard));
      const before = await readFile(filePath);

      const response = await fetch(`${url}/api/data`, { body: "[]", method });

      expect(response.status).toBe(404);
      expect((await readFile(filePath)).equals(before)).toBe(true);
    },
  );

  // Characterisation: "/" ignores the method, so POST / serves the app instead of 405.
  it("serves the app for POST /", async () => {
    const { url } = await startServer();

    const response = await fetch(url, { body: "x", method: "POST" });

    expect(response.status).toBe(200);
  });
});

describe("host allowlist", () => {
  it.each(["127.0.0.1", "127.0.0.1:7777", "localhost", "localhost:8080", "[::1]", "[::1]:7777"])(
    "serves a request whose Host is %s",
    async (host) => {
      const { port } = await startServer();

      const response = await rawRequest(port, rawGet("/api/data", host));

      expect(response.status).toBe(200);
      expect(parseJson(response.body)).toMatchObject({ project: "DemoGame" });
    },
  );

  it("matches the loopback names case-insensitively", async () => {
    const { port } = await startServer();

    const response = await rawRequest(port, rawGet("/", "LocalHost:7777"));

    expect(response.status).toBe(200);
  });

  it.each([
    "evil.com",
    "evil.com:7777",
    "127.0.0.1.evil.com",
    "localhost.evil.com",
    "notlocalhost",
    "0.0.0.0",
    "[::1",
    "127.0.0.2",
  ])("refuses a request whose Host is %s", async (host) => {
    const { created, port } = await startServer();

    const response = await rawRequest(port, rawGet("/api/data", host));

    expect(response.status).toBe(403);
    expect(response.body).toBe("forbidden");
    // A refused request must not even create the board, let alone hand it over.
    expect(created).toEqual([]);
  });

  it("refuses a request with no Host header at all", async () => {
    const { port } = await startServer();

    const response = await rawRequest(port, rawGet("/api/data", null));

    expect(response.status).toBe(403);
    expect(response.body).toBe("forbidden");
  });

  it("refuses the app html to a forged host", async () => {
    const { port } = await startServer();

    const response = await rawRequest(port, rawGet("/", "evil.com"));

    expect(response.status).toBe(403);
    expect(response.body).not.toContain("<main>board</main>");
  });

  it("refuses a write from a forged host and leaves the board untouched", async () => {
    const { filePath, port, url } = await startServer();
    await putBoard(url, JSON.stringify(sampleBoard));
    const before = await readFile(filePath);
    const body = '{"project":"pwned","sheets":[],"version":1}';

    const response = await rawRequest(
      port,
      [
        "PUT /api/data HTTP/1.0",
        "Host: evil.com",
        "Content-Type: application/json",
        `Content-Length: ${String(body.length)}`,
        "",
        body,
      ].join("\r\n"),
    );

    expect(response.status).toBe(403);
    expect((await readFile(filePath)).equals(before)).toBe(true);
  });
});

describe("path traversal", () => {
  it("reaches the handler over a raw socket (control for the traversal cases)", async () => {
    const { port } = await startServer();

    const response = await rawRequest(port, rawGet("/nope"));

    expect(response.status).toBe(404);
    expect(response.body).toBe("not found");
  });

  it.each([
    "/../../../../etc/passwd",
    "/./../../../../etc/passwd",
    "/..%2f..%2f..%2f..%2fetc/passwd",
    "/%2e%2e/%2e%2e/%2e%2e/etc/passwd",
    "/....//....//etc/passwd",
    "//etc/passwd",
    "/api/data/../../../../etc/passwd",
  ])("cannot escape the router with %s", async (target) => {
    const { port } = await startServer();

    const response = await rawRequest(port, rawGet(target));

    expect(response.status).toBe(404);
    expect(response.body).toBe("not found");
    expect(response.body).not.toContain("root:");
  });

  it("cannot escape with backslashes", async () => {
    const { port } = await startServer();

    const response = await rawRequest(port, rawGet("/..\\..\\..\\etc\\passwd"));

    // Node's parser may reject the target outright; either way nothing is read from disk.
    expect([400, 404]).toContain(response.status);
    expect(response.body).not.toContain("root:");
  });
});
