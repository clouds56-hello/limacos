#!/usr/bin/env bun
// End-to-end checks for a full installation on x86_64 Linux. Each entry
// runs through the public CLI. Run one VM at a time and keep every report.
import { strict as assert } from "node:assert";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { chromiumApps, isChromiumApp, releases as desktopReleases } from "../tools/profiles/chromium/releases";
import { typedText } from "../tools/profiles/chromium/interaction";
import { cliTools } from "../tools/profiles/homebrew/bottles";
import { cliTool } from "../tools/profiles/homebrew/profile";
import { totals as orderTotals } from "../tools/profiles/interpreters/checks";
import { interpreters, releases } from "../tools/profiles/interpreters/releases";
import { fileHash } from "../tools/setup/download";
import { diagnostic } from "../tools/core/privacy";
import { root, sha256 } from "../tools/core/runtime";
import type { runTests } from "../tools/testing/test";

type Report = ReturnType<typeof runTests>;
const both = ["--arch", "both"];
const test = (target: string) => ["test", target, "--runtime", "darling", ...both];
const sample = (source: string, recipe: string) => [
  "check", join(root, "examples", source), "--recipe", join(root, "recipes", recipe + ".json"),
  ...(source === "ios-app" ? ["--vm"] : both),
];

const workloads = {
  probe: ["test", "all", "--runtime", "probe", ...both],
  "cli-tools": test("cli-tools"),
  interpreters: test("interpreters"),
  aapt2: test("aapt2"),
  ripgrep: test("ripgrep"),
  ffmpeg: test("ffmpeg"),
  ffprobe: test("ffprobe"),
  metal: test("metal"),
  rust: sample("rust-cli", "count-lines"),
  appkit: sample("rust-app", "color-notes"),
  ios: sample("ios-app", "trail-kit"),
  tauri: sample("tauri-app", "signal-desk"),
  flutter: sample("flutter-app", "orbit-atlas"),
  deephud: test("deephud"),
  butterfly: test("butterfly"),
  vscode: test("vscode"),
  chromium: test("chromium"),
};

type Workload = keyof typeof workloads;

function relative(path: string) {
  assert.ok(path.split("/").every(part => part && part !== "." && part !== ".."), "Invalid report path");
  return path;
}

