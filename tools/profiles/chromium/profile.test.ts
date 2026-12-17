import { expect, test } from "bun:test";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { architectures } from "../../core/platform";
import { temporary } from "../../core/process";
import { root } from "../../core/runtime";
import { chromiumFrameworks, desktopArgs } from "../../packaging/chromium";
import { treeHash } from "../../packaging/inventory";
import { wrapperIssue } from "../../planning/dependencies";
import type { Target } from "../../planning/target";
import { readRecipe } from "../recipe";
import { desktopProfile } from "../registry";
import { matchesChromiumApp, verifyChromiumApp } from "./profile";
import { appArchive, chromiumApps, releases } from "./releases";

test("only the emulated browser gets a longer child connection deadline", () => {
  const option = "--ipc-connection-timeout=120";
  const native = desktopArgs("chromium");
  expect(native).not.toContain(option);
  expect(desktopArgs("chromium", "vm")).toEqual([...native, option]);
  expect(desktopArgs("vscode", "vm")).toEqual(desktopArgs("vscode"));
  expect(desktopArgs("vscode", "vm")).not.toContain(option);
});

test("only the pinned macOS executable and matching engine select the desktop profile", () => {
  const names = new Set<string>();
  for (const app of chromiumApps) {
    const recipe = readRecipe(join(root, "recipes", app + ".json"));
    const release = releases[app];
    expect(recipe).toMatchObject({ id: app, compatibility: app, bundleId: release.bundleId, version: release.version });
    const profile = desktopProfile(app)!;
    expect(desktopArgs(app)).toContain("--disable-gpu");
    expect(desktopArgs(app).includes("--skip-welcome")).toBe(app === "vscode");
    expect(desktopArgs(app)).not.toContain("--no-sandbox");
    expect(chromiumFrameworks(app)).toContain("Accessibility.framework/Versions/A/Accessibility");
    const services = "CoreServices.framework/Versions/A/CoreServices";
    expect(chromiumFrameworks(app).includes(services)).toBe(app === "vscode");
    for (const arch of architectures) {
      const pin = release[arch];
      const archive = appArchive(app, arch);
      expect(archive.sha256).toBe(pin.archive);
      expect(new URL(archive.url).protocol).toBe("https:");
      expect(archive.name).toMatch(/^[\w.-]+\.zip$/);
      expect(names.has(archive.name)).toBeFalse();
      names.add(archive.name);
      for (const hash of Object.values(pin)) expect(hash).toMatch(/^[0-9a-f]{64}$/);
      const slices = [{ arch, platform: "macOS" }];
      const inventory = {
        bundleId: release.bundleId, version: release.version,
        main: { name: release.main, sha256: pin.executable, slices },
        embedded: [{ name: release.framework, sha256: pin.engine, slices }],
      } as unknown as NonNullable<Target["inventory"]>;
      const target = { name: release.title, archs: [arch], inventory, sha256: pin.executable };
      expect(profile.matches(target, arch)).toBeTrue();
      expect(wrapperIssue(target, arch, recipe)).toBeUndefined();
      expect(matchesChromiumApp(app, inventory, arch === "arm64" ? "x86_64" : "arm64")).toBeFalse();
      expect(matchesChromiumApp(app, { ...inventory, embedded: [] }, arch)).toBeFalse();
      inventory.embedded[0].sha256 = "0".repeat(64);
      expect(profile.matches(target, arch)).toBeFalse();
      expect(wrapperIssue(target, arch, recipe)).toContain("pinned");
      inventory.embedded[0].sha256 = pin.engine;
      slices[0].platform = "iOS";
      expect(profile.matches(target, arch)).toBeFalse();
      slices[0].platform = "macOS";
      inventory.main.sha256 = "0".repeat(64);
      expect(profile.matches(target, arch)).toBeFalse();
    }
  }
});

test("the complete bundle digest covers scripts, directories and relative symlink targets", () => {
  temporary(dir => {
    const app = join(dir, "Editor.app");
    mkdirSync(app);
    const script = join(app, "cli.js");
    writeFileSync(script, "one");
    const before = treeHash(app);
    writeFileSync(script, "two");
    expect(treeHash(app)).not.toBe(before);
    writeFileSync(script, "one");
    expect(treeHash(app)).toBe(before);
    mkdirSync(join(app, "empty"));
    const empty = treeHash(app);
    expect(empty).not.toBe(before);
    symlinkSync("cli.js", join(app, "script"));
    expect(treeHash(app)).not.toBe(empty);
    expect(() => verifyChromiumApp("vscode", "arm64", app)).toThrow("SHA-256 mismatch");
    symlinkSync("Editor.app", join(dir, "alias"));
    expect(() => treeHash(join(dir, "alias"))).toThrow("directory");
    symlinkSync("..", join(app, "outside"));
    expect(() => treeHash(app)).toThrow("escapes");
  });
});
