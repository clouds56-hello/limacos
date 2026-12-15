import { existsSync, lstatSync, mkdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import type { ManagedDarling } from "./darling";
import { capture } from "./process";
import { root } from "./runtime";
import type { Desktop } from "./arm-graphics";

export function desktopRequirements(profile: Desktop,
  runtime: ManagedDarling | undefined, automated: boolean) {
  const missing: string[] = [];
  const tools = profile === "window" ? [] : ["clang", "ld64.lld"];
  const frameworks = profile === "deephud" ? ["AppKit", "WebKit"] : profile === "window" ? ["AppKit"]
    : ["AppKit", "Metal", "MetalPerformanceShaders"];
  if (!runtime) missing.push("Desktop compatibility needs managed Darling. Unset DARLING_BIN and run setup " +
    (profile === "window" ? "desktop" : profile));
  else missing.push(...frameworks.filter(name => !runtime.frameworks.includes(name)));
  if (profile === "butterfly") tools.push("llvm-lipo");
  if (automated) {
    tools.push("xvfb-run", "Xvfb", "xauth", "xdotool", "xwd", "dbus-run-session");
    if (profile === "deephud") tools.push("busctl");
  }
  return missing.concat(tools.filter(tool => !Bun.which(tool)));
}

// Do not follow links into the shared runtime or out to the host when
// creating compatibility libraries in an app's persistent prefix.
export function libraryDirectory(prefix: string) {
  let directory = realpathSync(prefix);
  for (const part of ["usr", "local", "lib"]) {
    directory = join(directory, part);
    if (!existsSync(directory)) mkdirSync(directory, { mode: 0o755 });
    if (!lstatSync(directory).isDirectory()) throw new Error("Unsafe compatibility library directory");
  }
  return directory;
}

export function compileGuest(runtime: ManagedDarling, stage: string, source: string, name: string,
  extra: string[], minimum = "12.0") {
  const commands = [
    ["clang", "-target", runtime.arch + "-apple-macos" + minimum, "-fblocks", "-nostdinc", "-O2", "-Wall", "-Wextra",
      "-c", join(root, "experiments/darling", source), "-o", "compat.o"],
    ["ld64.lld", "-arch", runtime.arch, "-platform_version", "macos", minimum, "15.5", "-no_fixup_chains",
      "-syslibroot", runtime.system, "-L" + join(runtime.system, "usr/lib"), "-lSystem.B", "-lobjc.A",
      ...extra, "-o", name, "compat.o"],
  ];
  for (const cmd of commands) {
    const result = capture(cmd, stage, { PATH: process.env.PATH, HOME: stage }, undefined, 60_000);
    if (result.status !== 0) throw new Error("Could not build " + source + ". " + result.stderr.toString().slice(-1024));
  }
}
