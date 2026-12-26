import { chmod, mkdir, readdir, symlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";

import { describe, expect, it, onTestFinished } from "vitest";

import { registerProject } from "../src/projects.js";
import type { BrowseRoot } from "../src/types.js";
import { BOARD_FILE, isWindows } from "./helpers.js";
import { putActiveProject, startServer, startServerWithPlainFile } from "./http-harness.js";
import { readFolder } from "./http-replies.js";
import { checked, isRecord } from "./shapes.js";

const browse = async (url: string, directory: string | undefined): Promise<Response> => {
  const suffix = directory === undefined ? "" : `?dir=${encodeURIComponent(directory)}`;
  return fetch(`${url}/api/browse${suffix}`);
};

const expectBrowseRoots = (roots: readonly Readonly<BrowseRoot>[]): void => {
  if (isWindows) {
    expect(roots.every((root) => /^[A-Z]:\\$/v.test(root.name) && root.path === root.name)).toBe(
      true,
    );
    expect(roots.map((root) => root.name)).toStrictEqual(
      roots.map((root) => root.name).toSorted((left, right) => left.localeCompare(right)),
    );

    return;
  }

  expect(roots).toStrictEqual([
    { name: "/", path: "/" },
    { name: "~", path: homedir() },
  ]);
};

const expectJsonError = async (response: Response): Promise<void> => {
  expect(response.status).toBe(400);

  const body = checked(await response.json(), isRecord, "an object");

  expect(Object.keys(body)).toStrictEqual(["error"]);
  expect(body["error"]).toBeTypeOf("string");
};

describe("/api/browse via GET", () => {
  it("defaults to the directory containing the active project's board", async () => {
    expect.hasAssertions();

    const { dir, url } = await startServer();

    const response = await browse(url, undefined);
    const body = await readFolder(response);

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
    const board = path.join(dir, "Moved", "plan", BOARD_FILE);
    const moved = await registerProject(board, registryPath);
    await putActiveProject(url, moved.id);

    const response = await browse(url, undefined);
    const body = await readFolder(response);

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
    await writeFile(path.join(alpha, BOARD_FILE), "{}", "utf8");

    const response = await browse(url, browseDirectory);
    const body = await readFolder(response);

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
    const { root } = path.parse(dir);

    const response = await browse(url, root);
    const body = await readFolder(response);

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
      const body = await readFolder(response);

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
    await writeFile(path.join(realDirectory, BOARD_FILE), "{}", "utf8");
    await symlink(realDirectory, linkedDirectory);

    const response = await browse(url, browseDirectory);
    const body = await readFolder(response);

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
    const body = await readFolder(response);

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
