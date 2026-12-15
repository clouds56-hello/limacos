import { expect, test } from "bun:test";
import {
  chmodSync, mkdirSync, readFileSync, statSync, symlinkSync, writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { darlingArchive, discoverDarling, installation, stripPrivilegedModes } from "./darling";
import { cacheAsset, obtain } from "./download";
import { temporary } from "../core/process";
import { sha256 } from "../core/runtime";

test("offline setup checks all bytes and fails closed for absent or corrupted files", () => {
  temporary(dir => {
    const data = Buffer.alloc(1024 * 1024 + 100, 123);
    const asset = { ...darlingArchive("macho"), sha256: sha256(data) };
    const file = join(dir, asset.name);
    expect(() => obtain(asset, dir)).toThrow("Missing");
    writeFileSync(file, data);
    expect(obtain(asset, dir)).toEqual(file);
    data[data.length - 1] ^= 1;
    writeFileSync(file, data);
    expect(() => obtain(asset, dir)).toThrow("SHA-256 mismatch");
    expect(readFileSync(file)).toEqual(data);
    expect(darlingArchive("arm64").sha256).not.toEqual(darlingArchive("x86_64").sha256);
  });
});

test("unpacking drops setuid and setgid bits without following guest symlinks", () => {
  temporary(dir => {
    const tree = join(dir, "installed");
    const external = join(dir, "external");
    const executable = join(tree, "bin", "launcher");
    mkdirSync(join(tree, "bin"), { recursive: true });
    for (const file of [external, executable]) {
      writeFileSync(file, "data");
      chmodSync(file, 0o6755);
    }
    symlinkSync(external, join(tree, "symlink"));
    symlinkSync(tree, join(tree, "cycle"));
    stripPrivilegedModes(tree);
    expect(statSync(executable).mode & 0o7777).toBe(0o755);
    expect(statSync(external).mode & 0o7777).toBe(0o6755);
  });
});

test("offline boot file imports preserve the previous cache after a failed verification", () => {
  temporary(dir => {
    const home = process.env.MAC_RUNNER_HOME;
    try {
      process.env.MAC_RUNNER_HOME = join(dir, "local");
      const asset = { name: "test-kernel", sha256: sha256("original"), url: "unused" };
      const input = join(dir, asset.name);
      writeFileSync(input, "original");
      const file = cacheAsset(asset, dir);
      writeFileSync(input, "damaged");
      expect(() => cacheAsset(asset, dir)).toThrow("mismatch");
      expect(readFileSync(file, "utf8")).toBe("original");
    } finally {
      if (home === undefined) delete process.env.MAC_RUNNER_HOME;
      else process.env.MAC_RUNNER_HOME = home;
    }
  });
});

test("a broken local install cannot silently select a different Darling build", () => {
  temporary(dir => {
    const home = process.env.MAC_RUNNER_HOME;
    const binary = process.env.DARLING_BIN;
    try {
      process.env.MAC_RUNNER_HOME = dir;
      delete process.env.DARLING_BIN;
      mkdirSync(installation("arm64"), { recursive: true });
      expect(discoverDarling("arm64")).toMatchObject({ launcher: null, error: "Incomplete managed Darling runtime for arm64" });
      process.env.DARLING_BIN = join(dir, "absent");
      expect(discoverDarling("arm64").error).toContain("DARLING_BIN");
      process.env.DARLING_BIN = process.execPath;
      expect(discoverDarling("arm64").launcher).toBe(process.execPath);
    } finally {
      if (home === undefined) delete process.env.MAC_RUNNER_HOME;
      else process.env.MAC_RUNNER_HOME = home;
      if (binary === undefined) delete process.env.DARLING_BIN;
      else process.env.DARLING_BIN = binary;
    }
  });
});
