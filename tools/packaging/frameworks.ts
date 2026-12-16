import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { capture } from "../core/process";
import type { ManagedDarling } from "../setup/darling";
import { verifyHash } from "../setup/download";
import { rewriteInstallNames } from "./install-names";

// Match the three paths exposed by each private framework at launch.
export function frameworkPaths(name: string) {
  return [
    name + ".framework/Versions/A/" + name,
    name + ".framework/Versions/Current/" + name,
    name + ".framework/" + name,
  ];
}

// Give a private, thin copy of a pinned Darling framework its own identity.
// The wrapper re-exports that copy and adds just the missing symbols. A flat
// namespace would also bind AppKit to the FreeType bundled with PDFium.
// LLVM's install-name tool rejects LC_SEGMENT_SPLIT_INFO in these libraries.
export function setPrivateId(file: Buffer, expected: string, replacement: string) {
  rewriteInstallNames(file, "dylib", (name, identity) => {
    if (!identity) return;
    if (name !== expected) throw new Error("Unexpected Darling library identity");
    return replacement;
  });
}

export function prepareFramework(
  runtime: ManagedDarling, dir: string, guest: string, name: string, hash?: string,
) {
  const [file] = frameworkPaths(name);
  const identity = "/System/Library/Frameworks/" + file;
  const framework = join(dir, name + ".framework");
  mkdirSync(join(framework, "Versions/A"), { recursive: true });
  symlinkSync("A", join(framework, "Versions/Current"));
  symlinkSync("Versions/A/" + name, join(framework, name));

  const version = name === "CoreGraphics" ? "64.0" : name === "CoreVideo" ? "1.2" : "1.0";
  const link = ["-dylib", "-install_name", identity, "-compatibility_version", version, "-current_version", version];
  if (hash) {
    const original = join(runtime.system, identity);
    verifyHash(original, hash);
    const privateName = name + ".dylib";
    const thin = join(dir, privateName);
    const r = capture(["llvm-lipo", "-thin", runtime.arch, original, "-output", thin],
      dir, { PATH: process.env.PATH }, undefined, 30_000);
    if (r.status !== 0) throw new Error("Could not select " + runtime.arch + " Darling " + name);
    const data = readFileSync(thin);
    setPrivateId(data, identity, join(guest, privateName));
    writeFileSync(thin, data);
    link.push("-reexport_library", thin);
  }
  return { file, link };
}
