import { existsSync, lstatSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync } from "node:fs";
import { basename, join } from "node:path";
import { isChromiumApp } from "../profiles/chromium/releases";
import type { ManagedDarling } from "../setup/darling";
import { capture } from "../core/process";
import { root } from "../core/runtime";
import type { Desktop } from "../arm64/graphics";

export function desktopRequirements(profile: Desktop,
  runtime: ManagedDarling | undefined, automated: boolean) {
  const missing: string[] = [];
  const tools = profile === "window" ? [] : ["clang", "ld64.lld"];
  const flutter = profile === "butterfly" || profile === "flutter";
  const frameworks = flutter ? ["AppKit", "Metal", "MetalPerformanceShaders"]
    : profile === "window" || profile === "uikit" || isChromiumApp(profile) ? ["AppKit"] : ["AppKit", "WebKit"];
  if (!runtime) missing.push("Desktop compatibility needs managed Darling. Unset DARLING_BIN and run setup " +
    (profile === "window" || profile === "tauri" || profile === "uikit" ? "desktop" : profile));
  else missing.push(...frameworks.filter(name => !runtime.frameworks.includes(name)));
  if (flutter || isChromiumApp(profile)) tools.push("llvm-lipo");
  if (profile === "flutter") tools.push("llvm-nm", "llvm-otool");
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
  extra: string[], minimum = "12.0", flags: string[] = []) {
  const commands = [
    ["clang", "-target", runtime.arch + "-apple-macos" + minimum, "-fblocks", "-nostdinc", "-O2", "-Wall", "-Wextra",
      ...flags, "-c", join(root, "compat", source), "-o", "compat.o"],
    ["ld64.lld", "-arch", runtime.arch, "-platform_version", "macos", minimum, "15.5", "-no_fixup_chains",
      "-syslibroot", runtime.system, "-L" + join(runtime.system, "usr/lib"), "-lSystem.B", "-lobjc.A",
      ...extra, "-o", name, "compat.o"],
  ];
  for (const cmd of commands) {
    const result = capture(cmd, stage, { PATH: process.env.PATH, HOME: stage, TMPDIR: stage }, undefined, 60_000);
    if (result.status !== 0) throw new Error("Could not build " + source + ". " + result.stderr.toString().slice(-1024));
  }
}

// The iOS executable stays intact. Only this invocation gets a local UIKit
// framework. Darling's own AppKit supplies the window and the UIFont class.
export const uiKitFramework = "UIKit.framework/UIKit";

export function withUIKit<T>(runtime: ManagedDarling, prefix: string, fn: (settings: string[]) => T): T {
  if (runtime.arch !== "arm64") throw new Error("UIKit requires ARM64 Darling");
  const stage = mkdtempSync(join(libraryDirectory(prefix), ".uikit-"));
  try {
    mkdirSync(join(stage, "UIKit.framework"));
    compileGuest(runtime, stage, "uikit/UIKit.m", uiKitFramework, [
      "-dylib", "-install_name", "/System/Library/Frameworks/UIKit.framework/UIKit",
      "-compatibility_version", "1.0", "-current_version", "1.0",
      "-reexport_framework", "AppKit", "-framework", "Foundation",
    ], "14.0", ["-Werror"]);
    return fn(["DYLD_FRAMEWORK_PATH=/usr/local/lib/" + basename(stage)]);
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

// Only the process named by the verified bundle may install the methods.
// The general Tauri profile does not inject scripts into the document.
export function prepareTauri(runtime: ManagedDarling, prefix: string, profile: "deephud" | "tauri", executable: string) {
  if (!/^[A-Za-z0-9_][A-Za-z0-9_-]*$/.test(executable) || (profile === "deephud" && executable !== "deephud")) {
    throw new Error("Unexpected Tauri executable name");
  }
  const directory = libraryDirectory(prefix);
  const stage = mkdtempSync(join(directory, ".compat-"));
  const name = "mac-runner-" + profile + ".dylib";
  try {
    compileGuest(runtime, stage, "tauri/" + profile + ".m", name, ["-dylib", "-install_name", "@rpath/" + name], "11.0",
      profile === "tauri" ? ['-DTAURI_EXECUTABLE="' + executable + '"'] : []);
    renameSync(join(stage, name), join(directory, name));
    return "/usr/local/lib/" + name;
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

export function buildMetal(runtime: ManagedDarling, directory: string) {
  compileGuest(runtime, directory, "metal/metal.m", "metal", ["-framework", "Foundation", "-framework", "Metal"]);
  return join(directory, "metal");
}
