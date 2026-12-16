import { lstatSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";

export function regularFile(dir: string, name: string) {
  const path = join(dir, name);
  if (!lstatSync(dir, { throwIfNoEntry: false })?.isDirectory() ||
      !lstatSync(path, { throwIfNoEntry: false })?.isFile()) {
    throw new Error("Missing or invalid file " + name);
  }
  return path;
}

export function readRegular(dir: string, name: string) {
  return readFileSync(regularFile(dir, name));
}

// Only publish a complete verified install. A failed offline setup can be
// retried without leaving a partial target that looks like a cache hit.
export function installVerified(
  dest: string, tools: string[], build: (scratch: string) => string, verify: (target: string) => void,
) {
  if (lstatSync(dest, { throwIfNoEntry: false })) {
    verify(dest);
    return true;
  }
  const missing = tools.filter(tool => !Bun.which(tool));
  if (missing.length) throw new Error("Setup needs " + missing.join(", "));
  mkdirSync(dirname(dest), { recursive: true, mode: 0o700 });
  const scratch = mkdtempSync(join(dirname(dest), ".extract-"));
  try {
    const result = build(scratch);
    verify(result);
    renameSync(result, dest);
    return false;
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}
