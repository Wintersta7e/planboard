import { mkdir, readFile, writeFile } from "node:fs/promises";
import * as path from "node:path";

import { describe, expect, it } from "vitest";

import {
  projectIdForPath,
  projectNameForPath,
  readProjectRegistry,
  registerProject,
  unregisterProject,
  resolveProjectRegistryPath,
  writeProjectRegistry,
} from "../src/projects.js";
import { tempDir } from "./helpers.js";

describe("project registry path", () => {
  it("uses APPDATA on Windows", () => {
    expect(
      resolveProjectRegistryPath({
        env: { APPDATA: "C:\\Users\\Ada\\AppData\\Roaming" },
        homedir: "C:\\Users\\Ada",
        platform: "win32",
      }),
    ).toBe("C:\\Users\\Ada\\AppData\\Roaming\\gameplan\\projects.json");
  });

  it("falls back to the Windows home roaming config when APPDATA is absent", () => {
    expect(
      resolveProjectRegistryPath({
        env: {},
        homedir: "C:\\Users\\Ada",
        platform: "win32",
      }),
    ).toBe("C:\\Users\\Ada\\AppData\\Roaming\\gameplan\\projects.json");
  });

  it("uses XDG_CONFIG_HOME on non-Windows platforms", () => {
    expect(
      resolveProjectRegistryPath({
        env: { XDG_CONFIG_HOME: "/tmp/config" },
        homedir: "/home/ada",
        platform: "linux",
      }),
    ).toBe("/tmp/config/gameplan/projects.json");
  });

  it("falls back to ~/.config on non-Windows platforms", () => {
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
    const boardPath = path.join("/games", "Demo", "gameplan.json");

    expect(projectIdForPath(boardPath)).toBe(projectIdForPath(boardPath));
    expect(projectIdForPath(boardPath)).toMatch(/^[0-9a-f]{16}$/);
    expect(projectIdForPath(boardPath)).not.toContain(boardPath);
    expect(projectNameForPath(boardPath)).toBe("Demo");
  });

  it("degrades a missing registry to an empty list", async () => {
    const dir = await tempDir();

    await expect(readProjectRegistry(path.join(dir, "projects.json"))).resolves.toEqual({
      projects: [],
      version: 1,
    });
  });

  it.each<[string, string]>([
    ["unparseable JSON", "{ nope"],
    ["a wrong version", '{"version":2,"projects":[]}'],
    ["a missing projects array", '{"version":1}'],
    ["a malformed project entry", '{"version":1,"projects":[{"id":"x"}]}'],
  ])("degrades %s to an empty list", async (_name, text) => {
    const dir = await tempDir();
    const registryPath = path.join(dir, "projects.json");
    await writeFile(registryPath, text, "utf8");

    await expect(readProjectRegistry(registryPath)).resolves.toEqual({
      projects: [],
      version: 1,
    });
  });

  it("writes and reads the registry atomically through the store helper", async () => {
    const dir = await tempDir();
    const registryPath = path.join(dir, "config", "projects.json");
    const project = {
      id: "abc123",
      name: "Demo",
      path: path.join(dir, "Demo", "gameplan.json"),
    };

    await writeProjectRegistry(registryPath, { projects: [project], version: 1 });

    await expect(readProjectRegistry(registryPath)).resolves.toEqual({
      projects: [project],
      version: 1,
    });
    expect(await readFile(registryPath, "utf8")).toContain('"projects"');
  });

  it("registers a board path once and keeps the existing entry on repeat", async () => {
    const dir = await tempDir();
    const registryPath = path.join(dir, "registry", "projects.json");
    const boardPath = path.join(dir, "Game A", "gameplan.json");
    await mkdir(path.dirname(boardPath), { recursive: true });

    const first = await registerProject(boardPath, registryPath);
    const second = await registerProject(boardPath, registryPath);

    expect(second).toEqual(first);
    expect(first).toEqual({
      id: projectIdForPath(boardPath),
      name: "Game A",
      path: boardPath,
    });
    await expect(readProjectRegistry(registryPath)).resolves.toEqual({
      projects: [first],
      version: 1,
    });
  });

  it("appends a different board without exposing the raw path as the id", async () => {
    const dir = await tempDir();
    const registryPath = path.join(dir, "registry", "projects.json");
    const first = await registerProject(path.join(dir, "One", "gameplan.json"), registryPath);
    const second = await registerProject(path.join(dir, "Two", "gameplan.json"), registryPath);

    expect(first.id).not.toBe(second.id);
    expect(second.id).not.toBe(second.path);
    await expect(readProjectRegistry(registryPath)).resolves.toEqual({
      projects: [first, second],
      version: 1,
    });
  });
});

describe("unregisterProject", () => {
  it("drops the entry and leaves the others", async () => {
    const dir = await tempDir();
    const registryPath = path.join(dir, "registry", "projects.json");
    const kept = await registerProject(path.join(dir, "Keep", "gameplan.json"), registryPath);
    const dropped = await registerProject(path.join(dir, "Drop", "gameplan.json"), registryPath);

    await expect(unregisterProject(dropped.id, registryPath)).resolves.toEqual(dropped);

    await expect(readProjectRegistry(registryPath)).resolves.toEqual({
      projects: [kept],
      version: 1,
    });
  });

  // The whole point of the button: this list is a bookmark, and the plan it points at is not ours
  // to delete. Losing the bookmark must never cost the board.
  it("leaves the board file on disk", async () => {
    const dir = await tempDir();
    const registryPath = path.join(dir, "registry", "projects.json");
    const boardPath = path.join(dir, "Game", "gameplan.json");
    await mkdir(path.dirname(boardPath), { recursive: true });
    await writeFile(boardPath, '{"sheets":[]}', "utf8");
    const entry = await registerProject(boardPath, registryPath);

    await expect(unregisterProject(entry.id, registryPath)).resolves.toEqual(entry);

    await expect(readFile(boardPath, "utf8")).resolves.toBe('{"sheets":[]}');
  });

  // Clearing out entries whose board has moved or been deleted is most of the reason this exists.
  it("removes an entry whose board file is gone", async () => {
    const dir = await tempDir();
    const registryPath = path.join(dir, "registry", "projects.json");
    const entry = await registerProject(path.join(dir, "Vanished", "gameplan.json"), registryPath);

    await expect(unregisterProject(entry.id, registryPath)).resolves.toEqual(entry);

    await expect(readProjectRegistry(registryPath)).resolves.toEqual({ projects: [], version: 1 });
  });

  it("reports an id it does not know, and changes nothing", async () => {
    const dir = await tempDir();
    const registryPath = path.join(dir, "registry", "projects.json");
    const entry = await registerProject(path.join(dir, "One", "gameplan.json"), registryPath);

    await expect(unregisterProject("nosuchid", registryPath)).resolves.toBeUndefined();

    await expect(readProjectRegistry(registryPath)).resolves.toEqual({
      projects: [entry],
      version: 1,
    });
  });

  it("reports no entry against a registry that does not exist yet", async () => {
    const dir = await tempDir();

    await expect(
      unregisterProject("anything", path.join(dir, "none", "projects.json")),
    ).resolves.toBeUndefined();
  });
});
