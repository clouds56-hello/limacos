import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { hostArch, probePlatform, type Arch } from "../core/platform";
import { packaged, readBundle, root, verifyElf } from "../core/runtime";

// Rust includes source locations in panic diagnostics. Rustc applies the
// last matching prefix, so map specific roots last.
export function linuxFlags(project: string, target: string, vendor: string | null) {
  const inherited = process.env.CARGO_ENCODED_RUSTFLAGS?.split("\x1f")
    ?? process.env.RUSTFLAGS?.trim().split(/\s+/) ?? [];
  const paths: [string | undefined, string][] = [
    [homedir(), "user"], [process.env.CARGO_HOME ?? join(homedir(), ".cargo"), "cargo"],
    [process.env.RUSTUP_HOME ?? join(homedir(), ".rustup"), "rustup"],
    [vendor ? resolve(vendor, "..") : undefined, "rust-src"],
    [project, "crate"], [target, "build"],
  ];
  const flags = paths.flatMap(([path, label]) => path ? ["--remap-path-prefix=" + resolve(path) + "=" + label] : []);
  return [...inherited.filter(Boolean), ...flags].join("\x1f");
}

export function cargoOutput(directory: string, args: string[], env: Record<string, string> = {}) {
  const result = Bun.spawnSync({
    cmd: ["cargo", ...args], cwd: directory, env: { ...process.env, ...env, RUSTUP_AUTO_INSTALL: "0" },
    stdin: "ignore", stdout: "pipe", stderr: "pipe", maxBuffer: 8 * 1024 * 1024,
  });
  if (result.exitCode !== 0) {
    throw new Error("Cargo failed. Check the locked dependency cache and toolchain.\n" + result.stderr.toString().trim());
  }
  return result.stdout.toString();
}

// The guest supervisor uses only std. It can use the nightly vendored
// standard library directly when a prebuilt Linux target isn't installed.
function compile(project: string, name: string, arch: Arch) {
  const target = probePlatform(arch);
  const { native, linker, vendor, linkerKey } = target;
  const directory = join(root, "crates", project);
  const cache = resolve(process.env.CARGO_TARGET_DIR ?? join(directory, "target"));
  const lines = cargoOutput(directory, [
    ...(vendor ? ["+nightly", "-Zbuild-std=std,panic_abort"] : []),
    "build", "--release", "--locked", "--offline", "--message-format=json-render-diagnostics",
    ...(vendor ? ["--config", 'source.crates-io.replace-with="rust-std"',
      "--config", "source.rust-std.directory=" + JSON.stringify(vendor)] : []),
    ...(native ? [] : ["--target", target.target]),
  ], {
    CARGO_TARGET_DIR: cache, CARGO_ENCODED_RUSTFLAGS: linuxFlags(directory, cache, vendor),
    ...(!native && linker ? { [linkerKey]: linker } : {}),
  });
  const events = lines.trim().split("\n").map(line => JSON.parse(line));
  const file: string | undefined = events.find(e => e.reason === "compiler-artifact" && e.target.name === name)?.executable;
  if (!file) throw new Error("Missing Linux executable for " + name);
  verifyElf(file, arch);
  return file;
}

export function guestSession() {
  if (!packaged) return compile("guest-session", "mac-runner-session", "arm64");
  const bundle = readBundle(root);
  if (bundle.host !== hostArch() || !bundle.guestSession) throw new Error("Prepare a runtime with ARM64 window support");
  const file = join(root, "libexec/arm64/mac-runner-session");
  if (verifyElf(file, "arm64") !== bundle.guestSession) throw new Error("Guest session checksum mismatch");
  return file;
}

export function launcher() {
  const arch = hostArch();
  if (!packaged) return compile("launcher", "mac", arch);
  const bundle = readBundle(root);
  const file = join(root, "libexec/mac");
  if (bundle.host !== arch || !bundle.launcher || verifyElf(file, arch) !== bundle.launcher) {
    throw new Error("Native launcher checksum mismatch. Prepare a new runtime");
  }
  return file;
}
