import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { verifyBundle } from "../build/app";
import { compileGuest, libraryDirectory } from "./compat";
import type { ManagedDarling } from "../setup/darling";
import { verifyHash } from "../setup/download";
import { capture } from "../core/process";
import type { Arch } from "../core/platform";

const frameworks = [
  ["Metal", "metal.m", "22b2b4d16a633a1bf11c4904865006d852359a2d3150a4b3e62abfff1f9b5d06"],
  ["MetalPerformanceShaders", "performance.m", "18491da7f8825dcba0d849f54669e8a54fc8f34dd0b08c1d6af9e7aea5ebe02b"],
  ["Network", "network.c", "8c9a1422132543a015072ae619a1dd18b3bd019b33544b0ae297d2a4c5844084"],
];

// Model all three links a wrapper exposes to DYLD_FRAMEWORK_PATH.
export const flutterFrameworks = frameworks.flatMap(([name]) => [
  name + ".framework/Versions/A/" + name,
  name + ".framework/Versions/Current/" + name,
  name + ".framework/" + name,
]);

// Give a private, thin copy of a pinned Darling framework its own identity.
// The wrapper re-exports that copy and adds just the missing symbols. A flat
// namespace would also bind AppKit to the FreeType bundled with PDFium.
// LLVM's install-name tool rejects LC_SEGMENT_SPLIT_INFO in these libraries.
export function setPrivateId(file: Buffer, expected: string, replacement: string) {
  const invalid = () => new Error("Unexpected Darling library identity");
  if (file.length < 32 || file.readUInt32LE(0) !== 0xfeedfacf || file.readUInt32LE(12) !== 6 ||
      replacement.includes("\0")) throw invalid();
  const count = file.readUInt32LE(16);
  const limit = 32 + file.readUInt32LE(20);
  if (limit > file.length) throw invalid();
  let name = 0, end = 0, position = 32;
  for (let i = 0; i < count; i++) {
    if (position + 8 > limit) throw invalid();
    const size = file.readUInt32LE(position + 4);
    if (size < 8 || size % 8 || position + size > limit) throw invalid();
    if (file.readUInt32LE(position) === 13) { // LC_ID_DYLIB
      if (name || size < 24) throw invalid();
      name = position + file.readUInt32LE(position + 8);
      end = position + size;
      if (name < position + 24 || name >= end) throw invalid();
    }
    position += size;
  }
  if (!name || position !== limit || name + Buffer.byteLength(replacement) >= end ||
      !file.subarray(name, end).subarray(0, Buffer.byteLength(expected) + 1).equals(Buffer.from(expected + "\0"))) {
    throw invalid();
  }
  file.fill(0, name, end);
  file.write(replacement, name);
}

function buildWrappers(runtime: ManagedDarling, dir: string, guest: string) {
  for (const [name, source, hash] of frameworks) {
    const relative = name + ".framework/Versions/A/" + name;
    const original = join(runtime.system, "System/Library/Frameworks", relative);
    verifyHash(original, hash);
    const privateName = name + ".dylib";
    const thin = join(dir, privateName);
    const r = capture(["llvm-lipo", "-thin", runtime.arch, original, "-output", thin],
      dir, { PATH: process.env.PATH }, undefined, 30_000);
    if (r.status !== 0) throw new Error("Could not select " + runtime.arch + " Darling " + name);
    const data = readFileSync(thin);
    const identity = "/System/Library/Frameworks/" + relative;
    setPrivateId(data, identity, join(guest, privateName));
    writeFileSync(thin, data);

    const framework = join(dir, name + ".framework");
    mkdirSync(join(framework, "Versions/A"), { recursive: true });
    symlinkSync("A", join(framework, "Versions/Current"));
    symlinkSync("Versions/A/" + name, join(framework, name));
    compileGuest(runtime, dir, "flutter/" + source, relative, [
      "-dylib", "-compatibility_version", "1.0", "-current_version", "1.0", "-install_name", identity,
      "-framework", "CoreFoundation", "-reexport_library", thin,
    ]);
  }
}

// Darling's dlsym misses the entry-point export in these snapshots. Only
// recover it from __text if both exported symbols are at section boundaries.
export function snapshotSize(sections: string, symbols: string) {
  const section = (name: string, symbol: string) => {
    const block = sections.split(/^\s*Section\s*$/m).filter(s => s.trimStart().startsWith("sectname " + name + "\n"));
    const matches = symbols.split("\n").filter(s => s.endsWith(" _" + symbol));
    const addr = block[0]?.match(/^\s*addr (0x[0-9a-f]+)$/m)?.[1];
    const size = Number(block[0]?.match(/^\s*size (0x[0-9a-f]+)$/m)?.[1]);
    if (block.length !== 1 || !/^\s*segname __TEXT$/m.test(block[0]) || matches.length !== 1 ||
        !/^[0-9a-f]+ [TS] _/.test(matches[0]) || !addr || BigInt("0x" + matches[0].split(" ")[0]) !== BigInt(addr) ||
        !Number.isSafeInteger(size) || size <= 0) throw new Error("Unsupported Dart snapshot layout");
    return size;
  };
  section("__const", "kDartSnapshotData");
  return section("__text", "kDartSnapshotText");
}

export function flutterFlags(file: string, arch: Arch) {
  const contents = dirname(dirname(file));
  const app = verifyBundle(dirname(contents));
  if (!app.frameworks || basename(file) !== app.executable || !app.slices.some(slice => slice.arch === arch)) {
    throw new Error("Expected a verified Flutter development bundle");
  }
  const path = join(contents, "Frameworks/App.framework/Versions/A/App");
  const read = (tool: string, ...args: string[]) => {
    const result = capture([tool, "-arch", arch, ...args, path], contents, { PATH: process.env.PATH, LC_ALL: "C" });
    if (result.status !== 0) throw new Error("Cannot inspect Dart snapshot with " + tool);
    return result.stdout.toString();
  };
  const size = snapshotSize(read("llvm-otool", "-l"), read("llvm-nm", "-n", "-gU"));
  return ['-DFLUTTER_EXECUTABLE="' + app.executable + '"', "-DSNAPSHOT_SIZE=" + size];
}

export function withFlutter<T>(runtime: ManagedDarling, prefix: string, fn: (settings: string[]) => T, built?: string): T {
  const flags = built ? flutterFlags(built, runtime.arch) : ["-DBUTTERFLY"];
  const dir = mkdtempSync(join(libraryDirectory(prefix), ".flutter-"));
  const guest = join("/usr/local/lib", basename(dir));
  const library = built ? "FlutterAdapter.dylib" : "Butterfly.dylib";
  try {
    buildWrappers(runtime, dir, guest);
    compileGuest(runtime, dir, "flutter/adapter.m", library, [
      "-dylib", "-install_name", "@rpath/" + library, "-framework", "CoreFoundation",
    ], "12.0", flags);
    return fn(["DYLD_FRAMEWORK_PATH=" + guest, "DYLD_INSERT_LIBRARIES=" + join(guest, library)]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
