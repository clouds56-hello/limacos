import {
  chmodSync, closeSync, copyFileSync, existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, openSync, readdirSync,
  renameSync, rmSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { obtain, runnerHome, verifyHash, type Asset } from "./download";
import type { Arch } from "../core/platform";
import { capture } from "../core/process";
import { root, verifyElf } from "../core/runtime";

// Ubuntu 26.04 release pocket. The package SHA-256 values come from the
// signed main indexes. Only the named files are read. No package scripts run.
const version = "llvm21-mesa26.0.3";
const packages = [
  {
    path: "l/llvm-toolchain-21/libllvm21_21.1.8-6ubuntu1", member: "libLLVM.so.21.1", name: "libLLVM.so.21.1",
    x86_64: ["9e758998dcb4aa27abbe64f2dee7bc490d9eb0721afa334a82a2b1bf6c7648f9",
      "12dca1fc2d9f5d4ff35315fc2aa3a97b615b41ec6a71d3ce545efb62c075d902"],
    arm64: ["f2b6894d77b02a629b689e07ee5431f0155f1b8f857ac1e3f2153337dfcc1fcb",
      "a8d595321c634d717fe5d8a03396837c5631b389698125b93061b7638d5a6e7c"],
  },
  {
    path: "libe/libedit/libedit2_3.1-20251016-1", member: "libedit.so.2.0.76", name: "libedit.so.2",
    x86_64: ["22338fcbcaae99f67ca7b2e20d1730bc29d3c02bcd2414e457f99be96442ee29",
      "438090e1cd463d9f89c9259ce9e99f229eae56c857b5e525d581e338f61aa1ce"],
    arm64: ["a184af2ab98ee85ed2b7616a995b93bd9d0b65c7552b4f799ee27ada2b52707f",
      "28d92c84db31df9d09ae3d27498c6aa9842f03cc94549cf9bc58f0d368f02fc1"],
  },
  {
    path: "v/vulkan-loader/libvulkan1_1.4.341.0-1", member: "libvulkan.so.1.4.341", name: "libvulkan.so.1",
    x86_64: ["b4aca7a519d6318347f15a0e485c636603005e2553dae1a986272ac8c96176b0",
      "def4af45e9e5784cf65eaaaa289530a5c73546b01015da4c0920ef0a144fe189"],
    arm64: ["8d9391a08e98feaf791911f0c1ef56f7b272e65a555a432514b7a34c2e63251a",
      "a285287dc66e5d7de173b2ecca3c1346ac63bbb8be08fa839b5d3920f27d68d0"],
  },
  {
    path: "m/mesa/mesa-vulkan-drivers_26.0.3-1ubuntu1", member: "libvulkan_lvp.so", name: "libvulkan_lvp.so",
    x86_64: ["6936020d25aeb53769b36b60be69f5323dd2ed9f8288a743ab970ab052a74cc6",
      "c71b513e1dd12f7eb2ad0ea76fdea379e213b0b9331d8e10c5127f2d0723ca81"],
    arm64: ["c7ad4e9583ec83821a1f650534cf300860d0ee9957a5acd40c53bebdb0c9b194",
      "3026f953ad6aa14bbaba11b1a357087fd8c0dfcf75983cea1d03cc6c1700dc73"],
  },
];

const manifest = "lvp_icd.json";
const manifestHash = "8c55cd4279a21911e97beff1bd2bd30a779ac5ca390ccfb241ef317f8bb0b3fb";

export function graphicsAssets(arch: Arch) {
  const cpu = arch === "arm64" ? "arm64" : "amd64";
  const mirror = arch === "arm64" ? "https://ports.ubuntu.com/ubuntu-ports" : "https://archive.ubuntu.com/ubuntu";
  return packages.map(pkg => {
    const path = pkg.path + "_" + cpu + ".deb";
    const asset: Asset = { name: basename(path), url: mirror + "/pool/main/" + path, sha256: pkg[arch][0] };
    return { asset, file: pkg.name, member: pkg.member, hash: pkg[arch][1] };
  });
}

export function graphicsHome(arch: Arch) {
  return join(runnerHome(), "graphics", version, arch);
}

function validate(directory: string, arch: Arch) {
  // Iridium opens the versioned LLVM name. Mesa uses its ELF soname.
  // Keep this private library search directory limited to verified files.
  const expected = new Map(graphicsAssets(arch).map(p => [p.file, p.hash]));
  expected.set(manifest, manifestHash);
  expected.set("libLLVM-21.so", expected.get("libLLVM.so.21.1")!);
  if (!existsSync(directory) || !lstatSync(directory).isDirectory() ||
      readdirSync(directory).length !== expected.size) throw new Error("Invalid private graphics directory");
  for (const [name, hash] of expected) {
    const file = join(directory, name);
    if (!existsSync(file) || !lstatSync(file).isFile()) throw new Error("Invalid private graphics file " + name);
    verifyHash(file, hash);
  }
}

export function verifiedGraphics(arch: Arch) {
  const directory = graphicsHome(arch);
  validate(directory, arch);
  return directory;
}

function extract(archive: string, member: string, destination: string) {
  const fd = openSync(destination, "w", 0o600);
  try {
    const result = Bun.spawnSync({
      cmd: ["bsdtar", "-xOf", archive, member], stdout: fd, stdin: "ignore", stderr: "pipe",
      timeout: 90_000, env: { PATH: process.env.PATH },
    });
    if (result.exitCode !== 0) throw new Error("Could not extract " + basename(destination));
  } finally {
    closeSync(fd);
  }
}

export function setupGraphics(arch: Arch, from?: string) {
  const destination = graphicsHome(arch);
  const reused = existsSync(destination);
  if (!reused) {
    if (!Bun.which("bsdtar")) throw new Error("Graphics setup needs bsdtar (libarchive)");
    mkdirSync(dirname(destination), { recursive: true, mode: 0o700 });
    const scratch = mkdtempSync(join(dirname(destination), ".graphics-"));
    const lib = join(scratch, "lib");
    const tar = join(scratch, "data.tar");
    const multiarch = arch === "arm64" ? "aarch64-linux-gnu" : "x86_64-linux-gnu";
    try {
      mkdirSync(lib, { mode: 0o700 });
      for (const { asset, file, member } of graphicsAssets(arch)) {
        extract(obtain(asset, from), "data.tar.*", tar);
        extract(tar, "./usr/lib/" + multiarch + "/" + member, join(lib, file));
        if (file === "libvulkan_lvp.so") extract(tar, "./usr/share/vulkan/icd.d/" + manifest, join(lib, manifest));
      }
      linkSync(join(lib, "libLLVM.so.21.1"), join(lib, "libLLVM-21.so"));
      validate(lib, arch);
      renameSync(lib, destination);
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  } else validate(destination, arch);
  return { arch, version, reused };
}

// Call only on a private copy of the pinned loader. The native host and the
// translated guest use the same bounded wait for Flutter shader compilation.
export function addFenceWait(compiler: string, libs: string, arch: Arch) {
  const loader = join(libs, "libvulkan.so.1");
  renameSync(loader, join(libs, "libvulkan-guest-driver.so.1"));
  const result = capture([compiler, "-std=c11", "-O2", "-Wall", "-Wextra", "-fPIC", "-shared",
    join(root, "compat/metal/guest-vulkan.c"), "-ldl", "-o", loader], libs, { PATH: process.env.PATH });
  if (result.status !== 0) throw new Error("Cannot build the " + arch + " Vulkan adapter. " + result.stderr.toString().slice(-512));
  chmodSync(loader, 0o755);
  verifyElf(loader, arch);
}

// Pass only the selected variables to the macOS program, as argv to the
// guest's env utility. The host launcher and the rest of the session do not
// load these libraries. There is no shell interpretation.
export function softwareMetal(arch: Arch, prefix: string, file: string, options: string[] = [], flutterStage?: string) {
  const directory = graphicsHome(arch);
  if (/[:;$]/.test(directory) || (flutterStage && /[:;$]/.test(flutterStage))) {
    throw new Error("Choose a graphics directory without loader path separators or tokens");
  }
  validate(directory, arch);
  if (Bun.which("ldd")) {
    const result = Bun.spawnSync({
      cmd: ["ldd", join(directory, "libvulkan_lvp.so")], stdin: "ignore", stderr: "pipe", stdout: "pipe",
      timeout: 10_000, env: { PATH: process.env.PATH, LC_ALL: "C", LD_LIBRARY_PATH: directory },
    });
    const log = result.stdout.toString() + result.stderr.toString();
    const missing = [...log.matchAll(/^\s*(\S+) => not found/gm)].map(m => m[1]);
    if (missing.length) throw new Error("Missing Mesa dependencies " + missing.join(", "));
    if (result.exitCode !== 0 || /version .+ not found/.test(log)) {
      throw new Error("The pinned Mesa and LLVM libraries require a compatible Linux userspace");
    }
  }
  if (flutterStage) {
    copyFileSync(join(directory, "libvulkan.so.1"), join(flutterStage, "libvulkan.so.1"));
    addFenceWait("clang", flutterStage, arch);
  }
  return [
    join(prefix, "usr/bin/env"), "LD_LIBRARY_PATH=" + (flutterStage ? flutterStage + ":" : "") + directory,
    "VK_DRIVER_FILES=" + join(directory, manifest),
    ...(flutterStage ? ["GALLIVM_PERF=nopt", "LP_NUM_THREADS=2"] : []),
    ...options, "/Volumes/SystemRoot" + file,
  ];
}
