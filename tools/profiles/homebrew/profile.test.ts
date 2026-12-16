import { expect, test } from "bun:test";
import { mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { main } from "../../../mac";
import { architectures } from "../../core/platform";
import { evidence, temporary } from "../../core/process";
import { sha256 } from "../../core/runtime";
import { cliBottles, cliLibraryPins, cliTools } from "./bottles";
import { bottleAsset, bottleImports } from "../../setup/homebrew";
import { verifyCliTool } from "./checks";
import { matchCommand } from "../registry";
import { cliLibraries, cliRelease, cliTool, toolBottles } from "./profile";

test("the tool group rejects single-program operations before inspecting any installation", async () => {
  await expect(main(["run", "cli-tools", "--", "--help"])).rejects.toThrow("one CLI name");
  await expect(main(["stage", "cli-tools", "--output", "unused"])).rejects.toThrow("one CLI name");
  for (const mode of ["test", "plan", "deps"]) {
    await expect(main([mode, "cli-tools", "--recipe", "unused"])).rejects.toThrow("one target");
  }
});

test("every CLI has distinct CPU pins, a primary formula and exactly its private dependencies", () => {
  const archives = cliBottles.flatMap(b => architectures.map(arch => bottleAsset(b, arch)));
  expect(new Set(archives.map(a => a.name)).size).toBe(62);
  expect(new Set(archives.map(a => a.sha256)).size).toBe(62);
  expect(new Set(cliTools.map(t => t.name)).size).toBe(28);
  expect(new Set(bottleImports(cliBottles).values())).toEqual(new Set(Object.keys(cliLibraryPins)));
  const hashes = new Set<string>();
  const used = new Set<string>();
  for (const tool of cliTools) {
    const bottles = toolBottles(tool);
    for (const bottle of bottles) used.add(bottle.formula);
    expect(bottles.filter(b => b.formula === tool.formula)).toHaveLength(1);
    expect(cliRelease(tool.name)).toBeTruthy();
    expect([...new Set(bottleImports(bottles).values())].sort()).toEqual([...tool.libraries]);
    for (const arch of architectures) {
      expect(matchCommand(tool[arch], arch)?.name).toBe(tool.name);
      expect(matchCommand(tool[arch], arch === "arm64" ? "x86_64" : "arm64")).toBeUndefined();
      hashes.add(tool[arch]);
      for (const file of tool.libraries) hashes.add(cliLibraryPins[file][arch]);
    }
  }
  expect(used).toEqual(new Set(cliBottles.map(b => b.formula)));
  expect(hashes.size).toBe(84);
  for (const hash of hashes) expect(hash).toMatch(/^[a-f0-9]{64}$/);
  expect(matchCommand(sha256("jq"), "arm64")).toBeUndefined();
  expect(cliTool("cli-tools")).toBeUndefined();
  expect(toolBottles(cliTool("lz4")!)[0].libraries).toEqual([]);
  expect(toolBottles(cliTool("zstd")!).map(b => b.formula)).toEqual(["lz4", "xz", "zstd"]);
});

test("private libraries reject missing files, symlinks and modified bytes", () => {
  temporary(dir => {
    const read = () => cliLibraries(join(dir, "jq"), "jq", "arm64");
    expect(read).toThrow("Missing");
    mkdirSync(join(dir, "lib"));
    writeFileSync(join(dir, "other"), "changed");
    symlinkSync("../other", join(dir, "lib/libjq.1.dylib"));
    expect(read).toThrow("invalid");
    expect(cliLibraries(join(dir, "fd"), "fd", "x86_64")).toBeUndefined();
  });
  temporary(dir => {
    const read = () => cliLibraries(join(dir, "jq"), "jq", "x86_64");
    mkdirSync(join(dir, "lib"));
    writeFileSync(join(dir, "lib/libjq.1.dylib"), "changed");
    expect(read).toThrow("SHA-256");
  });
  temporary(dir => {
    symlinkSync(".", join(dir, "lib"));
    writeFileSync(join(dir, "libjq.1.dylib"), "changed");
    expect(() => cliLibraries(join(dir, "jq"), "jq", "arm64")).toThrow("invalid");
  });
});

test("the CLI verifier checks exact bytes, diagnostics and exit codes without saving local paths", () => {
  const result = (status: number, stdout: string, stderr = "") =>
    ({ status, stdout: Buffer.from(stdout), stderr: Buffer.from(stderr) });
  const ok = result(0, "9\n");
  const bad = result(5, "", "private-source: parse error");
  const check = (...cases: ReturnType<typeof result>[]) => verifyCliTool("jq", () => cases, evidence());
  expect(() => check(ok)).toThrow("Missing");
  expect(() => check(result(0, "9"), bad)).toThrow("output differs");
  expect(() => check(result(0, "9\n", "warning"), bad)).toThrow("diagnostics");
  expect(() => check(ok, result(1, "", "parse error"))).toThrow("expected 5");
  expect(() => check(ok, result(5, "", "unrelated"))).toThrow("parse error");
  temporary(dir => {
    const report = evidence();
    verifyCliTool("jq", (cwd, cases) => {
      expect(cases.length).toBe(2);
      expect(readdirSync(cwd).sort()).toEqual(["bad.json", "rows.json"]);
      return [ok, bad];
    }, report, dir);
    const file = readFileSync(join(dir, "results.json"));
    expect(file.toString()).not.toContain("private-source");
    expect(report.outputs["results.json"]).toBe(sha256(file));
  });
});

test("a compressor must recover the entire original file and reject plain text", () => {
  const result = (stdout: Buffer, status = 0, message = "") => ({ stdout, status, stderr: Buffer.from(message) });
  const check = (drop: number) => verifyCliTool("zstd", (dir, cases) => {
    expect(cases.length).toBe(3);
    const input = readFileSync(join(dir, "sample.txt"));
    return [result(Buffer.alloc(0)), result(input.subarray(drop)), result(Buffer.alloc(0), 1, "unsupported format")];
  }, evidence());
  expect(() => check(1)).toThrow("output differs");
  expect(() => check(0)).not.toThrow();
});
