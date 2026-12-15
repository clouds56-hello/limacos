import { expect, test } from "bun:test";
import { mkdirSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { graphicsAssets, graphicsHome, setupGraphics, nativeGraphics } from "./graphics";
import { armGraphicsAssets, armGraphicsRequirements, guestBun, setupArmGraphics } from "../arm64/graphics";
import { temporary } from "../core/process";
import { root } from "../core/runtime";

test.skipIf(!Bun.which("cc"))("only a one-second Vulkan timeout retries and the second result is preserved", () => {
  temporary(dir => {
    const source = join(dir, "wait.c");
    writeFileSync(source, `#include "guest-vulkan.c"
static uint64_t waits[3];
static int attempts, first, second;
static int mock(void *device, uint32_t count, void *const *fences, uint32_t all, uint64_t timeout) {
    if (device || count != 1 || fences || all != 1 || attempts > 1) return -99;
    waits[attempts++] = timeout;
    return attempts == 1 ? first : second;
}
static Function resolve(void *instance, const char *name) {
    if (instance || !name) return NULL;
    return (Function)mock;
}
int main(void) {
    lookup = resolve;
    if (vkGetInstanceProcAddr(0, "other") != (Function)mock) return 1;
    Wait adapted = (Wait)vkGetInstanceProcAddr(0, "vkWaitForFences");
    const uint64_t ns = 1000000000;
    for (first = -1; first <= 2; first++) for (second = -1; second <= 2; second++) {
        for (uint64_t delay = 0; delay <= ns * 2; delay += ns) {
            attempts = 0;
            int result = adapted(0, 1, 0, 1, delay);
            if (waits[0] != delay) return 2;
            if (delay == ns && first == 2) {
                if (attempts != 2 || waits[1] != ns * 60 || result != second) return 3;
            } else if (attempts != 1 || result != first) return 4;
        }
    }
    return 0;
}`);
    const output = join(dir, "check");
    expect(Bun.spawnSync(["cc", "-std=c11", "-Wall", "-Wextra", "-Werror", "-I",
      join(root, "compat/metal"), source, "-o", output, "-ldl"]).exitCode).toBe(0);
    expect(Bun.spawnSync([output]).exitCode).toBe(0);
  });
});

test("ARM64 graphics dependencies have unique names and offline setup rejects a changed archive", () => {
  const packages = armGraphicsAssets("butterfly");
  expect(packages).toEqual(armGraphicsAssets("deephud"));
  const metal = armGraphicsAssets();
  expect(metal.length).toBeGreaterThan(0);
  expect(metal.length).toBeLessThan(packages.length);
  expect(packages.slice(0, metal.length)).toEqual(metal);
  expect(guestBun.sha256).toMatch(/^[a-f0-9]{64}$/);
  expect(guestBun.url.endsWith("/" + guestBun.name)).toBe(true);
  expect(new Set(packages.map(p => p.name)).size).toBe(packages.length);
  for (const asset of packages) {
    expect(new URL(asset.url).origin).toBe("https://ports.ubuntu.com");
    expect(asset.name).toMatch(/^[a-zA-Z0-9.+_~-]+_(arm64|all)\.deb$/);
    expect(asset.sha256).toMatch(/^[a-f0-9]{64}$/);
  }
  temporary(scratch => {
    const saved = process.env.MAC_RUNNER_HOME;
    try {
      process.env.MAC_RUNNER_HOME = scratch;
      expect(armGraphicsRequirements().join()).toContain("setup metal");
      expect(armGraphicsRequirements("deephud").join()).toContain("setup deephud");
      expect(() => setupArmGraphics(scratch)).toThrow("Missing");
      writeFileSync(join(scratch, packages[0].name), "changed");
      expect(() => setupArmGraphics(scratch)).toThrow("SHA-256 mismatch");
    } finally {
      if (saved === undefined) delete process.env.MAC_RUNNER_HOME;
      else process.env.MAC_RUNNER_HOME = saved;
    }
  });
});

test("only automated desktop checks require the ARM64 Bun archive", () => {
  temporary(scratch => {
    const saved = process.env.MAC_RUNNER_HOME;
    try {
      process.env.MAC_RUNNER_HOME = scratch;
      const downloads = join(scratch, "downloads");
      mkdirSync(downloads);
      // Preflight checks availability. Extraction verifies the actual bytes.
      for (const { name } of armGraphicsAssets("window")) writeFileSync(join(downloads, name), "");
      const host = armGraphicsRequirements();
      const profiles = ["window", "tauri", "flutter", "uikit", "deephud", "butterfly"] as const;
      for (const profile of profiles) {
        expect(armGraphicsRequirements(profile, true)).toEqual(host);
        expect(armGraphicsRequirements(profile).join()).toContain("setup ");
      }
      writeFileSync(join(downloads, guestBun.name), "");
      for (const profile of profiles) expect(armGraphicsRequirements(profile)).toEqual(host);
    } finally {
      if (saved === undefined) delete process.env.MAC_RUNNER_HOME;
      else process.env.MAC_RUNNER_HOME = saved;
    }
  });
});

test("the graphics packages pin separate CPU archives and individual files", () => {
  const assets = [...graphicsAssets("arm64"), ...graphicsAssets("x86_64")];
  expect(new Set(assets.map(a => a.hash)).size).toBe(8);
  for (const { asset, hash } of assets) {
    expect(new URL(asset.url).pathname.endsWith("/" + asset.name)).toBe(true);
    expect(asset.name).toMatch(/_(amd64|arm64)\.deb$/);
    expect(hash).toMatch(/^[a-f0-9]{64}$/);
    expect(asset.sha256).toMatch(/^[a-f0-9]{64}$/);
  }
});

test("the private library path rejects missing files, tampering, symlinks and extra entries", () => {
  temporary(scratch => {
    const saved = process.env.MAC_RUNNER_HOME;
    try {
      process.env.MAC_RUNNER_HOME = scratch;
      const directory = graphicsHome("arm64");
      mkdirSync(directory, { recursive: true });
      const check = () => nativeGraphics("arm64");
      expect(check).toThrow("graphics directory");
      const entries = graphicsAssets("arm64").map(a => a.file).concat("libLLVM-21.so", "lvp_icd.json");
      for (const name of entries) writeFileSync(join(directory, name), "wrong");
      expect(check).toThrow("SHA-256 mismatch");
      expect(() => setupGraphics("arm64", scratch)).toThrow("SHA-256 mismatch");
      const first = join(directory, entries[0]);
      renameSync(first, join(scratch, "moved"));
      symlinkSync(join(scratch, "moved"), first);
      expect(check).toThrow("graphics file");
      writeFileSync(join(directory, "extra.so"), "extra");
      expect(check).toThrow("graphics directory");
      process.env.MAC_RUNNER_HOME = scratch + ":second";
      expect(check).toThrow("loader path");
    } finally {
      if (saved === undefined) delete process.env.MAC_RUNNER_HOME;
      else process.env.MAC_RUNNER_HOME = saved;
    }
  });
});
