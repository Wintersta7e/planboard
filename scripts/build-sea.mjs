import { copyFile, mkdir, readFile, writeFile, chmod } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

import { build } from "esbuild";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outputDirectory = path.join(root, "dist");
const seaDirectory = path.join(outputDirectory, "sea");
const require = createRequire(import.meta.url);

const run = async (command, commandArguments) =>
  new Promise((resolve, reject) => {
    const child = spawn(command, commandArguments, {
      cwd: root,
      stdio: "inherit",
    });

    child.on("error", reject);
    child.on("exit", (code) => {
      if (code === 0) {
        resolve();
        return;
      }

      reject(
        new Error(
          `${command} ${commandArguments.join(" ")} exited with ${code ?? "unknown status"}`,
        ),
      );
    });
  });

// The caller resolves the manifest with a literal specifier, so the dependency stays visible to
// the unused-dependency check.
const resolvePackageBin = async (packageJsonPath, packageName, binName) => {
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

// The steps of `npm run build`, run by this Node: under Windows Node, npm is npm.cmd and a plain
// spawn cannot start it.
await run(process.execPath, [
  path.join(root, "node_modules", "typescript", "bin", "tsc"),
  "-p",
  "tsconfig.build.json",
]);
await run(process.execPath, [path.join(root, "scripts", "copy-gameplan-app.mjs")]);
await mkdir(seaDirectory, { recursive: true });

const appHtml = await readFile(path.join(outputDirectory, "app.html"), "utf8");
const entryPath = path.join(seaDirectory, "sea-entry.mjs");
const bundlePath = path.join(seaDirectory, "gameplan-sea.cjs");
const blobPath = path.join(seaDirectory, "gameplan.blob");
const configPath = path.join(seaDirectory, "sea-config.json");
const executableName = process.platform === "win32" ? "gameplan.exe" : "gameplan";
const executablePath = path.join(outputDirectory, executableName);

await writeFile(
  entryPath,
  `import { runGameplanEntry } from "../cli-runtime.js";

const appHtml = ${JSON.stringify(appHtml)};

void runGameplanEntry({
  appHtml,
  argv: process.argv.slice(2),
  cwd: process.cwd(),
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
    undefined,
    2,
  )}\n`,
);

await run(process.execPath, ["--experimental-sea-config", configPath]);
await copyFile(process.execPath, executablePath);

if (process.platform !== "win32") {
  await chmod(executablePath, 0o755);
}

const postjectCli = await resolvePackageBin(
  require.resolve("postject/package.json"),
  "postject",
  "postject",
);
await run(process.execPath, [
  postjectCli,
  executablePath,
  "NODE_SEA_BLOB",
  blobPath,
  "--sentinel-fuse",
  "NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2",
]);

console.log(`wrote ${executablePath}`);
