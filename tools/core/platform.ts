import { existsSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { checkBundle, checkLauncher, packaged, root } from "./runtime";
import { discoverDarling } from "../setup/darling";
import { armGuest } from "../arm64/guest";

export const architectures = ["arm64", "x86_64"] as const;
export type Arch = typeof architectures[number];
export const probeDir = join(import.meta.dir, "../../crates/macho-probe");
export const jar = resolve(process.env.APKTOOL_JAR ?? "/usr/share/android-apktool/apktool.jar");

export function hostArch(): Arch {
  if (process.platform === "linux" && process.arch === "x64") return "x86_64";
  if (process.platform === "linux" && process.arch === "arm64") return "arm64";
  throw new Error("This runner needs an arm64 or x86_64 Linux host");
}

export function chooseArch(choice: string, available: string[], host = hostArch()): Arch[] {
  if (choice === "both") return [...architectures];
  if (choice === "native") return [host];
  if (choice === "auto") {
    if (available.includes(host)) return [host];
    const other = architectures.find(arch => available.includes(arch));
    if (other) return [other];
    throw new Error("No arm64 or x86_64 slice available");
  }
  if (choice === "arm64" || choice === "x86_64") return [choice];
  throw new Error("Expected --arch arm64, x86_64, native, auto or both");
}

function output(...cmd: string[]) {
  if (!Bun.which(cmd[0])) return "";
  const r = Bun.spawnSync({ cmd, timeout: 10_000, stderr: "pipe", stdout: "pipe", stdin: "ignore" });
  return r.exitCode === 0 ? r.stdout.toString().trim() : "";
}

function hasStd(target: string) {
  const path = output("rustc", "--print", "target-libdir", "--target", target);
  return !!path && existsSync(path) && readdirSync(path).some(file => /^libstd-.*\.rlib$/.test(file));
}

function nightlyVendor() {
  // Do not ask rustup to install a missing toolchain. rust-src can provide
  // vendored standard-library dependencies even on a fully offline machine.
  if (!/^nightly(?:-|\s)/m.test(output("rustup", "toolchain", "list"))) return null;
  const root = output("rustc", "+nightly", "--print", "sysroot");
  const vendor = join(root, "lib/rustlib/src/rust/library/vendor");
  return root && existsSync(vendor) ? vendor : null;
}

export function probePlatform(arch: Arch) {
  const native = arch === hostArch();
  const cpu = arch === "arm64" ? "aarch64" : "x86_64";
  const target = cpu + "-unknown-linux-gnu";
  const linkerKey = "CARGO_TARGET_" + target.toUpperCase().replaceAll("-", "_") + "_LINKER";
  const linker = packaged ? null : native ? Bun.which("cc") : Bun.which(process.env[linkerKey] ?? cpu + "-linux-gnu-gcc");
  const translator = native ? null : Bun.which("qemu-" + cpu);
  const sysroot = native ? null : resolve(process.env[cpu.toUpperCase() + "_SYSROOT"] ?? "/usr/" + cpu + "-linux-gnu");
  const interpreter = arch === "arm64" ? "lib/ld-linux-aarch64.so.1" : "lib64/ld-linux-x86-64.so.2";
  const buildStd = !native && !packaged && !hasStd(target);
  const vendor = buildStd ? nightlyVendor() : null;
  const missing = packaged ? [] : ["cargo", "rustc"].filter(name => !Bun.which(name));
  let prepared: ReturnType<typeof checkBundle> | undefined;
  if (packaged) {
    try {
      prepared = checkBundle(root, hostArch(), arch);
    } catch (error) {
      missing.push(error instanceof Error ? error.message : String(error));
    }
  } else if (!linker) missing.push(native ? "cc" : cpu + "-linux-gnu-gcc");
  if (!native && !translator) missing.push("qemu-" + cpu);
  if (sysroot && !existsSync(join(sysroot, interpreter))) missing.push(join(sysroot, interpreter));
  if (buildStd && !vendor) missing.push("Rust target " + target + " or nightly with rust-src");
  return { arch, native, target, translator, sysroot, linkerKey, linker, vendor, prepared, missing };
}

export function guiRequirements() {
  const missing = ["clang", "clang++", "ld64.lld", "pkg-config"].filter(name => !Bun.which(name));
  if (!output("pkg-config", "--modversion", "Qt6Widgets", "Qt6Test")) missing.push("Qt6Widgets and Qt6Test");
  return missing;
}

export function doctor() {
  const archs = architectures.map(probePlatform);
  const { launcher, managed, error: darlingError } = discoverDarling(hostArch());
  const missingLauncher = packaged ? [] : ["cargo", "rustc", "cc"].filter(tool => !Bun.which(tool));
  if (packaged) {
    try {
      checkLauncher(root, hostArch());
    } catch (error) {
      missingLauncher.push(error instanceof Error ? error.message : String(error));
    }
  }
  return {
    host: hostArch(),
    managed, darlingError,
    armGuest: hostArch() === "x86_64" && !process.env.DARLING_BIN ? armGuest() : undefined,
    platforms: archs,
    tools: {
      rust: packaged ? "prepared runtime" : output("rustc", "--version"), bun: Bun.version,
      darling: launcher,
      qemu: archs.filter(p => p.translator).map(p => output(p.translator!, "--version").split("\n")[0]),
    },
    missing: {
      launcher: missingLauncher,
      darling: [] as string[],
      aapt2: [...(existsSync(jar) ? [] : ["Apktool JAR at " + jar]), ...(!Bun.which("unzip") ? ["unzip"] : [])],
      counter: packaged ? [] : guiRequirements(),
      inspect: ["llvm-otool", "llvm-lipo", "plistutil"].filter(name => !Bun.which(name)),
      hello: Bun.which("go") ? [] : ["go"],
    },
  };
}

export type Platform = ReturnType<typeof probePlatform>;
type Doctor = ReturnType<typeof doctor>;
type Optional = "managed" | "darlingError" | "armGuest";
export type Health = Omit<Doctor, Optional> & Partial<Pick<Doctor, Optional>>;
