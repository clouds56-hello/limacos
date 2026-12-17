import {
  copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { compileProbe } from "../build/probe";
import { guestSession, launcher } from "../build/linux";
import { checkBundle, packaged, root, verifyElf, type Bundle } from "../core/runtime";
import type { Health } from "../core/doctor";
import type { Arch } from "../core/platform";

// Stage beside the destination so partially built runtimes never appear there.
// The developer package includes Bun tools, fixtures and precompiled Rust
// executables. The stage command produces a separate, app-specific package.
export function prepare(path: string, archs: Arch[], health: Health, window: boolean) {
  if (packaged) throw new Error("Prepare a runtime from the source checkout");
  if (window && health.missing.counter.length) throw new Error("Missing " + health.missing.counter.join(", "));
  const destination = resolve(path);
  if (existsSync(destination)) throw new Error("Choose a new runtime directory. Already exists " + destination);
  const bundle: Bundle = { format: 1, host: health.host, rust: health.tools.rust, builds: {} };
  mkdirSync(dirname(destination), { recursive: true });
  const staging = mkdtempSync(join(dirname(destination), ".preparing-"));
  try {
    const modules = [...new Bun.Glob("tools/**/*.ts").scanSync({ cwd: root, onlyFiles: true })]
      .filter(file => !file.endsWith(".test.ts")).sort();
    const sources = [...new Bun.Glob("{native,compat}/**/*.{c,cpp,h,m}").scanSync({ cwd: root, onlyFiles: true })].sort();
    copyFileSync(join(root, "docs", "runtime.md"), join(staging, "README.md"));
    for (const relative of ["mac.ts", ...modules, ...sources, "recipes",
      "tests/verify.ts", "tests/verify-launch.ts", "tests/verify-probe.ts",
      "tests/vscode-extension.ts",
      "tests/fixtures/vscode/package.json", "tests/fixtures/vscode/extension.js", "tests/fixtures/vscode/suite.js",
      "examples/desktop/preview.html",
      "examples/interpreters/orders.json", "examples/interpreters/totals.py",
      "examples/interpreters/totals.mjs", "examples/interpreters/aggregate.cjs",
      "examples/rust-cli/Cargo.toml", "examples/rust-cli/Cargo.lock", "examples/rust-cli/src",
      "examples/rust-app/Cargo.toml", "examples/rust-app/Cargo.lock", "examples/rust-app/build.rs",
      "examples/rust-app/resources", "examples/rust-app/src",
      "examples/tauri-app/Cargo.toml", "examples/tauri-app/Cargo.lock", "examples/tauri-app/build.rs",
      "examples/tauri-app/tauri.conf.json", "examples/tauri-app/src", "examples/tauri-app/ui",
      "examples/tauri-app/icons", "examples/flutter-app/pubspec.yaml", "examples/flutter-app/lib",
      "examples/flutter-app/assets",
      "examples/ios-app/Cargo.toml", "examples/ios-app/Cargo.lock", "examples/ios-app/src",
      "examples/ios-app/assets",
      "crates/macho-probe/fixtures.sha256",
      "crates/macho-probe/inputs", "crates/macho-probe/aapt2-reference.json"]) {
      cpSync(join(root, relative), join(staging, relative), { recursive: true });
    }
    const aliases = join(staging, "experiments");
    mkdirSync(aliases);
    for (const name of ["rust-app", "rust-cli", "tauri-app", "flutter-app", "ios-app"]) {
      symlinkSync("../examples/" + name, join(aliases, name));
    }
    symlinkSync("../tests/verify.ts", join(aliases, "verify.ts"));
    symlinkSync("../crates/macho-probe", join(aliases, "macho"));
    const probe = join(staging, "crates/macho-probe");
    symlinkSync("../../tools/core/inspect.ts", join(probe, "inspect.ts"));
    symlinkSync("../../tests/verify-probe.ts", join(probe, "verify.ts"));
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
    const mac = join(staging, "libexec/mac");
    copyFileSync(launcher(), mac);
    bundle.launcher = verifyElf(mac, health.host);
    if (window && archs.includes("arm64") && health.host === "x86_64") {
      const session = join(staging, "libexec/arm64/mac-runner-session");
      copyFileSync(guestSession(), session);
      bundle.guestSession = verifyElf(session, "arm64");
    }
    writeFileSync(join(staging, "runtime.lock.json"), JSON.stringify(bundle, null, 2) + "\n");
    for (const arch of archs) checkBundle(staging, health.host, arch);
    renameSync(staging, destination);
    return { destination, ...bundle };
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}
