import {
  lstatSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import type { Arch } from "../core/platform";
import { capture } from "../core/process";
import { rewriteInstallNames } from "../packaging/install-names";
import { obtain, type Asset } from "./download";

export type Bottle = Record<Arch, string> & {
  formula: string;
  version: string;
  rebuild?: number;
  // The install name is often a symlink. Extract its regular file directly.
  libraries: [name: string, member?: string][];
  licenses: string[];
};

export function bottleAsset(bottle: Bottle, arch: Arch): Asset {
  const { formula, version, rebuild } = bottle;
  const platform = arch === "arm64" ? "arm64_sonoma" : "sonoma";
  const suffix = ".bottle" + (rebuild ? "." + rebuild : "") + ".tar.gz";
  const sha256 = bottle[arch];
  return {
    name: formula + "-" + version + "." + platform + suffix, sha256,
    url: "https://ghcr.io/v2/homebrew/core/" + formula.replaceAll("@", "/") + "/blobs/sha256:" + sha256,
  };
}

// Use only the requested members of a checksum-verified archive. Never run a
// formula, follow a keg link or copy a host Homebrew installation.
export function unpackBottle(
  bottle: Bottle, arch: Arch, scratch: string, binaries: string[], from?: string,
) {
  const archive = obtain(bottleAsset(bottle, arch), from);
  const base = join(bottle.formula, bottle.version);
  const members = [
    ...binaries.map(name => "bin/" + name),
    ...bottle.libraries.map(([name, member]) => "lib/" + (member ?? name)),
    ...bottle.licenses,
  ];
  const result = capture(["tar", "-xzf", archive, "--no-same-owner", "--no-same-permissions",
    ...members.map(name => join(base, name))], scratch, { PATH: process.env.PATH }, undefined, 60_000);
  if (result.status !== 0) throw new Error("Cannot extract the " + bottle.formula + " bottle");
  return (member: string) => {
    const path = join(scratch, base, member);
    if (!members.includes(member) || !lstatSync(path).isFile()) throw new Error("Invalid bottle member " + member);
    return readFileSync(path);
  };
}

export function readRegular(dir: string, name: string) {
  const path = join(dir, name);
  if (!lstatSync(dir, { throwIfNoEntry: false })?.isDirectory() ||
      !lstatSync(path, { throwIfNoEntry: false })?.isFile()) {
    throw new Error("Missing or invalid bottle file " + name);
  }
  return readFileSync(path);
}

export function writeBottleLicenses(dest: string, bottle: Bottle, read: (name: string) => Buffer) {
  const directory = join(dest, "licenses", bottle.formula);
  mkdirSync(directory, { recursive: true });
  for (const name of bottle.licenses) writeFileSync(join(directory, name), read(name));
}

export function copyBottleLicenses(executable: string, dest: string, bottles: Bottle[]) {
  for (const bottle of bottles) {
    const source = join(dirname(executable), "licenses", bottle.formula);
    writeBottleLicenses(dest, bottle, name => readRegular(source, name));
  }
}

// Only publish a complete verified install. A failed offline setup can be
// retried without leaving a partial target that looks like a cache hit.
export function installBottles(
  dest: string, tools: string[], build: (scratch: string) => string, verify: (target: string) => void,
) {
  if (lstatSync(dest, { throwIfNoEntry: false })) {
    verify(dest);
    return true;
  }
  const missing = tools.filter(tool => !Bun.which(tool));
  if (missing.length) throw new Error("Bottle setup needs " + missing.join(", "));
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

// Match the complete Homebrew reference, including the formula and version.
// Different formulas must never silently provide the same local file name.
export function bottleImports(bottles: Bottle[]) {
  const links = new Map<string, string>();
  const names = new Set<string>();
  for (const { formula, version, libraries } of bottles) {
    for (const [name] of libraries) {
      if (names.has(name) || !/^[A-Za-z0-9_.-]+\.dylib$/.test(name)) throw new Error("Invalid bottle library " + name);
      names.add(name);
      links.set("@@HOMEBREW_PREFIX@@/opt/" + formula + "/lib/" + name, name);
      links.set("@@HOMEBREW_CELLAR@@/" + formula + "/" + version + "/lib/" + name, name);
    }
  }
  return links;
}

export function relocateBottle(
  bytes: Buffer, arch: Arch, file: string, links: ReadonlyMap<string, string>,
  bottle?: Pick<Bottle, "formula" | "version">,
) {
  const library = file.endsWith(".dylib");
  const localNames = new Set(links.values());
  const cpu = arch === "arm64" ? 0x0100000c : 0x01000007;
  if (bytes.length < 32 || bytes.readUInt32LE(4) !== cpu) throw new Error("Wrong bottle CPU for " + file);
  rewriteInstallNames(bytes, library ? "dylib" : "executable", (name, identity) => {
    const local = links.get(name);
    if (identity && local !== file) throw new Error("Unexpected bottle identity for " + file);
    if (local) return (library ? "@loader_path/" : "@loader_path/lib/") + local;
    // Zstandard and Brotli already use @rpath. Keep the import and adapt
    // the search directory to the private layout used by both launchers.
    if (bottle && name.startsWith("@rpath/") && localNames.has(name.slice("@rpath/".length))) return;
    if (!name.startsWith("/usr/lib/") && !name.startsWith("/System/Library/Frameworks/")) {
      throw new Error("Unknown bottle dependency in " + file + " " + name);
    }
  }, bottle && (path => {
    const cellar = "@@HOMEBREW_CELLAR@@/" + bottle.formula + "/" + bottle.version + "/lib";
    if (path !== "@loader_path/../lib" && path !== cellar) throw new Error("Unexpected bottle run path in " + file);
    return library ? "@loader_path" : "@loader_path/lib";
  }));
  return bytes;
}
