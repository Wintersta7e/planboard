import { copyFile, mkdir, readFile, writeFile, chmod } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

import { build } from "esbuild";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const gameplanDir = root;
const distDir = path.join(gameplanDir, "dist");
const seaDir = path.join(distDir, "sea");
const require = createRequire(import.meta.url);

const run = async (command, args, options = {}) =>
  new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: root,
      stdio: "inherit",
      ...options,
    });

    child.on("error", reject);
    child.on("exit", (code) => {
      if (code === 0) {
        resolve();
        return;
      }

      reject(new Error(`${command} ${args.join(" ")} exited with ${code ?? "unknown status"}`));
    });
  });

const resolvePackageBin = async (packageName, binName) => {
  const packageJsonPath = require.resolve(`${packageName}/package.json`);
  const packageRoot = path.dirname(packageJsonPath);
  const packageJson = JSON.parse(await readFile(packageJsonPath, "utf8"));
  const bin = packageJson.bin;

  if (typeof bin === "string") {
    return path.join(packageRoot, bin);
  }

  if (bin && typeof bin === "object" && typeof bin[binName] === "string") {
    return path.join(packageRoot, bin[binName]);
  }

  throw new Error(`Could not find ${binName} bin in ${packageName}/package.json`);
};

await run("npm", ["run", "build"]);
await mkdir(seaDir, { recursive: true });

const appHtml = await readFile(path.join(distDir, "app.html"), "utf8");
const entryPath = path.join(seaDir, "sea-entry.mjs");
const bundlePath = path.join(seaDir, "gameplan-sea.cjs");
const blobPath = path.join(seaDir, "gameplan.blob");
const configPath = path.join(seaDir, "sea-config.json");
const executableName = process.platform === "win32" ? "gameplan.exe" : "gameplan";
const executablePath = path.join(distDir, executableName);

await writeFile(
  entryPath,
  `import { runGameplanCli } from "../cli-runtime.js";

const appHtml = ${JSON.stringify(appHtml)};

void runGameplanCli({
  appHtml,
  argv: process.argv.slice(2),
  cwd: process.cwd(),
}).catch((error) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(message);
  process.exitCode = 1;
});
`,
);

await build({
  bundle: true,
  entryPoints: [entryPath],
  format: "cjs",
  outfile: bundlePath,
  platform: "node",
  target: "node22",
});

await writeFile(
  configPath,
  `${JSON.stringify(
    {
      disableExperimentalSEAWarning: true,
      main: bundlePath,
      output: blobPath,
      useCodeCache: true,
    },
    null,
    2,
  )}\n`,
);

await run(process.execPath, ["--experimental-sea-config", configPath]);
await copyFile(process.execPath, executablePath);

if (process.platform !== "win32") {
  await chmod(executablePath, 0o755);
}

const postjectCli = await resolvePackageBin("postject", "postject");
await run(process.execPath, [
  postjectCli,
  executablePath,
  "NODE_SEA_BLOB",
  blobPath,
  "--sentinel-fuse",
  "NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2",
]);

console.log(`wrote ${executablePath}`);
