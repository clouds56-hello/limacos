import {
  chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync,
} from "node:fs";
import { join } from "node:path";
import { obtain, runnerHome, verifyHash, type Asset } from "./download";
import type { Arch } from "../core/platform";
import { verifyElf } from "../core/runtime";

// Both Linux hosts use the same universal Mach-O archive. The release and
// digests are reviewed together. Never follow "latest" at install time.
export const build = "20261214-f201526a82";
const base = "https://objectstorage.eu-frankfurt-1.oraclecloud.com/n/frkl6trjljgg/b/darlinghq/o/nightly/20261214/";
const pins = {
  arm64: {
    archive: "41163b2645a0ba2236501e8958bb4726abee5b466506b866049883fd26a4d29f",
    launcher: "22e2059b77cbebdc48b2005c378ce29d5a880836ad5938579e217a9b6fd0e7bb",
    server: "45a56327fe7c9c7e66901d829f4e0aaa4b3fd208efd3c066a7dd5c39e23e0e0e",
    loader: "c36e9c7682fe97d3f7bb721b41e52da61471aa43153d8cf1c289ee768e991e46",
  },
  x86_64: {
    archive: "7083f78c6e88b88b77bf6509cf796d702d427e419b0dbc580532ea45c9db6e01",
    launcher: "91fc7d43c4e01a40daff5ee0e1fc7bb6cd3f43bf498bb8c3d690306852ea08b3",
    server: "f3aebe51f4499086e4b76d088ebf61d24899cf5e6da9f53b9e350a00c7d7dff8",
    loader: "65fe7e220c3b453ad84424638873a271d9d4d35b9894c8a8dfe2a840a8653f9a",
  },
};
const macho = "5bbe739e580e0bb8f679a36d0d639d82e6e1564b7be4962879f21c792fec80e5";
const dyld = "5e92ea035b049181225a875c2e0e26ee092edd5e70d8575839dad01a9bc17d08";

export function runtimePins(arch: Arch) {
  const { launcher, server, loader } = pins[arch];
  return { build, launcher, server, loader, dyld };
}

export function darlingArchive(part: Arch | "macho"): Asset {
  const name = "darling-" + build + "-" + (part === "macho" ? part : "host-" + part) + ".tar.xz";
  return { name, url: base + name, sha256: part === "macho" ? macho : pins[part].archive };
}

export function installation(arch: Arch) {
  return join(runnerHome(), "darling", build, arch);
}

export function verifyDarling(directory: string, arch: Arch) {
  const pin = pins[arch];
  const system = join(directory, "libexec/darling");
  const launcher = join(directory, "bin/darling");
  const files = [
    [launcher, pin.launcher], [join(directory, "bin/darlingserver"), pin.server],
    [join(system, "bin/mldr"), pin.loader],
  ];
  for (const [file, hash] of files) {
    if (!existsSync(file)) throw new Error("Incomplete managed Darling runtime for " + arch);
    const stat = lstatSync(file);
    if (!stat.isFile() || (stat.mode & 0o6000) || verifyElf(file, arch) !== hash) {
      throw new Error("Invalid managed Darling executable for " + arch);
    }
  }
  verifyHash(join(system, "usr/lib/dyld"), dyld);
  const frameworks = ["AppKit", "WebKit", "Metal", "MetalPerformanceShaders"].filter(name =>
    existsSync(join(system, "System/Library/Frameworks", name + ".framework", name)));
  return { build, arch, launcher, system, sha256: pin.launcher, frameworks };
}

export type ManagedDarling = ReturnType<typeof verifyDarling>;

export function discoverDarling(arch: Arch) {
  let managed: ManagedDarling | undefined;
  let error: string | undefined;
  let launcher: string | null = null;
  if (process.env.DARLING_BIN) {
    launcher = Bun.which(process.env.DARLING_BIN);
    if (!launcher) error = "DARLING_BIN does not point to an executable";
  } else if (existsSync(installation(arch))) {
    try {
      managed = verifyDarling(installation(arch), arch);
      launcher = managed.launcher;
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
    }
  } else {
    launcher = Bun.which("darling");
  }
  return { launcher, managed, error };
}

function unpack(archive: string, destination: string) {
  const result = Bun.spawnSync({
    cmd: ["tar", "-xJf", archive, "--no-same-owner", "--no-same-permissions", "-C", destination],
    stdin: "ignore", stdout: "ignore", stderr: "pipe",
  });
  if (result.exitCode !== 0) throw new Error("Could not unpack Darling. " + result.stderr.toString().slice(-512));
}

// The guest filesystem has absolute links and framework links. Never follow
// them during cleanup, even if their targets happen to exist on the host.
export function stripPrivilegedModes(directory: string) {
  for (const item of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, item.name);
    if (item.isDirectory()) stripPrivilegedModes(path);
    if (!item.isFile()) continue;
    const mode = lstatSync(path).mode;
    if (mode & 0o6000) chmodSync(path, mode & 0o777);
  }
}

export function setupDarling(archs: Arch[], from?: string) {
  const builds: (ManagedDarling & { reused: boolean })[] = [];
  let shared: string | undefined;
  for (const arch of archs) {
    const destination = installation(arch);
    if (existsSync(destination)) {
      builds.push({ ...verifyDarling(destination, arch), reused: true });
      continue;
    }
    if (!Bun.which("tar")) throw new Error("Darling setup needs tar with xz support");
    const host = obtain(darlingArchive(arch), from);
    shared ??= obtain(darlingArchive("macho"), from);
    const parent = join(runnerHome(), "darling", build);
    mkdirSync(parent, { recursive: true, mode: 0o700 });
    const stage = mkdtempSync(join(parent, ".install-"));
    try {
      unpack(shared, stage);
      unpack(host, stage);
      const tree = join(stage, "opt/darling");
      // Use Darling's non-root mode. Do not retain privileged archive modes.
      stripPrivilegedModes(tree);
      verifyDarling(tree, arch);
      renameSync(tree, destination);
      builds.push({ ...verifyDarling(destination, arch), reused: false });
    } finally {
      rmSync(stage, { recursive: true, force: true });
    }
  }
  return { build, builds, machoSha256: macho };
}
