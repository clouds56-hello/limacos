import {
  chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { appFramework, metadata, verifyBundle } from "./app";
import { compileGuest } from "../packaging/compat";
import { flutterProject, writeFlutterAssets } from "./flutter-project";
import { flutterVersion, stageFlutter } from "../setup/flutter-sdk";
import { withNative } from "../packaging/stage";
import { plan } from "../planning/plan";
import { resolveTarget } from "../planning/target";
import { doctor, type Health } from "../core/doctor";
import { type Arch } from "../core/platform";
import { capture } from "../core/process";
import { signStaged, verifiedSigner } from "../setup/signing";

function tool(args: string[], cwd: string, env?: NodeJS.ProcessEnv) {
  const result = capture(args, cwd, env ?? { PATH: process.env.PATH, HOME: cwd, TMPDIR: cwd, LC_ALL: "C", TZ: "UTC" },
    undefined, 300_000);
  if (result.status !== 0) throw new Error(basename(args[0]) + " failed. " +
    (result.stderr.toString() || result.stdout.toString()).slice(0, 1500));
}

// The official macOS generators accept both Intel and ARM hosts. The suffix
// selects the target CPU. The Linux frontend emits a common optimized kernel.
async function snapshot(dir: string, arch: Arch, host: Health) {
  const generator = join(dir, "gen_snapshot_" + (arch === "arm64" ? "arm64" : "x64"));
  const target = await resolveTarget(generator);
  const item = plan(target, host.host, host, "run", { prefix: join(dir, "prefix") });
  if (!item.managedBuild || !host.managed) throw new Error("Flutter AOT compilation needs managed Darling on the host");
  const name = "App-" + arch;
  withNative({ plan: item, target }, host, ["--deterministic",
    "--snapshot_kind=app-aot-macho-dylib", "--macho=" + name, "--macho-object=" + name + ".o",
    "--macho-min-os-version=12.0", "--macho-rpath=@executable_path/Frameworks,@loader_path/Frameworks",
    "--macho-install-name=@rpath/App.framework/Versions/A/App", "--strip", "input.dill",
  ], {}, (cmd, env) => tool(cmd, dir, env));
  if (!existsSync(join(dir, name))) throw new Error("No macOS " + arch + " snapshot was generated");
  return name;
}

function merge(dir: string, files: string[], output: string) {
  if (files.length === 1) copyFileSync(join(dir, files[0]), output);
  else tool(["llvm-lipo", "-create", ...files, "-output", output], dir);
  chmodSync(output, 0o755);
}

function framework(contents: string, name: string) {
  const root = join(contents, "Frameworks", name + ".framework");
  const dir = join(root, "Versions/A");
  mkdirSync(join(dir, "Resources"), { recursive: true });
  symlinkSync("A", join(root, "Versions/Current"));
  for (const file of [name, "Resources"]) symlinkSync("Versions/Current/" + file, join(root, file));
  return dir;
}

export async function buildFlutter(input: string, archs: Arch[], identifier: string, output?: string) {
  const project = realpathSync(input);
  const spec = flutterProject(project);
  const target = resolve(output ?? join("dist", spec.name + ".app"));
  if (!target.endsWith(".app") || lstatSync(target, { throwIfNoEntry: false })) {
    throw new Error("Choose a new .app destination for the Flutter build");
  }
  const info = { identifier, executable: spec.name, name: basename(target, ".app"), version: spec.version };
  const plist = metadata(info, "flutter");
  const host = doctor();
  const runtime = host.managed;
  if (!runtime) throw new Error("Unset DARLING_BIN and run bun mac.ts setup flutter on the host");
  const missing = ["bsdtar", "clang", "ld64.lld", "llvm-lipo", "llvm-otool"].filter(tool => !Bun.which(tool));
  if (missing.length) throw new Error("Flutter build needs " + missing.join(", "));
  verifiedSigner(host.host);
  mkdirSync(dirname(target), { recursive: true });
  const dir = mkdtempSync(join(dirname(target), ".flutter-build-"));
  try {
    const sdk = await stageFlutter(host.host, dir, spec.name, spec.language);
    for (const file of spec.sources) {
      const dest = join(dir, "project/lib", file);
      mkdirSync(dirname(dest), { recursive: true });
      copyFileSync(join(project, "lib", file), dest);
    }
    tool([sdk.compiler, sdk.frontend, "--sdk-root", "flutter_patched_sdk_product/", "--target=flutter",
      "--target-os=macos", "--aot", "--tfa", "--link-platform", "--no-embed-source-text",
      "-Ddart.vm.product=true", "-Ddart.vm.profile=false", "--packages=packages.json", "--output-dill=input.dill",
      "--filesystem-root", ".", "--filesystem-scheme", "app", "package:" + spec.name + "/main.dart"], dir);

    const bundle = join(dir, basename(target));
    const contents = join(bundle, "Contents");
    mkdirSync(join(contents, "MacOS"), { recursive: true });
    mkdirSync(join(contents, "Resources"));
    writeFileSync(join(contents, "Info.plist"), plist);
    const engine = framework(contents, "FlutterMacOS");
    for (const file of ["FlutterMacOS", "Resources/Info.plist", "Resources/PrivacyInfo.xcprivacy", "Resources/icudtl.dat"]) {
      copyFileSync(join(dir, "engine/Versions/A", file), join(engine, file));
    }
    const app = framework(contents, "App");
    writeFileSync(join(app, "Resources/Info.plist"), metadata(appFramework, "framework"));
    writeFlutterAssets(join(app, "Resources/flutter_assets"), project, spec.assets, sdk.notices);
    const libraries: string[] = [], programs: string[] = [];
    for (const arch of archs) {
      libraries.push(await snapshot(dir, arch, host));
      const program = "host-" + arch;
      // Darling's system libraries are universal even when its Linux launcher
      // runs on just one CPU. Only the compiler target changes here.
      compileGuest({ ...runtime, arch }, dir, "flutter/host.m", program, [
        "-framework", "Foundation", "-framework", "AppKit", "-adhoc_codesign",
        "-rpath", "@executable_path/../Frameworks", join(engine, "FlutterMacOS"),
      ], "12.0", ["-Werror", '-DAPP_TITLE="' + info.name + '"']);
      programs.push(program);
    }
    merge(dir, libraries, join(app, "App"));
    merge(dir, programs, join(contents, "MacOS", spec.name));
    signStaged(host.host, bundle);
    const result = verifyBundle(bundle);
    if (result.identifier !== identifier || result.executable !== spec.name || result.version !== spec.version ||
        !result.frameworks || result.slices.length !== archs.length || !result.slices.every(s => archs.includes(s.arch))) {
      throw new Error("Signed Flutter app differs from the requested build");
    }
    if (lstatSync(target, { throwIfNoEntry: false })) throw new Error("Destination already exists");
    renameSync(bundle, target);
    return { output: target, ...result, runtime: runtime.build, flutter: flutterVersion };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
