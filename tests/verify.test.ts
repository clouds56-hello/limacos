import { expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { temporary } from "../tools/core/process";
import { sha256 } from "../tools/core/runtime";
import type { runTests } from "../tools/testing/test";
import { verifyReport } from "./verify";

type Report = ReturnType<typeof runTests>;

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