export function verifyReport(name: Workload, directory: string, report: Report) {
  assert.ok(report.passed && report.host === "x86_64", "Expected a passing x86_64 Linux report");
  assert.ok(report.artifacts && /^run-[A-Za-z0-9]+$/.test(report.artifacts), "Invalid report directory");
  const folder = join(directory, report.artifacts);
  assert.deepEqual(JSON.parse(readFileSync(join(folder, "report.json"), "utf8")), report, "Saved report differs from CLI");
  const probe = name === "probe";
  const group = name === "cli-tools" ? cliTools.map(tool => tool.name)
    : name === "interpreters" ? interpreters : undefined;
  const expected = probe ? ["aapt2:arm64", "aapt2:x86_64", "counter:arm64", "counter:x86_64", "hello:x86_64"]
    : group ? group.flatMap(command => [command + ":arm64", command + ":x86_64"]).sort()
    : name === "ios" ? ["arm64"] : ["arm64", "x86_64"];
  assert.deepEqual(report.results.map(r => probe || group ? r.name + ":" + r.arch : r.arch).sort(), expected);
  const args = workloads[name];
  const project = args[0] === "check";
  const recipe = project ? basename(args[args.indexOf("--recipe") + 1], ".json")
    : name === "deephud" || name === "butterfly" || isChromiumApp(name) ? name : undefined;
  if (project) {
    assert.ok(report.verification, "Missing signature verification");
    assert.deepEqual(report.verification.slices.map(s => s.arch).sort(), expected);
  }
  const jobs = report.results.map(job => {
    assert.equal(job.recipe, recipe, "Unexpected recipe for " + name);
    if (!recipe && !group && !probe) {
      assert.equal(job.name, name === "ripgrep" ? "rg" : name, "Unexpected command for " + name);
    }
    assert.equal(job.runtime, probe ? "probe" : "darling");
    assert.equal(job.status, "passed");
    assert.ok(!job.error && !job.missing.length && job.checks.length);
    assert.equal(Boolean(job.translator), job.arch === "arm64");
    if (!probe) {
      assert.ok(job.managedBuild);
      assert.equal(job.vm, job.arch === "arm64" ? "linux-arm64" : undefined);
      if (name !== "metal") {
        const imports = job.dependencies;
        assert.ok(imports?.systemChecked && imports.resolved > 0, "Missing managed dependency check");
        assert.equal(imports.requiredFailures + imports.unchecked, 0, "Unresolved required import");
        const flutter = name === "butterfly" || name === "flutter";
        const planned = flutter ? ["Metal", "MetalPerformanceShaders", ...(name === "butterfly" ? ["Network"] : [])]
          : isChromiumApp(name) ? ["Accessibility", "AuthenticationServices", "CoreText", "CoreVideo", "MediaPlayer",
            ...(name === "vscode" ? ["CoreServices"] : ["CFNetwork", "CoreGraphics", "CoreMIDI", "LocalAuthenticationEmbeddedUI",
              "UserNotifications", "VideoToolbox"])].sort()
          : name === "ios" ? ["UIKit"] : [];
        assert.deepEqual(imports.plannedOverrides.map(path => basename(path)), planned, "Unexpected framework overrides");
        if (name === "cli-tools") {
          const tool = cliTool(job.name);
          assert.ok(tool && job.cliCommand === tool.name, "Unexpected CLI profile");
          assert.equal(job.inputSha256, tool[job.arch]);
          assert.equal(job.sha256, tool[job.arch]);
          assert.equal(imports.images, 1 + tool.libraries.length, "Unexpected private library set");
          assert.deepEqual(Object.keys(job.outputs), ["results.json"]);
          const other = report.results.find(r => r.name === job.name && r.arch !== job.arch);
          assert.deepEqual(job.outputs, other?.outputs, "CLI results differ across CPUs");
        }
        if (name === "interpreters") {
          const command = interpreters.find(command => command === job.name);
          assert.ok(command && job.cliCommand === command, "Unexpected interpreter profile");
          const pin = releases[command][job.arch];
          assert.equal(job.sha256, pin.executable, "Unexpected interpreter binary");
          assert.equal(job.inputSha256, pin.executable, "Tested a different interpreter");
          assert.deepEqual(job.outputs, { "totals.json": sha256(orderTotals + "\n") }, "Incorrect order totals");
        }
        if (name === "ffmpeg" || name === "ffprobe") {
          assert.equal(job.mediaCommand, name);
          assert.equal(imports.images, 21, "Expected the command, 19 Homebrew libraries and the CoreMedia wrapper");
        }
        if (isChromiumApp(name)) {
          const release = desktopReleases[name];
          assert.equal(job.name, release.title + ".app");
          assert.equal(job.sha256, release[job.arch].executable, "Unexpected desktop executable");
          assert.equal(job.compatibility, name, "Wrong desktop adapter");
          const editor = name === "vscode";
          assert.equal(imports.images, editor ? 6 : 3, "Unexpected linked app images");
          const embedded = editor ? (job.arch === "arm64" ? 38 : 40) : 9;
          assert.equal(imports.embeddedOnly, embedded, "Unexpected embedded app images");
          assert.ok(job.checks.length >= 3, "Missing desktop interaction checks");
          const [before, after] = editor ? ["editor.png", "typed.png"] : ["page.png", "clicked.png"];
          assert.deepEqual(Object.keys(job.outputs).sort(), [before, after, ...(editor ? ["demo.txt"] : [])].sort());
          assert.notEqual(job.outputs[before], job.outputs[after], "The app window never changed");
          if (editor) assert.equal(job.outputs["demo.txt"], sha256(typedText), "Incorrect saved editor text");
        }
        if (flutter) {
          assert.equal(imports.images, name === "butterfly" ? 4 : 2, "Unexpected linked images");
          assert.equal(imports.embeddedOnly, name === "butterfly" ? 5 : 1, "Unexpected extra embedded images");
        }
      }
    }
    if (project) assert.equal(job.sha256, report.verification!.sha256, "Tested a different build");
    const files = Object.entries(job.outputs);
    const base = join(folder, job.arch, relative(job.recipe ?? job.name));
    for (const [file, hash] of files) {
      assert.equal(fileHash(join(base, relative(file))), hash, "Output checksum mismatch");
    }
    return { name: job.name, arch: job.arch, status: job.status, checks: job.checks.length, files: files.length,
      elapsedMs: job.elapsedMs };
  });
  return { passed: true as const, report: report.artifacts + "/report.json", jobs };
}

