import { expect, test } from "bun:test";
import {
  existsSync, mkdirSync, readFileSync, readdirSync, statSync, symlinkSync, truncateSync, writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { main } from "../../mac";
import { checkCollectedNames, copyGuestInputs, saveGuestFiles } from "./files";
import { execute } from "../packaging/launch";
import type { Plan } from "../profiles/plan";
import { temporary } from "../core/process";

test("guest snapshots keep filenames and binary data without sharing changes or executable modes", () => {
  temporary(dir => {
    const source = join(dir, "source");
    const staged = join(dir, "staged");
    mkdirSync(join(source, "empty"), { recursive: true });
    mkdirSync(join(source, "notes"));
    mkdirSync(staged);
    const name = "notes/三 行.txt";
    const contents = Buffer.from([0, 10, 13, 0xff]);
    writeFileSync(join(source, name), contents, { mode: 0o755 });
    writeFileSync(join(source, ".ignore"), "");
    copyGuestInputs(source, staged);
    expect(readdirSync(staged).sort()).toEqual([".ignore", "empty", "notes"]);
    expect(readdirSync(join(staged, "empty"))).toEqual([]);
    expect(readFileSync(join(staged, name))).toEqual(contents);
    expect(statSync(join(staged, name)).mode & 0o777).toBe(0o600);
    writeFileSync(join(staged, name), "modified");
    expect(readFileSync(join(source, name))).toEqual(contents);
  });
});

test("guest inputs reject links, special files, excessive nesting and oversized trees", () => {
  temporary(dir => {
    const staged = join(dir, "stage");
    mkdirSync(staged);
    const file = join(dir, "data");
    writeFileSync(file, "private");
    expect(() => copyGuestInputs(file, staged)).toThrow("directory");
    expect(() => copyGuestInputs("", staged)).toThrow("directory");
    expect(() => copyGuestInputs(staged, staged)).toThrow("separate");
    for (const kind of ["file", "dir", "pipe", "large", "deep"]) {
      const source = join(dir, kind);
      mkdirSync(source);
      const child = join(source, "child");
      if (kind === "file") symlinkSync(file, child);
      if (kind === "dir") symlinkSync(staged, child);
      if (kind === "pipe") expect(Bun.spawnSync(["mkfifo", child]).exitCode).toBe(0);
      if (kind === "large") {
        writeFileSync(child, "");
        truncateSync(child, 64 * 1024 * 1024 + 1);
      }
      if (kind === "deep") mkdirSync(join(child, "d/".repeat(32)), { recursive: true });
      expect(() => copyGuestInputs(source, staged)).toThrow(kind === "deep" ? "levels" : kind === "large" ? "64 MiB" : "regular");
      if (kind === "dir") expect(() => copyGuestInputs(child, staged)).toThrow("directory");
    }
  });
});

test("the guest output manifest has unambiguous bounded relative names", () => {
  checkCollectedNames(["out/一 行", "results.zip", "a".repeat(254)]);
  for (const name of ["", "/", "/absolute", "x/", ".", "..", "x/..", "a//b", "./x", "D:/x", "x\\y",
    "a\nb", "x\r", "x\0", "a\t", "a".repeat(255), "界".repeat(85)]) {
    expect(() => checkCollectedNames([name])).toThrow("relative");
  }
  for (const names of [["a", "a"], ["a", "a/b"], ["a/b", "a"]]) {
    expect(() => checkCollectedNames(names)).toThrow("Conflicting");
  }
  expect(() => checkCollectedNames(Array.from({ length: 33 }, (_, i) => "out" + i))).toThrow("32");
});

test("guest files are saved only to new private directories after a complete transfer", () => {
  temporary(dir => {
    const target = join(dir, "artifacts");
    const contents = Buffer.from([0, 0xff, 10]);
    const names = ["out/二.bin", "empty"];
    expect(() => saveGuestFiles(target, names, [contents])).toThrow();
    expect(() => saveGuestFiles(target, ["a"], [Buffer.alloc(65537)])).toThrow();
    expect(() => saveGuestFiles(target, ["../escape"], [contents])).toThrow();
    expect(existsSync(target)).toBe(false);
    const first = saveGuestFiles(target, names, [contents, Buffer.alloc(0)]);
    const second = saveGuestFiles(target, ["out/二.bin"], [Buffer.alloc(65536)]);
    expect(first).toMatch(/^run-[A-Za-z0-9]+$/);
    expect(first).not.toBe(second);
    expect(statSync(join(target, first)).mode & 0o777).toBe(0o700);
    expect(readFileSync(join(target, first, names[0]))).toEqual(contents);
    expect(readFileSync(join(target, first, names[1])).length).toBe(0);
    expect(statSync(join(target, second, names[0])).size).toBe(65536);
  });
});

test("file transfer flags never start a native, desktop or Metal job", async () => {
  for (const plan of [{}, { vm: "linux-arm64", viewer: "App" }, { vm: "linux-arm64", metal: true }]) {
    expect(() => execute(plan as Plan, [], [], { input: "files" })).toThrow("ARM64 CLI");
  }
  const vm = { vm: "linux-arm64" } as Plan;
  for (const files of [{ collect: ["a"] }, { artifacts: "out" }, { artifacts: "", collect: ["a"] }]) {
    expect(() => execute(vm, [], [], files)).toThrow("--artifacts");
  }
  expect(() => execute(vm, [], [], { collect: ["../a"], artifacts: "out" })).toThrow("relative");
  await expect(main(["test", "--input", "dir"])).rejects.toThrow("for run");
  await expect(main(["plan", "--collect", "file"])).rejects.toThrow("for run");
});
