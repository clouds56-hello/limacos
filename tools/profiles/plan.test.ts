import { expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Health } from "../core/doctor";
import { architectures, chooseArch, type Arch } from "../core/platform";
import { plan, resolveTarget, type Target } from "./plan";
import { cliTool } from "./homebrew/profile";
import { macAaptHash } from "../build/probe";
import { checkRecipe, readRecipe } from "./recipe";
import { capture, evidence, temporary } from "../core/process";
import { runTests } from "../testing/test";

function mockHost(host: Arch): Health {
  return {
    host,
    platforms: architectures.map(arch => ({
      arch, native: host === arch, target: arch,
      translator: arch === host ? null : "qemu-" + arch, sysroot: null, linker: "cc",
      linkerKey: "cc", vendor: null, prepared: undefined, missing: [],
    })),
    tools: { rust: "", bun: Bun.version, darling: "darling", qemu: [] },
    missing: { aapt2: [], counter: [], inspect: [], hello: [], darling: [], launcher: [] },
  };
}

test("native-first routing on either host with an explicit override", async () => {
  const target = await resolveTarget("aapt2");
  for (const host of architectures) {
    const health = mockHost(host);
    expect(chooseArch("auto", target.archs, host)).toEqual([host]);
    expect(chooseArch("both", target.archs, host)).toEqual(["arm64", "x86_64"]);
    for (const arch of architectures) {
      const route = plan(target, arch, health, "test");
      expect(route.missing).toEqual([]);
      expect(route.translator).toBe(host === arch ? null : "qemu-" + arch);
    }
  }
  expect(chooseArch("auto", ["arm64"], "x86_64")).toEqual(["arm64"]);
  expect(() => chooseArch("arm64e", ["arm64"])).toThrow("--arch");
});

test("a missing host launcher blocks stage and run without disabling direct probe diagnostics", async () => {
  const host = mockHost("x86_64");
  host.missing.launcher.push("launcher unavailable");
  const target = await resolveTarget("aapt2");
  for (const mode of ["plan", "run", "stage"] as const) {
    expect(plan(target, "x86_64", host, mode).missing).toEqual(["launcher unavailable"]);
  }
  expect(plan(target, "x86_64", host, "test").missing).toEqual([]);
  expect(plan(target, "x86_64", host, "test", { runtime: "darling" }).missing).toEqual(["launcher unavailable"]);
});

test("a missing translator blocks the requested architecture without retrying another", async () => {
  const host = mockHost("x86_64");
  host.platforms[0].missing.push("qemu-aarch64");
  host.platforms[0].translator = null;
  const target = await resolveTarget("aapt2");
  const route = plan(target, "arm64", host, "test");
  const report = runTests([{ target, plan: route }], host);
  expect(report.passed).toBe(false);
  expect(report.results).toHaveLength(1);
  expect(report.results[0]).toMatchObject({ status: "blocked", arch: "arm64", missing: ["qemu-aarch64"] });
  expect(plan(target, "x86_64", host, "test").missing).toEqual([]);
});

test("Metal requires a managed runtime and its own checks", async () => {
  const host = mockHost("x86_64");
  const metal = await resolveTarget("metal");
  const native = plan(metal, "x86_64", host, "test");
  expect(native).toMatchObject({ runtime: "darling", metal: true });
  expect(native.missing.join()).toContain("setup metal");
  const other = plan(metal, "arm64", host, "test", { vm: true });
  expect(other.vm).toBeUndefined();
  expect(other.missing.join()).toContain("No verified Darling translator");
  const overrides = plan(metal, "x86_64", host, "test", { recipe: { id: "other" }, runtime: "probe" });
  expect(overrides.missing.join()).toContain("own checks");
});

