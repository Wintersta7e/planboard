// Build a Windows gameplan.exe from a Linux/WSL shell.
//
// `npm run build:sea` bakes the tool into a copy of whatever Node runs it, so under WSL it yields a
// Linux ELF, not an .exe. Simply re-running that script with Windows Node does not work either: it
// spawns `npm` (which is npm.cmd on Windows and needs a shell), and esbuild's native binary in
// node_modules is the linux-x64 one.
//
// So split the work by what actually depends on the platform. The compile and the bundle do not --
// esbuild emits plain CommonJS -- so Linux Node does those. Only three steps are genuinely
// Windows-specific: generating the SEA blob (its V8 code cache is per-platform), copying node.exe
// to become the executable, and injecting the blob into it. Those go to Windows Node.
//
//   npm run build:sea:win
//
// Requires Windows Node on PATH (WSL exposes it as `node.exe` through interop); override with
// WIN_NODE=/path/to/node.exe.
import { execFileSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { build } from "esbuild";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const distDir = path.join(root, "dist");
const seaDir = path.join(distDir, "sea");

const winNode = process.env["WIN_NODE"] ?? "node.exe";
const run = (command, args) => execFileSync(command, args, { cwd: root, stdio: "inherit" });

// Windows Node cannot read /mnt/... paths, so everything handed to it is translated first.
const toWindows = (target) => execFileSync("wslpath", ["-w", target]).toString().trim();

try {
  execFileSync(winNode, ["--version"], { stdio: "ignore" });
} catch {
  console.error(
    `Cannot run Windows Node ("${winNode}").\n` +
      "This script builds a .exe and needs it. Set WIN_NODE=/path/to/node.exe, or run\n" +
      "`npm run build:sea` under Windows Node directly.",
  );
  process.exit(1);
}

mkdirSync(seaDir, { recursive: true });

run("npm", ["run", "build"]);

const appHtml = readFileSync(path.join(distDir, "app.html"), "utf8");
const entryPath = path.join(seaDir, "sea-entry.mjs");
writeFileSync(
  entryPath,
  `import { runGameplanCli } from "../cli-runtime.js";

const appHtml = ${JSON.stringify(appHtml)};

void runGameplanCli({
  appHtml,
  argv: process.argv.slice(2),
  cwd: process.cwd(),
}).catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
`,
);

const bundlePath = path.join(seaDir, "gameplan-sea.cjs");
await build({
  bundle: true,
  entryPoints: [entryPath],
  format: "cjs",
  outfile: bundlePath,
  platform: "node",
  target: "node22",
});

const blobPath = path.join(seaDir, "gameplan.blob");
const configPath = path.join(seaDir, "sea-config-win.json");
writeFileSync(
  configPath,
  `${JSON.stringify(
    {
      disableExperimentalSEAWarning: true,
      main: toWindows(bundlePath),
      output: toWindows(blobPath),
      useCodeCache: true,
    },
    null,
    2,
  )}\n`,
);

run(winNode, ["--experimental-sea-config", toWindows(configPath)]);

// node.exe is read-only, and a plain copy inherits that -- which both blocks a rebuild and stops
// postject writing the blob into it. Clear any previous build, then make the copy writable.
const executablePath = path.join(distDir, "gameplan.exe");
const winNodePath = execFileSync("which", [winNode]).toString().trim() || winNode;
try {
  rmSync(executablePath, { force: true });
} catch (error) {
  // Windows keeps a running executable locked, which surfaces over the mount as EIO.
  console.error(
    `Cannot replace ${executablePath}.\n` +
      "It is most likely still running -- close it (taskkill /IM gameplan.exe) and try again.",
  );
  throw error;
}
copyFileSync(winNodePath, executablePath);
chmodSync(executablePath, 0o755);

const postjectCli = path.join(root, "node_modules", "postject", "dist", "cli.js");
run(winNode, [
  toWindows(postjectCli),
  toWindows(executablePath),
  "NODE_SEA_BLOB",
  toWindows(blobPath),
  "--sentinel-fuse",
  "NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2",
]);

console.log(`wrote ${executablePath}`);
