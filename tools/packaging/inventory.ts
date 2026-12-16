import { lstatSync, readdirSync, readlinkSync, realpathSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import { sha256 } from "../core/runtime";
import { fileHash } from "../setup/download";

export function contains(parent: string, path: string) {
  const name = relative(parent, path);
  return !isAbsolute(name) && name !== ".." && !name.startsWith("../");
}

// Keep all host paths out of the manifest. Relative framework links are
// part of the payload, including empty directories and link destinations.
export function inventory(directory: string) {
  const root = realpathSync(directory);
  const files: Record<string, string> = Object.create(null);
  function walk(dir: string) {
    for (const entry of readdirSync(dir).sort()) {
      const path = join(dir, entry);
      const name = relative(root, path);
      const st = lstatSync(path);
      if (/[\0-\x1f\x7f]/.test(name) || st.mode & 0o6000) throw new Error("Invalid staged file name or mode");
      if (st.isDirectory()) {
        files[name] = "directory";
        walk(path);
      } else if (st.isSymbolicLink()) {
        const link = readlinkSync(path);
        if (isAbsolute(link) || !contains(root, resolve(dir, link)) || !contains(root, realpathSync(path))) {
          throw new Error("Staged link escapes its directory");
        }
        files[name] = "link:" + link;
      } else if (st.isFile()) files[name] = fileHash(path);
      else throw new Error("Unsupported staged file type");
    }
  }
  walk(root);
  return files;
}

export function treeHash(directory: string) {
  if (!lstatSync(directory).isDirectory()) throw new Error("Expected a directory for verification");
  return sha256(JSON.stringify(inventory(directory)));
}
