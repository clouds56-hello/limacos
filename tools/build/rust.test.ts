import { expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { targetTools, tauriId } from "./rust";
import { temporary } from "../core/process";
import { readRecipe } from "../profiles/recipe";
import { root } from "../core/runtime";

test("macOS C and Objective-C compilers are target-specific and respect user overrides", () => {
  expect(targetTools("aarch64-apple-darwin", { CC: "host-cc" })).toEqual({
    CC_aarch64_apple_darwin: "clang", CXX_aarch64_apple_darwin: "clang++", AR_aarch64_apple_darwin: "llvm-ar",
  });
  expect(targetTools("x86_64-apple-darwin", {
    "CC_x86_64-apple-darwin": "cross-cc", CXX_x86_64_apple_darwin: "cross-cxx", TARGET_AR: "cross-ar",
  })).toEqual({});
});

test("Tauri builds require the configured local frontend and matching bundle identity", () => {
  temporary(dir => {
    const file = join(dir, "tauri.conf.json");
    const id = "org.example.test";
    writeFileSync(file, JSON.stringify({ identifier: id, build: { frontendDist: "ui" } }));
    expect(() => tauriId(dir)).toThrow("frontendDist");
    mkdirSync(join(dir, "ui"));
    writeFileSync(join(dir, "ui", "index.html"), "<!doctype html>");
    expect(tauriId(dir)).toBe(id);
    expect(tauriId(dir, id)).toBe(id);
    expect(() => tauriId(dir, id + ".different")).toThrow("identifier");
    writeFileSync(file, JSON.stringify({ identifier: id, build: { frontendDist: "https://example.org" } }));
    expect(() => tauriId(dir)).toThrow("frontendDist");
  });
});

test("the Tauri recipe needs window checks and selects only the shared profile", () => {
  const sample = readRecipe(join(root, "recipes/signal-desk.json"));
  expect(sample.compatibility).toBe("tauri");
  expect(sample.window?.steps.map(s => s.name)).toEqual(["standby", "live", "hold", "reset"]);
  expect(sample.bundleId).toBe(tauriId(join(root, "examples/tauri-app")));
  temporary(dir => {
    const file = join(dir, "recipe.json");
    for (const invalid of [{ window: undefined }, { bundleId: undefined }, { compatibility: "deephud" },
      { checks: [] }, { library: "other" }, { compatibility: "custom.dylib" }]) {
      writeFileSync(file, JSON.stringify({ ...sample, ...invalid }));
      expect(() => readRecipe(file)).toThrow();
    }
  });
});
