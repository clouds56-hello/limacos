import { join } from "node:path";
import { capture } from "../core/process";
import { root, verifyElf } from "../core/runtime";
import { isChromiumApp } from "../profiles/chromium/releases";
import type { Desktop } from "./graphics";

export function viewerRequirements(requireDisplay = true) {
  const missing = ["c++", "pkg-config"].filter(tool => !Bun.which(tool));
  if (!missing.includes("pkg-config")) {
    for (const lib of ["Qt6Widgets", "x11", "xtst"]) {
      const result = Bun.spawnSync(["pkg-config", "--exists", lib], { stdin: "ignore", timeout: 5000 });
      if (result.exitCode !== 0) missing.push(lib + " development files");
    }
  }
  if (requireDisplay && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) missing.push("a Linux desktop display (use test for headless checks)");
  return missing;
}

function build(stage: string, args: string[]) {
  const result = capture(args, stage, { PATH: process.env.PATH, HOME: stage, TMPDIR: stage, LC_ALL: "C",
    PKG_CONFIG_PATH: process.env.PKG_CONFIG_PATH }, undefined, 120_000);
  if (result.status) throw new Error("Cannot build ARM64 viewer. " + result.stderr.toString().slice(-1024));
  return result.stdout.toString().trim();
}

const source = join(root, "native/display");
const warnings = ["-O2", "-Wall", "-Wextra", "-Werror"];

export function buildViewer(stage: string, profile?: Desktop) {
  const flags = build(stage, ["pkg-config", "--cflags", "--libs", "Qt6Widgets"]);
  const file = join(stage, "viewer");
  // Both engines can spend minutes on their initial solid-color surface.
  const startup = isChromiumApp(profile) ? ["-DEMPTY_FRAME_GRACE_MS=300000"] : [];
  build(stage, ["c++", "-std=c++17", "-fPIC", ...warnings, ...startup,
    join(source, "viewer.cpp"), ...flags.split(/\s+/), "-o", file]);
  verifyElf(file, "x86_64");
  return file;
}

export function buildDisplayClient(stage: string, compiler: string) {
  // The X11 headers are shared. Link exclusively to the guest libraries
  // already staged for Xvfb and xdotool, with the cross compiler's libc.
  const headers = new Set(["x11", "xtst"].map(name => build(stage, ["pkg-config", "--variable=includedir", name])));
  const libs = join(stage, "usr/lib/aarch64-linux-gnu");
  const file = join(stage, "usr/bin/mac-runner-display");
  build(stage, [compiler, "-std=c11", ...warnings, ...[...headers].flatMap(dir => ["-idirafter", dir]),
    join(source, "client.c"), "-o", file, "-L" + libs, "-Xlinker", "-rpath-link", "-Xlinker", libs,
    "-l:libXtst.so.6", "-l:libX11.so.6"]);
  verifyElf(file, "arm64");
}
