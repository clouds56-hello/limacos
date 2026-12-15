import {
  copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { compileProbe } from "./probe";
import { checkBundle, packaged, root, verifyElf, type Bundle } from "./runtime";
import type { Arch, Health } from "./platform";

// Stage beside the destination so partially built runtimes never appear there.
// Ship the small Bun entry point, local fixtures and Linux executables together.
// There are no guest downloads and no Cargo dependencies at execution time.
export function prepare(path: string, archs: Arch[], health: Health, window: boolean) {
  if (packaged) throw new Error("Prepare a runtime from the source checkout");
  if (window && health.missing.counter.length) throw new Error("Missing " + health.missing.counter.join(", "));
  const destination = resolve(path);
  if (existsSync(destination)) throw new Error("Choose a new runtime directory. Already exists " + destination);
  const bundle: Bundle = { format: 1, host: health.host, rust: health.tools.rust, builds: {} };
  mkdirSync(dirname(destination), { recursive: true });
  const staging = mkdtempSync(join(dirname(destination), ".preparing-"));
  try {
    const modules = readdirSync(join(root, "runner"))
      .filter(file => file.endsWith(".ts") && !file.endsWith(".test.ts"))
      .map(file => join("runner", file));
    copyFileSync(join(root, "docs", "runtime.md"), join(staging, "README.md"));
    for (const relative of ["mac.ts", ...modules, "recipes", "experiments/verify.ts",
      "experiments/darling/init.c", "experiments/darling/deephud.m",
      "experiments/darling/tauri.h", "experiments/darling/tauri.m", "experiments/darling/UIKit.m",
      "experiments/darling/metal.m", "experiments/darling/guest-vulkan.c", "experiments/darling/thread-check.c",
      "experiments/darling/flutter", "experiments/darling/display",
      "experiments/rust-cli/Cargo.toml", "experiments/rust-cli/Cargo.lock", "experiments/rust-cli/src",
      "experiments/rust-app/Cargo.toml", "experiments/rust-app/Cargo.lock", "experiments/rust-app/build.rs",
      "experiments/rust-app/resources", "experiments/rust-app/src",
      "experiments/tauri-app/Cargo.toml", "experiments/tauri-app/Cargo.lock", "experiments/tauri-app/build.rs",
      "experiments/tauri-app/tauri.conf.json", "experiments/tauri-app/src", "experiments/tauri-app/ui",
      "experiments/tauri-app/icons", "experiments/flutter-app/pubspec.yaml", "experiments/flutter-app/lib",
      "experiments/flutter-app/assets",
      "experiments/ios-app/Cargo.toml", "experiments/ios-app/Cargo.lock", "experiments/ios-app/src",
      "experiments/ios-app/assets",
      "experiments/macho/fixtures.sha256",
      "experiments/macho/inputs", "experiments/macho/aapt2-reference.json",
      "experiments/macho/checks.ts", "experiments/macho/inspect.ts"]) {
      cpSync(join(root, relative), join(staging, relative), { recursive: true });
    }
    for (const arch of archs) {
      const platform = health.platforms.find(p => p.arch === arch)!;
      const { file, renderer } = compileProbe(platform, window);
      const bin = join(staging, "libexec", arch);
      mkdirSync(bin, { recursive: true });
      const runner = join(bin, "macho-probe");
      copyFileSync(file, runner);
      const build = { runner: verifyElf(runner, arch), renderer: undefined as string | undefined };
      if (window) {
        if (!renderer) throw new Error("The Qt renderer was not built");
        const view = join(bin, "qt-window");
        copyFileSync(renderer, view);
        build.renderer = verifyElf(view, health.host);
      }
      bundle.builds[arch] = build;
    }
    writeFileSync(join(staging, "runtime.lock.json"), JSON.stringify(bundle, null, 2) + "\n");
    for (const arch of archs) checkBundle(staging, health.host, arch);
    renameSync(staging, destination);
    return { destination, ...bundle };
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}