test("text fixtures and exact output checks use byte equality in native and batched recipes", () => {
  temporary(dir => {
    const file = join(dir, "test.json");
    const input = "one\ntwo\n第三行";
    const test = {
      id: "text", inputs: { "sub/notes file.txt": input },
      checks: [{ name: "text", args: ["-e", "require('node:fs').writeSync(1, await Bun.file(process.argv[1]).text())",
        "sub/notes file.txt"], exit: 0, stdoutEquals: input, stderrEquals: "" }],
    };
    writeFileSync(file, JSON.stringify(test));
    const recipe = readRecipe(file);
    const native = evidence();
    checkRecipe(recipe, { cmd: [process.execPath], env: {} }, native);
    const batch = evidence();
    checkRecipe(recipe, (cwd, cases, timeouts) => {
      expect(cases).toEqual([test.checks[0].args]);
      expect(timeouts).toEqual([15000]);
      return [{ status: 0, stdout: readFileSync(join(cwd, "sub/notes file.txt")), stderr: Buffer.alloc(0) }];
    }, batch);
    expect(batch.outputs).toEqual(native.outputs);
    expect(() => checkRecipe(recipe, () => [
      { status: 0, stdout: Buffer.from(input + "\n"), stderr: Buffer.alloc(0) },
    ], evidence())).toThrow("stdout mismatch");
    expect(() => checkRecipe(recipe, () => [], evidence())).toThrow("Missing recipe results");
    for (const name of ["", "..", "../escape", "a/../b", "a//b", "a/", "/input", "a\\b", "D:/input", "bad\0name"]) {
      writeFileSync(file, JSON.stringify({ ...test, inputs: { [name]: input } }));
      expect(() => readRecipe(file)).toThrow("relative input");
    }
  });
});

test("the legacy Intel suite is never routed to an arm64 runner", async () => {
  const target = await resolveTarget("hello");
  expect(plan(target, "arm64", mockHost("arm64"), "test").missing).toContain("No arm64 slice in hello");
});

test("unreviewed Darwin binaries stay off the probe and cannot inherit its QEMU support", () => {
  const host = mockHost("x86_64");
  const app = { name: "foreign", archs: ["arm64"], sha256: "1".repeat(64) };
  expect(plan(app, "arm64", host, "run").runtime).toBe("darling");
  expect(plan(app, "arm64", host, "run").missing.join()).toContain("No verified Darling translator");
  expect(plan(app, "arm64", host, "run", { runtime: "probe" }).missing.join()).toContain("pinned");
  expect(plan({ ...app, sha256: macAaptHash }, "arm64", host, "run").runtime).toBe("probe");
});

test("a CPU match alone cannot qualify an iOS simulator image for macOS", () => {
  const info = { main: { slices: [{ arch: "arm64", platform: "iOS Simulator", entry: "LC_MAIN" }] }, embedded: [] };
  const target = { name: "mobile", archs: ["arm64"], inventory: info } as Target;
  expect(plan(target, "arm64", mockHost("arm64"), "run").missing.join()).toContain("iOS Simulator");
});

test("device builds require the UIKit recipe, a verified flat bundle and the correct platform", () => {
  const slice = { arch: "arm64", platform: "iOS", entry: "LC_MAIN" as const, minOS: "14.0", sdk: "14.0",
    chainedFixups: false, signatureCommand: true, objcSections: true, swiftSections: false, undefinedSymbols: 23,
    dylibs: ["UIKit", "Foundation"].map(name => ({ cmd: "LC_LOAD_DYLIB", name })), rpaths: [] };
  const inventory = { main: { name: "trail_kit", sha256: "0".repeat(64), slices: [slice] },
    embedded: [], flat: true, bundleId: "org.example.trail-kit", version: "0.1.0" };
  const target: Target = { name: "mobile", archs: ["arm64"], inventory };
  const host = mockHost("arm64");
  const recipe = readRecipe(join(import.meta.dir, "../../recipes/trail-kit.json"));
  expect(plan(target, "arm64", host, "run").missing.join()).toContain("UIKit window recipe");
  expect(plan(target, "arm64", host, "test", { recipe }).missing.join()).toContain("verified app");
  slice.platform = "iOS Simulator";
  expect(plan(target, "arm64", host, "test", { recipe }).missing.join()).toContain("iOS Simulator runtime");
  slice.platform = "macOS";
  slice.dylibs = [{ cmd: "LC_LOAD_DYLIB", name: "AppKit" }];
  const errors = plan(target, "arm64", host, "test", { recipe }).missing.join();
  expect(errors).toContain("iOS device app");
  expect(errors).toContain("UIKit and Foundation");
});

