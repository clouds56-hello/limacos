import { chmodSync, copyFileSync, cpSync, existsSync, linkSync, mkdirSync, readdirSync } from "node:fs";
import { basename, join } from "node:path";
import { mesaLibraries } from "./arm-packages";
import { cacheAsset, obtain, runnerHome, type Asset } from "./download";
import { verifiedGraphics } from "./graphics";
import { capture } from "./process";

const multiarch = "usr/lib/aarch64-linux-gnu";
const mirror = "https://ports.ubuntu.com/ubuntu-ports/";

export function armGraphicsAssets(): Asset[] {
  return mesaLibraries.map(([path, sha256]) => ({ name: basename(path), url: mirror + path, sha256 }));
}

export function setupArmGraphics(from?: string) {
  const assets = armGraphicsAssets();
  for (const asset of assets) cacheAsset(asset, from);
  return assets.map(({ name, sha256 }) => ({ name, sha256 }));
}

export function armGraphicsRequirements() {
  const missing = [];
  if (!Bun.which("bsdtar")) missing.push("bsdtar (libarchive)");
  if (armGraphicsAssets().some(({ name }) => !existsSync(join(runnerHome(), "downloads", name)))) {
    missing.push("Run bun mac.ts setup metal --arch arm64 --vm");
  }
  return missing;
}

// The Debian boot image has a minimal C library and no Vulkan stack.
// Expand only hash-verified package data in temporary storage. No maintainer
// script runs. Only selected files from this tree enter the guest archive.
function expandPackages(stage: string) {
  const pool = join(stage, "packages");
  mkdirSync(pool);
  const env = { PATH: process.env.PATH, LC_ALL: "C" };
  for (const asset of armGraphicsAssets()) {
    const archive = obtain(asset, join(runnerHome(), "downloads"));
    const data = capture(["bsdtar", "-xOf", archive, "data.tar.*"], pool, env);
    if (data.status !== 0) throw new Error("Missing package data in " + asset.name);
    const result = capture(["bsdtar", "--no-same-owner", "--no-same-permissions", "-xf", "-"], pool, env, data.stdout);
    if (result.status !== 0) throw new Error("Could not extract " + asset.name);
  }
  return pool;
}

export function addArmGraphics(stage: string) {
  const driver = verifiedGraphics("arm64");
  const pool = expandPackages(stage);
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
}
