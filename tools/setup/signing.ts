import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { verifyStandalone } from "../build/signature";
import { cacheAsset, runnerHome, verifyHash } from "./download";
import type { Arch } from "../core/platform";
import { capture } from "../core/process";
import { verifyElf } from "../core/runtime";

const version = "0.29.0";
const linux = {
  x86_64: {
    cpu: "x86_64",
    archive: "dbe85cedd8ee4217b64e9a0e4c2aef92ab8bcaaa41f20bde99781ff02e600002",
    binary: "dab9a7465f96aba3c81e793775510f745b91a46b6418e89f7317b5d8fc7bcea2",
  },
  arm64: {
    cpu: "aarch64",
    archive: "4af92c87ddf52f5f2d1258a3b4e56c7dcb8f1b2468df744976c5f139e031961f",
    binary: "79e9d9a5e36df464f42d23da5ccb97f041b0ad3207e57c9dc0053198193441f5",
  },
};

export function signingAsset(host: Arch) {
  const build = linux[host];
  const name = "apple-codesign-" + version + "-" + build.cpu + "-unknown-linux-musl.tar.gz";
  const url = "https://github.com/indygreg/apple-platform-rs/releases/download/apple-codesign%2F" + version + "/" + name;
  return { name, url, sha256: build.archive };
}

function installed(host: Arch) {
  return join(runnerHome(), "tools", "rcodesign-" + version, host, "rcodesign");
}

export function verifiedSigner(host: Arch, file = installed(host)) {
  if (!existsSync(file)) throw new Error("Run bun mac.ts setup signing to install the local ad hoc signer");
  if (!lstatSync(file).isFile()) throw new Error("Expected a regular rcodesign file");
  verifyHash(file, linux[host].binary);
  verifyElf(file, host);
  return file;
}

export function setupSigning(host: Arch, from?: string) {
  const target = installed(host);
  const asset = signingAsset(host);
  const reused = existsSync(target);
  if (!reused) {
    const archive = cacheAsset(asset, from);
    const parent = dirname(target);
    mkdirSync(parent, { recursive: true, mode: 0o700 });
    const stage = mkdtempSync(join(parent, ".signer-"));
    try {
      const result = capture(["tar", "-xzf", archive, "--no-same-owner", "--no-same-permissions", "--strip-components=1",
        asset.name.slice(0, -7) + "/rcodesign"], stage, { PATH: process.env.PATH }, undefined, 60_000);
      if (result.status !== 0) throw new Error("Cannot extract rcodesign with tar");
      const file = join(stage, "rcodesign");
      chmodSync(file, 0o700);
      renameSync(verifiedSigner(host, file), target);
    } finally {
      rmSync(stage, { recursive: true, force: true });
    }
  }
  verifiedSigner(host);
  return { tool: "rcodesign", version, host, sha256: linux[host].binary, reused };
}

// Only sign new, private files or bundles. No signing identity, user config,
// timestamp server or keychain is involved in the ad hoc development build.
export function signStaged(host: Arch, ...paths: string[]) {
  const signer = verifiedSigner(host);
  for (const path of paths) {
    const cwd = dirname(resolve(path));
    const result = capture([signer, "sign", "-C", "/dev/null", "--timestamp-url", "none", resolve(path)],
      cwd, { HOME: cwd, TMPDIR: cwd, LC_ALL: "C", TZ: "UTC" }, undefined, 120_000);
    if (result.status !== 0) throw new Error("Ad hoc signing failed. " + result.stderr.toString().slice(-512));
    // Check the page hashes on individual CLI images before publishing.
    // App builders verify the complete bundle and resource seals instead.
    if (lstatSync(path).isFile()) verifyStandalone(readFileSync(path));
  }
}
