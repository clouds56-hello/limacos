import { expect, test } from "bun:test";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { architectures } from "../tools/core/platform";
import { cliTools } from "../tools/profiles/homebrew/bottles";
import { interpreters, releases } from "../tools/profiles/interpreters/releases";
import { temporary } from "../tools/core/process";
import { sha256 } from "../tools/core/runtime";
import type { runTests } from "../tools/testing/test";
import { recheckReport, verifyReport } from "./verify";

type Report = ReturnType<typeof runTests>;

test("a read-only recheck rejects incomplete suites and leaves saved data untouched", () => {
  temporary(directory => {
    const file = join(directory, "summary.json");
    const original = JSON.stringify({ "cli-tools": { passed: true } });
    writeFileSync(file, original);
    const result = Bun.spawnSync([process.execPath, join(import.meta.dir, "verify.ts"), "--recheck", directory]);
    expect(result.exitCode).toBe(2);
    expect(result.stderr.toString()).toContain("missing workloads");
    expect(readdirSync(directory)).toEqual(["summary.json"]);
    expect(readFileSync(file, "utf8")).toBe(original);
  });
});

test("a CLI report needs every pinned command on both CPUs with matching output and private dependencies", () => {
  temporary(directory => {
    const artifacts = "run-cli";
    const base = join(directory, artifacts);
    const results = cliTools.flatMap(tool => architectures.map(arch => {
      const folder = join(base, arch, tool.name);
      mkdirSync(folder, { recursive: true });
      writeFileSync(join(folder, "results.json"), "[]");
      return {
        name: tool.name, cliCommand: tool.name, arch, runtime: "darling", managedBuild: "build",
        sha256: tool[arch], inputSha256: tool[arch], translator: arch === "arm64" ? "qemu" : null,
        vm: arch === "arm64" ? "linux-arm64" : undefined,
        dependencies: { systemChecked: true, resolved: 3, requiredFailures: 0, unchecked: 0,
          plannedOverrides: [], images: 1 + tool.libraries.length },
        outputs: { "results.json": sha256("[]") }, status: "passed", checks: ["Compared"], missing: [], elapsedMs: 1,
      };
    }));
    const verify = (jobs: unknown[]) => {
      const json = JSON.stringify({ host: "x86_64", passed: true, artifacts, results: jobs });
      writeFileSync(join(base, "report.json"), json);
      return verifyReport("cli-tools", directory, JSON.parse(json) as Report);
    };
    const entry = verify(results);
    expect(entry.jobs).toHaveLength(2 * cliTools.length);
    expect(recheckReport("cli-tools", directory, entry)).toBe("run-cli/report.json");
    expect(() => recheckReport("cli-tools", directory, { passed: false, error: "stopped" })).toThrow("failed");
    expect(() => recheckReport("cli-tools", directory, { ...entry, report: "../report.json" })).toThrow("path");
    expect(() => recheckReport("cli-tools", directory, { ...entry, jobs: entry.jobs.slice(1) })).toThrow("Summary");
    const [first, ...rest] = results;
    expect(() => verify(rest)).toThrow();
    expect(() => verify([rest[0], ...rest])).toThrow();
    expect(() => verify([{ ...first, sha256: rest[0].sha256 }, ...rest])).toThrow();
    expect(() => verify([{ ...first, dependencies: { ...first.dependencies, images: 0 } }, ...rest]))
      .toThrow("private library");
    expect(() => verify([{ ...first, outputs: { "results.json": sha256("changed") } }, ...rest]))
      .toThrow("across CPUs");
  });
});

