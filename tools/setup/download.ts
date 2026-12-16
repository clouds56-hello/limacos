import { closeSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, openSync, readSync, renameSync, rmSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { root } from "../core/runtime";

export function runnerHome() {
  return resolve(process.env.MAC_RUNNER_HOME ?? join(root, ".mac-runner"));
}

export type Asset = { name: string; url: string; sha256: string };

export function fileHash(file: string) {
  const hash = new Bun.CryptoHasher("sha256");
  const buffer = Buffer.allocUnsafe(1024 * 1024);
  const fd = openSync(file, "r");
  try {
    for (;;) {
      const count = readSync(fd, buffer, 0, buffer.length, null);
      if (count === 0) return hash.digest("hex");
      hash.update(buffer.subarray(0, count));
    }
  } finally {
    closeSync(fd);
  }
}

export function verifyHash(file: string, expected: string) {
  if (!existsSync(file)) throw new Error("Missing " + basename(file));
  if (fileHash(file) !== expected) throw new Error("SHA-256 mismatch for " + basename(file));
}

// Only for a caller's private staging path. The caller must check the
// archive or file contents before publishing the download.
export function fetchArchive(asset: Pick<Asset, "name" | "url">, path: string, maxSize?: number) {
  if (!Bun.which("curl")) throw new Error("Install curl or use --from with verified local archives");
  // GHCR requires a bearer header even for anonymous Homebrew pulls. This
  // public placeholder carries no account credentials. curl drops it on a
  // cross-host redirect to the blob store.
  const bottle = asset.url.startsWith("https://ghcr.io/v2/homebrew/core/");
  const result = Bun.spawnSync({
    cmd: ["curl", "-q", "--fail", "--silent", "--show-error", "--location", "--proto", "=https",
      "--proto-redir", "=https", "--connect-timeout", "20", "--max-time", "1200", "--retry", "2",
      ...(bottle ? ["--header", "Authorization: Bearer QQ=="] : []),
      ...(maxSize ? ["--max-filesize", String(maxSize)] : []), "--output", path, asset.url],
    stdin: "ignore", stdout: "ignore", stderr: "pipe",
  });
  if (result.exitCode !== 0) {
    throw new Error("Cannot download " + asset.name + ". Use --from with the pinned files. " + result.stderr.toString().trim());
  }
}

// Only setup may download. An explicit source directory is always offline.
// A failed download or a bad hash never replaces the last usable cache entry.
export function obtain(asset: Asset, from?: string) {
  const directory = from === undefined ? join(runnerHome(), "downloads") : resolve(from);
  const file = join(directory, asset.name);
  if (from !== undefined || existsSync(file)) {
    verifyHash(file, asset.sha256);
    return file;
  }
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const partial = mkdtempSync(join(directory, ".download-"));
  const path = join(partial, asset.name);
  try {
    fetchArchive(asset, path);
    verifyHash(path, asset.sha256);
    renameSync(path, file);
    return file;
  } finally {
    rmSync(partial, { force: true, recursive: true });
  }
}

// Some assets are needed intact on every launch. Import offline copies into
// the same cache used for downloads, then publish by rename after verification.
export function cacheAsset(asset: Asset, from?: string) {
  const path = obtain(asset, from);
  const cache = join(runnerHome(), "downloads");
  const destination = join(cache, asset.name);
  if (path === destination) return destination;
  mkdirSync(cache, { recursive: true, mode: 0o700 });
  const scratch = mkdtempSync(join(cache, ".import-"));
  try {
    const file = join(scratch, asset.name);
    copyFileSync(path, file);
    verifyHash(file, asset.sha256);
    renameSync(file, destination);
    return destination;
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}
