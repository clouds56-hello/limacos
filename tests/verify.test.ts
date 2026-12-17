import { expect, test } from "bun:test";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { architectures } from "../tools/core/platform";
import { extensionProject } from "../tools/profiles/chromium/interaction";
import { chromiumApps, type ChromiumApp, releases as desktopReleases } from "../tools/profiles/chromium/releases";
import { chromiumFrameworks } from "../tools/packaging/chromium";
import { cliTools } from "../tools/profiles/homebrew/bottles";
import { interpreters, releases } from "../tools/profiles/interpreters/releases";
import { temporary } from "../tools/core/process";
import { sha256 } from "../tools/core/runtime";
import type { runTests } from "../tools/testing/test";
import { recheckReport, verifyReport } from "./verify";
import { prepareExtension } from "./vscode-extension";

type Report = ReturnType<typeof runTests>;

test("the VS Code extension check starts with fresh input even after a successful save", () => {
  temporary(dir => {
    const saved = prepareExtension(dir);
    const project = join(dir, extensionProject);
    const manifest = JSON.parse(readFileSync(join(project, "package.json"), "utf8"));
    expect(manifest.publisher + "." + manifest.name).toBe("runner.sample");
    expect(manifest.engines.vscode).toBe("^" + desktopReleases.vscode.version);
    expect(readFileSync(join(project, manifest.main), "utf8")).toContain(manifest.contributes.commands[0].command);
    writeFileSync(saved, "darwin arm64 " + desktopReleases.vscode.version + " 42");
    expect(readFileSync(prepareExtension(dir), "utf8")).toBe("pending");
    expect(readdirSync(project).sort()).toEqual(["extension.js", "package.json", "result.txt", "suite.js"]);
  });
});

function desktopFixture(directory: string, app: ChromiumApp) {
  const artifacts = "run-" + app;
  const release = desktopReleases[app];
  const names = app === "vscode" ? ["editor.png", "typed.png"] : ["page.png", "clicked.png"];
  const results = architectures.map(arch => {
    const folder = join(directory, artifacts, arch, app);
    mkdirSync(folder, { recursive: true });
    const outputs: Record<string, string> = {};
    for (const name of names) {
      const image = readFileSync(join(import.meta.dir, "evidence", app, name));
      writeFileSync(join(folder, name), image);
      outputs[name] = sha256(image);
    }
    if (app === "vscode") {
      writeFileSync(join(folder, "demo.txt"), "hello from macos 42");
      outputs["demo.txt"] = sha256("hello from macos 42");
    }
    return {
      name: release.title + ".app", arch, runtime: "darling", recipe: app, compatibility: app,
      managedBuild: "build", sha256: release[arch].executable, translator: arch === "arm64" ? "qemu" : null,
      vm: arch === "arm64" ? "linux-arm64" : undefined,
      dependencies: {
        systemChecked: true, resolved: 4, requiredFailures: 0, unchecked: 0,
        plannedOverrides: chromiumFrameworks(app).filter(path => path.includes("Versions/A")).sort(),
        images: app === "vscode" ? 6 : 3,
        embeddedOnly: app === "vscode" ? (arch === "arm64" ? 38 : 40) : 9,
      },
      outputs, status: "passed", checks: ["Opened", "Interacted", "Quit"], missing: [], elapsedMs: 1,
    };
  });
  const check = (jobs: unknown[]) => {
    const json = JSON.stringify({ artifacts, host: "x86_64", passed: true, results: jobs });
    writeFileSync(join(directory, artifacts, "report.json"), json);
    return verifyReport(app, directory, JSON.parse(json) as Report);
  };
  return { check, names, results };
}

test("desktop reports need both pinned apps, real frame transitions and the saved editor file", () => {
  for (const app of chromiumApps) temporary(directory => {
    const { check, names, results } = desktopFixture(directory, app);
    expect(check(results).jobs).toHaveLength(2);
    const [first, last] = results;
    expect(() => check([first])).toThrow();
    expect(() => check([first, { ...last, sha256: first.sha256 }])).toThrow("executable");
    const incomplete = { ...last.dependencies, embeddedOnly: 0 };
    expect(() => check([first, { ...last, dependencies: incomplete }])).toThrow("embedded app images");
    expect(() => check([first, { ...last, checks: ["Opened"] }])).toThrow("interaction checks");
    expect(() => check([first, { ...last, outputs: {} }])).toThrow();
    const unchanged = { ...last.outputs, [names[1]]: last.outputs[names[0]] };
    expect(() => check([first, { ...last, outputs: unchanged }])).toThrow("never changed");
    if (app === "vscode") {
      const different = { ...last.outputs, "demo.txt": sha256("hello") };
      expect(() => check([first, { ...last, outputs: different }])).toThrow("saved editor text");
    }
  });
});

test("the four app jobs can be rechecked together only when explicitly requested", () => {
  temporary(directory => {
    const run = (...flags: string[]) => Bun.spawnSync([
      process.execPath, join(import.meta.dir, "verify.ts"), "--recheck", ...flags, directory,
    ]);
    const summary = join(directory, "summary.json");
    const editor = desktopFixture(directory, "vscode");
    const vscode = editor.check(editor.results);
    writeFileSync(summary, JSON.stringify({ vscode }));
    expect(run("--chromium-apps").exitCode).toBe(2);

    const browser = desktopFixture(directory, "chromium");
    const chromium = browser.check(browser.results);
    const original = JSON.stringify({ vscode, chromium });
    writeFileSync(summary, original);
    const pair = run("--chromium-apps");
    expect(pair.exitCode).toBe(0);
    expect(pair.stdout.toString()).toContain("4 jobs rechecked, 12 checks, 10 output hashes matched");
    expect(run().exitCode).toBe(2);
    expect(run("--chromium-apps", "--chromium-apps").exitCode).toBe(2);
    expect(readFileSync(summary, "utf8")).toBe(original);

    writeFileSync(join(directory, "run-vscode", "arm64", "vscode", "demo.txt"), "changed");
    const modified = run("--chromium-apps");
    expect(modified.exitCode).toBe(2);
    expect(modified.stderr.toString()).toContain("Output checksum mismatch");
  });
});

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
