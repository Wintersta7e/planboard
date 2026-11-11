import { spawnSync } from "node:child_process";
import type { SpawnSyncReturns } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

describe("browser build", () => {
  let result: SpawnSyncReturns<string>;

  beforeAll(() => {
    result = spawnSync(process.execPath, [path.join(ROOT, "scripts", "copy-gameplan-app.mjs")], {
      cwd: ROOT,
      encoding: "utf8",
    });
  }, 60_000);

  it("runs silently and succeeds", () => {
    expect.hasAssertions();
    expect(`${result.stdout}${result.stderr}`).toBe("");
    expect(result.status).toBe(0);
  });

  // The server hands over one file, so an archived project keeps working with no asset to rot.
  it("inlines the script, styles and fonts into one html file", () => {
    expect.hasAssertions();

    const html = readFileSync(path.join(ROOT, "dist", "app.html"), "utf8");

    expect(html).toContain("<script>");
    expect(html).not.toContain("<script src=");
    expect(html).not.toContain('<link rel="stylesheet"');
    expect(html).not.toContain("@inline");
  });

  // esbuild writes a \n inside a template literal as a real line break; indenting the script
  // would put spaces into text the user reads.
  it("keeps multi-line text in the script exactly as written", () => {
    expect.hasAssertions();

    const html = readFileSync(path.join(ROOT, "dist", "app.html"), "utf8");
    const middle = html.indexOf("The board file stays where it is:");
    const literal = html.slice(html.lastIndexOf("`", middle), html.indexOf("`", middle) + 1);

    expect(literal).toContain("You can add it back any time");
    expect(literal.split("\n").filter((line) => line.startsWith(" "))).toStrictEqual([]);
  });

  it("leaves no separate browser script in the sources", () => {
    expect.hasAssertions();
    expect(existsSync(path.join(ROOT, "src", "app.js"))).toBe(false);
  });
});

// Every relative module a shipped script imports, as a path inside the package.
const relativeImports = (packageDirectory: string, file: string): string[] =>
  Array.from(
    readFileSync(path.join(packageDirectory, file), "utf8").matchAll(
      /(?:from|import) "(\.{1,2}\/[^"]+)"/g,
    ),
    (match) => path.posix.join(path.posix.dirname(file), match[1] ?? ""),
  );

describe("server build and package", () => {
  let scratch: string;
  let build: SpawnSyncReturns<string>;

  // A clean build into a fresh folder: leftovers in the working dist/ cannot hide what it emits.
  beforeAll(() => {
    scratch = mkdtempSync(path.join(os.tmpdir(), "gameplan-build-"));
    build = spawnSync(
      process.execPath,
      [
        path.join(ROOT, "node_modules", "typescript", "bin", "tsc"),
        "-p",
        path.join(ROOT, "tsconfig.build.json"),
        "--outDir",
        path.join(scratch, "build"),
      ],
      { cwd: ROOT, encoding: "utf8" },
    );
  }, 120_000);

  afterAll(() => {
    rmSync(scratch, { force: true, recursive: true });
  });

  it("compiles the server without errors", () => {
    expect.hasAssertions();
    expect(`${build.stdout}${build.stderr}`).toBe("");
    expect(build.status).toBe(0);
  });

  // The browser modules are bundled into app.html; compiled copies of them are dead weight.
  it("emits no browser modules", () => {
    expect.hasAssertions();
    expect(existsSync(path.join(scratch, "build", "app"))).toBe(false);
  });

  it("builds before it packs", () => {
    expect.hasAssertions();

    const manifest = JSON.parse(readFileSync(path.join(ROOT, "package.json"), "utf8")) as {
      scripts: Record<string, string>;
    };

    expect(manifest.scripts["prepack"]).toBe("npm run build");
  });

  // Packs a copy that also holds every artifact a local build or a run can leave behind.
  it("ships exactly the files the command runs", () => {
    expect.hasAssertions();

    const packageDirectory = path.join(scratch, "package");
    cpSync(path.join(scratch, "build"), path.join(packageDirectory, "dist"), { recursive: true });
    cpSync(path.join(ROOT, "package.json"), path.join(packageDirectory, "package.json"));
    cpSync(path.join(ROOT, "README.md"), path.join(packageDirectory, "README.md"));
    cpSync(path.join(ROOT, "bin"), path.join(packageDirectory, "bin"), { recursive: true });
    mkdirSync(path.join(packageDirectory, "dist", "app"), { recursive: true });
    mkdirSync(path.join(packageDirectory, "dist", "sea"), { recursive: true });
    for (const stray of [
      "dist/app.html",
      "dist/app/ids.js",
      "dist/gameplan",
      "dist/gameplan.exe",
      "dist/sea/gameplan.blob",
      "gameplan.json",
    ]) {
      writeFileSync(path.join(packageDirectory, stray), "");
    }

    // The npm that runs this suite, or the one installed beside this Node.
    const npmCli =
      process.env["npm_execpath"] ??
      path.join(
        path.dirname(process.execPath),
        "..",
        "lib",
        "node_modules",
        "npm",
        "bin",
        "npm-cli.js",
      );
    const pack = spawnSync(
      process.execPath,
      [npmCli, "pack", "--dry-run", "--json", "--ignore-scripts"],
      { cwd: packageDirectory, encoding: "utf8" },
    );

    expect(pack.status).toBe(0);

    // npm 10 prints a list of reports, npm 12 an object keyed by package name.
    const reports = Object.values(
      JSON.parse(pack.stdout) as Record<string, { files: { path: string }[] }>,
    );
    const shipped = reports.flatMap((report) => report.files.map((file) => file.path));

    expect(new Set(shipped)).toStrictEqual(
      new Set([
        "README.md",
        "bin/gameplan.js",
        "dist/app.html",
        "dist/cli-runtime.js",
        "dist/cli.js",
        "dist/http.js",
        "dist/projects.js",
        "dist/store.js",
        "dist/template.js",
        "package.json",
      ]),
    );

    const missing = shipped
      .filter((file) => file.endsWith(".js"))
      .flatMap((file) => relativeImports(packageDirectory, file))
      .filter((file) => !shipped.includes(file));

    expect(missing).toStrictEqual([]);
  });
});

// Windows Node finds npm only as npm.cmd, which needs a shell; Node itself is always at hand.
describe("executable build", () => {
  it("runs every build step with the Node that runs it", () => {
    expect.hasAssertions();

    const script = readFileSync(path.join(ROOT, "scripts", "build-sea.mjs"), "utf8");
    const spawned = Array.from(script.matchAll(/\brun\(([^,\s]+),/g), (match) => match[1]);

    expect(spawned.length).toBeGreaterThan(0);
    expect(spawned.filter((command) => command !== "process.execPath")).toStrictEqual([]);
    expect(script).toContain('"typescript", "bin", "tsc"');
    expect(script).toContain('"copy-gameplan-app.mjs"');
  });
});
