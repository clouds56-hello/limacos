import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Arch } from "../../core/platform";
import { capture } from "../../core/process";
import { runnerHome, sha256 } from "../../core/runtime";
import { obtain, verifyHash } from "../../setup/download";
import { installVerified, readRegular, regularFile } from "../../setup/installation";
import { packagePython, pythonLibraries } from "./python";
import { interpreterAsset, releases, type Interpreter } from "./releases";

export function interpreterPath(name: Interpreter, arch: Arch) {
  return join(runnerHome(), "apps", name, releases[name].version, arch, name);
}

function license(name: Interpreter, directory: string) {
  const bytes = readRegular(directory, "LICENSE");
  if (sha256(bytes) !== releases[name].license) throw new Error("License SHA-256 mismatch for " + name);
  return bytes;
}

export function copyLicense(name: Interpreter, file: string, dest: string) {
  const directory = join(dest, "licenses", name);
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, "LICENSE"), license(name, dirname(file)));
}

function extract(name: Interpreter, arch: Arch, scratch: string, from?: string) {
  const asset = interpreterAsset(name, arch);
  const archive = obtain(asset, from);
  const base = name === "python" ? "python" : asset.name.slice(0, -".tar.xz".length);
  const bin = name === "python" ? "bin/python3.14" : "bin/node";
  const lib = "lib/python3.14";
  const members = [bin, name === "python" ? lib : "LICENSE"].map(path => join(base, path));
  const result = capture(["tar", "-xf", archive, "--no-same-owner", "--no-same-permissions", ...members],
    scratch, { PATH: process.env.PATH, TMPDIR: scratch }, undefined, 90_000);
  if (result.status !== 0) throw new Error("Cannot extract " + asset.name);
  const directory = join(scratch, "installed");
  const source = join(scratch, base);
  mkdirSync(directory);
  renameSync(join(source, bin), join(directory, name));
  if (name === "python") {
    writeFileSync(join(directory, "LICENSE"), readRegular(join(source, lib), "LICENSE.txt"));
    packagePython(join(source, lib), directory);
  } else renameSync(join(source, "LICENSE"), join(directory, "LICENSE"));
  return directory;
}

export function installInterpreter(name: Interpreter, arch: Arch, from?: string) {
  const dest = dirname(interpreterPath(name, arch));
  const { executable } = releases[name][arch];
  const tools = name === "python" ? ["tar", "gzip", "zip"] : ["tar", "xz"];
  const reused = installVerified(dest, tools, scratch => extract(name, arch, scratch, from), directory => {
    verifyHash(regularFile(directory, name), executable);
    license(name, directory);
    if (name === "python") pythonLibraries(directory, arch);
  });
  return { name, release: releases[name].version, system: "macos", arch, reused, sha256: executable };
}
