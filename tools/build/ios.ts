import {
  copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { createBundle, metadata } from "./app";
import { buildStdArgs, cargoProject, command, targetTools } from "./rust";
import { hostArch, type Arch } from "../core/platform";
import { verifyFile, type IOSPlatform } from "./signature";
import { verifiedSigner } from "../setup/signing";

export function iosTarget(platform: IOSPlatform, arch: Arch) {
  if (platform === "ios" && arch !== "arm64") throw new Error("The iOS device target requires --arch arm64");
  const sim = platform === "ios-simulator";
  const rust = arch === "x86_64" ? "x86_64-apple-ios" : "aarch64-apple-ios" + (sim ? "-sim" : "");
  return { rust, clang: arch + "-apple-ios14.0" + (sim ? "-simulator" : ""), stub: arch + "-" + platform };
}

// Handwritten text stubs describe just the imports this experiment supports.
// No stubs ship in the app. The executable requests real iOS install names.
function writeStubs(dir: string, targets: string[]) {
  const list = "[ " + targets.join(", ") + " ]";
  const stub = (file: string, identity: string, symbols: string[], classes: string[] = []) => {
    const contents = "--- !tapi-tbd\ntbd-version: 4\ntargets: " + list + "\ninstall-name: '" + identity +
      "'\nexports:\n  - targets: " + list + "\n    symbols: [ " + symbols.join(", ") + " ]\n" +
      (classes.length ? "    objc-classes: [ " + classes.join(", ") + " ]\n" : "") + "...\n";
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file + ".tbd"), contents);
  };
  stub("libSystem", "/usr/lib/libSystem.B.dylib", [
    "dyld_stub_binder", "_abort", "_exit", "_puts", "_snprintf", "_memcpy", "_memset", "_memmove",
    "___stack_chk_fail", "___stack_chk_guard",
    // Rust std allocation, file I/O and diagnostics used by the route reader.
    "___error", "_close", "_closedir", "_dirfd", "_free", "_fstat", "_getcwd", "_getenv", "_malloc", "_memcmp",
    "_mmap", "_munmap", "_open", "_opendir", "_posix_memalign", "_read", "_readdir", "_realloc", "_strerror_r",
    "_strlen", "_sysconf", "_write", "_writev", "__Unwind_Backtrace", "__Unwind_GetIP", "__dyld_get_image_header",
    "__dyld_get_image_name", "__dyld_get_image_vmaddr_slide", "__dyld_image_count",
    // Worker threads, locks and thread-local destructors.
    "__tlv_atexit", "__tlv_bootstrap", "_dispatch_release", "_dispatch_semaphore_create",
    "_dispatch_semaphore_signal", "_dispatch_semaphore_wait", "_pthread_attr_destroy", "_pthread_attr_init",
    "_pthread_attr_setstacksize", "_pthread_create", "_pthread_join", "_pthread_mutex_destroy", "_pthread_mutex_init",
    "_pthread_mutex_lock", "_pthread_mutex_trylock", "_pthread_mutex_unlock", "_pthread_mutexattr_destroy",
    "_pthread_mutexattr_init", "_pthread_mutexattr_settype", "_pthread_setname_np", "_pthread_threadid_np",
  ]);
  stub("libobjc", "/usr/lib/libobjc.A.dylib", [
    "_objc_msgSend", "_objc_msgSendSuper2", "_objc_alloc", "_objc_alloc_init", "_objc_autoreleasePoolPush",
    "_objc_autoreleasePoolPop", "__objc_empty_cache", "_objc_getClass", "_objc_release", "_objc_retain",
    "_objc_setProperty_nonatomic", "_objc_storeStrong",
  ]);
  stub("Foundation.framework/Foundation", "/System/Library/Frameworks/Foundation.framework/Foundation",
    ["_NSStringFromClass", "_NSClassFromString", "___CFConstantStringClassReference"],
    ["NSObject", "NSString", "NSBundle"]);
  stub("UIKit.framework/UIKit", "/System/Library/Frameworks/UIKit.framework/UIKit", ["_UIApplicationMain"],
    ["UIApplication", "UIResponder", "UIView", "UIViewController", "UIWindow", "UIColor", "UIFont", "UILabel", "UIButton"]);
}

