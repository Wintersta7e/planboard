import { rm } from "node:fs/promises";
import path from "node:path";

// Counts of an earlier run would hide what the next one no longer reaches.
const rawDirectory = path.resolve(import.meta.dirname, "..", "reports", "page-coverage", "raw");
await rm(rawDirectory, { force: true, recursive: true });
