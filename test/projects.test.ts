import { link, mkdir, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import path from "node:path";

import { describe, expect, it } from "vitest";

import {
  openedPathTag,
  projectIdForPath,
  projectNameForPath,
  readProjectRegistry,
  registerProject,
  unregisterProject,
  resolveProjectRegistryPath,
  writeProjectRegistry,
} from "../src/projects.js";
import { captureStderr, temporaryDirectory } from "./helpers.js";

// The copies an unreadable registry was kept as, beside it.
const keptRegistries = async (registryPath: string): Promise<string[]> => {
  const names = await readdir(path.dirname(registryPath));
  return names.filter((name) => /^projects\.json\.corrupt-\d{8}T\d{6}Z-[\da-f-]{36}$/u.test(name));
};

describe("project registry path", () => {
  it("uses APPDATA on Windows", () => {
    expect.hasAssertions();
    expect(
      resolveProjectRegistryPath({
        env: { APPDATA: "C:\\Users\\Ada\\AppData\\Roaming" },
        homedir: "C:\\Users\\Ada",
        platform: "win32",
      }),
    ).toBe("C:\\Users\\Ada\\AppData\\Roaming\\gameplan\\projects.json");
  });

  it("falls back to the Windows home roaming config when APPDATA is absent", () => {
    expect.hasAssertions();
    expect(
      resolveProjectRegistryPath({
        env: {},
        homedir: "C:\\Users\\Ada",
        platform: "win32",
      }),
    ).toBe("C:\\Users\\Ada\\AppData\\Roaming\\gameplan\\projects.json");
  });

  it("uses XDG_CONFIG_HOME on non-Windows platforms", () => {
    expect.hasAssertions();
    expect(
      resolveProjectRegistryPath({
        env: { XDG_CONFIG_HOME: "/home/ada/custom-config" },
        homedir: "/home/ada",
        platform: "linux",
      }),
    ).toBe("/home/ada/custom-config/gameplan/projects.json");
  });

  it("falls back to ~/.config on non-Windows platforms", () => {
    expect.hasAssertions();
    expect(
      resolveProjectRegistryPath({
        env: {},
        homedir: "/home/ada",
        platform: "freebsd",
      }),
    ).toBe("/home/ada/.config/gameplan/projects.json");
  });
});

describe("project registry", () => {
  it("derives a stable opaque id and display name from the board path", () => {
    expect.hasAssertions();

    const boardPath = path.join("/games", "Demo", "gameplan.json");

    expect(projectIdForPath(boardPath)).toBe(projectIdForPath(boardPath));
    expect(projectIdForPath(boardPath)).toMatch(/^[0-9a-f]{16}$/);
    expect(projectIdForPath(boardPath)).not.toContain(boardPath);
    expect(projectNameForPath(boardPath)).toBe("Demo");
  });

  // The folder of a board at the root of a drive has no name of its own.
  it("names a board at the root of a drive after that root", () => {
    expect.hasAssertions();

    const { root } = path.parse(path.resolve("."));

    expect(projectNameForPath(path.join(root, "gameplan.json"))).toBe(root);
  });

  it("degrades a missing registry to an empty list", async () => {
    expect.hasAssertions();

    const directory = await temporaryDirectory();

    await expect(readProjectRegistry(path.join(directory, "projects.json"))).resolves.toStrictEqual(
      {
        projects: [],
        version: 1,
      },
    );
  });

  it.each<[string, string]>([
    ["unparseable JSON", "{ nope"],
    ["a wrong version", '{"version":2,"projects":[]}'],
    ["a missing projects array", '{"version":1}'],
    ["a malformed project entry", '{"version":1,"projects":[{"id":"x"}]}'],
  ])("degrades %s to an empty list, keeping the file aside", async (_name, text) => {
    expect.hasAssertions();

    const stderr = captureStderr();
    const directory = await temporaryDirectory();
    const registryPath = path.join(directory, "projects.json");
    await writeFile(registryPath, text, "utf8");

    await expect(readProjectRegistry(registryPath)).resolves.toStrictEqual({
      projects: [],
      version: 1,
    });

    const kept = await keptRegistries(registryPath);
    const keptPath = path.join(directory, kept.join(""));

    expect(kept).toHaveLength(1);
    await expect(readFile(keptPath, "utf8")).resolves.toBe(text);
    expect(stderr).toStrictEqual([
      `gameplan: could not read the project list; kept it as ${keptPath} and started a new one\n`,
    ]);
  });

  it("reads a registry that starts with a byte-order mark", async () => {
    expect.hasAssertions();

    const directory = await temporaryDirectory();
    const registryPath = path.join(directory, "projects.json");
    const registry = {
      projects: [
        { id: "abc123", name: "Kept", path: path.join(directory, "Kept", "gameplan.json") },
      ],
      version: 1,
    };
    await writeFile(registryPath, `\u{FEFF}${JSON.stringify(registry)}\r\n`, "utf8");

    await expect(readProjectRegistry(registryPath)).resolves.toStrictEqual(registry);
    await expect(keptRegistries(registryPath)).resolves.toStrictEqual([]);
  });

  it("never writes over a registry it could not read", async () => {
    expect.hasAssertions();

    captureStderr();
    const directory = await temporaryDirectory();
    const registryPath = path.join(directory, "projects.json");
    await writeFile(registryPath, '{"version":1,"projects":[ broken', "utf8");
    const boardPath = path.join(directory, "Demo", "gameplan.json");

    const entry = await registerProject(boardPath, registryPath);

    await expect(readProjectRegistry(registryPath)).resolves.toStrictEqual({
      projects: [entry],
      version: 1,
    });

    const kept = await keptRegistries(registryPath);
    const keptPath = path.join(directory, kept.join(""));

    expect(kept).toHaveLength(1);
    await expect(readFile(keptPath, "utf8")).resolves.toBe('{"version":1,"projects":[ broken');
  });

  it("writes and reads the registry atomically through the store helper", async () => {
    expect.hasAssertions();

    const directory = await temporaryDirectory();
    const registryPath = path.join(directory, "config", "projects.json");
    const project = {
      id: "abc123",
      name: "Demo",
      path: path.join(directory, "Demo", "gameplan.json"),
    };

    await writeProjectRegistry(registryPath, { projects: [project], version: 1 });

    await expect(readProjectRegistry(registryPath)).resolves.toStrictEqual({
      projects: [project],
      version: 1,
    });
    await expect(readFile(registryPath, "utf8")).resolves.toContain('"projects"');
  });

  it("registers a board path once and keeps the existing entry on repeat", async () => {
    expect.hasAssertions();

    const directory = await temporaryDirectory();
    const registryPath = path.join(directory, "registry", "projects.json");
    const boardPath = path.join(directory, "Game A", "gameplan.json");
    await mkdir(path.dirname(boardPath), { recursive: true });

    const first = await registerProject(boardPath, registryPath);
    const second = await registerProject(boardPath, registryPath);

    expect(second).toStrictEqual(first);
    expect(first).toStrictEqual({
      id: projectIdForPath(boardPath),
      name: "Game A",
      path: boardPath,
    });
    await expect(readProjectRegistry(registryPath)).resolves.toStrictEqual({
      projects: [first],
      version: 1,
    });
  });

  it("appends a different board without exposing the raw path as the id", async () => {
    expect.hasAssertions();

    const directory = await temporaryDirectory();
    const registryPath = path.join(directory, "registry", "projects.json");
    const first = await registerProject(path.join(directory, "One", "gameplan.json"), registryPath);
    const second = await registerProject(
      path.join(directory, "Two", "gameplan.json"),
      registryPath,
    );

    expect(first.id).not.toBe(second.id);
    expect(second.id).not.toBe(second.path);
    await expect(readProjectRegistry(registryPath)).resolves.toStrictEqual({
      projects: [first, second],
      version: 1,
    });
  });
});

describe(unregisterProject, () => {
  it("drops the entry and leaves the others", async () => {
    expect.hasAssertions();

    const directory = await temporaryDirectory();
    const registryPath = path.join(directory, "registry", "projects.json");
    const kept = await registerProject(path.join(directory, "Keep", "gameplan.json"), registryPath);
    const dropped = await registerProject(
      path.join(directory, "Drop", "gameplan.json"),
      registryPath,
    );

    await expect(unregisterProject(dropped.id, registryPath)).resolves.toStrictEqual(dropped);

    await expect(readProjectRegistry(registryPath)).resolves.toStrictEqual({
      projects: [kept],
      version: 1,
    });
  });

  // The whole point of the button: this list is a bookmark, and the plan it points at is not ours
  // to delete. Losing the bookmark must never cost the board.
  it("leaves the board file on disk", async () => {
    expect.hasAssertions();

    const directory = await temporaryDirectory();
    const registryPath = path.join(directory, "registry", "projects.json");
    const boardPath = path.join(directory, "Game", "gameplan.json");
    await mkdir(path.dirname(boardPath), { recursive: true });
    await writeFile(boardPath, '{"sheets":[]}', "utf8");
    const entry = await registerProject(boardPath, registryPath);

    await expect(unregisterProject(entry.id, registryPath)).resolves.toStrictEqual(entry);

    await expect(readFile(boardPath, "utf8")).resolves.toBe('{"sheets":[]}');
  });

  // Clearing out entries whose board has moved or been deleted is most of the reason this exists.
  it("removes an entry whose board file is gone", async () => {
    expect.hasAssertions();

    const directory = await temporaryDirectory();
    const registryPath = path.join(directory, "registry", "projects.json");
    const entry = await registerProject(
      path.join(directory, "Vanished", "gameplan.json"),
      registryPath,
    );

    await expect(unregisterProject(entry.id, registryPath)).resolves.toStrictEqual(entry);

    await expect(readProjectRegistry(registryPath)).resolves.toStrictEqual({
      projects: [],
      version: 1,
    });
  });

  it("reports an id it does not know, and changes nothing", async () => {
    expect.hasAssertions();

    const directory = await temporaryDirectory();
    const registryPath = path.join(directory, "registry", "projects.json");
    const entry = await registerProject(path.join(directory, "One", "gameplan.json"), registryPath);

    await expect(unregisterProject("nosuchid", registryPath)).resolves.toBeUndefined();

    await expect(readProjectRegistry(registryPath)).resolves.toStrictEqual({
      projects: [entry],
      version: 1,
    });
  });

  it("reports no entry against a registry that does not exist yet", async () => {
    expect.hasAssertions();

    const directory = await temporaryDirectory();

    await expect(
      unregisterProject("anything", path.join(directory, "none", "projects.json")),
    ).resolves.toBeUndefined();
  });
});

const registeredPaths = async (registryPath: string): Promise<string[]> => {
  const registry = await readProjectRegistry(registryPath);
  return registry.projects
    .map((project) => project.path)
    .toSorted((left, right) => left.localeCompare(right));
};

describe("concurrent registry changes", () => {
  // Each change reads the list, edits it and writes it back; two at once used to write over each
  // other's entry while both reported success.
  it("keeps every one of ten boards registered at once", async () => {
    expect.hasAssertions();

    const directory = await temporaryDirectory();
    const registryPath = path.join(directory, "registry", "projects.json");
    const boards = Array.from({ length: 10 }, (_, index) =>
      path.join(directory, `board-${String(index)}`, "gameplan.json"),
    );

    await Promise.all(boards.map(async (board) => registerProject(board, registryPath)));

    await expect(registeredPaths(registryPath)).resolves.toStrictEqual(boards);
  });

  it("keeps a registration made while another board is being forgotten", async () => {
    expect.hasAssertions();

    const directory = await temporaryDirectory();
    const registryPath = path.join(directory, "registry", "projects.json");
    const kept = path.join(directory, "kept", "gameplan.json");
    const forgotten = await registerProject(
      path.join(directory, "forgotten", "gameplan.json"),
      registryPath,
    );
    await registerProject(kept, registryPath);
    const added = path.join(directory, "added", "gameplan.json");

    await Promise.all([
      unregisterProject(forgotten.id, registryPath),
      registerProject(added, registryPath),
    ]);

    // "added" sorts before "kept".
    await expect(registeredPaths(registryPath)).resolves.toStrictEqual([added, kept]);
  });
});

describe("one folder, one entry", () => {
  it("registers a folder and a symlink to it as one board", async () => {
    expect.hasAssertions();

    const directory = await temporaryDirectory();
    const registryPath = path.join(directory, "registry", "projects.json");
    await mkdir(path.join(directory, "Game"));
    await symlink(path.join(directory, "Game"), path.join(directory, "GameLink"));
    const board = path.join(directory, "Game", "gameplan.json");
    await writeFile(board, "{}", "utf8");

    const first = await registerProject(board, registryPath);
    const second = await registerProject(
      path.join(directory, "GameLink", "gameplan.json"),
      registryPath,
    );

    expect(second).toStrictEqual(first);
    await expect(registeredPaths(registryPath)).resolves.toStrictEqual([board]);
  });

  // Windows paths ignore case, so every spelling of a folder is the same folder there. The
  // folders are never created: the key then comes from the spelling alone, on any file system.
  it("registers case spellings of one folder once on win32", async () => {
    expect.hasAssertions();

    const directory = await temporaryDirectory();
    const registryPath = path.join(directory, "registry", "projects.json");
    const spellings = ["Game", "game", "GAME"].map((name) =>
      path.join(directory, name, "gameplan.json"),
    );

    const entries = await Promise.all(
      spellings.map(async (spelling) => registerProject(spelling, registryPath, "win32")),
    );

    expect(new Set(entries.map((entry) => entry.id)).size).toBe(1);
    expect(projectIdForPath(spellings[1] ?? "", "win32")).toBe(
      projectIdForPath(spellings[2] ?? "", "win32"),
    );
    await expect(registeredPaths(registryPath)).resolves.toHaveLength(1);
  });

  it("keeps case spellings apart where paths are case-sensitive", async () => {
    expect.hasAssertions();

    const directory = await temporaryDirectory();
    const registryPath = path.join(directory, "registry", "projects.json");
    const upper = path.join(directory, "Game", "gameplan.json");
    const lower = path.join(directory, "game", "gameplan.json");

    await registerProject(upper, registryPath, "linux");
    await registerProject(lower, registryPath, "linux");

    expect(projectIdForPath(upper, "linux")).not.toBe(projectIdForPath(lower, "linux"));
    await expect(registeredPaths(registryPath)).resolves.toHaveLength(2);
  });

  it("returns an entry stored under an older id when its folder registers again", async () => {
    expect.hasAssertions();

    const directory = await temporaryDirectory();
    const registryPath = path.join(directory, "registry", "projects.json");
    const stored = {
      id: "0123456789abcdef",
      name: "Game",
      path: path.join(directory, "Game", "gameplan.json"),
    };
    await writeProjectRegistry(registryPath, { projects: [stored], version: 1 });
    const before = await readFile(registryPath, "utf8");

    await expect(
      registerProject(path.join(directory, "GAME", "gameplan.json"), registryPath, "win32"),
    ).resolves.toStrictEqual(stored);
    await expect(readFile(registryPath, "utf8")).resolves.toBe(before);
  });
});

// Two boards in folders of their own, and a registry whose entry for Alpha was stored while its
// path was a link to Beta's board, so it carries the id Beta's path gets.
const alphaStoredAsBeta = async (): Promise<{
  alpha: { id: string; name: string; path: string };
  beta: string;
  registryPath: string;
}> => {
  const directory = await temporaryDirectory();
  const registryPath = path.join(directory, "registry", "projects.json");
  const alphaPath = path.join(directory, "Alpha", "gameplan.json");
  const beta = path.join(directory, "Beta", "gameplan.json");
  await mkdir(path.dirname(alphaPath));
  await mkdir(path.dirname(beta));
  await writeFile(beta, "{}", "utf8");
  await symlink(beta, alphaPath);
  const alpha = await registerProject(alphaPath, registryPath);
  await rm(alphaPath);
  return { alpha, beta, registryPath };
};

describe("an entry whose path was a link to another board", () => {
  it("is not that board's entry once its path holds a board of its own", async () => {
    expect.hasAssertions();

    const { alpha, beta, registryPath } = await alphaStoredAsBeta();
    await writeFile(alpha.path, "{}", "utf8");

    const entry = await registerProject(beta, registryPath);

    expect(entry).toMatchObject({ name: "Beta", path: beta });
    // Projects are opened and removed by id.
    expect(entry.id).toMatch(/^[\da-f]{16}$/u);
    expect(entry.id).not.toBe(alpha.id);
    await expect(registerProject(beta, registryPath)).resolves.toStrictEqual(entry);
    await expect(readProjectRegistry(registryPath)).resolves.toStrictEqual({
      projects: [alpha, entry],
      version: 1,
    });
  });

  it("becomes that board's entry once its path is gone, and leads there", async () => {
    expect.hasAssertions();

    const { alpha, beta, registryPath } = await alphaStoredAsBeta();
    const other = await registerProject(path.join(beta, "..", "other.json"), registryPath);
    const entry = { id: alpha.id, name: "Beta", path: beta };

    await expect(registerProject(beta, registryPath)).resolves.toStrictEqual(entry);
    await expect(readProjectRegistry(registryPath)).resolves.toStrictEqual({
      projects: [entry, other],
      version: 1,
    });
  });
});

describe("one file, two paths", () => {
  // A hard link stands in for a Windows folder seen from WSL, where one file answers to several
  // spellings that no path comparison can match.
  it("registers a file reached by two unrelated paths as one board", async () => {
    expect.hasAssertions();

    const directory = await temporaryDirectory();
    const registryPath = path.join(directory, "registry", "projects.json");
    const board = path.join(directory, "gameplan.json");
    const again = path.join(directory, "GAMEPLAN.json");
    await writeFile(board, "{}", "utf8");
    await link(board, again);

    const first = await registerProject(board, registryPath);

    await expect(registerProject(again, registryPath)).resolves.toStrictEqual(first);
    await expect(registeredPaths(registryPath)).resolves.toStrictEqual([board]);
  });
});

describe(openedPathTag, () => {
  it("names the path as opened, not the file a link leads to", async () => {
    expect.hasAssertions();

    const directory = await temporaryDirectory();
    const board = path.join(directory, "gameplan.json");
    const real = path.join(directory, "real.json");
    await writeFile(real, "{}", "utf8");
    const before = openedPathTag(board);
    await symlink(real, board);

    expect(openedPathTag(board)).toBe(before);
    expect(openedPathTag(real)).not.toBe(before);
  });

  it("is the same for every spelling of the folder", async () => {
    expect.hasAssertions();

    const directory = await temporaryDirectory();
    const folder = path.join(directory, "real");
    const alias = path.join(directory, "alias");
    await mkdir(folder);
    await symlink(folder, alias);

    expect(openedPathTag(path.join(alias, "gameplan.json"))).toBe(
      openedPathTag(path.join(folder, "gameplan.json")),
    );
  });

  it("ignores case on Windows only", async () => {
    expect.hasAssertions();

    const directory = await temporaryDirectory();
    const lower = path.join(directory, "gameplan.json");
    const upper = path.join(directory, "GAMEPLAN.json");

    expect(openedPathTag(upper, "win32")).toBe(openedPathTag(lower, "win32"));
    expect(openedPathTag(upper, "linux")).not.toBe(openedPathTag(lower, "linux"));
  });
});
