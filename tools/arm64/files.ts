import {
  closeSync, constants, fstatSync, lstatSync, mkdirSync, mkdtempSync, openSync, readdirSync, readSync, rmSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

const maxBytes = 64 * 1024 * 1024;
const maxEntries = 4096;

// A guest gets only the contents of an explicitly selected directory.
// Anchor each lookup to its open parent, never follow a link, and create
// ordinary private files without copying the source's owner or permissions.
export function copyGuestInputs(source: string, destination: string) {
  if (!source) throw new Error("--input requires a directory");
  const target = lstatSync(destination);
  let remaining = maxBytes;
  let entries = 0;

  function visit(path: string, output: string, depth: number) {
    if (depth > 32) throw new Error("Guest input exceeds 32 directory levels");
    const before = lstatSync(path);
    const directory = before.isDirectory();
    if (!directory && (depth === 0 || !before.isFile())) {
      throw new Error("--input needs a directory containing only regular files and directories");
    }
    if (before.dev === target.dev && before.ino === target.ino) {
      throw new Error("Choose a guest input directory separate from temporary storage");
    }
    const fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW |
      (directory ? constants.O_DIRECTORY : 0));
    try {
      const stat = fstatSync(fd);
      if (before.dev !== stat.dev || before.ino !== stat.ino) throw new Error("Guest input changed during copy");
      if (directory) {
        if (depth) mkdirSync(output, { mode: 0o700 });
        const parent = "/proc/self/fd/" + fd;
        const names = readdirSync(parent, { encoding: "buffer" });
        entries += names.length;
        if (entries > maxEntries) throw new Error("Guest input exceeds 4096 entries");
        for (const bytes of names) {
          const name = bytes.toString();
          if (!bytes.equals(Buffer.from(name))) throw new Error("Guest input names must use UTF-8");
          visit(join(parent, name), join(output, name), depth + 1);
        }
        return;
      }
      if (stat.size > remaining) throw new Error("Guest input exceeds 64 MiB");
      remaining -= stat.size;
      // Check for short reads and growth without letting a growing file
      // bypass the total limit. The extra byte distinguishes EOF.
      const contents = Buffer.allocUnsafe(stat.size + 1);
      let offset = 0;
      while (offset < contents.length) {
        const n = readSync(fd, contents, offset, contents.length - offset, null);
        if (!n) break;
        offset += n;
      }
      if (offset !== stat.size) throw new Error("Guest input changed during copy");
      writeFileSync(output, contents.subarray(0, offset), { flag: "wx", mode: 0o600 });
    } finally {
      closeSync(fd);
    }
  }
  visit(resolve(source), destination, 0);
}

// One UTF-8 name per line in the guest's 256-byte manifest reader.
// Reject ambiguous names and file/directory conflicts before booting.
export function checkCollectedNames(names: string[]) {
  if (names.length > 32) throw new Error("A guest can return up to 32 named files");
  const seen = new Set<string>();
  for (const name of names) {
    if (Buffer.byteLength(name) > 254 || /[\x00-\x1f\x7f\\]/.test(name) || /^[a-z]:/i.test(name) ||
        name.split("/").some(part => !part || part === "." || part === "..")) {
      throw new Error("--collect requires a relative file name of up to 254 UTF-8 bytes");
    }
    if (seen.has(name) || [...seen].some(other => name.startsWith(other + "/") || other.startsWith(name + "/"))) {
      throw new Error("Conflicting --collect paths");
    }
    seen.add(name);
  }
}

// File paths always come from the host. The VM supplies bounded bytes
// in manifest order, with no authority over host names or file modes.
export function saveGuestFiles(destination: string, names: string[], data: Buffer[]) {
  checkCollectedNames(names);
  if (!destination || !names.length || names.length !== data.length || data.some(file => file.length > 65536)) {
    throw new Error("Unexpected guest file count, size or destination");
  }
  mkdirSync(destination, { recursive: true });
  const dir = mkdtempSync(join(resolve(destination), "run-"));
  try {
    names.forEach((name, i) => {
      const file = join(dir, name);
      mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
      writeFileSync(file, data[i], { flag: "wx", mode: 0o600 });
    });
    return basename(dir);
  } catch (error) {
    rmSync(dir, { recursive: true, force: true });
    throw error;
  }
}