test("interpreter evidence requires four pinned binaries and the same correct UTF-8 report", () => {
  temporary(directory => {
    const artifacts = "run-interpreters";
    const base = join(directory, artifacts);
    const totals = '[["café",4],["pear",10],["茶",8]]\n';
    const results = interpreters.flatMap(name => architectures.map(arch => {
      const folder = join(base, arch, name);
      mkdirSync(folder, { recursive: true });
      writeFileSync(join(folder, "totals.json"), totals);
      const hash = releases[name][arch].executable;
      return {
        name, cliCommand: name, arch, runtime: "darling", managedBuild: "build", sha256: hash, inputSha256: hash,
        translator: arch === "arm64" ? "qemu" : null, vm: arch === "arm64" ? "linux-arm64" : undefined,
        dependencies: { systemChecked: true, resolved: 2, requiredFailures: 0, unchecked: 0, plannedOverrides: [] },
        outputs: { "totals.json": sha256(totals) }, status: "passed", checks: ["Compared"], missing: [], elapsedMs: 1,
      };
    }));
    const verify = (jobs: unknown[]) => {
      const json = JSON.stringify({ host: "x86_64", artifacts, passed: true, results: jobs });
      writeFileSync(join(base, "report.json"), json);
      return verifyReport("interpreters", directory, JSON.parse(json) as Report);
    };
    expect(verify(results).jobs).toHaveLength(4);
    const [first, ...rest] = results;
    expect(() => verify(rest)).toThrow();
    expect(() => verify([{ ...first, cliCommand: "other" }, ...rest])).toThrow("profile");
    expect(() => verify([{ ...first, inputSha256: rest[0].sha256 }, ...rest])).toThrow("different interpreter");
    expect(() => verify([{ ...first, outputs: {} }, ...rest])).toThrow("order totals");
    writeFileSync(join(base, first.arch, first.name, "totals.json"), "[]\n");
    expect(() => verify(results)).toThrow("checksum");
  });
});

test("verification requires the requested CPUs, the same signed build and matching saved evidence", () => {
  temporary(directory => {
    const file = "one.png";
    const hash = sha256("pixels");
    const report = {
      passed: true, host: "x86_64", artifacts: "run-123",
      verification: { sha256: hash, slices: [{ arch: "arm64" }, { arch: "x86_64" }] },
      results: ["arm64", "x86_64"].map(arch => ({
        arch, runtime: "darling", managedBuild: "build", translator: arch === "arm64" ? "qemu" : null,
        vm: arch === "arm64" ? "linux-arm64" : undefined, name: "Color Notes.app", recipe: "color-notes",
        dependencies: { systemChecked: true, resolved: 4, requiredFailures: 0, unchecked: 0, plannedOverrides: [] },
        status: "passed", missing: [], checks: ["Rendered"], outputs: { [file]: hash }, sha256: hash, elapsedMs: 1,
      })),
    };
    const base = join(directory, report.artifacts);
    for (const job of report.results) {
      const dir = join(base, job.arch, job.recipe);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, file), "pixels");
    }
    const verify = (data: unknown) => {
      const json = JSON.stringify(data);
      writeFileSync(join(base, "report.json"), json);
      return verifyReport("appkit", directory, JSON.parse(json) as Report);
    };
    expect(verify(report).jobs.map(job => job.files)).toEqual([1, 1]);
    const [arm, intel] = report.results;
    expect(() => verify({ ...report, results: [{ ...arm, recipe: "other" }, intel] })).toThrow("recipe");
    expect(() => verify({ ...report, results: [arm] })).toThrow();
    expect(() => verify({ ...report, results: [intel, intel] })).toThrow();
    expect(() => verify({ ...report, results: [{ ...arm, translator: null }, intel] })).toThrow();
    expect(() => verify({ ...report, results: [{ ...arm, dependencies: undefined }, intel] })).toThrow("dependency");
    const broken = { ...arm, dependencies: { ...arm.dependencies, requiredFailures: 1 } };
    expect(() => verify({ ...report, results: [broken, intel] })).toThrow("import");
    const override = { ...arm, dependencies: { ...arm.dependencies, plannedOverrides: ["override/UIKit.framework/UIKit"] } };
    expect(() => verify({ ...report, results: [override, intel] })).toThrow("framework");
    expect(() => verify({ ...report, verification: undefined })).toThrow("signature");
    expect(() => verify({ ...report, results: [{ ...arm, sha256: sha256("different") }, intel] })).toThrow("build");
    expect(() => verify({ ...report, results: [{ ...arm, outputs: { "../outside": hash } }, intel] })).toThrow("path");
    writeFileSync(join(base, arm.arch, arm.recipe, file), "changed");
    expect(() => verify(report)).toThrow("checksum");
    expect(() => verifyReport("appkit", directory, { ...report, artifacts: "../run-123" } as unknown as Report))
      .toThrow("directory");
  });
});
