import { mkdtempSync, rmSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { verifyBundle } from "../build/app";
import { frameworkPaths, prepareFramework } from "./frameworks";
import { compileGuest, libraryDirectory } from "./compat";
import type { ManagedDarling } from "../setup/darling";
import { capture } from "../core/process";
import type { Arch } from "../core/platform";

const frameworks = [
  ["Metal", "metal.m", "22b2b4d16a633a1bf11c4904865006d852359a2d3150a4b3e62abfff1f9b5d06"],
  ["MetalPerformanceShaders", "performance.m", "18491da7f8825dcba0d849f54669e8a54fc8f34dd0b08c1d6af9e7aea5ebe02b"],
  ["Network", "network.c", "8c9a1422132543a015072ae619a1dd18b3bd019b33544b0ae297d2a4c5844084"],
];

export const flutterFrameworks = frameworks.flatMap(([name]) => frameworkPaths(name));

function buildWrappers(runtime: ManagedDarling, dir: string, guest: string) {
  for (const [name, source, hash] of frameworks) {
    const { file, link } = prepareFramework(runtime, dir, guest, name, hash);
    compileGuest(runtime, dir, "flutter/" + source, file, [...link, "-framework", "CoreFoundation"]);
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
