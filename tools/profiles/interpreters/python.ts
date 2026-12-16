import {
  chmodSync, lstatSync, mkdirSync, readdirSync, renameSync, utimesSync,
} from "node:fs";
import { join, relative } from "node:path";
import type { Arch } from "../../core/platform";
import { capture } from "../../core/process";
import { sha256 } from "../../core/runtime";
import { readRegular } from "../../setup/installation";
import { pythonExtensions, releases } from "./releases";

const stdlib = "python3.14";
const archive = "python314.zip";
const extensions = join(stdlib, "lib-dynload");
const modules = pythonExtensions.map(name => name + ".cpython-314-darwin.so");

// CPython discovers this ZIP relative to its executable, including under the
// VM's neutral program name. Imports cannot add __pycache__ to the sealed tree.
// Keep native modules on disk so dyld can open them.
export function packagePython(source: string, dest: string) {
  const lib = join(dest, "lib");
  mkdirSync(join(lib, extensions), { recursive: true });
  for (const file of modules) {
    renameSync(join(source, "lib-dynload", file), join(lib, extensions, file));
  }
  // The standalone distribution includes pip and its license notices. Make
  // those packages importable at the ZIP root alongside the standard library.
  for (const name of readdirSync(join(source, "site-packages"))) {
    if (name === "pip" || /^pip-[\d.]+\.dist-info$/.test(name)) {
      renameSync(join(source, "site-packages", name), join(source, name));
    }
  }

  const files: string[] = [];
  function collect(dir: string) {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (dir === source && ["config-3.14-darwin", "lib-dynload", "site-packages"].includes(e.name)) continue;
      const file = join(dir, e.name);
      if (e.isDirectory()) collect(file);
      else if (e.isFile()) {
        const name = relative(source, file);
        if (!/^[\w.][\w./+-]*$/.test(name)) throw new Error("Unexpected Python library name");
        // Normalize all metadata stored in the ZIP across time zones and umasks.
        chmodSync(file, 0o644);
        utimesSync(file, 1704067200, 1704067200);
        files.push(name);
      } else throw new Error("Unexpected Python library entry");
    }
  }
  collect(source);
  const result = capture(["zip", "-q", "-X", "-0", "-b", lib, join(lib, archive), "-@"], source,
    { PATH: process.env.PATH, TMPDIR: lib, TZ: "UTC", LC_ALL: "C" }, Buffer.from(files.sort().join("\n") + "\n"), 60_000);
  if (result.status !== 0) throw new Error("Cannot package the Python standard library");
}

export function pythonLibraries(directory: string, arch: Arch) {
  const lib = join(directory, "lib");
  const zip = readRegular(lib, archive);
  if (!lstatSync(join(lib, stdlib), { throwIfNoEntry: false })?.isDirectory()) {
    throw new Error("Missing Python library directory");
  }
  const files: Record<string, Buffer> = { [archive]: zip };
  for (const name of modules) {
    files[join(extensions, name)] = readRegular(join(lib, extensions), name);
  }
  const digest = sha256(Object.keys(files).sort().map(name => name + " " + sha256(files[name])).join("\n"));
  if (digest !== releases.python[arch].libraries) throw new Error("Python library SHA-256 mismatch for " + arch);
  return files;
}
