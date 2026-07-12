import { copyFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const source = path.join(root, "src", "app.html");
const destinationDir = path.join(root, "dist");

await mkdir(destinationDir, { recursive: true });
await copyFile(source, path.join(destinationDir, "app.html"));
