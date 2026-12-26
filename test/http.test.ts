import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { chmod, mkdir, readdir, readFile, rename, rm, symlink, writeFile } from "node:fs/promises";
import * as os from "node:os";
import path from "node:path";
import * as process from "node:process";

import { describe, expect, it, onTestFinished } from "vitest";

import { browseRootsFor, createGameplanServer } from "../src/http.js";
import { projectIdForPath, registerProject } from "../src/projects.js";
import type { ProjectEntry } from "../src/types.js";
import { ensureBoardFile, formatJson } from "../src/store.js";
import {
  abortMidRequest,
  captureStderr,
  listenOnEphemeralPort,
  rawRequest,
  type RawResponse,
  temporaryDirectory,
} from "./helpers.js";

const APP_HTML = "<!doctype html><title>gameplan</title><main>board</main>";

interface Harness {
  dir: string;
  filePath: string;
  port: number;
  registryPath: string;
  url: string;
}

interface ProjectOverview {
  id: string;
  invalid: boolean;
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

interface BrowseDirectory {
  hasBoard: boolean;
  name: string;
  path: string;
}

interface BrowseRoot {
  name: string;
  path: string;
}

interface BrowseBody {
  dirs: BrowseDirectory[];
  parent: string | null;
  path: string;
  roots: BrowseRoot[];
  sep: string;
}

const parseJson = (text: string): unknown => JSON.parse(text) as unknown;

const fetchText = async (url: string): Promise<string> => {
  const response = await fetch(url);
  return await response.text();
};

const fetchJson = async (url: string): Promise<unknown> => parseJson(await fetchText(url));

// The board is written from the template first, as launching the tool does: the server itself
// never creates one.
const startServer = async (): Promise<Harness> => {
  const directory = await temporaryDirectory();
  const filePath = path.join(directory, "gameplan.json");
  const registryPath = path.join(directory, "registry", "projects.json");
  await ensureBoardFile({ filePath, projectName: "DemoGame" });
  await registerProject(filePath, registryPath);
  const server = createGameplanServer({ appHtml: APP_HTML, filePath, registryPath });

  const running = await listenOnEphemeralPort(server);
  return { dir: directory, filePath, registryPath, ...running };
};

const expectMissingBoard = async (response: Response): Promise<void> => {
  expect(response.status).toBe(404);
  await expect(response.json()).resolves.toStrictEqual({ error: "board file is missing" });
};

const leftoverTemporaryFiles = async (directory: string): Promise<string[]> => {
  const names = await readdir(directory);
  return names.filter((name) => name.includes(".tmp"));
};

const putBoard = async (url: string, body: string): Promise<Response> =>
  fetch(`${url}/api/data`, {
    body,
    headers: { "Content-Type": "application/json" },
    method: "PUT",
  });

const postProject = async (url: string, directory: string): Promise<Response> =>
  fetch(`${url}/api/projects`, {
    body: JSON.stringify({ dir: directory }),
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

const browse = async (url: string, directory: string | undefined): Promise<Response> => {
  const suffix = directory === undefined ? "" : `?dir=${encodeURIComponent(directory)}`;
  return fetch(`${url}/api/browse${suffix}`);
};

/**
Post a body the JSON.stringify-based helpers cannot express: a non-object, or a bad `dir`.
*/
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

/**
Symlinks and unwritable directories are POSIX facts; Windows does not reproduce them.
*/
const isWindows = process.platform === "win32";

/**
HTTP/1.0 keeps the response unchunked, so the raw body is the body.
*/
const rawGet = (target: string, host = "127.0.0.1"): string =>
  `GET ${target} HTTP/1.0\r\nHost: ${host}\r\n\r\n`;
const rawGetWithoutHost = (target: string): string => `GET ${target} HTTP/1.0\r\n\r\n`;

const expectBrowseRoots = (roots: BrowseRoot[]): void => {
  if (process.platform === "win32") {
    expect(roots.every((root) => /^[A-Z]:\\$/u.test(root.name) && root.path === root.name)).toBe(
      true,
    );
    expect(roots.map((root) => root.name)).toStrictEqual(
      roots.map((root) => root.name).toSorted((left, right) => left.localeCompare(right)),
    );

    return;
  }

  expect(roots).toStrictEqual([
    { name: "/", path: "/" },
    { name: "~", path: os.homedir() },
  ]);
};

const expectJsonError = async (response: Response): Promise<void> => {
  expect(response.status).toBe(400);

  const body = (await response.json()) as Record<string, unknown>;

  expect(Object.keys(body)).toStrictEqual(["error"]);
  expect(body["error"]).toBeTypeOf("string");
};

const sampleBoard = { project: "DemoGame", sheets: [], version: 1 };

// The board's resolved path and its bytes, as the server tags a revision.
const etagOf = (filePath: string, bytes: Buffer | string): string =>
  `"${createHash("sha256").update(realpathSync(filePath)).update("\0").update(bytes).digest("hex")}"`;

// A server whose board already holds the sample, plus that board's bytes to compare against.
const startServerWithBoard = async (): Promise<Harness & { before: Buffer }> => {
  const harness = await startServer();
  await putBoard(harness.url, JSON.stringify(sampleBoard));
  return { ...harness, before: await readFile(harness.filePath) };
};

// A server and a plain file beside its board, for paths that must name a directory.
const startServerWithPlainFile = async (): Promise<Harness & { plainFile: string }> => {
  const harness = await startServer();
  const plainFile = path.join(harness.dir, "not-a-dir");
  await writeFile(plainFile, "x", "utf8");
  return { ...harness, plainFile };
};

describe("/ via GET", () => {
  it("serves the app html", async () => {
    expect.hasAssertions();

    const { url } = await startServer();

    const response = await fetch(url);

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(response.headers.get("cache-control")).toBe("no-store");
    await expect(response.text()).resolves.toBe(APP_HTML);
  });

  it("serves the app html for a query string", async () => {
    expect.hasAssertions();

    const { url } = await startServer();

    const response = await fetch(`${url}/?sheet=bugs`);

    expect(response.status).toBe(200);
    await expect(response.text()).resolves.toBe(APP_HTML);
  });

  it("answers HEAD with headers and no body", async () => {
    expect.hasAssertions();

    const { url } = await startServer();

    const response = await fetch(url, { method: "HEAD" });

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("text/html; charset=utf-8");
    await expect(response.text()).resolves.toBe("");
  });
});

describe("/api/data via GET", () => {
  it("serves the board on disk, as it is on disk", async () => {
    expect.hasAssertions();

    const { filePath, url } = await startServer();

    const response = await fetch(`${url}/api/data`);
    const text = await response.text();

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/json");
    expect(parseJson(text)).toMatchObject({ project: "DemoGame", version: 1 });
    await expect(readFile(filePath, "utf8")).resolves.toBe(text);
  });

  it("answers 404 for a board file that is missing, and creates nothing", async () => {
    expect.hasAssertions();

    const directory = await temporaryDirectory();
    const server = createGameplanServer({
      appHtml: APP_HTML,
      filePath: path.join(directory, "gone", "sub", "gameplan.json"),
      registryPath: path.join(directory, "projects.json"),
    });
    const { url } = await listenOnEphemeralPort(server);

    await expectMissingBoard(await fetch(`${url}/api/data`));

    await expect(readdir(directory)).resolves.toStrictEqual([]);
  });

  it("answers 404 once the board file is deleted while the server runs, and leaves it deleted", async () => {
    expect.hasAssertions();

    const { dir, filePath, url } = await startServer();
    await rm(filePath);

    await expectMissingBoard(await fetch(`${url}/api/data`));

    await expect(readdir(dir)).resolves.toStrictEqual(["registry"]);
  });

  it("does not recreate the folder of a project switched to after it was deleted", async () => {
    expect.hasAssertions();

    const { dir, registryPath, url } = await startServer();
    const goneDirectory = path.join(dir, "gone");
    const goneBoardPath = path.join(goneDirectory, "sub", "gameplan.json");
    await ensureBoardFile({ filePath: goneBoardPath, projectName: "Gone" });
    const gone = await registerProject(goneBoardPath, registryPath);
    await rm(goneDirectory, { recursive: true });
    await putActiveProject(url, gone.id);

    await expectMissingBoard(await fetch(`${url}/api/data`));

    await expect(readdir(dir)).resolves.not.toContain("gone");
  });

  it("serves a board that starts with a byte-order mark, tagged with the bytes on disk", async () => {
    expect.hasAssertions();

    const { filePath, url } = await startServer();
    const bytes = `\u{FEFF}${formatJson(sampleBoard)}`;
    await writeFile(filePath, bytes, "utf8");

    const response = await fetch(`${url}/api/data`);

    expect(response.status).toBe(200);
    expect(response.headers.get("etag")).toBe(etagOf(filePath, await readFile(filePath)));
    await expect(response.json()).resolves.toStrictEqual(sampleBoard);
  });

  it.each([
    ["merge-conflict markers", '<<<<<<< HEAD\n{"sheets":[]}\n=======\n{"sheets":[]}\n>>>>>>> b\n'],
    ["JSON that is not a board", '{"project":"x"}'],
    ["an empty file", ""],
  ])("answers 422 with a named error for a board file holding %s", async (_label, contents) => {
    expect.hasAssertions();

    const { filePath, url } = await startServer();
    await fetch(`${url}/api/data`);
    await writeFile(filePath, contents, "utf8");

    const response = await fetch(`${url}/api/data`);

    expect(response.status).toBe(422);
    await expect(response.json()).resolves.toStrictEqual({ error: "board file is not valid" });
    await expect(readFile(filePath, "utf8")).resolves.toBe(contents);
  });

  it("routes on the exact path: /api/data?x=1 is not the api", async () => {
    expect.hasAssertions();

    const { url } = await startServer();

    const response = await fetch(`${url}/api/data?x=1`);

    expect(response.status).toBe(404);
  });

  it("answers 500, not a crash, when the board cannot be read", async () => {
    expect.hasAssertions();

    const directory = await temporaryDirectory();
    const server = createGameplanServer({
      appHtml: APP_HTML,
      filePath: directory, // a directory: readFile fails with EISDIR
    });
    const { url } = await listenOnEphemeralPort(server);

    const response = await fetch(`${url}/api/data`);

    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toStrictEqual({ error: "could not read the board" });
  });
});

describe("/api/browse via GET", () => {
  it("defaults to the directory containing the active project's board", async () => {
    expect.hasAssertions();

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

  // The picker is how a user finds a project whose folder was moved.
  it("starts at the nearest folder that still exists when the open board's is gone", async () => {
    expect.hasAssertions();

    const { dir, registryPath, url } = await startServer();
    const board = path.join(dir, "Moved", "plan", "gameplan.json");
    const moved = await registerProject(board, registryPath);
    await putActiveProject(url, moved.id);

    const response = await browse(url, undefined);
    const body = (await response.json()) as BrowseBody;

    expect(response.status).toBe(200);
    expect(body.path).toBe(dir);
    expect(body.dirs.map((entry) => entry.name)).toStrictEqual(["registry"]);
  });

  it("lists only child directories, sorted by name, and marks direct boards", async () => {
    expect.hasAssertions();

    const { dir, url } = await startServer();
    const browseDirectory = path.join(dir, "Browse Me");
    const alpha = path.join(browseDirectory, "Alpha");
    const beta = path.join(browseDirectory, "beta");
    const zeta = path.join(browseDirectory, "zeta");
    await mkdir(alpha, { recursive: true });
    await mkdir(beta);
    await mkdir(zeta);
    await writeFile(path.join(browseDirectory, "aardvark.txt"), "not a directory", "utf8");
    await writeFile(path.join(alpha, "gameplan.json"), "{}", "utf8");

    const response = await browse(url, browseDirectory);
    const body = (await response.json()) as BrowseBody;

    expect(response.status).toBe(200);
    expect(body).toMatchObject({
      parent: dir,
      path: browseDirectory,
      sep: path.sep,
    });

    expectBrowseRoots(body.roots);

    expect(body.dirs).toStrictEqual([
      { hasBoard: true, name: "Alpha", path: alpha },
      { hasBoard: false, name: "beta", path: beta },
      { hasBoard: false, name: "zeta", path: zeta },
    ]);
  });

  it("reports no parent at a filesystem root", async () => {
    expect.hasAssertions();

    const { dir, url } = await startServer();
    const root = path.parse(dir).root;

    const response = await browse(url, root);
    const body = (await response.json()) as BrowseBody;

    expect(response.status).toBe(200);
    expect(body.path).toBe(path.resolve(root));
    expect(body.parent).toBeNull();
  });

  it("rejects a query that omits dir with 400", async () => {
    expect.hasAssertions();

    const { url } = await startServer();

    const response = await fetch(`${url}/api/browse?x=1`);

    await expectJsonError(response);
  });

  it("rejects repeated dir parameters as a non-string value with 400", async () => {
    expect.hasAssertions();

    const { dir, url } = await startServer();
    const encodedDirectory = encodeURIComponent(dir);

    const response = await fetch(
      `${url}/api/browse?dir=${encodedDirectory}&dir=${encodedDirectory}`,
    );

    await expectJsonError(response);
  });

  it("rejects an empty dir with 400", async () => {
    expect.hasAssertions();

    const { url } = await startServer();

    const response = await fetch(`${url}/api/browse?dir=`);

    await expectJsonError(response);
  });

  it("rejects a NUL byte in dir with 400", async () => {
    expect.hasAssertions();

    const { dir, url } = await startServer();

    const response = await browse(url, `${dir}\0bad`);

    await expectJsonError(response);
  });

  it("rejects a nonexistent dir with 400", async () => {
    expect.hasAssertions();

    const { dir, url } = await startServer();

    const response = await browse(url, path.join(dir, "missing"));

    await expectJsonError(response);
  });

  it("rejects a dir nested inside a file with 400", async () => {
    expect.hasAssertions();

    const { plainFile: filePath, url } = await startServerWithPlainFile();

    const response = await browse(url, path.join(filePath, "under"));

    await expectJsonError(response);
  });

  // stat() fails with ENAMETOOLONG: no directory can have that name, so it does not exist.
  it("rejects a directory name longer than the file system allows with 400", async () => {
    expect.hasAssertions();

    const { dir, url } = await startServer();

    const response = await browse(url, path.join(dir, "a".repeat(300)));

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toStrictEqual({
      error: "dir must be an existing directory",
    });
  });

  it("rejects a file path with 400", async () => {
    expect.hasAssertions();

    const { plainFile: filePath, url } = await startServerWithPlainFile();

    const response = await browse(url, filePath);

    await expectJsonError(response);
  });

  it.skipIf(isWindows)("rejects an unreadable directory with 400", async () => {
    expect.hasAssertions();

    const { dir, url } = await startServer();
    const unreadableDirectory = path.join(dir, "Unreadable");
    await mkdir(unreadableDirectory, { mode: 0o000 });
    onTestFinished(async () => {
      await chmod(unreadableDirectory, 0o755);
    });

    try {
      await readdir(unreadableDirectory);
      return;
    } catch {
      // The route must translate this same filesystem denial into a client error.
    }

    const response = await browse(url, unreadableDirectory);

    await expectJsonError(response);
  });

  it.skipIf(isWindows)(
    "skips dangling entries inside an otherwise listable directory",
    async () => {
      expect.hasAssertions();

      const { dir, url } = await startServer();
      const browseDirectory = path.join(dir, "Loose Entries");
      const goodDirectory = path.join(browseDirectory, "Good");
      await mkdir(goodDirectory, { recursive: true });
      await symlink(path.join(browseDirectory, "missing"), path.join(browseDirectory, "Dangling"));

      const response = await browse(url, browseDirectory);
      const body = (await response.json()) as BrowseBody;

      expect(response.status).toBe(200);
      expect(body.dirs).toStrictEqual([{ hasBoard: false, name: "Good", path: goodDirectory }]);
    },
  );

  it.skipIf(isWindows)("lists a symlink that points at a directory", async () => {
    expect.hasAssertions();

    const { dir, url } = await startServer();
    const browseDirectory = path.join(dir, "Links");
    const realDirectory = path.join(dir, "Real Game");
    const linkedDirectory = path.join(browseDirectory, "Linked Game");
    await mkdir(browseDirectory);
    await mkdir(realDirectory);
    await writeFile(path.join(realDirectory, "gameplan.json"), "{}", "utf8");
    await symlink(realDirectory, linkedDirectory);

    const response = await browse(url, browseDirectory);
    const body = (await response.json()) as BrowseBody;

    expect(response.status).toBe(200);
    expect(body.dirs).toStrictEqual([
      { hasBoard: true, name: "Linked Game", path: linkedDirectory },
    ]);
  });

  // Two names that differ only in case collide once lower-cased, so the comparator has to fall
  // through to a stable tiebreak rather than leaving their order up to the filesystem.
  it.skipIf(isWindows)("orders siblings that differ only by case", async () => {
    expect.hasAssertions();

    const { dir, url } = await startServer();
    const browseDirectory = path.join(dir, "cased");
    await mkdir(browseDirectory);
    await mkdir(path.join(browseDirectory, "alpha"));
    await mkdir(path.join(browseDirectory, "Alpha"));
    await mkdir(path.join(browseDirectory, "beta"));

    const response = await browse(url, browseDirectory);
    const body = (await response.json()) as BrowseBody;

    // Deterministic, and grouped: the case-insensitive pass keeps the two Alphas adjacent, and the
    // tiebreak settles them (localeCompare puts lowercase first).
    expect(body.dirs.map((entry) => entry.name)).toStrictEqual(["alpha", "Alpha", "beta"]);
  });

  it.skipIf(isWindows)(
    "reports an unreadable parent as unreadable rather than missing",
    async () => {
      expect.hasAssertions();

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
      await expect(response.json()).resolves.toStrictEqual({ error: "dir is unreadable" });
    },
  );
});

describe(browseRootsFor, () => {
  it("offers root and home away from Windows", async () => {
    expect.hasAssertions();
    await expect(browseRootsFor("linux", undefined, "/home/ada")).resolves.toStrictEqual([
      { name: "/", path: "/" },
      { name: "~", path: "/home/ada" },
    ]);
  });

  // The drive scan cannot run on the machine testing it, hence the injected probe.
  it("offers every drive that exists on Windows", async () => {
    expect.hasAssertions();

    const seen: string[] = [];
    const isDirectory = (target: string): Promise<boolean> => {
      seen.push(target);
      return Promise.resolve(target === "C:\\" || target === "E:\\");
    };

    await expect(browseRootsFor("win32", isDirectory)).resolves.toStrictEqual([
      { name: "C:\\", path: "C:\\" },
      { name: "E:\\", path: "E:\\" },
    ]);
    expect(seen).toHaveLength(26);
    expect(seen[0]).toBe("A:\\");
  });

  // With the real probe on a machine that has no drive letters, every candidate simply misses.
  it.skipIf(isWindows)("finds no Windows drives on a POSIX filesystem", async () => {
    expect.hasAssertions();
    await expect(browseRootsFor("win32")).resolves.toStrictEqual([]);
  });
});

describe("/api/data via PUT", () => {
  it("persists the board and serves it back", async () => {
    expect.hasAssertions();

    const { url } = await startServer();

    const response = await putBoard(url, JSON.stringify(sampleBoard));

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/json");
    await expect(response.text()).resolves.toBe('{"ok":true}');
    await expect(fetchJson(`${url}/api/data`)).resolves.toStrictEqual(sampleBoard);
  });

  it("writes a pretty-printed file so the board stays diffable", async () => {
    expect.hasAssertions();

    const { filePath, url } = await startServer();

    await putBoard(url, JSON.stringify(sampleBoard));

    await expect(readFile(filePath, "utf8")).resolves.toBe(formatJson(sampleBoard));
  });

  it("leaves no temp file behind on the success path", async () => {
    expect.hasAssertions();

    const { dir, url } = await startServer();

    await putBoard(url, JSON.stringify(sampleBoard));

    await expect(leftoverTemporaryFiles(dir)).resolves.toStrictEqual([]);
  });

  it("rejects malformed JSON with 400 and leaves the file byte-for-byte intact", async () => {
    expect.hasAssertions();

    const { before, dir, filePath, url } = await startServerWithBoard();

    const response = await putBoard(url, '{"sheets": [ nope');

    expect(response.status).toBe(400);
    expect(response.headers.get("content-type")).toBe("application/json");
    expect(parseJson(await response.text())).toHaveProperty("error");
    await expect(readFile(filePath)).resolves.toStrictEqual(before);
    await expect(leftoverTemporaryFiles(dir)).resolves.toStrictEqual([]);
  });

  it("rejects an empty body with 400", async () => {
    expect.hasAssertions();

    const { before, filePath, url } = await startServerWithBoard();

    const response = await putBoard(url, "");

    expect(response.status).toBe(400);
    await expect(readFile(filePath)).resolves.toStrictEqual(before);
  });

  // Valid JSON that is not a board would destroy the plan. The file is its only copy.
  it.each(["null", "[]", '"a board"', "42", "true", "{}", '{"sheets":"nope"}', '{"sheets":null}'])(
    "rejects %s with 400: it is JSON, but it is not a board",
    async (body) => {
      expect.hasAssertions();

      const { before, dir, filePath, url } = await startServerWithBoard();

      const response = await putBoard(url, body);

      expect(response.status).toBe(400);
      expect(parseJson(await response.text())).toHaveProperty("error");
      await expect(readFile(filePath)).resolves.toStrictEqual(before);
      await expect(leftoverTemporaryFiles(dir)).resolves.toStrictEqual([]);
    },
  );

  // The guard is structural, not a schema: version, project, columns and rows stay the board's
  // business, so the redesign can change them without touching the server.
  it("accepts any object with a sheets array", async () => {
    expect.hasAssertions();

    const { filePath, url } = await startServer();

    const response = await putBoard(url, '{"sheets":[],"anything":"else"}');

    expect(response.status).toBe(200);
    expect(parseJson(await readFile(filePath, "utf8"))).toStrictEqual({
      anything: "else",
      sheets: [],
    });
  });

  it("round-trips a multi-megabyte board", async () => {
    expect.hasAssertions();

    const { url } = await startServer();
    const board = {
      project: "Big",
      sheets: [
        {
          columns: [{ id: "c1", name: "Note", type: "text" }],
          id: "s1",
          name: "Sheet",
          rows: Array.from({ length: 30_000 }, (_, index) => ({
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
    await expect(fetchJson(`${url}/api/data`)).resolves.toStrictEqual(board);
  });

  it("keeps the file whole under concurrent writes: last write wins, never interleaved", async () => {
    expect.hasAssertions();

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

    expect(responses.map((response) => response.status)).toStrictEqual(payloads.map(() => 200));

    const written = await readFile(filePath, "utf8");
    const whole = payloads.map((payload) => formatJson(payload));

    expect(
      whole,
      "the board on disk is not one complete payload: writes interleaved or truncated",
    ).toContain(written);
    await expect(leftoverTemporaryFiles(dir)).resolves.toStrictEqual([]);
  });

  it("survives a client that dies mid-PUT", async () => {
    expect.hasAssertions();

    const { before, dir, filePath, port, url } = await startServerWithBoard();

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
    await expect(readFile(filePath)).resolves.toStrictEqual(before);
    await expect(leftoverTemporaryFiles(dir)).resolves.toStrictEqual([]);
  });
});

const putBoardIfMatch = async (url: string, body: string, etag: string): Promise<Response> =>
  fetch(`${url}/api/data`, {
    body,
    headers: { "Content-Type": "application/json", "If-Match": etag },
    method: "PUT",
  });

const readEtag = async (url: string): Promise<string> => {
  const response = await fetch(`${url}/api/data`);
  await response.text();
  return response.headers.get("etag") ?? "";
};

const expectStale = async (response: Response): Promise<void> => {
  expect(response.status).toBe(412);
  await expect(response.json()).resolves.toStrictEqual({ error: "board changed elsewhere" });
};

describe("board revisions via ETag and If-Match", () => {
  it("tags a read with the hash of the exact bytes on disk", async () => {
    expect.hasAssertions();

    const { filePath, url } = await startServerWithBoard();
    // Not the server's own formatting, so a hash of a re-serialised board would differ.
    await writeFile(filePath, '{"sheets":[] ,"by":"hand"}', "utf8");

    const response = await fetch(`${url}/api/data`);

    expect(response.status).toBe(200);
    expect(response.headers.get("etag")).toBe(etagOf(filePath, await readFile(filePath)));
  });

  it("answers 304 without the board while If-None-Match names the current bytes", async () => {
    expect.hasAssertions();

    const { filePath, url } = await startServerWithBoard();
    const etag = await readEtag(url);

    const same = await fetch(`${url}/api/data`, { headers: { "If-None-Match": etag } });

    expect(same.status).toBe(304);
    expect(same.headers.get("etag")).toBe(etag);
    expect(same.headers.get("gameplan-project")).toBe(projectIdForPath(filePath));
    await expect(same.text()).resolves.toBe("");
  });

  it("answers the board once If-None-Match names bytes it no longer holds", async () => {
    expect.hasAssertions();

    const { filePath, url } = await startServerWithBoard();
    const etag = await readEtag(url);
    const edited = '{"sheets":[],"edited":"by hand"}';
    await writeFile(filePath, edited, "utf8");

    const newer = await fetch(`${url}/api/data`, { headers: { "If-None-Match": etag } });

    expect(newer.status).toBe(200);
    expect(newer.headers.get("etag")).toBe(etagOf(filePath, edited));
    expect(newer.headers.get("gameplan-project")).toBe(projectIdForPath(filePath));
    await expect(newer.text()).resolves.toBe(edited);
  });

  it("writes when If-Match names the current bytes, and tags the reply with the new ones", async () => {
    expect.hasAssertions();

    const { filePath, url } = await startServerWithBoard();
    const next = { ...sampleBoard, project: "Next" };

    const response = await putBoardIfMatch(url, JSON.stringify(next), await readEtag(url));

    expect(response.status).toBe(200);

    const written = await readFile(filePath);

    expect(written.toString("utf8")).toBe(formatJson(next));
    expect(response.headers.get("etag")).toBe(etagOf(filePath, written));
    await expect(readEtag(url)).resolves.toBe(etagOf(filePath, written));
  });

  it("refuses with 412 and writes nothing when the file was edited on disk since the read", async () => {
    expect.hasAssertions();

    const { dir, filePath, url } = await startServerWithBoard();
    const etag = await readEtag(url);
    const outside = '{\n  "sheets": [],\n  "edited": "by hand"\n}\n';
    await writeFile(filePath, outside, "utf8");

    const response = await putBoardIfMatch(url, JSON.stringify(sampleBoard), etag);

    await expectStale(response);

    expect(response.headers.get("etag")).toBeNull();
    await expect(readFile(filePath, "utf8")).resolves.toBe(outside);
    await expect(leftoverTemporaryFiles(dir)).resolves.toStrictEqual([]);
  });

  it("refuses a stale tab with 412 once another tab has saved", async () => {
    expect.hasAssertions();

    const { filePath, url } = await startServerWithBoard();
    const etag = await readEtag(url);
    const first = { ...sampleBoard, project: "First tab" };

    const firstResponse = await putBoardIfMatch(url, JSON.stringify(first), etag);
    const secondResponse = await putBoardIfMatch(
      url,
      JSON.stringify({ ...sampleBoard, project: "Second tab" }),
      etag,
    );

    expect(firstResponse.status).toBe(200);

    await expectStale(secondResponse);

    await expect(readFile(filePath, "utf8")).resolves.toBe(formatJson(first));
  });

  it("refuses with 412 when the active project changed between the read and the save", async () => {
    expect.hasAssertions();

    const { before, dir, filePath, registryPath, url } = await startServerWithBoard();
    const etag = await readEtag(url);
    const secondDirectory = path.join(dir, "Second Game");
    const secondPath = path.join(secondDirectory, "gameplan.json");
    const secondBytes = formatJson({ project: "Second Game", sheets: [{ id: "s1" }], version: 1 });
    await mkdir(secondDirectory);
    await writeFile(secondPath, secondBytes, "utf8");
    const second = await registerProject(secondPath, registryPath);
    await putActiveProject(url, second.id);

    const response = await putBoardIfMatch(
      url,
      JSON.stringify({ ...sampleBoard, project: "meant for the first" }),
      etag,
    );

    await expectStale(response);

    await expect(readFile(secondPath, "utf8")).resolves.toBe(secondBytes);
    await expect(readFile(filePath)).resolves.toStrictEqual(before);
  });

  // A board copied between folders, or two fresh boards from folders of the same name, have the
  // same bytes; a revision of the bytes alone would let a stale tab's save land in the other one.
  it("refuses with 412 when the project switched to holds the very same bytes", async () => {
    expect.hasAssertions();

    const { before, dir, filePath, registryPath, url } = await startServerWithBoard();
    const etag = await readEtag(url);
    const copyPath = path.join(dir, "Copy", "gameplan.json");
    await mkdir(path.dirname(copyPath));
    await writeFile(copyPath, before);
    const copy = await registerProject(copyPath, registryPath);
    await putActiveProject(url, copy.id);

    const response = await putBoardIfMatch(
      url,
      JSON.stringify({ ...sampleBoard, project: "meant for the first" }),
      etag,
    );

    await expectStale(response);

    await expect(readFile(copyPath)).resolves.toStrictEqual(before);
    await expect(readFile(filePath)).resolves.toStrictEqual(before);
  });

  it("writes as before when no If-Match is sent, whatever changed on disk", async () => {
    expect.hasAssertions();

    const { filePath, url } = await startServerWithBoard();
    await writeFile(filePath, '{"sheets":[],"edited":"by hand"}', "utf8");
    const next = { ...sampleBoard, project: "Script" };

    const response = await putBoard(url, JSON.stringify(next));

    expect(response.status).toBe(200);

    const written = await readFile(filePath);

    expect(written.toString("utf8")).toBe(formatJson(next));
    expect(response.headers.get("etag")).toBe(etagOf(filePath, written));
  });

  it("answers 404 to a save whose board file is gone, and leaves it gone", async () => {
    expect.hasAssertions();

    const { dir, filePath, url } = await startServerWithBoard();
    const etag = await readEtag(url);
    await rm(filePath);

    await expectMissingBoard(await putBoardIfMatch(url, JSON.stringify(sampleBoard), etag));

    await expect(readdir(dir)).resolves.toStrictEqual(["registry"]);
  });

  it("lets only one of two concurrent saves against the same revision land", async () => {
    expect.hasAssertions();

    const { filePath, url } = await startServerWithBoard();
    const etag = await readEtag(url);
    const boards = ["Left", "Right"].map((project) => ({ ...sampleBoard, project }));

    const responses = await Promise.all(
      boards.map((board) => putBoardIfMatch(url, JSON.stringify(board), etag)),
    );

    expect(
      responses.map((response) => response.status).toSorted((left, right) => left - right),
    ).toStrictEqual([200, 412]);

    const winner = boards[responses.findIndex((response) => response.status === 200)];

    await expect(readFile(filePath, "utf8")).resolves.toBe(formatJson(winner));
  });
});

/**
Register a counted, a corrupt and a missing board beside the launch one, then list them all.
*/
const listSeededProjects = async (): Promise<{
  body: ProjectListBody;
  corrupt: ProjectEntry;
  counted: ProjectEntry;
  filePath: string;
  missing: ProjectEntry;
  response: Response;
}> => {
  const { filePath, registryPath, url } = await startServer();
  await fetch(`${url}/api/data`);
  const countedDirectory = path.join(path.dirname(filePath), "Counted");
  const corruptDirectory = path.join(path.dirname(filePath), "Corrupt");
  await mkdir(countedDirectory);
  await mkdir(corruptDirectory);
  const countedBoardPath = path.join(countedDirectory, "gameplan.json");
  const corruptBoardPath = path.join(corruptDirectory, "gameplan.json");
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
  return { body, corrupt, counted, filePath, missing, response };
};

describe("/api/projects via GET", () => {
  it("lists registered projects with their sheet and item counts", async () => {
    expect.hasAssertions();

    const { body, counted, filePath, response } = await listSeededProjects();

    expect(response.status).toBe(200);
    expect(body.activeId).toBe(projectIdForPath(filePath));
    expect(
      body.projects.find((project) => project.id === projectIdForPath(filePath)),
    ).toMatchObject({
      invalid: false,
      items: 0,
      missing: false,
      sheets: 6,
    });
    expect(body.projects.find((project) => project.id === counted.id)).toStrictEqual({
      ...counted,
      invalid: false,
      items: 3,
      missing: false,
      sheets: 3,
    });
  });

  it("marks an entry whose file is gone missing, and one that will not parse invalid", async () => {
    expect.hasAssertions();

    const { body, corrupt, missing } = await listSeededProjects();

    expect(body.projects.find((project) => project.id === corrupt.id)).toStrictEqual({
      ...corrupt,
      invalid: true,
      items: 0,
      missing: false,
      sheets: 0,
    });
    expect(body.projects.find((project) => project.id === missing.id)).toStrictEqual({
      ...missing,
      invalid: false,
      items: 0,
      missing: true,
      sheets: 0,
    });
  });

  it("does not throw when the registry itself is corrupt", async () => {
    expect.hasAssertions();

    captureStderr();
    const { registryPath, url } = await startServer();
    await writeFile(registryPath, "{ nope", "utf8");

    const response = await fetch(`${url}/api/projects`);
    const body = (await response.json()) as ProjectListBody;

    expect(response.status).toBe(200);
    expect(body.projects).toStrictEqual([]);

    const registryDirectory = path.dirname(registryPath);
    const names = await readdir(registryDirectory);
    const kept = names.filter((name) => name.startsWith("projects.json.corrupt-"));
    const keptPath = path.join(registryDirectory, kept.join(""));

    expect(kept).toHaveLength(1);
    await expect(readFile(keptPath, "utf8")).resolves.toBe("{ nope");
  });

  it("counts a board that starts with a byte-order mark", async () => {
    expect.hasAssertions();

    const { dir, registryPath, url } = await startServer();
    const bomDirectory = path.join(dir, "Bom");
    const bomBoardPath = path.join(bomDirectory, "gameplan.json");
    await mkdir(bomDirectory);
    await writeFile(bomBoardPath, `\u{FEFF}{"sheets":[{"id":"s1","rows":[{"id":"r1"}]}]}`, "utf8");
    const bom = await registerProject(bomBoardPath, registryPath);

    const { projects } = (await fetchJson(`${url}/api/projects`)) as ProjectListBody;

    expect(projects.find((project) => project.id === bom.id)).toStrictEqual({
      ...bom,
      invalid: false,
      items: 1,
      missing: false,
      sheets: 1,
    });
  });

  // Well-formed JSON that is not a board: the summary is a read of someone else's file, so it has
  // to survive anything that happens to be sitting at that path.
  it.each([
    ["a top-level array", "[]"],
    ["a top-level scalar", '"not a board"'],
    ["an object with no sheets", '{"project":"x"}'],
    ["an object whose sheets is not an array", '{"sheets":"nope"}'],
  ])("marks %s as invalid instead of throwing", async (_label, contents) => {
    expect.hasAssertions();

    const { dir, registryPath, url } = await startServer();
    const oddDirectory = path.join(dir, "Odd");
    const oddBoardPath = path.join(oddDirectory, "gameplan.json");
    await mkdir(oddDirectory);
    await writeFile(oddBoardPath, contents, "utf8");
    const odd = await registerProject(oddBoardPath, registryPath);

    const response = await fetch(`${url}/api/projects`);
    const body = (await response.json()) as ProjectListBody;

    expect(response.status).toBe(200);
    expect(body.projects.find((project) => project.id === odd.id)).toStrictEqual({
      ...odd,
      invalid: true,
      items: 0,
      missing: false,
      sheets: 0,
    });
  });

  it("marks a board that is not UTF-8 as invalid, as opening it does", async () => {
    expect.hasAssertions();

    const { filePath, url } = await startServer();
    await writeFile(filePath, Buffer.from('{"project":"Caf\u{E9}","sheets":[]}', "latin1"));

    const { projects } = (await fetchJson(`${url}/api/projects`)) as ProjectListBody;
    const opened = await fetch(`${url}/api/data`);

    expect(projects.map((project) => project.invalid)).toStrictEqual([true]);
    expect(opened.status).toBe(422);
  });

  it("counts only the sheets that actually carry rows", async () => {
    expect.hasAssertions();

    const { dir, registryPath, url } = await startServer();
    const raggedDirectory = path.join(dir, "Ragged");
    const raggedBoardPath = path.join(raggedDirectory, "gameplan.json");
    await mkdir(raggedDirectory);
    await writeFile(
      raggedBoardPath,
      // A sheet that is not an object at all, one with no rows key, and one with real rows.
      '{"sheets":["nope",{"id":"s1"},{"id":"s2","rows":[{"id":"r1"},{"id":"r2"}]}]}',
      "utf8",
    );
    const ragged = await registerProject(raggedBoardPath, registryPath);

    const response = await fetch(`${url}/api/projects`);
    const body = (await response.json()) as ProjectListBody;

    expect(body.projects.find((project) => project.id === ragged.id)).toStrictEqual({
      ...ragged,
      invalid: false,
      items: 2,
      missing: false,
      sheets: 3,
    });
  });
});

describe("/api/projects via POST", () => {
  it("creates gameplan.json inside an existing directory and registers it", async () => {
    expect.hasAssertions();

    const { dir, url } = await startServer();
    const projectDirectory = path.join(dir, "New Game");
    const boardPath = path.join(projectDirectory, "gameplan.json");
    await mkdir(projectDirectory);

    const response = await postProject(url, projectDirectory);
    const body = (await response.json()) as ProjectCreateBody;

    expect(response.status).toBe(200);
    expect(body).toStrictEqual({
      created: true,
      id: projectIdForPath(boardPath),
      name: "New Game",
      path: boardPath,
    });
    expect(parseJson(await readFile(boardPath, "utf8"))).toMatchObject({
      project: "New Game",
      version: 1,
    });

    const { projects } = (await fetchJson(`${url}/api/projects`)) as ProjectListBody;

    expect(projects).toContainEqual({
      id: body.id,
      invalid: false,
      items: 0,
      missing: false,
      name: body.name,
      path: body.path,
      sheets: 6,
    });
  });

  it("registers an existing gameplan.json without overwriting it", async () => {
    expect.hasAssertions();

    const { dir, url } = await startServer();
    const projectDirectory = path.join(dir, "Existing Game");
    const boardPath = path.join(projectDirectory, "gameplan.json");
    const existingBoard = {
      project: "Hand Made",
      sheets: [{ id: "s1", rows: [{ id: "r1" }] }],
      version: 1,
    };
    await mkdir(projectDirectory);
    await writeFile(boardPath, formatJson(existingBoard), "utf8");
    const before = await readFile(boardPath);

    const response = await postProject(url, projectDirectory);
    const body = (await response.json()) as ProjectCreateBody;

    expect(response.status).toBe(200);
    expect(body).toStrictEqual({
      created: false,
      id: projectIdForPath(boardPath),
      name: "Existing Game",
      path: boardPath,
    });
    await expect(readFile(boardPath)).resolves.toStrictEqual(before);
  });

  // Its board could only ever answer that a directory cannot be read.
  it("refuses a folder whose gameplan.json is a folder too, and registers nothing", async () => {
    expect.hasAssertions();

    const { dir, registryPath, url } = await startServer();
    const projectDirectory = path.join(dir, "Odd");
    await mkdir(path.join(projectDirectory, "gameplan.json"), { recursive: true });
    const before = await readFile(registryPath, "utf8");

    const response = await postProject(url, projectDirectory);

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toStrictEqual({ error: "gameplan.json must be a file" });
    await expect(readFile(registryPath, "utf8")).resolves.toBe(before);
  });

  it("rejects a nonexistent directory with 400", async () => {
    expect.hasAssertions();

    const { dir, url } = await startServer();

    const response = await postProject(url, path.join(dir, "missing"));

    expect(response.status).toBe(400);
    expect(parseJson(await response.text())).toHaveProperty("error");
  });

  it("rejects a file path instead of a directory with 400", async () => {
    expect.hasAssertions();

    const { plainFile: filePath, url } = await startServerWithPlainFile();

    const response = await postProject(url, filePath);

    expect(response.status).toBe(400);
    expect(parseJson(await response.text())).toHaveProperty("error");
  });

  it("rejects a NUL byte in the directory path with 400", async () => {
    expect.hasAssertions();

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
    expect.hasAssertions();

    const { url } = await startServer();

    const response = await postRawBody(url, body);

    expect(response.status).toBe(400);
    expect(parseJson(await response.text())).toHaveProperty("error");
  });

  it("rejects malformed JSON with 400", async () => {
    expect.hasAssertions();

    const { url } = await startServer();

    const response = await postRawBody(url, "{ nope");

    expect(response.status).toBe(400);
    expect(parseJson(await response.text())).toHaveProperty("error");
  });

  // stat() fails with ENOTDIR, not ENOENT: the "does it exist?" probe has to answer the route's
  // own not-found error rather than the system's message.
  it("rejects a directory nested inside a file with 400", async () => {
    expect.hasAssertions();

    const { dir, url } = await startServer();
    const filePath = path.join(dir, "a-file");
    await writeFile(filePath, "x", "utf8");

    const response = await postRawBody(url, JSON.stringify({ dir: path.join(filePath, "under") }));

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toStrictEqual({
      error: "dir must be an existing directory",
    });
  });

  // stat() fails with ENAMETOOLONG: no directory can have that name, so it does not exist.
  it("rejects a directory name longer than the file system allows with 400", async () => {
    expect.hasAssertions();

    const { dir, url } = await startServer();

    const response = await postProject(url, path.join(dir, "a".repeat(300)));

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toStrictEqual({
      error: "dir must be an existing directory",
    });
  });

  it.skipIf(isWindows)("reports a directory below an unreadable one as unreadable", async () => {
    expect.hasAssertions();

    const { dir, url } = await startServer();
    const locked = path.join(dir, "locked");
    await mkdir(path.join(locked, "inside"), { recursive: true });
    await chmod(locked, 0o000);
    onTestFinished(async () => {
      await chmod(locked, 0o755);
    });

    // stat() of a path *below* an unsearchable directory fails with EACCES, not ENOENT.
    const response = await postProject(url, path.join(locked, "inside"));

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toStrictEqual({ error: "dir is unreadable" });
  });

  // A planted symlink is the one way the exclusive create loses to a file stat() cannot see:
  // stat() follows the dangling link and reports ENOENT, but O_EXCL still refuses it. The board
  // must be registered as-is, and the link's target must never be written through.
  it.skipIf(isWindows)("does not write through a symlink planted at gameplan.json", async () => {
    expect.hasAssertions();

    const { dir, url } = await startServer();
    const projectDirectory = path.join(dir, "Symlinked");
    const boardPath = path.join(projectDirectory, "gameplan.json");
    const target = path.join(dir, "elsewhere.json");
    await mkdir(projectDirectory);
    await symlink(target, boardPath);

    const response = await postProject(url, projectDirectory);
    const body = (await response.json()) as ProjectCreateBody;

    expect(response.status).toBe(200);
    expect(body).toMatchObject({ created: false, name: "Symlinked", path: boardPath });
    await expect(readFile(target, "utf8")).rejects.toThrow("ENOENT");
  });

  it.skipIf(isWindows)("rejects a directory it cannot write into with 400", async () => {
    expect.hasAssertions();

    const { dir, registryPath, url } = await startServer();
    const projectDirectory = path.join(dir, "ReadOnly");
    await mkdir(projectDirectory, { mode: 0o555 });
    // Restore write access afterwards so the temp-dir cleanup can remove it.
    onTestFinished(async () => {
      await chmod(projectDirectory, 0o755);
    });
    const registryBefore = await readFile(registryPath, "utf8");

    const response = await postProject(url, projectDirectory);

    expect(response.status).toBe(400);
    // A named error, not the system's message with the board's path in it.
    await expect(response.json()).resolves.toStrictEqual({ error: "dir is not writable" });
    await expect(readFile(registryPath, "utf8")).resolves.toBe(registryBefore);
    await expect(readdir(projectDirectory)).resolves.toStrictEqual([]);
  });
});

describe("/api/projects/active via PUT", () => {
  it("switches the active project and /api/data follows it", async () => {
    expect.hasAssertions();

    const { dir, registryPath, url } = await startServer();
    const projectDirectory = path.join(dir, "Second Game");
    const boardPath = path.join(projectDirectory, "gameplan.json");
    const secondBoard = {
      project: "Second Game",
      sheets: [{ id: "s1", rows: [{ id: "r1" }] }],
      version: 1,
    };
    await mkdir(projectDirectory);
    await writeFile(boardPath, formatJson(secondBoard), "utf8");
    const second = await registerProject(boardPath, registryPath);

    const response = await putActiveProject(url, second.id);

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toStrictEqual({ activeId: second.id });
    await expect(fetchJson(`${url}/api/data`)).resolves.toStrictEqual(secondBoard);
  });

  it("rejects an unknown project id with 404", async () => {
    expect.hasAssertions();

    const { url } = await startServer();

    const response = await putActiveProject(url, "missing");

    expect(response.status).toBe(404);
    await expect(response.json()).resolves.toStrictEqual({ error: "unknown project" });
  });

  it.each([
    ["a body that is not an object", "[]"],
    ["an id that is not a string", '{"id":42}'],
    ["no id at all", "{}"],
  ])("refuses to switch on %s and keeps the active board", async (_label, body) => {
    expect.hasAssertions();

    const { filePath, url } = await startServer();
    await putBoard(url, JSON.stringify(sampleBoard));

    const response = await putActiveRawBody(url, body);

    expect(response.status).toBe(404);
    await expect(response.json()).resolves.toStrictEqual({ error: "unknown project" });
    await expect(fetchJson(`${url}/api/data`)).resolves.toStrictEqual(sampleBoard);
    await expect(readFile(filePath, "utf8")).resolves.toBe(formatJson(sampleBoard));
  });

  it("rejects malformed JSON with 400", async () => {
    expect.hasAssertions();

    const { url } = await startServer();

    const response = await putActiveRawBody(url, "{ nope");

    expect(response.status).toBe(400);
    expect(parseJson(await response.text())).toHaveProperty("error");
  });
});

/**
Register a second board next to the launch one and return its entry.
*/
const secondProject = async (directory: string, registryPath: string): Promise<ProjectEntry> => {
  const boardPath = path.join(directory, "Second Game", "gameplan.json");
  await mkdir(path.dirname(boardPath));
  await writeFile(boardPath, formatJson(sampleBoard), "utf8");
  return await registerProject(boardPath, registryPath);
};

describe("/api/projects via DELETE", () => {
  it("forgets the project and hands back the list it is left with", async () => {
    expect.hasAssertions();

    const { dir, filePath, registryPath, url } = await startServer();
    const second = await secondProject(dir, registryPath);

    const response = await deleteProject(url, second.id);

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toStrictEqual({
      activeId: projectIdForPath(filePath),
      projects: [
        expect.objectContaining({ id: projectIdForPath(filePath), name: path.basename(dir) }),
      ],
    });
  });

  // The registry is a bookmark list. Nothing in it is allowed to delete somebody's plan.
  it("leaves the board file untouched on disk", async () => {
    expect.hasAssertions();

    const { dir, registryPath, url } = await startServer();
    const second = await secondProject(dir, registryPath);

    await deleteProject(url, second.id);

    await expect(readFile(second.path, "utf8")).resolves.toBe(formatJson(sampleBoard));
  });

  // Clearing out an entry whose board has moved or been deleted is the main reason to remove one.
  it("removes an entry whose board file is gone", async () => {
    expect.hasAssertions();

    const { dir, registryPath, url } = await startServer();
    const stale = await registerProject(path.join(dir, "Vanished", "gameplan.json"), registryPath);

    const response = await deleteProject(url, stale.id);

    expect(response.status).toBe(200);

    const body = (await response.json()) as { projects: { id: string }[] };

    expect(body.projects.map((entry) => entry.id)).not.toContain(stale.id);
  });

  // Removing the open board would leave the header naming a project the switcher no longer lists.
  it("refuses to remove the project that is open, and keeps serving it", async () => {
    expect.hasAssertions();

    const { filePath, url } = await startServer();
    await putBoard(url, JSON.stringify(sampleBoard));

    const response = await deleteProject(url, projectIdForPath(filePath));

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toStrictEqual({
      error: "cannot remove the project that is open",
    });
    await expect(fetchJson(`${url}/api/data`)).resolves.toStrictEqual(sampleBoard);
  });

  it.each([
    ["an unknown id", "nosuchid"],
    ["an id that is not a string", 42],
    ["no id at all", undefined],
  ])("rejects %s with 404", async (_label, id) => {
    expect.hasAssertions();

    const { url } = await startServer();

    const response = await deleteProject(url, id);

    expect(response.status).toBe(404);
    await expect(response.json()).resolves.toStrictEqual({ error: "unknown project" });
  });

  it("rejects malformed JSON with 400", async () => {
    expect.hasAssertions();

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
    expect.hasAssertions();

    const { dir, registryPath, url } = await startServer();
    const second = await secondProject(dir, registryPath);

    const response = await fetch(`${url}/api/projects`, {
      body: JSON.stringify({ id: second.id }),
      headers: { "Content-Type": "text/plain" },
      method: "DELETE",
    });

    expect(response.status).toBe(415);

    // The entry survives: the guard runs before anything is written.
    const listed = (await fetchJson(`${url}/api/projects`)) as {
      projects: { id: string }[];
    };

    expect(listed.projects.map((entry) => entry.id)).toContain(second.id);
  });
});

const BODY_LIMIT = 64 * 1024 * 1024;

const jsonWriteHead = (target: string, method: string, framing: string): string =>
  `${method} ${target} HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Type: application/json\r\n${framing}\r\n\r\n`;

// An HTTP/1.1 reply with no length is chunked: one chunk, then the zero-length terminator.
const unchunk = (body: string): string =>
  /^[\da-f]+\r\n(?<data>.*)\r\n0\r\n\r\n$/su.exec(body)?.groups?.["data"] ?? body;

const expectTooLarge = (response: RawResponse): void => {
  expect(response.status).toBe(413);
  expect(response.head).toMatch(/^connection: close$/imu);
  expect(parseJson(unchunk(response.body))).toStrictEqual({ error: "request body too large" });
};

describe("request body size", () => {
  it("answers 413 to a declared length over 64 MiB without reading the body", async () => {
    expect.hasAssertions();

    const { before, filePath, port, url } = await startServerWithBoard();
    const head = jsonWriteHead("/api/data", "PUT", `Content-Length: ${String(BODY_LIMIT + 1)}`);

    const response = await rawRequest(port, `${head}{"sheets":[`);

    expectTooLarge(response);

    await expect(readFile(filePath)).resolves.toStrictEqual(before);
    await expect(fetchJson(`${url}/api/data`)).resolves.toStrictEqual(sampleBoard);
  });

  // No length is declared, so the count has to be kept while reading. The body is sent one byte
  // past the limit and then left open: a server that kept reading would never answer.
  it("stops reading a chunked body at 64 MiB and answers 413, and keeps serving", async () => {
    expect.hasAssertions();

    const { before, filePath, port, url } = await startServerWithBoard();
    const head = jsonWriteHead("/api/data", "PUT", "Transfer-Encoding: chunked");
    const size = BODY_LIMIT + 1;
    const request = Buffer.concat([
      Buffer.from(`${head}${size.toString(16)}\r\n`),
      Buffer.alloc(size, 0x20),
    ]);

    const response = await rawRequest(port, request);

    expectTooLarge(response);

    await expect(readFile(filePath)).resolves.toStrictEqual(before);
    await expect(fetchJson(`${url}/api/data`)).resolves.toStrictEqual(sampleBoard);
  });

  it("caps the project routes' bodies the same way", async () => {
    expect.hasAssertions();

    const { port, registryPath } = await startServerWithBoard();
    const registryBefore = await readFile(registryPath, "utf8");
    const head = jsonWriteHead(
      "/api/projects",
      "POST",
      `Content-Length: ${String(BODY_LIMIT + 1)}`,
    );

    const response = await rawRequest(port, `${head}{"dir":`);

    expectTooLarge(response);

    await expect(readFile(registryPath, "utf8")).resolves.toBe(registryBefore);
  });
});

describe("mutating request guards", () => {
  it("rejects text/plain on PUT /api/data with 415", async () => {
    expect.hasAssertions();

    const { before, filePath, url } = await startServerWithBoard();

    const response = await fetch(`${url}/api/data`, {
      body: JSON.stringify({ project: "Pwned", sheets: [], version: 1 }),
      headers: { "Content-Type": "text/plain" },
      method: "PUT",
    });

    expect(response.status).toBe(415);
    await expect(readFile(filePath)).resolves.toStrictEqual(before);
  });

  it("rejects text/plain on POST /api/projects with 415", async () => {
    expect.hasAssertions();

    const { dir, url } = await startServer();
    const projectDirectory = path.join(dir, "Blocked");
    await mkdir(projectDirectory);

    const response = await fetch(`${url}/api/projects`, {
      body: JSON.stringify({ dir: projectDirectory }),
      headers: { "Content-Type": "text/plain" },
      method: "POST",
    });

    expect(response.status).toBe(415);
    await expect(readFile(path.join(projectDirectory, "gameplan.json"), "utf8")).rejects.toThrow(
      "ENOENT",
    );
  });

  it("rejects text/plain on PUT /api/projects/active with 415", async () => {
    expect.hasAssertions();

    const { url } = await startServer();
    await putBoard(url, JSON.stringify(sampleBoard));

    const response = await fetch(`${url}/api/projects/active`, {
      body: JSON.stringify({ id: "anything" }),
      headers: { "Content-Type": "text/plain" },
      method: "PUT",
    });

    expect(response.status).toBe(415);
    await expect(fetchJson(`${url}/api/data`)).resolves.toStrictEqual(sampleBoard);
  });

  // fetch() always attaches a Content-Type to a body, so the header can only go missing at this
  // level. A mutating request that names no type at all must be refused just like a wrong one.
  it("rejects a write that carries no Content-Type at all with 415", async () => {
    expect.hasAssertions();

    const { before, filePath, port } = await startServerWithBoard();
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
    await expect(readFile(filePath)).resolves.toStrictEqual(before);
  });

  it("accepts application/json with a charset suffix", async () => {
    expect.hasAssertions();

    const { url } = await startServer();

    const response = await fetch(`${url}/api/data`, {
      body: JSON.stringify(sampleBoard),
      headers: { "Content-Type": "application/json; charset=utf-8" },
      method: "PUT",
    });

    expect(response.status).toBe(200);
  });

  it("rejects a non-loopback Origin before project creation side effects", async () => {
    expect.hasAssertions();

    const { dir, url } = await startServer();
    const projectDirectory = path.join(dir, "Origin Blocked");
    await mkdir(projectDirectory);

    const response = await fetch(`${url}/api/projects`, {
      body: JSON.stringify({ dir: projectDirectory }),
      headers: { "Content-Type": "application/json", Origin: "http://evil.example" },
      method: "POST",
    });

    expect(response.status).toBe(403);
    await expect(readFile(path.join(projectDirectory, "gameplan.json"), "utf8")).rejects.toThrow(
      "ENOENT",
    );
  });

  it("allows a loopback Origin", async () => {
    expect.hasAssertions();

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
    expect.hasAssertions();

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
    expect.hasAssertions();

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
    expect.hasAssertions();

    const { url } = await startServer();

    const response = await fetch(`${url}/nope`);

    expect(response.status).toBe(404);
    expect(response.headers.get("content-type")).toBe("text/plain");
    await expect(response.text()).resolves.toBe("not found");
  });

  it.each(["POST", "DELETE", "PATCH"])(
    "answers 404, not 500, for %s on /api/data",
    async (method) => {
      expect.hasAssertions();

      const { before, filePath, url } = await startServerWithBoard();

      const response = await fetch(`${url}/api/data`, { body: "[]", method });

      expect(response.status).toBe(404);
      await expect(readFile(filePath)).resolves.toStrictEqual(before);
    },
  );

  // Characterisation: "/" ignores the method, so POST / serves the app instead of 405.
  it("serves the app for POST /", async () => {
    expect.hasAssertions();

    const { url } = await startServer();

    const response = await fetch(url, { body: "x", method: "POST" });

    expect(response.status).toBe(200);
  });
});

describe("host allowlist", () => {
  it.each(["127.0.0.1", "127.0.0.1:7777", "localhost", "localhost:8080", "[::1]", "[::1]:7777"])(
    "serves a request whose Host is %s",
    async (host) => {
      expect.hasAssertions();

      const { port } = await startServer();

      const response = await rawRequest(port, rawGet("/api/data", host));

      expect(response.status).toBe(200);
      expect(parseJson(response.body)).toMatchObject({ project: "DemoGame" });
    },
  );

  it("matches the loopback names case-insensitively", async () => {
    expect.hasAssertions();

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
    expect.hasAssertions();

    const { port } = await startServer();

    const response = await rawRequest(port, rawGet("/api/data", host));

    expect(response.status).toBe(403);
    expect(response.body).toBe("forbidden");
  });

  it("refuses a request with no Host header at all", async () => {
    expect.hasAssertions();

    const { port } = await startServer();

    const response = await rawRequest(port, rawGetWithoutHost("/api/data"));

    expect(response.status).toBe(403);
    expect(response.body).toBe("forbidden");
  });

  it("refuses the app html to a forged host", async () => {
    expect.hasAssertions();

    const { port } = await startServer();

    const response = await rawRequest(port, rawGet("/", "evil.com"));

    expect(response.status).toBe(403);
    expect(response.body).not.toContain("<main>board</main>");
  });

  it("refuses a write from a forged host and leaves the board untouched", async () => {
    expect.hasAssertions();

    const { before, filePath, port } = await startServerWithBoard();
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
    await expect(readFile(filePath)).resolves.toStrictEqual(before);
  });
});

describe("path traversal", () => {
  it("reaches the handler over a raw socket (control for the traversal cases)", async () => {
    expect.hasAssertions();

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
    expect.hasAssertions();

    const { port } = await startServer();

    const response = await rawRequest(port, rawGet(target));

    expect(response.status).toBe(404);
    expect(response.body).toBe("not found");
    expect(response.body).not.toContain("root:");
  });

  it("cannot escape with backslashes", async () => {
    expect.hasAssertions();

    const { port } = await startServer();

    const response = await rawRequest(port, rawGet("/..\\..\\..\\etc\\passwd"));

    // Node's parser may reject the target outright; either way nothing is read from disk.
    expect([400, 404]).toContain(response.status);
    expect(response.body).not.toContain("root:");
  });
});

// An entry registered before ids came from the normalized path keeps its stored id; launching
// the tool on another spelling of that board must still treat that entry as the open one.
const startOnLinkedEntry = async (): Promise<{ stored: ProjectEntry; url: string }> => {
  const directory = await temporaryDirectory();
  const registryPath = path.join(directory, "registry", "projects.json");
  await mkdir(path.join(directory, "Game"));
  await symlink(path.join(directory, "Game"), path.join(directory, "GameLink"));
  const filePath = path.join(directory, "Game", "gameplan.json");
  const stored = {
    id: "0123456789abcdef",
    name: "GameLink",
    path: path.join(directory, "GameLink", "gameplan.json"),
  };
  await mkdir(path.dirname(registryPath));
  await writeFile(registryPath, JSON.stringify({ projects: [stored], version: 1 }), "utf8");
  await ensureBoardFile({ filePath, projectName: "Game" });
  await registerProject(filePath, registryPath);
  const server = createGameplanServer({ appHtml: APP_HTML, filePath, registryPath });
  const { url } = await listenOnEphemeralPort(server);
  return { stored, url };
};

describe("the open board under an entry stored with an older id", () => {
  it("lists that entry once, as the open one", async () => {
    expect.hasAssertions();

    const { stored, url } = await startOnLinkedEntry();
    const body = (await fetchJson(`${url}/api/projects`)) as ProjectListBody;

    expect(body.activeId).toBe(stored.id);
    expect(body.projects.map((project) => project.id)).toStrictEqual([stored.id]);
  });

  it("refuses to remove it", async () => {
    expect.hasAssertions();

    const { stored, url } = await startOnLinkedEntry();
    const response = await deleteProject(url, stored.id);

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toStrictEqual({
      error: "cannot remove the project that is open",
    });
  });
});

const projectHeader = async (url: string): Promise<string | null> => {
  const response = await fetch(`${url}/api/data`);
  await response.text();
  return response.headers.get("gameplan-project");
};

// A page follows changes to its own project only, and knows that project by this header.
describe("the project a board is served as", () => {
  it("stays the same when an editor replaces a symlinked board with a plain file", async () => {
    expect.hasAssertions();

    const directory = await temporaryDirectory();
    const filePath = path.join(directory, "gameplan.json");
    const target = path.join(directory, "elsewhere.json");
    await writeFile(target, formatJson(sampleBoard), "utf8");
    await symlink(target, filePath);
    const server = createGameplanServer({ appHtml: APP_HTML, filePath });
    const { url } = await listenOnEphemeralPort(server);
    const before = await projectHeader(url);
    const saved = path.join(directory, "saved.tmp");
    await writeFile(saved, formatJson(sampleBoard), "utf8");
    await rename(saved, filePath);

    await expect(projectHeader(url)).resolves.toBe(before);
    expect(before).toMatch(/^[\da-f]{16}$/u);
  });

  it("stays the same when the open board is picked under its listed spelling", async () => {
    expect.hasAssertions();

    const { stored, url } = await startOnLinkedEntry();
    const before = await projectHeader(url);
    await putActiveProject(url, stored.id);

    await expect(projectHeader(url)).resolves.toBe(before);
    expect(before).not.toBeNull();
  });

  it("changes when another project is opened", async () => {
    expect.hasAssertions();

    const { dir, registryPath, url } = await startServer();
    const second = await secondProject(dir, registryPath);
    const before = await projectHeader(url);
    await putActiveProject(url, second.id);

    await expect(projectHeader(url)).resolves.not.toBe(before);
  });
});

describe("the open board beside an entry that holds its id", () => {
  it("is listed as open, and the other entry is not", async () => {
    expect.hasAssertions();

    const directory = await temporaryDirectory();
    const registryPath = path.join(directory, "registry", "projects.json");
    const filePath = path.join(directory, "Beta", "gameplan.json");
    await ensureBoardFile({ filePath, projectName: "Beta" });
    const alphaPath = path.join(directory, "Alpha", "gameplan.json");
    await ensureBoardFile({ filePath: alphaPath, projectName: "Alpha" });
    const alpha = { id: projectIdForPath(filePath), name: "Alpha", path: alphaPath };
    await mkdir(path.dirname(registryPath));
    await writeFile(registryPath, JSON.stringify({ projects: [alpha], version: 1 }), "utf8");
    const beta = await registerProject(filePath, registryPath);
    const server = createGameplanServer({ appHtml: APP_HTML, filePath, registryPath });
    const { url } = await listenOnEphemeralPort(server);

    const { activeId } = (await fetchJson(`${url}/api/projects`)) as ProjectListBody;

    expect(activeId).toBe(beta.id);
    expect(activeId).not.toBe(alpha.id);
  });
});
