import { constants, accessSync, existsSync, mkdirSync, readFileSync, statfsSync } from "node:fs";
import { join, resolve } from "node:path";
import type { Arch } from "./platform";

export const root = join(import.meta.dir, "../..");
export const sha256 = (bytes: Buffer | string) => new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
export const lockPath = join(root, "runtime.lock.json");
export const packaged = existsSync(lockPath);

export function runnerHome() {
  return resolve(process.env.MAC_RUNNER_HOME ?? join(root, ".mac-runner"));
}

// Workloads can contain an entire guest image or a Darling prefix. Keep
// those off the system temporary filesystem, including when it is tmpfs.
export function workDirectory(fallback = runnerHome()) {
  const configured = process.env.MAC_RUNNER_WORKDIR;
  if (configured === "") throw new Error("MAC_RUNNER_WORKDIR cannot be empty");
  const dir = resolve(configured ?? fallback);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const type = Number(statfsSync(dir).type) >>> 0;
  if (type === 0x01021994 || type === 0x858458f6) {
    throw new Error("Set MAC_RUNNER_WORKDIR to a directory on disk. Work storage is RAM-backed");
  }
  return dir;
}

export type Bundle = {
  format: 1;
  host: Arch;
  rust: string;
  guestSession?: string;
  launcher?: string;
  builds: Partial<Record<Arch, { runner: string; renderer?: string }>>;
};

export function readBundle(directory: string): Bundle {
  const bundle = JSON.parse(readFileSync(join(directory, "runtime.lock.json"), "utf8"));
  if (bundle.format !== 1 || (!bundle.builds?.arm64 && !bundle.builds?.x86_64)) {
    throw new Error("Invalid runtime manifest");
  }
  return bundle;
}

export function verifyElf(path: string, arch: Arch) {
  accessSync(path, constants.X_OK);
  const data = readFileSync(path);
  const machine = arch === "arm64" ? 183 : 62;
  if (data.length < 64 || data.readUInt32BE(0) !== 0x7f454c46 || data[4] !== 2
      || data[5] !== 1 || data.readUInt16LE(18) !== machine) {
    throw new Error("Expected a Linux " + arch + " executable at " + path);
  }
  return sha256(data);
}

export function checkBundle(directory: string, host: Arch, arch: Arch) {
  const bundle = readBundle(directory);
  if (bundle.host !== host) throw new Error("Incompatible runtime host CPU");
  const build = bundle.builds[arch];
  if (!build) throw new Error("No " + arch + " build in this runtime");
  const bin = join(directory, "libexec", arch);
  const runner = join(bin, "macho-probe");
  if (verifyElf(runner, arch) !== build.runner) throw new Error("Runner checksum mismatch for " + arch);
  if (build.renderer && verifyElf(join(bin, "qt-window"), host) !== build.renderer) {
    throw new Error("Qt renderer checksum mismatch for " + arch);
  }
  return { runner, window: Boolean(build.renderer), sha256: build.runner };
}

export function checkLauncher(directory: string, host: Arch) {
  const bundle = readBundle(directory);
  const file = join(directory, "libexec/mac");
  if (bundle.host !== host || !bundle.launcher || verifyElf(file, host) !== bundle.launcher) {
    throw new Error("Native launcher checksum mismatch. Prepare a new runtime");
  }
  return file;
}
