import { expect, test } from "bun:test";
import {
  copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, symlinkSync, writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { main } from "../../mac";
import { launcher } from "../build/linux";
import { capture, temporary } from "../core/process";
import { root } from "../core/runtime";
import { applyDependencies, wrapperIssue, type Dependencies } from "./dependencies";
import type { Job } from "./plan";
import type { Target } from "./target";

test("a device recipe cannot hide a simulator import or override another app's frameworks", () => {
  const target = {
    name: "Example.app", archs: ["arm64", "x86_64"],
    inventory: { bundleId: "org.example.demo", flat: true, main: { slices: [
      { arch: "arm64", platform: "iOS" }, { arch: "x86_64", platform: "iOS Simulator" },
    ] } },
  } as unknown as Target;
  const recipe = { id: "demo", compatibility: "uikit", bundleId: "org.example.demo" } as const;
  expect(wrapperIssue(target, "arm64", recipe)).toBeUndefined();
  expect(wrapperIssue(target, "x86_64", recipe)).toContain("device");
  target.inventory!.main.slices[0].platform = "iOS Simulator";
  expect(wrapperIssue(target, "arm64", recipe)).toContain("device");
  expect(wrapperIssue(target, "arm64", { ...recipe, bundleId: "org.example.other" })).toContain("Expected bundle");
  expect(wrapperIssue(target, "arm64", { ...recipe, sha256: "0".repeat(64) })).toContain("SHA-256");
});

test("dependency flags only affect static inspection", async () => {
  for (const args of [
    ["plan", "butterfly", "--framework-path", "lib"], ["run", "demo", "--system", "lib"],
    ["stage", "demo", "--output", "out", "--deps"], ["inspect", "demo", "--system", "lib"],
    ["deps", "demo", "--prefix", "prefix"], ["deps", "demo", "--runtime", "probe"],
    ["deps", "demo", "--", "guest-argument"],
  ]) await expect(main(args)).rejects.toThrow();
});

const tools = ["clang", "ld64.lld", "llvm-lipo", "llvm-otool", "plistutil", "cargo", "rustc"];

test.skipIf(tools.some(tool => !Bun.which(tool)))(
  "resolve a versioned framework in both slices, inspect a relocated app and diagnose broken imports",
  () => temporary(dir => {
    const env = { ...process.env, MAC_RUNNER_HOME: join(dir, "no-runtime"), DARLING_BIN: "" };
    const run = (cmd: string[], status = 0, path = process.env.PATH) => {
      const result = capture(cmd, dir, { ...env, PATH: path }, undefined, 90_000);
      expect(result.status).toBe(status);
      expect(result.stderr.length).toBe(0);
      expect(result.stdout.toString()).not.toContain(dir);
      return result.stdout.toString();
    };
    const cli = (args: string[], status = 0) =>
      JSON.parse(run([process.execPath, join(root, "mac.ts"), ...args, "--json"], status));

    // Link real binaries with no Apple SDK or system libraries.
    const app = "Example App.app";
    const entry = app + "/Contents/MacOS/Demo";
    const framework = app + "/Contents/Frameworks/Plugin.framework";
    const image = framework + "/Versions/A/Plugin";
    mkdirSync(join(dir, app, "Contents/MacOS"), { recursive: true });
    mkdirSync(join(dir, framework, "Versions/A"), { recursive: true });
    writeFileSync(join(dir, app, "Contents/Info.plist"),
      "<plist version=\"1.0\"><dict><key>CFBundleExecutable</key><string>Demo</string></dict></plist>");
    writeFileSync(join(dir, "entry.c"), "int main(void) {return 0;}");
    writeFileSync(join(dir, "plugin.c"), "void plugin(void) {}");
    for (const arch of ["arm64", "x86_64"]) {
      for (const name of ["entry", "plugin"]) {
        run(["clang", "-target", arch + "-apple-macos12", "-c", name + ".c", "-o", name + ".o"]);
      }
      const ld = ["ld64.lld", "-arch", arch, "-platform_version", "macos", "12", "12"];
      run([...ld, "-dylib", "-install_name", "@rpath/Plugin.framework/Plugin",
        "-o", "plugin-" + arch, "plugin.o"]);
      run([...ld, "-e", "_main", "-rpath", "@executable_path/../Frameworks",
        "-needed_library", "plugin-" + arch, "-o", "entry-" + arch, "entry.o"]);
    }
    run(["llvm-lipo", "-create", "entry-arm64", "entry-x86_64", "-output", entry]);
    run(["llvm-lipo", "-create", "plugin-arm64", "plugin-x86_64", "-output", image]);
    symlinkSync("A", join(dir, framework, "Versions/Current"));
    symlinkSync("Versions/Current/Plugin", join(dir, framework, "Plugin"));
    copyFileSync(join(dir, "plugin-arm64"), join(dir, app, "Contents/Unused.dylib"));
    const mac = launcher();
    const expected = "app/Contents/Frameworks/Plugin.framework/Versions/A/Plugin";
    const linked: Dependencies[] = cli(["deps", app, "--arch", "both"]);
    expect(linked.map(r => r.arch)).toEqual(["arm64", "x86_64"]);
    for (const r of linked) {
      expect(r.systemChecked).toBe(false);
      expect(r.images.map(i => i.path)).toEqual(["app/Contents/MacOS/Demo", expected]);
      expect(r.images[0].dependencies[0]).toMatchObject({ status: "resolved", target: expected });
      expect(r.embeddedOnly).toEqual([{ path: "app/Contents/Unused.dylib", hasSlice: r.arch === "arm64" }]);
      // The standalone launcher needs no Bun, LLVM, Darling or launch.json.
      const native = JSON.parse(run([mac, "deps", entry, "--root", app, "--arch", r.arch], 0, ""));
      expect(native.images).toEqual(r.images);
    }
    const raw = cli(["inspect", app]);
    expect(raw.dependencies).toBeUndefined();
    const augmented = cli(["inspect", app, "--deps", "--arch", "both"]);
    expect(augmented.main).toEqual(raw.main);
    expect(augmented.dependencies).toEqual(linked);
    const original = readFileSync(join(dir, entry));
    const moved = "Moved.app";
    renameSync(join(dir, app), join(dir, moved));
    expect(cli(["deps", moved, "--arch", "both"])).toEqual(linked);

    const folder = join(dir, moved, "Contents/Frameworks/Plugin.framework");
    renameSync(folder, join(dir, "Plugin.framework"));
    const [broken]: Dependencies[] = cli(["deps", moved, "--arch", "arm64"], 1);
    const problem = broken.images[0].dependencies[0];
    expect(problem).toMatchObject({ name: "@rpath/Plugin.framework/Plugin", status: "missing" });
    expect(problem.attempts?.[0].declaredBy).toBe("app/Contents/MacOS/Demo");
    const target = { file: join(dir, moved, "Contents/MacOS/Demo"), inventory: { bundleId: "example",
      main: { name: "Contents/MacOS/Demo" } } };
    const job = { target, plan: { missing: [], notes: [], managedBuild: "fixture" } } as unknown as Job;
    applyDependencies(job, broken);
    expect(job.plan.missing[0]).toContain("@rpath/Plugin.framework/Plugin");
    expect(job.plan.dependencies?.requiredFailures).toBe(1);
    const [override] = cli(["deps", moved, "--arch", "arm64", "--framework-path", "."]);
    expect(override.summary.overrides).toEqual(["override/Plugin.framework/Versions/A/Plugin"]);
    renameSync(join(dir, "Plugin.framework"), folder);
    copyFileSync(join(dir, "plugin-x86_64"), join(folder, "Versions/A/Plugin"));
    const [wrong, right] = cli(["deps", moved, "--arch", "both"], 1);
    expect(wrong.images[0].dependencies[0].status).toBe("wrong-arch");
    expect(right.summary.requiredFailures).toBe(0);
    expect(readFileSync(join(dir, moved, "Contents/MacOS/Demo"))).toEqual(original);
    expect(existsSync(env.MAC_RUNNER_HOME)).toBe(false);
  }), 120_000);
