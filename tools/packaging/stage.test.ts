import { expect, test } from "bun:test";
import {
  existsSync, lstatSync, mkdirSync, readFileSync, symlinkSync, unlinkSync, writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { main } from "../../mac";
import type { Health } from "../core/doctor";
import { temporary } from "../core/process";
import { sha256 } from "../core/runtime";
import type { Job } from "../planning/plan";
import { inventory } from "./inventory";
import { stage } from "./stage";

test("inventory records relative files, empty directories and versioned framework links", () => {
  temporary(dir => {
    mkdirSync(join(dir, "Versions/A"), { recursive: true });
    mkdirSync(join(dir, "empty"));
    const content = Buffer.from([0, 255, 10]);
    writeFileSync(join(dir, "Versions/A/Framework"), content);
    writeFileSync(join(dir, "__proto__"), "data");
    symlinkSync("A", join(dir, "Versions/Current"));
    symlinkSync("Versions/Current/Framework", join(dir, "Framework"));
    const files = inventory(dir);
    expect(Object.getPrototypeOf(files)).toBeNull();
    expect(files.__proto__).toBe(sha256("data"));
    expect(files["Versions/A/Framework"]).toBe(sha256(content));
    expect(files["Versions/Current"]).toBe("link:A");
    expect(files.Framework).toBe("link:Versions/Current/Framework");
    expect(files.empty).toBe("directory");
    expect(JSON.stringify(files)).not.toContain(dir);
    expect(Object.keys(files)).toHaveLength(7);
  });
});

test("stage rejects absolute, escaping and dangling links", () => {
  temporary(dir => {
    mkdirSync(join(dir, "app"));
    const outside = join(dir, "file");
    const link = join(dir, "app/link");
    writeFileSync(outside, "");
    for (const target of [outside, "../file", "missing"]) {
      symlinkSync(target, link);
      expect(() => inventory(join(dir, "app"))).toThrow();
      unlinkSync(link);
    }
    writeFileSync(join(dir, "app/new\nline"), "");
    expect(() => inventory(join(dir, "app"))).toThrow("file name");
  });
});

test("stage leaves existing destinations, dangling links and source bundles alone", () => {
  temporary(dir => {
    const file = join(dir, "occupied");
    writeFileSync(file, "original");
    const dangling = join(dir, "dangling");
    symlinkSync("missing", dangling);
    const health = {} as Health;
    for (const path of [file, dir, dangling]) expect(() => stage(path, [], health)).toThrow("new directory");
    expect(lstatSync(dangling).isSymbolicLink()).toBe(true);
    expect(readFileSync(file, "utf8")).toBe("original");
    const app = join(dir, "Test.app");
    mkdirSync(app);
    const name = "Contents/MacOS/Test";
    const job = { target: { file: join(app, name), inventory: { bundleId: "test", main: { name } } } } as Job;
    const alias = join(dir, "alias");
    symlinkSync(app, alias);
    for (const path of [app, alias]) {
      expect(() => stage(join(path, "subdir/staged"), [job], health)).toThrow("outside");
      expect(existsSync(join(app, "subdir"))).toBe(false);
    }
  });
});

test("stage keeps per-run data and build options out of the package", async () => {
  await expect(main(["stage", "aapt2"])).rejects.toThrow("--output");
  const base = ["stage", "aapt2", "--output", "unused"];
  for (const [args, expected] of [
    [["--prefix", "prefix"], "--prefix"], [["--input", "in"], "for run"], [["--collect", "out"], "for run"],
    [["--artifacts", "results"], "--artifacts"], [["--", "version"], "Only run"], [["--bin", "test"], "for build"],
    [["--tauri"], "for build"], [["--cli-only"], "for prepare"],
  ] as const) await expect(main([...base, ...args])).rejects.toThrow(expected);
  await expect(main(["run", "aapt2", "--output", "out"])).rejects.toThrow("--output");
});
