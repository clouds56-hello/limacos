import { copyFileSync, cpSync, mkdirSync } from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import { verifyBundle } from "../build/app";
import type { Desktop } from "./graphics";
import type { ManagedDarling } from "../setup/darling";
import { verifyButterfly } from "../profiles/butterfly/profile";
import { compileGuest, prepareTauri, withUIKit } from "../packaging/compat";
import { verifyHash } from "../setup/download";
import { withFlutter } from "../packaging/flutter";

export type DesktopProgram = { profile: Desktop; file: string; sha256: string };

// The same window and tray checks run inside the disposable VM. The worker
// starts the original app with guest-local paths and receives a fresh prefix.
// Neither a native display socket nor the host application's path is forwarded.
export function stageDesktop(runtime: ManagedDarling, app: DesktopProgram, input: string, scratch: string, live = false) {
  const uikit = app.profile === "uikit";
  const base = uikit ? dirname(app.file) : dirname(dirname(dirname(app.file)));
  const built = app.profile === "window" || app.profile === "tauri" || app.profile === "flutter" || uikit;
  const bundle = built ? basename(base) : app.profile === "deephud" ? "DeepHUD.app" : "butterfly.app";
  const executable = relative(base, app.file);
  const name = built ? verifyBundle(base).executable : app.profile;
  if (executable !== (uikit ? name : "Contents/MacOS/" + name)) throw new Error("Unexpected desktop executable");
  const dir = join(input, bundle);
  cpSync(base, dir, { recursive: true, verbatimSymlinks: true });
  verifyHash(join(dir, executable), app.sha256);
  if (!live) {
    const worker = join(input, "worker");
    for (const name of ["testing/desktop-worker.ts", "core/process.ts", "core/runtime.ts",
      "testing/frame.ts", "testing/window.ts", "profiles/butterfly/canvas.ts", "profiles/deephud/timer.ts"]) {
      mkdirSync(dirname(join(worker, name)), { recursive: true });
      copyFileSync(join(import.meta.dir, "..", name), join(worker, name));
    }
  }
  if (built && verifyBundle(dir).mobile !== (uikit ? "ios" : undefined)) throw new Error("Unexpected app platform");
  if (app.profile === "window") return ["darling", "exec", join("/input", bundle, executable)];
  const prefix = join(scratch, "build");
  mkdirSync(prefix);
  const finish = (settings: string[]) => {
    cpSync(join(prefix, "usr/local/lib"), join(input, "lib"), {
      recursive: true, verbatimSymlinks: true, filter: file => !file.endsWith(".o"),
    });
    return ["darling", "exec", "/guest/prefix/usr/bin/env", ...settings, join("/Volumes/SystemRoot/input", bundle, executable)];
  };
  if (app.profile === "uikit") return withUIKit(runtime, prefix, finish);
  if (app.profile === "flutter") return withFlutter(runtime, prefix, finish, join(dir, executable));
  if (app.profile === "butterfly") {
    verifyButterfly(join(dir, executable));
    return withFlutter(runtime, prefix, finish);
  }
  compileGuest(runtime, scratch, "webkit/thread-check.c", "input/thread-check",
    [join(runtime.system, "usr/lib/system/libsystem_kernel.dylib")]);
  return finish(["DYLD_INSERT_LIBRARIES=" + prepareTauri(runtime, prefix, app.profile, name)]);
}
