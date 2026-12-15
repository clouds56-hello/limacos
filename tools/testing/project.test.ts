import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkArchitectures, checkProject, projectResources } from "./project";
import { readRecipe } from "../profiles/recipe";
import { temporary } from "../core/process";
import { root } from "../core/runtime";

const sample = (name: string) => readRecipe(join(root, "recipes", name + ".json"));

test("project checks choose a runnable target and preserve explicit CPU requests", () => {
  expect(checkArchitectures("x86_64", false, {})).toEqual(["x86_64"]);
  expect(checkArchitectures("x86_64", true, {})).toEqual(["arm64"]);
  expect(checkArchitectures("x86_64", true, { arch: "auto" })).toEqual(["arm64"]);
  expect(checkArchitectures("x86_64", false, { vm: true })).toEqual(["arm64"]);
  expect(checkArchitectures("x86_64", false, { arch: "both" })).toEqual(["arm64", "x86_64"]);
  expect(checkArchitectures("arm64", false, {})).toEqual(["arm64"]);
  expect(checkArchitectures("arm64", true, {})).toEqual(["arm64"]);
  expect(() => checkArchitectures("arm64", false, { arch: "both" })).toThrow("translator");
  expect(() => checkArchitectures("x86_64", true, { arch: "native" })).toThrow("ARM64 device");
  expect(() => checkArchitectures("x86_64", false, { arch: "x86_64", vm: true })).toThrow("--vm");
});

test("build settings are limited to a product name, Rust target and project resources", () => {
  const cli = sample("count-lines");
  const app = sample("color-notes");
  const ios = sample("trail-kit");
  const flutter = sample("orbit-atlas");
  const tauri = sample("signal-desk");
  expect([cli, app, ios, flutter, tauri].map(s => s.build?.name))
    .toEqual(["count-lines-macos", "Color Notes", "Trail Kit", "Orbit Atlas", "Signal Desk"]);
  temporary(dir => {
    const file = join(dir, "recipe.json");
    const recipe = (data: unknown) => {
      writeFileSync(file, JSON.stringify(data));
      return readRecipe(file);
    };
    expect(recipe({ ...cli, build: { ...cli.build, bin: "other" } }).build?.bin).toBe("other");
    for (const value of [
      { ...app, build: {} }, { ...app, build: { name: "../x" } }, { ...app, build: { name: "x.app" } },
      { ...app, build: { ...app.build, command: "other" } }, { ...app, build: { ...app.build, output: "custom" } },
      { ...app, build: { ...app.build, resources: "../data" } }, { ...app, build: { ...app.build, resources: "a//b" } },
      { ...cli, build: { ...cli.build, resources: "data" } }, { ...cli, build: { ...cli.build, bin: "--bin" } },
      { ...cli, version: "1.0.0" }, { ...ios, build: { ...ios.build, bin: "ios" } },
      { ...flutter, build: { ...flutter.build, resources: "assets" } },
      { ...sample("deephud"), build: { name: "DeepHUD" } },
    ]) expect(() => recipe(value)).toThrow();
  });
});

test("a recipe cannot traverse intermediate symlinks while locating build resources", () => {
  temporary(root => {
    const safe = join(root, "src", "assets");
    mkdirSync(safe, { recursive: true });
    symlinkSync("src", join(root, "link"), "dir");
    symlinkSync("assets", join(root, "src", "link"), "dir");
    writeFileSync(join(root, "file"), "not a directory");
    expect(projectResources(root, "src/assets")).toBe(safe);
    for (const path of ["link/assets", "src/link", "src/../file", "", "file", "absent"]) {
      expect(() => projectResources(root, path)).toThrow("inside the project");
    }
  });
});

test("failed checks leave existing products untouched and clean temporary build directories", async () => {
  const home = mkdtempSync(join(tmpdir(), "project-check-"));
  const previous = process.env.MAC_RUNNER_HOME;
  try {
    process.env.MAC_RUNNER_HOME = home;
    writeFileSync(join(home, "count-lines-macos"), "existing build");
    await expect(checkProject(home, sample("deephud"), {})).rejects.toThrow("build section");
    await expect(checkProject(home, sample("count-lines"), {})).rejects.toThrow("Cargo project");
    expect(readdirSync(home)).toEqual(["count-lines-macos"]);
    expect(await Bun.file(join(home, "count-lines-macos")).text()).toBe("existing build");
  } finally {
    if (previous === undefined) delete process.env.MAC_RUNNER_HOME;
    else process.env.MAC_RUNNER_HOME = previous;
    rmSync(home, { recursive: true, force: true });
  }
});
