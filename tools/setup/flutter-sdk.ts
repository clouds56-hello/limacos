import {
  chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { gunzipSync } from "node:zlib";
import { cacheAsset, fetchArchive, obtain, runnerHome, type Asset } from "./download";
import type { Arch } from "../core/platform";
import { capture } from "../core/process";
import { verifyElf } from "../core/runtime";

export const flutterVersion = "3.50.3";
export const dartVersion = "3.14.3";
const revision = "493b58a7f990b9f69491a0116208c713946ece77";
const engine = "95122026668d749d712dbdb069255e7385e5029f";
const storage = "https://storage.googleapis.com/flutter_infra_release/flutter/" + engine + "/";
const source = {
  name: "flutter-" + flutterVersion + "-widgets.tar.gz",
  url: "https://flutter.googlesource.com/mirrors/flutter/+archive/" + revision + "/packages/flutter.tar.gz",
  contentSha256: "88ed25cd9603c50683c5f50646183525f233a0a706ee05cf4a4b1b81a9b6857c",
};
const sourceLimit = 12 * 1024 * 1024;

const libraries = [
  ["characters", "1.4.1", "3.4", "faf38497bda5ead2a8c7615f4f7939df04333478bf32e4173fcb06d428b5716b"],
  ["collection", "1.19.1", "3.4", "2f5709ae4d3d59dd8f7cd309b4e023046b57d8a6c82130785d2b0e5868084e76"],
  ["listen", "1.0.1", "3.10", "47501a08016a43fcad79252439d723f50f14f88fa7bfd8a177e0a417e5c9e1f2"],
  ["material_color_utilities", "0.13.0", "3.5", "9c337007e82b1889149c82ed242ed1cb24a66044e30979c44912381e9be4c48b"],
  ["meta", "1.19.0", "3.5", "307249ce4ff29d58a18e97f6345f539382eb9c9c29ecda628900f31de0443dd9"],
  ["vector_math", "2.4.3", "3.10", "92b9910f66ed1057fd4da7b040ae7c74cafacf885bdc81be496928d5049b032d"],
] as const;

export function reservedPackage(name: string) {
  return name === "flutter" || name === "sky_engine" || libraries.some(([pkg]) => pkg === name);
}

function archive(path: string, sha256: string): Asset {
  return { name: "flutter-" + flutterVersion + "-" + path.replaceAll("/", "-"), url: storage + path, sha256 };
}

export function flutterAssets(host: Arch) {
  const dart = host === "arm64"
    ? archive("dart-sdk-linux-arm64.zip", "9d58f5bdaa6461f443ef9bd9dc7ff63de69e5e9f3e52d7a623e033997dab8f3c")
    : archive("dart-sdk-linux-x64.zip", "4022953a2ef821be94a1a356c79d943c19309f48336e48989f86c02c17f785dc");
  return [
    dart,
    archive("flutter_patched_sdk_product.zip", "64acc38a1b2d36941fae09b63d38a99dbc4d32dc9d95ab3a651efcc1b1d46289"),
    archive("sky_engine.zip", "38d5df22f53306ae0cbf57e55dd6f5c1ff0ada4e4b0346d8e64fca105eb0182b"),
    // Both macOS generator programs and the engine contain both CPUs.
    archive("darwin-x64-release/gen_snapshot.zip", "c61afcbb358a40c4b49d1e56f8e30b4e9593b56a691d9ce181df5326712f4615"),
    archive("darwin-x64-release/FlutterMacOS.framework.zip", "5b4d32ce5e43cb4c7ba89c4bc8a761cf461682082770172f4b4ebfefa717f439"),
    ...libraries.map(([pkg, version, , sha256]) => {
      const name = pkg + "-" + version + ".tar.gz";
      return { name, url: "https://pub.dev/api/archives/" + name, sha256 };
    }),
  ];
}

// Gitiles gives each tar entry the request timestamp. Hash the sorted names
// and contents of precisely the 733 files used, ignoring tar metadata. No
// unverified archive path is ever extracted or used as a filesystem path.
export async function widgetSources(file: string) {
  const stat = lstatSync(file);
  if (!stat.isFile() || stat.size > sourceLimit) throw new Error("Invalid Flutter source archive");
  const tar = gunzipSync(readFileSync(file), { maxOutputLength: 64 * 1024 * 1024 });
  const entries = await new Bun.Archive(tar).files(["LICENSE", "pubspec.yaml", "lib/**"]);
  const hash = new Bun.CryptoHasher("sha256");
  const result = new Map<string, Buffer>();
  for (const name of [...entries.keys()].sort()) {
    const data = Buffer.from(await entries.get(name)!.arrayBuffer());
    hash.update(name + "\0").update(new Bun.CryptoHasher("sha256").update(data).digest());
    result.set(name, data);
  }
  if (result.size !== 733 || hash.digest("hex") !== source.contentSha256) {
    throw new Error("Flutter package content SHA-256 mismatch");
  }
  return result;
}

async function cacheSource(from?: string) {
  const home = join(runnerHome(), "downloads");
  const target = join(home, source.name);
  const input = from === undefined ? undefined : join(resolve(from), source.name);
  if ((!input || input === target) && existsSync(target)) {
    await widgetSources(target);
    return;
  }
  mkdirSync(home, { recursive: true, mode: 0o700 });
  const stage = mkdtempSync(join(home, ".flutter-"));
  try {
    const file = join(stage, source.name);
    if (input) copyFileSync(input, file);
    else fetchArchive(source, file, sourceLimit);
    await widgetSources(file);
    renameSync(file, target);
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

export async function setupFlutter(host: Arch, from?: string) {
  const archives = flutterAssets(host);
  await cacheSource(from);
  for (const asset of archives) cacheAsset(asset, from);
  return { flutter: flutterVersion, engine, revision, source, archives };
}

function expand(file: string, dir: string, ...paths: string[]) {
  mkdirSync(dir, { recursive: true });
  const r = capture(["bsdtar", "--no-same-owner", "--no-same-permissions", "-xf", file, ...paths],
    dir, { PATH: process.env.PATH }, undefined, 90_000);
  if (r.status !== 0) throw new Error("Cannot unpack Flutter compiler files with bsdtar");
}

// Build from the verified archives in a private directory. Avoid executing
// package hooks or reusing an unpacked SDK from another project.
export async function stageFlutter(host: Arch, dir: string, project: string, language: string) {
  const cache = join(runnerHome(), "downloads");
  const files = flutterAssets(host);
  if ([source, ...files].some(a => !existsSync(join(cache, a.name)))) throw new Error("Run bun mac.ts setup flutter");
  const [sdk, platform, sky, generators, engine, ...pub] = files.map(asset => obtain(asset, cache));
  const compiler = "dart-sdk/bin/dartaotruntime";
  const frontend = "dart-sdk/bin/snapshots/frontend_server_aot.dart.snapshot";
  expand(sdk, dir, compiler, frontend, "dart-sdk/LICENSE");
  chmodSync(join(dir, compiler), 0o700);
  verifyElf(join(dir, compiler), host);
  expand(platform, dir, "flutter_patched_sdk_product");
  expand(sky, dir, "sky_engine");
  expand(generators, dir, "gen_snapshot_arm64", "gen_snapshot_x64");
  for (const cpu of ["arm64", "x64"]) chmodSync(join(dir, "gen_snapshot_" + cpu), 0o700);
  expand(engine, dir, "FlutterMacOS.framework.zip");
  expand(join(dir, "FlutterMacOS.framework.zip"), join(dir, "engine"), "Versions/A/FlutterMacOS", "Versions/A/Resources");
  for (const [name, bytes] of await widgetSources(join(cache, source.name))) {
    const file = join(dir, "flutter", name);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, bytes, { flag: "wx" });
  }
  const packages = [["flutter", "3.13"], ["sky_engine", "3.13"]];
  for (const [index, [pkg, , language]] of libraries.entries()) {
    expand(pub[index], join(dir, pkg), "lib", "LICENSE");
    packages.push([pkg, language]);
  }
  const notices = [...packages.map(([name]) => name), "dart-sdk"].map(pkg =>
    pkg + "\n\n" + readFileSync(join(dir, pkg, "LICENSE"), "utf8")).join("\n" + "-".repeat(80) + "\n");
  // A virtual filesystem root prevents checkout and temporary directory
  // names from leaking into library URIs in the generated kernel and AOT code.
  const config = [...packages, [project, language]].map(([name, languageVersion]) => ({
    name, languageVersion, packageUri: "lib/", rootUri: "app:///" + (name === project ? "project" : name) + "/",
  }));
  writeFileSync(join(dir, "packages.json"), JSON.stringify({ configVersion: 2, packages: config }));
  return { compiler: join(dir, compiler), frontend, notices };
}