export function buildIOS(project: string, archs: Arch[], platform: IOSPlatform, identifier: string,
  output?: string, resources?: string) {
  const targets = archs.map(arch => ({ arch, ...iosTarget(platform, arch) }));
  const { cwd, data, current, env, cache, library, paths } = cargoProject(project, [
    "clang", ...(archs.length > 1 ? ["llvm-lipo"] : []),
  ]);
  const libs = current.flatMap(p => p.targets.filter(t => t.kind.includes("staticlib")).map(t => ({ ...t, version: p.version })));
  const main = join(cwd, "src/main.m");
  if (libs.length !== 1 || !existsSync(main) || !lstatSync(main).isFile()) {
    throw new Error("Expected one Rust staticlib target and an Objective-C entry point in src/main.m");
  }
  const { name, version } = libs[0];
  const destination = resolve(output ?? join("dist", name + "-" + platform + ".app"));
  if (!destination.endsWith(".app") || lstatSync(destination, { throwIfNoEntry: false })) {
    throw new Error("Choose a new .app destination for the iOS build");
  }
  const info = { name: basename(destination, ".app"), identifier, executable: name, version: version.split(/[+-]/)[0] };
  metadata(info, platform);
  verifiedSigner(hostArch());
  mkdirSync(cache, { recursive: true, mode: 0o700 });
  mkdirSync(dirname(destination), { recursive: true });
  const stage = mkdtempSync(join(dirname(destination), ".ios-build-"));
  try {
    const stubs = join(stage, "stubs");
    writeStubs(stubs, targets.map(t => t.stub));
    const std = buildStdArgs(library, data.packages.some(p => p.dependencies.length > 0), data.workspace_root, cache, env);
    const flags = ["-Cpanic=abort", ...paths.map(([p, label]) => "--remap-path-prefix=" + p + "=" + label)].join("\x1f");
    const files: string[] = [];
    for (const { arch, rust, clang } of targets) {
      const compiled = command(["cargo", "+nightly", "build", "--offline", "--release", "--lib", "--target", rust,
        "--message-format=json-render-diagnostics", ...std], cwd, {
        ...env, ...targetTools(rust, env), CARGO_TARGET_DIR: cache, CARGO_ENCODED_RUSTFLAGS: flags,
        IPHONEOS_DEPLOYMENT_TARGET: "14.0",
      });
      const artifact = compiled.trim().split("\n").map(line => JSON.parse(line)).find(entry =>
        entry.reason === "compiler-artifact" && entry.target.name === name && entry.target.kind.includes("staticlib"));
      const archive = artifact?.filenames.find((f: string) => f.endsWith(".a"));
      if (!archive) throw new Error("Cargo did not produce the iOS library");
      const file = join(stage, arch);
      const toolEnv = { PATH: process.env.PATH, HOME: stage, TMPDIR: stage, LC_ALL: "C" };
      command(["clang", "-target", clang, "-nostdinc", "-O2", "-Wall", "-Wextra", "-Werror",
        "-ffile-prefix-map=" + cwd + "=project", "-c", main, "-o", "main.o"], stage, toolEnv);
      command(["ld64.lld", "-arch", arch, "-platform_version", platform, "14.0", "14.0", "-no_fixup_chains",
        "-adhoc_codesign", "-dead_strip", "-x", "-L" + stubs, "-F" + stubs, "-lSystem", "-lobjc",
        "-framework", "Foundation", "-framework", "UIKit", "main.o", archive, "-o", file], stage, toolEnv);
      const thin = verifyFile(file);
      if (thin.slices.length !== 1 || thin.slices[0].arch !== arch) throw new Error("Unexpected iOS linker target");
      files.push(file);
    }
    const linked = join(stage, "linked");
    if (files.length === 1) copyFileSync(files[0], linked);
    else command(["llvm-lipo", "-create", ...files, "-output", linked], stage, env);
    const app = join(stage, basename(destination));
    const result = createBundle(hostArch(), app, linked, info, resources, platform);
    if (result.slices.length !== targets.length || result.slices.some(s => !archs.includes(s.arch))) {
      throw new Error("Signed iOS app does not contain the requested CPUs");
    }
    if (lstatSync(destination, { throwIfNoEntry: false })) throw new Error("Destination already exists");
    renameSync(app, destination);
    return { output: destination, ...result };
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}