test("the whole-system Darling guest is independent of user-mode QEMU and the native launcher", async () => {
  const host = mockHost("x86_64");
  host.tools.darling = null;
  host.platforms[0].missing.push("qemu-aarch64");
  host.armGuest = {
    emulator: "qemu-system-aarch64", compiler: "gcc", libraries: [], kernel: "linux", initrd: "initrd",
    runtime: { build: "vm-test", arch: "arm64", sha256: "a".repeat(64), launcher: "darling",
      system: "system", frameworks: [] }, missing: [],
  };
  const target = await resolveTarget("aapt2");
  const options = { runtime: "darling" } as const;
  const graphics = plan(await resolveTarget("metal"), "arm64", host, "test", { vm: true });
  expect(graphics).toMatchObject({ vm: "linux-arm64", managedBuild: "vm-test", metal: true });
  expect(graphics.notes.join()).not.toContain("version");
  const route = plan(target, "arm64", host, "test", options);
  expect(route).toMatchObject({
    translator: "qemu-system-aarch64", vm: "linux-arm64", managedBuild: "vm-test", missing: [],
  });
  expect(route.prefix).toBeUndefined();
  expect(plan(target, "arm64", host, "run", { ...options, prefix: "local" }).missing.join()).toContain("disposable");
  const cli = {
    name: "custom", file: "custom", archs: ["arm64"], sha256: "b".repeat(64),
    inventory: { main: { slices: [{ arch: "arm64", platform: "macOS", entry: "LC_MAIN" }] }, embedded: [] },
  } as Target;
  expect(plan(cli, "arm64", host, "run").missing.join()).toContain("No verified Darling translator");
  expect(plan(cli, "arm64", host, "run", { vm: true })).toMatchObject({ missing: [], standaloneVm: true });
  expect(plan(cli, "arm64", host, "test", { vm: true }).missing.join()).toContain("automated checks");
  const fd = cliTool("fd")!;
  const known = { ...cli, sha256: fd.arm64 };
  expect(plan(known, "arm64", host, "test")).toMatchObject({
    cliCommand: "fd", vm: "linux-arm64", managedBuild: "vm-test", missing: [],
  });
  expect(plan({ ...cli, name: "fd" }, "arm64", host, "run").vm).toBeUndefined();
  const native = { ...cli, name: "fd", file: "fd", archs: ["x86_64"], sha256: fd.x86_64, inventory: undefined };
  const intel = mockHost("x86_64");
  expect(plan(native, "x86_64", intel, "test").prefix).toBeUndefined();
  expect(plan(native, "x86_64", intel, "test", { prefix: "chosen" }).prefix).toEndWith("chosen");
  const recipe = { id: "custom-fd", checks: [{ name: "Help", args: ["--help"], exit: 0 }] };
  expect(plan(native, "x86_64", intel, "test", { recipe }).prefix).toBeUndefined();
  expect(plan(native, "x86_64", intel, "test", { recipe, prefix: "chosen" }).prefix).toEndWith("chosen");
  expect(plan(native, "x86_64", intel, "run", { recipe }).prefix).toBeDefined();
  expect(plan(native, "x86_64", intel, "run").prefix).toBeDefined();
  const bundle = { ...cli, inventory: { ...cli.inventory!, bundleId: "example.test" } };
  expect(plan(bundle, "arm64", host, "run", { vm: true }).missing.join()).toContain("standalone");
  const hud = readRecipe(join(import.meta.dir, "../../recipes/deephud.json"));
  const sha256 = "a0ce867d34187e7804e1e495306049e98bae8d3f1e193c504c97a5b4936bd323";
  const desktop = { ...cli, sha256, inventory: {
    ...cli.inventory!, bundleId: hud.bundleId, version: hud.version,
    main: { ...cli.inventory!.main, name: "Contents/MacOS/deephud", sha256 },
  } } as Target;
  const settings = { recipe: hud, vm: true };
  const testPlan = plan(desktop, "arm64", host, "test", settings);
  expect(testPlan.vm).toBe("linux-arm64");
  expect(testPlan.viewer).toBeUndefined();
  expect(plan(desktop, "arm64", host, "run", settings)).toMatchObject({ viewer: "DeepHUD", vm: "linux-arm64" });
  expect(plan(cli, "arm64", host, "run", { vm: true }).viewer).toBeUndefined();
  expect(plan(bundle, "arm64", host, "test", settings).vm).toBeUndefined();
  expect(plan({ ...target, sha256: "b".repeat(64) }, "arm64", host, "test", options).missing.join())
    .toContain("No verified Darling translator");
  host.armGuest.missing.push("missing boot files");
  expect(plan(target, "arm64", host, "test", options).missing).toEqual(["missing boot files"]);
  expect(plan(target, "x86_64", host, "test", options).missing.join()).toContain("launcher");
});

