import { copyFileSync, cpSync, mkdirSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import type { Desktop } from "./arm-graphics";
import type { ManagedDarling } from "./darling";
import { verifyButterfly } from "./butterfly";
import { compileGuest } from "./compat";
import { prepareDeepHud } from "./deephud";
import { verifyHash } from "./download";
import { withFlutter } from "./flutter";

export type DesktopProgram = { profile: Desktop; file: string; sha256: string };

// The same window and tray checks run inside the disposable VM. The worker
// starts the original app with guest-local paths and receives a fresh prefix.
// Neither a native display socket nor the host application's path is forwarded.
export function stageDesktop(runtime: ManagedDarling, app: DesktopProgram, input: string, scratch: string) {
  const base = dirname(dirname(dirname(app.file)));
  const bundle = app.profile === "deephud" ? "DeepHUD.app" : "butterfly.app";
  const executable = relative(base, app.file);
  if (executable !== "Contents/MacOS/" + app.profile) throw new Error("Unexpected desktop executable");
  const dir = join(input, bundle);
  cpSync(base, dir, { recursive: true, verbatimSymlinks: true });
  verifyHash(join(dir, executable), app.sha256);
  const worker = join(input, "worker");
  mkdirSync(worker);
  for (const name of ["desktop-worker.ts", "process.ts", "runtime.ts", "frame.ts", "canvas.ts", "timer.ts"]) {
    copyFileSync(join(import.meta.dir, name), join(worker, name));
  }
  const prefix = join(scratch, "build");
  mkdirSync(prefix);
  const finish = (settings: string[]) => {
    cpSync(join(prefix, "usr/local/lib"), join(input, "lib"), {
      recursive: true, verbatimSymlinks: true, filter: file => !file.endsWith(".o"),
    });
    return ["darling", "exec", "/guest/prefix/usr/bin/env", ...settings, join("/Volumes/SystemRoot/input", bundle, executable)];
  };
  if (app.profile === "butterfly") {
    verifyButterfly(join(dir, executable));
    return withFlutter(runtime, prefix, finish);
  }
  compileGuest(runtime, scratch, "thread-check.c", "input/thread-check",
    [join(runtime.system, "usr/lib/system/libsystem_kernel.dylib")]);
  return finish(["DYLD_INSERT_LIBRARIES=" + prepareDeepHud(runtime, prefix)]);
}
