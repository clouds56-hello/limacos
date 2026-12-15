// The experiment is one runtime provider. Build a Linux ELF runner for the
// requested CPU. QEMU runs that ELF and its guest instructions in one process.
import {
  existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync,
} from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { jar, probeDir, type Platform } from "../core/platform";
import { sha256 } from "../core/runtime";

export { sha256 };

// Rust includes source locations in release binaries for panic diagnostics.
// Rustc applies the last matching prefix, so map specific roots last.
function buildFlags(target: string, vendor: string | null) {
  const inherited = process.env.CARGO_ENCODED_RUSTFLAGS?.split("\x1f")
    ?? process.env.RUSTFLAGS?.trim().split(/\s+/) ?? [];
  const paths: [string | undefined, string][] = [
    [homedir(), "user"], [process.env.CARGO_HOME ?? join(homedir(), ".cargo"), "cargo"],
    [process.env.RUSTUP_HOME ?? join(homedir(), ".rustup"), "rustup"],
    [vendor ? resolve(vendor, "..") : undefined, "rust-src"],
    [probeDir, "macho"], [target, "build"],
  ];
  const flags = paths.flatMap(([path, label]) => path ? ["--remap-path-prefix=" + resolve(path) + "=" + label] : []);
  return [...inherited.filter(Boolean), ...flags].join("\x1f");
}
const pins = new Map(readFileSync(join(probeDir, "fixtures.sha256"), "utf8").trim().split("\n")
  .map(line => {
    const [hash, name] = line.split("  ");
    return [name, hash] as const;
  }));
export const macAaptHash = pins.get("aapt2-macos")!;
export const probeInputs = new Set([macAaptHash, pins.get("aapt2-x86_64")!, pins.get("aapt2-arm64")!]);

export function packagedAapt(platform: "macosx" | "linux") {
  const result = Bun.spawnSync({
    cmd: ["unzip", "-p", jar, "prebuilt/" + platform + "/aapt2"], stdin: "ignore",
    stdout: "pipe", stderr: "pipe", maxBuffer: 16 * 1024 * 1024, timeout: 15_000,
  });
  if (result.exitCode !== 0) throw new Error("Cannot extract AAPT2 from " + jar + " " + result.stderr);
  const expected = platform === "linux" ? pins.get("aapt2-linux") : macAaptHash;
  if (sha256(result.stdout) !== expected) throw new Error("Unexpected " + platform + " AAPT2 build in " + jar);
  return result.stdout;
}

function cargo(args: string[], env: Record<string, string> = {}) {
  const result = Bun.spawnSync({
    cmd: ["cargo", ...args], cwd: probeDir, env: { ...process.env, ...env },
    stdin: "ignore", stdout: "pipe", stderr: "pipe", maxBuffer: 8 * 1024 * 1024,
  });
  if (result.exitCode !== 0) {
    throw new Error("Cargo failed. Check the locked dependency cache and toolchain.\n" + result.stderr.toString().trim());
  }
  return result.stdout.toString();
}

// Older offline installations may have rust-src but no target libstd. Merge
// two read-only dependency sets in the local build cache without editing the
// user's Cargo configuration, registry or toolchains.
function vendorArgs(source: string) {
  // Let Cargo create and mark its own target directory for safe cleaning.
  // Keep the reusable source cache independent of compilation artifacts.
  const root = join(probeDir, ".cache");
  const key = sha256(source + "\n" + readFileSync(join(probeDir, "Cargo.lock"), "utf8")
    + readFileSync(join(source, "../Cargo.lock"), "utf8")).slice(0, 16);
  const dest = join(root, "vendor-" + key);
  if (!existsSync(dest)) {
    mkdirSync(root, { recursive: true });
    const staging = mkdtempSync(join(root, ".prepare-"));
    try {
      const dependencies = join(staging, "vendor");
      cargo(["+nightly", "vendor", "--versioned-dirs", "--locked", "--offline", dependencies]);
      for (const name of readdirSync(source)) {
        const path = join(dependencies, name);
        if (!existsSync(path)) symlinkSync(join(source, name), path);
      }
      try {
        renameSync(dependencies, dest);
      } catch (error) {
        if (!existsSync(dest)) throw error;
      }
    } finally {
      rmSync(staging, { recursive: true, force: true });
    }
  }
  return ["-Zbuild-std=std,panic_abort", "--config", 'source.crates-io.replace-with="local"',
    "--config", "source.local.directory=" + JSON.stringify(dest)];
}

export function compileProbe(platform: Platform, window: boolean) {
  if (platform.missing.length) throw new Error("Missing " + platform.missing.join(", "));
  const { native, target, vendor, linker, linkerKey } = platform;
  if (platform.prepared) throw new Error("Use a source checkout to prepare a runtime");
  const dir = resolve(process.env.CARGO_TARGET_DIR ?? join(probeDir, "target"));
  const profile = process.env.DEBUG_PROBE ? "debug" : "release";
  const output = cargo([...(vendor ? ["+nightly"] : []), "build", "--locked", "--offline", "--message-format=json-render-diagnostics",
    ...(vendor ? vendorArgs(vendor) : []),
    ...(native ? [] : ["--target", target]),
    ...(profile === "debug" ? [] : ["--release"]),
    ...(window ? ["--features", "window"] : []),
  ], { CARGO_TARGET_DIR: dir, CARGO_ENCODED_RUSTFLAGS: buildFlags(dir, vendor),
    ...(native ? {} : { [linkerKey]: linker! }) });
  const events = output.trim().split("\n").map(line => JSON.parse(line));
  const artifact = events.find(e => e.reason === "compiler-artifact" && e.target.name === "macho-probe" && e.executable);
  const file: string | undefined = artifact?.executable;
  if (!file) throw new Error("Cargo did not report a runner executable");
  // Package IDs may omit the name when it matches the directory name.
  const out: string | undefined = events.find(e => e.reason === "build-script-executed" && e.package_id === artifact.package_id)?.out_dir;
  return { file, renderer: window && out ? join(out, "qt-window") : undefined };
}

export function buildProbe(platform: Platform, window: boolean) {
  if (platform.missing.length) throw new Error("Missing " + platform.missing.join(", "));
  const { native, translator, sysroot, prepared } = platform;
  if (prepared && window && !prepared.window) throw new Error("This runtime is CLI-only");
  const file = prepared?.runner ?? compileProbe(platform, window).file;
  return native ? [file] : [translator!, "-L", sysroot!, file];
}