test("the DeepHUD recipe matches the plists shipped in both v1.0.0 macOS archives", () => {
  // The base Tauri configuration uses a different identifier from the release plists.
  const recipe = readRecipe(join(import.meta.dir, "../../recipes/deephud.json"));
  expect(recipe).toMatchObject({ bundleId: "com.deepworkhud.desktop", version: "1.0.0" });
});

test("a checklist, a mismatched bundle ID or an incorrect hash cannot pass automated checks", async () => {
  const host = mockHost("x86_64");
  const target = await resolveTarget("aapt2");
  const recipe = readRecipe(join(import.meta.dir, "../../recipes/deephud.json"));
  const result = plan(target, "x86_64", host, "test", { recipe });
  expect(result.missing.join()).toContain("Manual recipe");
  expect(result.missing.join()).toContain("Expected bundle");
  const bad = { ...recipe, sha256: "0".repeat(64) };
  expect(plan(target, "x86_64", host, "run", { recipe: bad }).missing.join()).toContain("SHA-256");
});

test("recipe checks preserve literal arguments and redact absolute paths in artifacts", () => {
  temporary(dir => {
    const prefix = join(dir, "prefix with spaces");
    const file = join(dir, "Mac App.app/Contents/MacOS/My Program");
    const host = mockHost("arm64");
    const target = { name: "Mac App.app", archs: ["arm64"], file };
    const route = plan(target, "arm64", host, "run", { prefix });
    expect(route.missing).toEqual([]);
    expect(existsSync(prefix)).toBe(false);
    const recorder = join(dir, "record.ts");
    writeFileSync(recorder, "console.log(JSON.stringify([process.env.DPREFIX, ...process.argv.slice(2)]))");
    const args = ["two words", "$HOME", "a|b", "single'quote"];
    const launch = { cmd: [process.execPath, recorder, "exec", file], env: { DPREFIX: prefix } };
    const actual = capture([...launch.cmd, ...args], dir, launch.env);
    expect(JSON.parse(actual.stdout.toString())).toEqual([prefix, "exec", file, ...args]);
    checkRecipe({ id: "test", checks: [{ name: "args", args, exit: 0 }] }, launch, evidence(), dir);
    expect(JSON.parse(readFileSync(join(dir, "1.stdout"), "utf8"))).toEqual(["[path]", "exec", "[path]", ...args]);
  });
});

test("reject unrecognized recipe fields, invalid timeouts and duplicate checks", () => {
  temporary(dir => {
    const file = join(dir, "recipe.json");
    const check = { name: "test", args: ["--version"], exit: 0 };
    for (const invalid of [
      { id: "recipe", command: "unknown" }, { id: "../outside" }, { id: "empty", checks: [] },
      { id: "recipe", checks: [check, check] },
      { id: "recipe", checks: [{ ...check, timeoutMs: -1 }] },
      { id: "recipe", checks: [{ ...check, exit: 256 }] },
    ]) {
      writeFileSync(file, JSON.stringify(invalid));
      expect(() => readRecipe(file)).toThrow();
    }
  });
});

test("a failed check keeps the real diagnostic and cannot count as a pass", () => {
  temporary(dir => {
    const record = evidence();
    expect(() => checkRecipe({
      id: "negative", checks: [{
        name: "failure", args: ["-e", "console.error('expected failure'); process.exit(3)"], exit: 0,
      }],
    }, { cmd: [process.execPath], env: {} }, record, dir)).toThrow("expected failure");
    expect(record.checks).toHaveLength(0);
    expect(readFileSync(join(dir, "1.stderr"), "utf8")).toContain("expected failure");
  });
});
