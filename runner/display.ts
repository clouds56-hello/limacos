import { homedir } from "node:os";
import { join } from "node:path";
import { capture } from "./process";
import { root, verifyElf } from "./runtime";

export function viewerRequirements() {
  const missing = ["c++", "pkg-config"].filter(tool => !Bun.which(tool));
  if (!missing.includes("pkg-config")) {
    for (const lib of ["Qt6Widgets", "x11", "xtst"]) {
      const result = Bun.spawnSync(["pkg-config", "--exists", lib], { stdin: "ignore", timeout: 5000 });
      if (result.exitCode !== 0) missing.push(lib + " development files");
    }
  }
  if (!process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) missing.push("a Linux desktop display (use test for headless checks)");
  return missing;
}

function build(stage: string, args: string[]) {
  const result = capture(args, stage, { PATH: process.env.PATH, HOME: stage, LC_ALL: "C",
    PKG_CONFIG_PATH: process.env.PKG_CONFIG_PATH }, undefined, 120_000);
  if (result.status) throw new Error("Cannot build ARM64 viewer. " + result.stderr.toString().slice(-1024));
  return result.stdout.toString().trim();
}

const source = join(root, "experiments/darling/display");
const warnings = ["-O2", "-Wall", "-Wextra", "-Werror"];

export function buildViewer(stage: string) {
  const flags = build(stage, ["pkg-config", "--cflags", "--libs", "Qt6Widgets"]);
  const file = join(stage, "viewer");
  build(stage, ["c++", "-std=c++17", "-fPIC", ...warnings, join(source, "viewer.cpp"), ...flags.split(/\s+/), "-o", file]);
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

export class ViewerClosed extends Error {}

// Qt owns both QEMU pipes and the native window. Pass the private emulator
// library path only to QEMU. Qt and guest code never share a display socket.
export function viewGuest(title: string, emulator: string[], stage: string, env: NodeJS.ProcessEnv) {
  const viewer = buildViewer(stage);
  const desktop: NodeJS.ProcessEnv = { PATH: env.PATH, HOME: stage, LC_ALL: "C.UTF-8", TZ: "UTC" };
  if (env.LD_LIBRARY_PATH) desktop.MAC_RUNNER_QEMU_LIBS = env.LD_LIBRARY_PATH;
  for (const key of ["DISPLAY", "WAYLAND_DISPLAY", "XDG_RUNTIME_DIR", "XAUTHORITY", "QT_QPA_PLATFORM"]) {
    if (process.env[key]) desktop[key] = process.env[key];
  }
  if (desktop.DISPLAY && !desktop.XAUTHORITY) desktop.XAUTHORITY = join(homedir(), ".Xauthority");
  const result = Bun.spawnSync({
    cmd: [viewer, title, ...emulator], cwd: stage, env: desktop, stdin: "ignore", stdout: "ignore", stderr: "pipe",
    maxBuffer: 1024 * 1024,
  });
  if (result.exitCode === 130) throw new ViewerClosed("Discarded the temporary ARM64 session");
  if (result.exitCode !== 0) {
    const reason = result.signalCode ?? "exit " + result.exitCode;
    throw new Error("ARM64 viewer stopped (" + reason + "). " + result.stderr.toString().slice(-1024));
  }
}
