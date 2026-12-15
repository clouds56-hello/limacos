import { expect, test } from "bun:test";
import { mkdirSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { graphicsAssets, graphicsHome, setupGraphics, softwareMetal } from "./graphics";
import { temporary } from "./process";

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
      const check = () => softwareMetal("arm64", scratch, "test");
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
