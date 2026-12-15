import { chmodSync, copyFileSync, cpSync, existsSync, linkSync, mkdirSync, readdirSync, renameSync } from "node:fs";
import { basename, join } from "node:path";
import { desktopLibraries, mesaLibraries } from "./arm-packages";
import { cacheAsset, obtain, runnerHome, verifyHash, type Asset } from "./download";
import { verifiedGraphics } from "./graphics";
import { capture } from "./process";
import type { Recipe } from "./recipe";
import { root, verifyElf } from "./runtime";

const multiarch = "usr/lib/aarch64-linux-gnu";
const mirror = "https://ports.ubuntu.com/ubuntu-ports/";

export type Desktop = NonNullable<Recipe["compatibility"]> | "window";

export const guestBun: Asset = {
  name: "bun-linux-aarch64.zip",
  url: "https://github.com/oven-sh/bun/releases/download/bun-v1.4.4/bun-linux-aarch64.zip",
  sha256: "baa6bb36f51d6e58561e02bbea825038a9df454f673d6d776e8bbf86f8c7850e",
};

export function armGraphicsAssets(desktop?: Desktop): Asset[] {
  const packages = desktop ? [...mesaLibraries, ...desktopLibraries] : mesaLibraries;
  return packages.map(([path, sha256]) => ({ name: basename(path), url: mirror + path, sha256 }));
}

function archives(desktop?: Desktop) {
  const assets = armGraphicsAssets(desktop);
  if (desktop) assets.push(guestBun);
  return assets;
}

export function setupArmGraphics(from?: string, desktop?: Desktop) {
  const assets = archives(desktop);
  for (const asset of assets) cacheAsset(asset, from);
  return assets.map(({ name, sha256 }) => ({ name, sha256 }));
}

export function armGraphicsRequirements(desktop?: Desktop) {
  const missing = [];
  if (!Bun.which("bsdtar")) missing.push("bsdtar (libarchive)");
  if (archives(desktop).some(({ name }) => !existsSync(join(runnerHome(), "downloads", name)))) {
    const name = desktop === "window" || desktop === "tauri" ? "desktop" : desktop ?? "metal";
    missing.push("Run bun mac.ts setup " + name + " --arch arm64 --vm");
  }
  return missing;
}

// The Debian boot image has a minimal C library and no Vulkan stack.
// Expand only hash-verified package data in temporary storage. No maintainer
// script runs. Only selected files from this tree enter the guest archive.
function expandPackages(stage: string, desktop?: Desktop) {
  const pool = join(stage, "packages");
  mkdirSync(pool);
  const env = { PATH: process.env.PATH, LC_ALL: "C" };
  for (const asset of armGraphicsAssets(desktop)) {
    const archive = obtain(asset, join(runnerHome(), "downloads"));
    const data = capture(["bsdtar", "-xOf", archive, "data.tar.*"], pool, env);
    if (data.status !== 0) throw new Error("Missing package data in " + asset.name);
    const result = capture(["bsdtar", "--no-same-owner", "--no-same-permissions", "-xf", "-"], pool, env, data.stdout);
    if (result.status !== 0) throw new Error("Could not extract " + asset.name);
  }
  return pool;
}

function addDesktop(stage: string, pool: string) {
  const bin = join(stage, "usr/bin");
  mkdirSync(bin, { recursive: true });
  for (const name of ["Xvfb", "xkbcomp", "xdotool", "xwd", "dbus-daemon", "dbus-run-session", "busctl"]) {
    const target = join(bin, name);
    copyFileSync(join(pool, "usr/bin", name), target);
    chmodSync(target, 0o755);
    verifyElf(target, "arm64");
  }
  for (const name of ["etc/fonts", "etc/X11/rgb.txt", "usr/share/X11", "usr/share/xkeyboard-config-2",
    "usr/share/fonts", "usr/share/fontconfig", "usr/share/glvnd", "usr/share/drirc.d", "usr/share/dbus-1/session.conf",
    multiarch + "/dri", multiarch + "/gbm"]) {
    cpSync(join(pool, name), join(stage, name), { recursive: true, verbatimSymlinks: true });
  }
  const systemd = "libsystemd-shared-259.so";
  copyFileSync(join(pool, multiarch, "systemd", systemd), join(stage, multiarch, systemd));
  const zip = obtain(guestBun, join(runnerHome(), "downloads"));
  const extracted = capture(["bsdtar", "--no-same-owner", "--no-same-permissions", "-xf", zip, "bun-linux-aarch64/bun"],
    pool, { PATH: process.env.PATH }, undefined, 60_000);
  if (extracted.status !== 0) throw new Error("Cannot extract ARM64 Bun");
  const bun = join(bin, "bun");
  copyFileSync(join(pool, "bun-linux-aarch64/bun"), bun);
  chmodSync(bun, 0o755);
  verifyHash(bun, "354c2b049c716aca07b2e5cddb887928ac58950675d1258bb6312083917793b6");
  verifyElf(bun, "arm64");
}

function addFenceWait(compiler: string, stage: string, libs: string) {
  const loader = join(libs, "libvulkan.so.1");
  renameSync(loader, join(libs, "libvulkan-guest-driver.so.1"));
  const result = capture([compiler, "-std=c11", "-O2", "-Wall", "-Wextra", "-fPIC", "-shared",
    join(root, "experiments/darling/guest-vulkan.c"), "-ldl", "-o", loader], stage, { PATH: process.env.PATH });
  if (result.status !== 0) throw new Error("Cannot build the ARM64 Vulkan adapter. " + result.stderr.toString().slice(-512));
  chmodSync(loader, 0o755);
  verifyElf(loader, "arm64");
}

export function addArmGraphics(stage: string, compiler: string, desktop?: Desktop) {
  const driver = verifiedGraphics("arm64");
  const pool = expandPackages(stage, desktop);
  const libs = join(stage, multiarch);
  const vulkan = join(stage, "usr/share/vulkan/icd.d");
  mkdirSync(libs, { recursive: true });
  mkdirSync(vulkan, { recursive: true });
  for (const file of readdirSync(join(pool, multiarch))) {
    if (file.includes(".so")) cpSync(join(pool, multiarch, file), join(libs, file), { verbatimSymlinks: true });
  }
  // The cpio records are root-owned, the app runs as UID 1000. Give it read
  // access to the private copies in the initramfs, leaving the host cache alone.
  for (const file of ["libLLVM.so.21.1", "libedit.so.2", "libvulkan.so.1", "libvulkan_lvp.so", "lvp_icd.json"]) {
    const target = join(file.endsWith(".json") ? vulkan : libs, file);
    copyFileSync(join(driver, file), target);
    chmodSync(target, 0o644);
  }
  linkSync(join(libs, "libLLVM.so.21.1"), join(libs, "libLLVM-21.so"));
  if (desktop) addDesktop(stage, pool);
  if (desktop === "butterfly") addFenceWait(compiler, stage, libs);
}
