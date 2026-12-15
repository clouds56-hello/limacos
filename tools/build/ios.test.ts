import { expect, test } from "bun:test";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inspect } from "../core/inspect";
import { createBundle, metadata, verifyBundle } from "./app";
import { iosTarget } from "./ios";
import { hostArch } from "../core/platform";
import { temporary } from "../core/process";
import { readRecipe } from "../profiles/recipe";
import { root } from "../core/runtime";
import { verifiedSigner } from "../setup/signing";

const info = { identifier: "org.example.ios", name: "Mobile Fixture", executable: "ios_test", version: "1.0.0" };

test("iOS device and simulator targets use distinct triples even for the same CPU", () => {
  expect(iosTarget("ios", "arm64")).toEqual({
    clang: "arm64-apple-ios14.0", rust: "aarch64-apple-ios", stub: "arm64-ios",
  });
  expect(iosTarget("ios-simulator", "arm64")).toEqual({
    clang: "arm64-apple-ios14.0-simulator", rust: "aarch64-apple-ios-sim", stub: "arm64-ios-simulator",
  });
  expect(iosTarget("ios-simulator", "x86_64")).toEqual({
    clang: "x86_64-apple-ios14.0-simulator", rust: "x86_64-apple-ios", stub: "x86_64-ios-simulator",
  });
  expect(() => iosTarget("ios", "x86_64")).toThrow("--arch arm64");
});

test("flat mobile metadata identifies the platform and reserves names for resources and signatures", () => {
  const device = metadata(info, "ios").toString();
  expect(device).toContain("<string>iPhoneOS</string>");
  expect(device).toContain("<key>MinimumOSVersion</key>");
  expect(device).not.toContain("<key>LSMinimumSystemVersion</key>");
  expect(metadata(info, "ios-simulator").toString()).toContain("<string>iPhoneSimulator</string>");
  for (const executable of ["assets", "ASSETS", "_CodeSignature", "Contents"]) {
    expect(() => metadata({ ...info, executable }, "ios")).toThrow("Reserved");
  }
});

test("the UIKit profile is scoped to a named bundle with bounded window steps", () => {
  const recipe = readRecipe(join(root, "recipes/trail-kit.json"));
  expect(recipe.compatibility).toBe("uikit");
  expect(recipe.window?.steps.map(s => s.pixels.length)).toEqual(Array(7).fill(14));
  temporary(dir => {
    for (const invalid of [{ bundleId: undefined }, { window: undefined }, { checks: [] }]) {
      const file = join(dir, "invalid.json");
      writeFileSync(file, JSON.stringify({ ...recipe, ...invalid }));
      expect(() => readRecipe(file)).toThrow();
    }
  });
});

function installed() {
  try { return Boolean(verifiedSigner(hostArch())); }
  catch { return false; }
}

test.skipIf(!installed() || ["clang", "ld64.lld", "llvm-lipo", "llvm-otool"].some(tool => !Bun.which(tool)))(
  "sign and inspect flat ARM64 and universal apps, reject mismatched targets and changed assets", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ios-sign-"));
    try {
      const run = (...args: string[]) => expect(Bun.spawnSync(args, { cwd: dir }).exitCode).toBe(0);
      writeFileSync(join(dir, "tiny.c"), "int main(void) { return 0; }");
      for (const platform of ["ios", "ios-simulator"] as const) {
        for (const arch of ["arm64", "x86_64"] as const) {
          if (platform === "ios" && arch === "x86_64") continue;
          const target = iosTarget(platform, arch);
          run("clang", "-target", target.clang, "-c", "tiny.c", "-o", "tiny.o");
          run("ld64.lld", "-arch", arch, "-platform_version", platform, "14.0", "14.0",
            "-adhoc_codesign", "-e", "_main", "tiny.o", "-o", target.stub);
        }
      }
      run("llvm-lipo", "-create", "x86_64-ios-simulator", "arm64-ios-simulator", "-output", "universal");
      const source = join(dir, "data");
      mkdirSync(source);
      writeFileSync(join(source, "route.txt"), "North Ridge");
      const device = join(dir, "Device.app");
      const sim = join(dir, "Sim.app");
      const arm = join(dir, "arm64-ios");
      const simulator = join(dir, "universal");
      const host = hostArch();
      const signed = createBundle(host, device, arm, { ...info, name: "iPhoneSimulator" }, source, "ios");
      expect(signed.mobile).toBe("ios");
      expect(signed.resourceCount).toBe(1);
      const universal = createBundle(host, sim, simulator, info, undefined, "ios-simulator");
      expect(universal.mobile).toBe("ios-simulator");
      expect(universal.resourceCount).toBe(0);
      expect(universal.slices.map(s => s.arch)).toEqual(["x86_64", "arm64"]);
      expect(await inspect(device)).toMatchObject({ flat: true, bundleId: info.identifier, main: { name: info.executable } });
      expect((await inspect(device)).main.slices[0].platform).toBe("iOS");
      expect((await inspect(sim)).main.slices.map(s => s.platform)).toEqual(["iOS Simulator", "iOS Simulator"]);
      expect(() => createBundle(host, join(dir, "Wrong.app"), arm, info, source, "ios-simulator")).toThrow("target differ");
      expect(() => createBundle(host, join(dir, "Other.app"), join(dir, "arm64-ios-simulator"), info, source, "ios"))
        .toThrow("target differ");
      for (const relative of ["Info.plist", "Assets/route.txt", "_CodeSignature/CodeResources", info.executable]) {
        const file = join(device, relative);
        const original = readFileSync(file);
        appendFileSync(file, "x");
        expect(() => verifyBundle(device)).toThrow();
        writeFileSync(file, original);
      }
      expect(verifyBundle(device)).toEqual(signed);
      mkdirSync(join(device, "Contents"));
      writeFileSync(join(device, "Contents/Info.plist"), metadata(info));
      expect(() => verifyBundle(device)).toThrow("entry");
      await expect(inspect(device)).rejects.toThrow("Ambiguous");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30_000);
