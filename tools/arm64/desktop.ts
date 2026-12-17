import { copyFileSync, cpSync, mkdirSync } from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import { verifyBundle } from "../build/app";
import type { Desktop } from "./graphics";
import type { ManagedDarling } from "../setup/darling";
import { verifyButterfly } from "../profiles/butterfly/profile";
import { isChromiumApp, releases } from "../profiles/chromium/releases";
import { verifyChromiumApp } from "../profiles/chromium/profile";
import { desktopArgs, withChromium } from "../packaging/chromium";
import { compileGuest, prepareTauri, withUIKit } from "../packaging/compat";
import { verifyHash } from "../setup/download";
import { withFlutter } from "../packaging/flutter";

export type DesktopProgram = { profile: Desktop; file: string; sha256: string };

// The same window and tray checks run inside the disposable VM. The worker
// starts the original app with guest-local paths and receives a fresh prefix.
// Neither a native display socket nor the host application's path is forwarded.
export function stageDesktop(runtime: ManagedDarling, app: DesktopProgram, input: string, scratch: string, live = false) {
  const { profile } = app;
  const uikit = profile === "uikit";
  const base = uikit ? dirname(app.file) : dirname(dirname(dirname(app.file)));
  const built = profile === "window" || profile === "tauri" || profile === "flutter" || uikit;
  const release = isChromiumApp(profile) ? releases[profile] : undefined;
  const bundle = release ? release.title + ".app"
    : built ? basename(base) : profile === "deephud" ? "DeepHUD.app" : "butterfly.app";
  const executable = relative(base, app.file);
  const name = release ? basename(release.main) : built ? verifyBundle(base).executable : profile;
  if (executable !== (uikit ? name : "Contents/MacOS/" + name)) throw new Error("Unexpected desktop executable");
  const dir = join(input, bundle);
  cpSync(base, dir, { recursive: true, verbatimSymlinks: true });
  verifyHash(join(dir, executable), app.sha256);
  if (!live) {
    const worker = join(input, "worker");
    for (const name of ["testing/desktop-worker.ts", "core/process.ts", "core/runtime.ts",
      "testing/frame.ts", "testing/window.ts", "profiles/butterfly/canvas.ts", "profiles/deephud/timer.ts",
      "profiles/chromium/releases.ts", "profiles/chromium/interaction.ts"]) {
      mkdirSync(dirname(join(worker, name)), { recursive: true });
      copyFileSync(join(import.meta.dir, "..", name), join(worker, name));
    }
  }
  if (built && verifyBundle(dir).mobile !== (uikit ? "ios" : undefined)) throw new Error("Unexpected app platform");
  if (profile === "window") return ["darling", "exec", join("/input", bundle, executable)];
  const prefix = join(scratch, "build");
  mkdirSync(prefix);
  const finish = (settings: string[], args: string[] = []) => {
    cpSync(join(prefix, "usr/local/lib"), join(input, "lib"), {
      recursive: true, verbatimSymlinks: true, filter: file => !file.endsWith(".o"),
    });
    return ["darling", "exec", "/guest/prefix/usr/bin/env", ...settings,
      join("/Volumes/SystemRoot/input", bundle, executable), ...args];
  };
  if (isChromiumApp(profile)) {
    verifyChromiumApp(profile, runtime.arch, dir);
    return withChromium(runtime, profile, prefix, settings => {
      if (profile === "vscode") settings.push("VSCODE_CLI=1");
      return finish(settings, desktopArgs(profile, "vm"));
    }, "vm");
  }
  if (profile === "uikit") return withUIKit(runtime, prefix, finish);
  if (profile === "flutter") return withFlutter(runtime, prefix, finish, join(dir, executable));
  if (profile === "butterfly") {
    verifyButterfly(join(dir, executable));
    return withFlutter(runtime, prefix, finish);
  }
  compileGuest(runtime, scratch, "webkit/thread-check.c", "input/thread-check",
    [join(runtime.system, "usr/lib/system/libsystem_kernel.dylib")]);
  return finish(["DYLD_INSERT_LIBRARIES=" + prepareTauri(runtime, prefix, profile, name)]);
}
