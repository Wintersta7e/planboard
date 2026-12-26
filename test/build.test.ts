import { spawnSync } from "node:child_process";
import type { SpawnSyncReturns } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { checked, hasScripts, isString, listOf, parseChecked, shapeOf } from "./shapes.js";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

describe("browser build", () => {
  let result: SpawnSyncReturns<string>;

  beforeAll(() => {
    result = spawnSync(process.execPath, [path.join(ROOT, "scripts", "copy-planboard-app.mjs")], {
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

  // 287 kB on 2026-12-26, 114 kB of it fonts. A jump past this is a source map or a package that
  // got into the page, not a feature.
  it("keeps the page small enough to archive with a project", () => {
    expect.hasAssertions();

    expect(statSync(path.join(ROOT, "dist", "app.html")).size).toBeLessThan(350_000);
  });

  // Esbuild writes a \n inside a template literal as a real line break; indenting the script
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

const isPackedFile = shapeOf<{ path: string }>({ path: isString });
const arePackReports = listOf(
  shapeOf<{ files: { path: string }[] }>({ files: listOf(isPackedFile) }),
);

// Every relative module a shipped script imports, as a path inside the package.
const relativeImports = (packageDirectory: string, file: string): string[] =>
  Array.from(
    readFileSync(path.join(packageDirectory, file), "utf8").matchAll(
      /(?:from|import) "(?<target>\.{1,2}\/[^"]+)"/gv,
    ),
    (match) => path.posix.join(path.posix.dirname(file), match.groups?.["target"] ?? ""),
  );

describe("server build and package", () => {
  let scratch: string;
  let build: SpawnSyncReturns<string>;

  // A clean build into a fresh folder: leftovers in the working dist/ cannot hide what it emits.
  beforeAll(() => {
    scratch = mkdtempSync(path.join(os.tmpdir(), "planboard-build-"));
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

  // The browser modules are bundled into app.html; a compiled copy is dead weight unless the
  // program itself runs it, as it does these.
  it("emits no browser modules but the ones the program shares", () => {
    expect.hasAssertions();

    const emitted = readdirSync(path.join(scratch, "build", "app"));

    expect(new Set(emitted.filter((file) => file.endsWith(".js")))).toStrictEqual(
      new Set(["ids.js", "intake.js", "links.js", "states.js", "tree.js"]),
    );
  });

  it("builds before it packs", () => {
    expect.hasAssertions();

    const manifest = readFileSync(path.join(ROOT, "package.json"), "utf8");
    const { scripts } = parseChecked(manifest, hasScripts, "a package with scripts");

    expect(scripts["prepack"]).toBe("npm run build");
  });

  // Packs a copy that also holds every artifact a local build or a run can leave behind.
  it("ships exactly the files the command runs", () => {
    expect.hasAssertions();

    const packageDirectory = path.join(scratch, "package");
    cpSync(path.join(scratch, "build"), path.join(packageDirectory, "dist"), { recursive: true });
    cpSync(path.join(ROOT, "package.json"), path.join(packageDirectory, "package.json"));
    cpSync(path.join(ROOT, "README.md"), path.join(packageDirectory, "README.md"));
    cpSync(path.join(ROOT, "bin"), path.join(packageDirectory, "bin"), { recursive: true });
    cpSync(path.join(ROOT, "LICENSE"), path.join(packageDirectory, "LICENSE"));
    cpSync(path.join(ROOT, "licenses"), path.join(packageDirectory, "licenses"), {
      recursive: true,
    });
    mkdirSync(path.join(packageDirectory, "dist", "app"), { recursive: true });
    mkdirSync(path.join(packageDirectory, "dist", "sea"), { recursive: true });
    for (const stray of [
      "dist/app.html",
      "dist/app/main.js",
      "dist/planboard",
      "dist/planboard.exe",
      "dist/sea/planboard.blob",
      "planboard.json",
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

    // The reports come as a list from npm 10, and as an object keyed by package name from npm 12.
    const printed: unknown = JSON.parse(pack.stdout);
    const reports = checked(Object.values(printed ?? {}), arePackReports, "pack reports");
    const shipped = reports.flatMap((report) => report.files.map((file) => file.path));

    expect(new Set(shipped)).toStrictEqual(
      new Set([
        "LICENSE",
        "README.md",
        "bin/planboard.js",
        "dist/app.html",
        "dist/app/ids.js",
        "dist/app/intake.js",
        "dist/app/links.js",
        "dist/app/states.js",
        "dist/app/tree.js",
        "dist/backups.js",
        "dist/board-commands.js",
        "dist/board-file.js",
        "dist/browse.js",
        "dist/browser.js",
        "dist/cli-runtime.js",
        "dist/cli.js",
        "dist/http-messages.js",
        "dist/http.js",
        "dist/launch-board.js",
        "dist/ports.js",
        "dist/project-list.js",
        "dist/projects.js",
        "dist/running.js",
        "dist/start.js",
        "dist/store.js",
        "dist/template.js",
        "dist/windows-ports.js",
        "licenses/fonts-OFL.txt",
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
    const spawned = Array.from(
      script.matchAll(/\brun\((?<command>[^\s,]+),/gv),
      (match) => match.groups?.["command"],
    );

    expect(spawned.length).toBeGreaterThan(0);
    expect(spawned.filter((command) => command !== "process.execPath")).toStrictEqual([]);
    expect(script).toContain('"typescript", "bin", "tsc"');
    expect(script).toContain('"copy-planboard-app.mjs"');
  });
});
