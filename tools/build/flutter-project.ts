import { copyFileSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { gzipSync } from "node:zlib";
import { resourceFiles, resourceName } from "./app";
import { dartVersion, reservedPackage } from "../setup/flutter-sdk";

type Manifest = {
  name?: string;
  version?: string;
  environment?: { sdk?: string };
  dependencies?: { flutter?: { sdk?: string } };
  dependency_overrides?: unknown;
  flutter?: { assets?: unknown[]; "uses-material-design"?: boolean };
};

const generated = ["AssetManifest.bin", "FontManifest.json", "NOTICES.Z"];

function assets(root: string, entries: unknown) {
  if (!Array.isArray(entries)) throw new Error("Expected a Flutter assets list");
  const seen = new Set(generated.map(name => name.toLowerCase()));
  return entries.map(key => {
    if (typeof key !== "string" || !key.split("/").every(resourceName) ||
        seen.has(key.toLowerCase()) || seen.has(key.split("/")[0].toLowerCase())) {
      throw new Error("Expected distinct relative Flutter asset filenames");
    }
    const parts = key.split("/");
    let parent = root;
    for (const name of parts.slice(0, -1)) {
      parent = join(parent, name);
      if (!lstatSync(parent).isDirectory()) throw new Error("Expected a Flutter asset directory");
    }
    const stat = lstatSync(join(root, key));
    if (!stat.isFile() || stat.mode & 0o111) throw new Error("Expected ordinary Flutter asset files");
    seen.add(key.toLowerCase());
    return key;
  }).sort();
}

export function flutterProject(root: string) {
  const manifest = join(root, "pubspec.yaml");
  if (!lstatSync(manifest).isFile()) throw new Error("Expected pubspec.yaml");
  const spec = Bun.YAML.parse(readFileSync(manifest, "utf8")) as Manifest;
  const name = spec?.name;
  if (typeof name !== "string" || !/^[a-z][a-z0-9_]*$/.test(name) || reservedPackage(name)) {
    throw new Error("Expected a distinct lowercase Dart package name");
  }
  const version = spec.version ?? "1.0.0";
  if (typeof version !== "string" || !/^\d+\.\d+\.\d+(?:\+\d+)?$/.test(version)) throw new Error("Invalid project version");
  const sdk = spec.environment?.sdk;
  const lower = typeof sdk === "string" && /^(?:\^|>=)\s*(3\.\d+)\.\d+/.exec(sdk);
  if (!lower || !Bun.semver.satisfies(dartVersion, sdk!)) {
    throw new Error("Expected a Dart 3 SDK range compatible with " + dartVersion);
  }
  if (spec.dependencies?.flutter?.sdk !== "flutter" || Object.keys(spec.dependencies).length !== 1 ||
      spec.dependency_overrides || spec.flutter?.["uses-material-design"] ||
      Object.keys(spec.flutter ?? {}).some(key => key !== "assets" && key !== "uses-material-design")) {
    throw new Error("This build supports the Flutter SDK alone, with optional plain file assets");
  }
  const sources = resourceFiles(join(root, "lib")).filter(file => file.endsWith(".dart"));
  if (!sources.includes("main.dart")) throw new Error("Expected lib/main.dart");
  return { name, version: version.split("+")[0], language: lower[1], sources,
    assets: assets(root, spec.flutter?.assets ?? []) };
}

// StandardMessageCodec map of filename -> [{asset: filename}]. Only main
// assets are supported. Lengths over 253 use the little-endian size form.
export function assetManifest(keys: string[]) {
  const length = (count: number) => {
    if (count > 65535) throw new Error("Flutter asset list or filename too large");
    return count < 254 ? Buffer.from([count]) : Buffer.from([254, count & 255, count >>> 8]);
  };
  const string = (text: string) => Buffer.concat([Buffer.from([7]), length(Buffer.byteLength(text)), Buffer.from(text)]);
  const parts = [Buffer.from([13]), length(keys.length)];
  for (const key of keys) {
    const value = string(key);
    parts.push(value, Buffer.from([12, 1, 13, 1]), string("asset"), value);
  }
  return Buffer.concat(parts);
}

export function writeFlutterAssets(dir: string, project: string, keys: string[], notices: string) {
  mkdirSync(dir);
  for (const name of keys) {
    const target = join(dir, name);
    mkdirSync(dirname(target), { recursive: true });
    copyFileSync(join(project, name), target);
  }
  writeFileSync(join(dir, generated[0]), assetManifest(keys));
  writeFileSync(join(dir, generated[1]), "[]");
  writeFileSync(join(dir, generated[2]), gzipSync(notices));
}