type Entry = ReturnType<typeof verifyReport> | { passed: false; error: string; report?: string };
type Summary = Partial<Record<Workload, Entry>>;

function totals(summary: Summary, action: string) {
  let jobs = 0, checks = 0, files = 0, failures = 0;
  for (const entry of Object.values(summary)) {
    if (!entry.passed) { failures++; continue; }
    for (const job of entry.jobs) {
      jobs++;
      checks += job.checks;
      files += job.files;
    }
  }
  console.log(jobs + " jobs " + action + ", " + checks + " checks, " + files + " output hashes matched");
  return failures ? 1 : 0;
}

// A recheck reads an existing run without staging packages or booting VMs.
// Never let a partial, failed or duplicated run count as a complete suite.
export function recheckReport(name: Workload, directory: string, entry?: Entry) {
  assert.ok(entry?.passed, "Missing or failed workload " + name);
  assert.match(entry.report, /^run-[a-zA-Z0-9_-]+\/report\.json$/, "Invalid report path");
  const report = JSON.parse(readFileSync(join(directory, entry.report), "utf8"));
  assert.deepEqual(verifyReport(name, directory, report), entry, "Summary differs from " + name + " report");
  return entry.report;
}

function recheck(directory: string, names: readonly Workload[]) {
  const summary: Summary = JSON.parse(readFileSync(join(directory, "summary.json"), "utf8"));
  assert.deepEqual(Object.keys(summary).sort(), [...names].sort(), "Unexpected or missing workloads");
  const paths = new Set<string>();
  for (const name of names) {
    const entry = summary[name];
    if (entry?.report) assert.ok(!paths.has(entry.report), "Repeated report for " + name);
    paths.add(recheckReport(name, directory, entry));
  }
  return totals(summary, "rechecked");
}

function verify(destination: string, names: readonly Workload[]) {
  if (process.platform !== "linux" || process.arch !== "x64") throw new Error("These checks require x86_64 Linux");
  const directory = resolve(destination);
  if (!mkdirSync(directory, { recursive: true, mode: 0o700 })) throw new Error("Choose a new results directory");
  const summary: Summary = {};
  for (const name of names) {
    console.log("Checking " + name);
    let saved: string | undefined;
    try {
      const result = Bun.spawnSync({
        cmd: [process.execPath, join(root, "mac.ts"), ...workloads[name], "--artifacts", directory, "--json"],
        stdin: "ignore", stdout: "pipe", stderr: "pipe",
      });
      if (result.signalCode || !result.stdout.length) throw new Error("Runner stopped without a report");
      const data = JSON.parse(result.stdout.toString());
      if (data.error) throw new Error(data.error);
      if (/^run-[A-Za-z0-9]+$/.test(data.artifacts)) saved = data.artifacts + "/report.json";
      if (result.exitCode !== 0) throw new Error("Runner returned " + result.exitCode);
      const entry = verifyReport(name, directory, data);
      summary[name] = entry;
      console.log("  Passed " + entry.report);
    } catch (error) {
      const message = diagnostic(error instanceof Error ? error.message : String(error));
      summary[name] = { passed: false, error: message, report: saved };
      console.error("  Failed " + (saved ? saved + "  " : "") + message);
    }
    writeFileSync(join(directory, "summary.json"), JSON.stringify(summary, null, 2) + "\n");
  }
  return totals(summary, "passed");
}

if (import.meta.main) {
  try {
    const args = process.argv.slice(2);
    const directory = args.pop();
    if (!directory || directory.startsWith("-") || new Set(args).size !== args.length ||
        args.some(arg => arg !== "--recheck" && arg !== "--chromium-apps")) {
      throw new Error("Expected bun tests/verify.ts [--chromium-apps] [--recheck] <results-directory>");
    }
    // Never infer a smaller suite from an incomplete summary.
    const names = args.includes("--chromium-apps") ? chromiumApps : Object.keys(workloads) as Workload[];
    process.exitCode = args.includes("--recheck") ? recheck(directory, names) : verify(directory, names);
  } catch (error) {
    console.error(diagnostic(error instanceof Error ? error.message : String(error)));
    process.exitCode = 2;
  }
}
