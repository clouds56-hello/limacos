import { expect, test } from "bun:test";
import { cpSync, existsSync, mkdirSync, readFileSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { verifyBundle } from "./app";
import { snapshotSize } from "../packaging/flutter";
import { assetManifest, flutterProject } from "./flutter-project";
import { flutterAssets, widgetSources } from "../setup/flutter-sdk";
import { temporary } from "../core/process";
import { readRecipe } from "../profiles/recipe";
import { root } from "../core/runtime";

const project = join(root, "examples/flutter-app");

test("Flutter source, assets and six window states describe one package", () => {
  const recipe = readRecipe(join(root, "recipes/orbit-atlas.json"));
  const spec = flutterProject(project);
  expect(recipe.compatibility).toBe("flutter");
  expect(recipe.version).toBe(spec.version);
  expect(recipe.window!.steps.map(s => s.name)).toEqual(["cinder", "halo", "drift", "previous", "return", "wrap"]);
  expect(recipe.window!.steps.every(step => step.pixels.length === 10)).toBe(true);
  expect(spec).toEqual({ name: "orbit_atlas", language: "3.13", version: "0.1.0",
    sources: ["main.dart", "planet.dart"], assets: ["assets/worlds.json"] });
  temporary(dir => {
    const file = join(dir, "recipe.json");
    for (const invalid of [{ window: undefined }, { bundleId: undefined }, { compatibility: "butterfly" },
      { library: "unverified" }, { checks: [] }]) {
      writeFileSync(file, JSON.stringify({ ...recipe, ...invalid }));
      expect(() => readRecipe(file)).toThrow();
    }
  });
});

test("Flutter rejects unsupported dependencies, unsafe assets, links and invalid versions", () => {
  temporary(dir => {
    const manifest = join(dir, "pubspec.yaml");
    const initial = readFileSync(join(project, "pubspec.yaml"), "utf8");
    mkdirSync(join(dir, "lib"));
    writeFileSync(join(dir, "lib/main.dart"), "void main() {}");
    writeFileSync(join(dir, "a.txt"), "hello");
    symlinkSync("a.txt", join(dir, "link"));
    symlinkSync("lib", join(dir, "linked"));
    const check = () => flutterProject(dir);
    for (const path of ["../x", "a//b", "a/./b", "a\\b", "a/", ".hidden", "AssetManifest.bin",
      "lib/main.dart\n    - lib/main.dart", "a.txt\n    - A.txt", "link", "linked/main.dart"]) {
      writeFileSync(manifest, initial.replace("assets/worlds.json", path));
      expect(check).toThrow();
    }
    const valid = initial.replace("assets/worlds.json", "a.txt");
    for (const invalid of [valid.replace("orbit_atlas", "characters"), valid.replace("orbit_atlas", "a/b"),
      valid.replace("0.1.0+1", "1"), valid.replace("^3.13.0", "^4.0.0"), valid.replace("assets:", "fonts:"),
      valid.replace("dependencies:", "dependencies:\n  plugin: ^1.2.0")]) {
      writeFileSync(manifest, invalid);
      expect(check).toThrow();
    }
    writeFileSync(manifest, valid);
    expect(check().assets).toEqual(["a.txt"]);
    symlinkSync("../a.txt", join(dir, "lib/other.dart"));
    expect(check).toThrow("regular");
  });
});

test("Flutter manifest encodes plain files with StandardMessageCodec byte lengths", () => {
  expect(assetManifest([]).toString("hex")).toBe("0d00");
  expect(assetManifest(["a"]).toString("hex")).toBe("0d010701610c010d0107056173736574070161");
  expect(assetManifest(["a".repeat(254)]).subarray(0, 6).toString("hex")).toBe("0d0107fefe00");
  expect(() => assetManifest(["a".repeat(65536)])).toThrow();
});

test("Flutter selects a pinned native Dart SDK and identical macOS and package archives", async () => {
  const arm = flutterAssets("arm64");
  const intel = flutterAssets("x86_64");
  expect(arm[0].url.endsWith("linux-arm64.zip")).toBe(true);
  expect(intel[0].url.endsWith("linux-x64.zip")).toBe(true);
  expect(arm.slice(1)).toEqual(intel.slice(1));
  expect(arm).toHaveLength(11);
  for (const asset of [...arm, ...intel]) {
    expect(asset.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(asset.url).toMatch(/^https:\/\//);
  }
  const fake = await new Bun.Archive({ "lib/test.dart": "abc", "LICENSE": "a" }, { compress: "gzip" }).bytes();
  const attempt = temporary(dir => {
    const file = join(dir, "unverified.tar.gz");
    writeFileSync(file, fake);
    return widgetSources(file);
  });
  await expect(attempt).rejects.toThrow("SHA-256");
});

test("Dart lookup fallback requires two unique exports at the checked section addresses", () => {
  const data = "Section\n  sectname __const\n   segname __TEXT\n  addr 0x8000\n  size 0x1f\n";
  const text = "Section\n  sectname __text\n   segname __TEXT\n  addr 0x4000\n  size 0x3240\n";
  const symbols = "00004000 T _kDartSnapshotText\n00008000 S _kDartSnapshotData\n";
  expect(snapshotSize(text + data, symbols)).toBe(0x3240);
  for (const sections of [text, data, text + data + text, text.replace("__TEXT", "__DATA") + data,
    text.replace("0x3240", "0x0") + data]) {
    expect(() => snapshotSize(sections, symbols)).toThrow("snapshot layout");
  }
  for (const table of [symbols + symbols, symbols.replace("4000", "4004"), symbols.replace("8000", "8010"),
    symbols.replace("SnapshotData", "Other"), ""]) {
    expect(() => snapshotSize(text + data, table)).toThrow("snapshot layout");
  }
});

// Optional local integration fixture. Each mutation affects only a private
// copy and requires neither network access nor a running desktop.
const built = join(root, "dist/Orbit Atlas.app");
test.skipIf(!existsSync(built))("Flutter signature binds framework links, both code images, assets and metadata", () => {
  temporary(dir => {
    const app = join(dir, "Orbit Atlas.app");
    cpSync(built, app, { recursive: true, verbatimSymlinks: true });
    const check = () => verifyBundle(app);
    const before = check();
    expect(before.frameworks!.map(f => f.name)).toEqual(["App", "FlutterMacOS"]);
    const parent = join(app, "Contents/Frameworks");
    for (const item of before.frameworks!) {
      const base = join(parent, item.name + ".framework");
      const version = join(base, "Versions/A");
      const file = join(version, item.name);
      const bytes = readFileSync(file);
      for (let i = 0; i < item.slices.length; i++) {
        const offset = (item.slices.length === 1 ? 0 : bytes.readUInt32BE(16 + i * 20)) + 1234;
        const altered = Buffer.from(bytes);
        altered[offset] ^= 1;
        writeFileSync(file, altered);
        expect(check).toThrow();
        writeFileSync(file, bytes);
      }
      for (const name of ["Resources/Info.plist", "_CodeSignature/CodeResources",
        item.name === "App" ? "Resources/flutter_assets/assets/worlds.json" : "Resources/icudtl.dat"]) {
        const path = join(version, name);
        const data = readFileSync(path);
        writeFileSync(path, "bad");
        expect(check).toThrow();
        writeFileSync(path, data);
      }
      const link = join(base, "Versions/Current");
      unlinkSync(link);
      symlinkSync("../A", link);
      expect(check).toThrow("framework link");
      unlinkSync(link);
      symlinkSync("A", link);
    }
    expect(check()).toEqual(before);
  });
});
