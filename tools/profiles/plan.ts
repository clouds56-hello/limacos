import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { existsSync, realpathSync, statSync } from "node:fs";
import { inspect } from "../core/inspect";
import { verifyBundle } from "../build/app";
import type { Health } from "../core/doctor";
import { architectures, type Arch } from "../core/platform";
import { macAaptHash, probeInputs } from "../build/probe";
import { runnerHome } from "../setup/download";
import { armGraphicsRequirements } from "../arm64/graphics";
import { graphicsHome } from "../setup/graphics";
import { desktopRequirements } from "../packaging/compat";
import { viewerRequirements } from "../arm64/display";
import { isDeepHud } from "./deephud";
import { isButterfly } from "./butterfly";
import { isRipgrep, ripgrepPath } from "./ripgrep";
import { cliCommand, cliLibraries, cliRelease } from "./cli-tools";
import { ffmpegCommand, ffmpegLibraries, ffmpegRelease } from "./ffmpeg";
import type { Recipe } from "./recipe";
import type { DependencyCheck } from "./dependencies";

export type Suite = "hello" | "aapt2" | "counter";

type Inventory = Awaited<ReturnType<typeof inspect>>;

export type Target = {
  name: string;
  metal?: boolean;
  suite?: Suite;
  archs: string[];
  file?: string;
  sha256?: string;
  inventory?: Inventory;
};

export function appRoot(target: Target) {
  const info = target.inventory;
  if (!target.file || !info || !("bundleId" in info)) return;
  const suffix = "/" + info.main.name;
  if (!target.file.endsWith(suffix)) throw new Error("Unexpected bundle layout");
  return target.file.slice(0, -suffix.length);
}

export async function resolveTarget(name: string): Promise<Target> {
  if (name === "metal") return { name, metal: true, archs: [...architectures] };
  if (name === "aapt2" || name === "counter" || name === "hello") {
    return {
      name, suite: name, archs: name === "hello" ? ["x86_64"] : [...architectures],
      sha256: name === "aapt2" ? macAaptHash : undefined,
    };
  }
  const path = realpathSync(name);
  const inventory = await inspect(path);
  return {
    name: basename(path),
    suite: probeInputs.has(inventory.main.sha256) ? "aapt2" : undefined,
    archs: inventory.main.slices.map(slice => slice.arch),
    file: statSync(path).isDirectory() ? join(path, inventory.main.name) : path,
    sha256: inventory.main.sha256,
    inventory,
  };
}

export type Runtime = "probe" | "darling";
export type Mode = "plan" | "stage" | "run" | "test";

export function recipeMismatches(target: Target, recipe: Recipe | undefined) {
  const info = target.inventory;
  const bundleId = info && "bundleId" in info ? info.bundleId : undefined;
  const version = info && "version" in info ? info.version : undefined;
  const missing: string[] = [];
  if (recipe?.bundleId && recipe.bundleId !== bundleId) missing.push("Expected bundle " + recipe.bundleId);
  if (recipe?.version && recipe.version !== version) missing.push("Expected version " + recipe.version);
  if (recipe?.sha256 && recipe.sha256 !== target.sha256) missing.push("Executable SHA-256 differs from recipe");
  return missing;
}

export function plan(
  target: Target, arch: Arch, health: Health, mode: Mode,
  options: { runtime?: Runtime; recipe?: Recipe; prefix?: string; vm?: boolean } = {},
) {
  const { recipe } = options;
  const known = target.suite || (target.sha256 && probeInputs.has(target.sha256));
  const runtime: Runtime = options.runtime ?? (known && !options.vm ? "probe" : "darling");
  const missing: string[] = [];
  const notes: string[] = [];
  const platform = health.platforms.find(p => p.arch === arch)!;
  const info = target.inventory;
  const selected = info?.main.slices.find(s => s.arch === arch);
  const bundleId = info && "bundleId" in info ? info.bundleId : undefined;
  const profile = recipe?.compatibility;
  const window = recipe?.window;
  const uikit = profile === "uikit";
  const flat = !!(info && "flat" in info && info.flat);
  const matchesProfile = profile === "deephud" ? isDeepHud(info, arch) : profile === "butterfly" && isButterfly(info, arch);
  const ripgrep = isRipgrep(target.sha256, arch);
  const mediaCommand = ffmpegCommand(target.sha256, arch);
  const tool = cliCommand(target.sha256, arch);
  const standalone = !!(options.vm && target.file && info && !("bundleId" in info) &&
    selected?.platform === "macOS" && selected.entry && !profile);
  const guest = runtime === "darling" && health.host === "x86_64" && arch === "arm64"
    && (standalone || target.metal || matchesProfile || (window && options.vm && bundleId) || ripgrep || mediaCommand || tool ||
      (target.suite === "aapt2" && target.sha256 && probeInputs.has(target.sha256)))
    ? health.armGuest : undefined;
  const managed = guest ? guest.runtime : runtime === "darling" ? health.managed : undefined;
  const interactive = mode === "run" || mode === "stage";
  const viewer = guest && interactive && (matchesProfile || window)
    ? window?.title ?? (profile === "deephud" ? "DeepHUD" : "Linwood Butterfly") : undefined;
  if (viewer) {
    missing.push(...viewerRequirements(mode !== "stage"));
    notes.push("Interactive ARM64 window. Closing the viewer discards the VM and its temporary files");
  } else if (guest && mode === "plan" && (matchesProfile || window)) {
    const required = viewerRequirements();
    notes.push(required.length ? "Interactive run --vm also needs " + required.join(", ") :
      "Interactive ARM64 viewer prerequisites found");
  }
  if (target.metal) {
    if (recipe) missing.push("The Metal test has its own checks");
    if (!managed || !existsSync(graphicsHome(arch))) {
      missing.push("Metal needs managed Darling and Mesa. Unset DARLING_BIN and run bun mac.ts setup metal");
    }
    if (guest) missing.push(...armGraphicsRequirements());
    missing.push(...["clang", "ld64.lld"].filter(tool => !Bun.which(tool)));
    notes.push("Copies 4096 bytes with a Metal blit encoder on Mesa software Vulkan");
  }
  if (ripgrep && mode === "test" && !recipe && !existsSync(ripgrepPath("linux", health.host))) {
    missing.push("Missing Linux reference. Run bun mac.ts setup ripgrep");
  }
  if (mediaCommand || tool) {
    notes.push(tool ? "Homebrew " + tool + " " + cliRelease(tool)
      : "Homebrew " + mediaCommand + " " + ffmpegRelease + " with private libraries and a CoreMedia re-export");
    try {
      if (!target.file) throw new Error("Missing " + (mediaCommand ?? tool) + " executable");
      if (tool) cliLibraries(target.file, tool, arch);
      else ffmpegLibraries(target.file, arch);
    } catch (error) {
      missing.push(error instanceof Error ? error.message : String(error));
    }
  }
  if (profile === "deephud" || profile === "butterfly") {
    if (profile === "deephud") {
      if (!matchesProfile) missing.push("DeepHUD compatibility requires the pinned 1.0.0 macOS executable and bundle");
      notes.push("DeepHUD compatibility enabled. Audio playback is unavailable");
    } else {
      if (!matchesProfile) missing.push("Butterfly compatibility requires the pinned 2.6.4 executable and frameworks");
      if (!existsSync(graphicsHome(arch))) missing.push("Missing software Vulkan. Run bun mac.ts setup butterfly");
      notes.push("Butterfly compatibility uses Skia on software Vulkan. MPS image scaling is unavailable");
    }
    if (runtime !== "darling") missing.push("Desktop compatibility requires Darling");
    if (mode === "test" && options.prefix) missing.push("The desktop test always uses a fresh prefix");
    if (guest) {
      missing.push(...desktopRequirements(profile, managed, false), ...armGraphicsRequirements(profile, Boolean(viewer)));
      if (profile === "deephud" && !Bun.which("llvm-lipo")) missing.push("llvm-lipo");
      if (profile === "deephud" && !existsSync(graphicsHome(arch))) missing.push("Run bun mac.ts setup deephud --vm");
      if (!viewer) notes.push("Headless desktop test in the ARM64 guest. Use run --vm for a live window");
    } else if (arch === health.host) missing.push(...desktopRequirements(profile, health.managed, mode === "test"));
    if (mode === "test") notes.push("Uses a disposable prefix, virtual X display and private D-Bus session");
  }
  if (window) {
    const desktop = profile ?? "window";
    if (runtime !== "darling" || !target.file || !bundleId) missing.push("Window tests need a .app and Darling");
    if (mode === "test" && options.prefix) missing.push("The window test always uses a fresh prefix");
    if (uikit) {
      const imports = selected?.dylibs.map(d => basename(d.name)) ?? [];
      if (!imports.includes("UIKit") || !imports.includes("Foundation")) missing.push("Expected UIKit and Foundation imports");
      if (!flat || selected?.platform !== "iOS" || arch !== "arm64") {
        missing.push("The UIKit profile requires a flat ARM64 iOS device app");
      }
      if (health.host === "x86_64" && !options.vm) missing.push("Use --vm for ARM64 iOS apps on Intel Linux");
      notes.push("Experimental UIKit subset using AppKit in Darling. No Apple device or simulator services");
    }
    if (profile === "tauri") {
      const imports = selected?.dylibs.map(d => basename(d.name)) ?? [];
      if (!imports.includes("WebKit") || !imports.includes("AppKit")) missing.push("Expected WebKit and AppKit imports");
      if (guest && !Bun.which("llvm-lipo")) missing.push("llvm-lipo");
      notes.push("Windowed Tauri compatibility enabled. Exclusive fullscreen display restoration is unsupported");
    }
    if (profile === "flutter") {
      const imports = selected?.dylibs.map(d => basename(d.name)) ?? [];
      if (!imports.includes("FlutterMacOS") || !imports.includes("AppKit")) missing.push("Expected Flutter and AppKit imports");
      if (!existsSync(graphicsHome(arch))) missing.push("Missing software Vulkan. Run bun mac.ts setup flutter");
      notes.push("Flutter development bundle with Skia on software Vulkan. MPS image scaling is unavailable");
    }
    if (guest) {
      missing.push(...desktopRequirements(desktop, managed, false), ...armGraphicsRequirements(desktop, Boolean(viewer)));
      if (!existsSync(graphicsHome(arch))) missing.push("Run bun mac.ts setup desktop --vm");
    } else if (arch === health.host && (!interactive || profile)) {
      missing.push(...desktopRequirements(desktop, managed, !interactive));
    }
    if (guest || profile) {
      try {
        const app = verifyBundle(uikit ? dirname(target.file!) : dirname(dirname(dirname(target.file!))));
        if (app.sha256 !== target.sha256 || app.identifier !== bundleId || app.executable !== basename(target.file!) ||
          app.mobile !== (uikit ? "ios" : undefined)) throw new Error("Bundle mismatch");
        if (Boolean(app.frameworks) !== (profile === "flutter")) throw new Error("Wrong Flutter profile");
      } catch {
        missing.push(uikit ? "The UIKit profile needs a verified app from build --platform ios" :
          profile === "flutter" ? "The Flutter profile needs a verified app from build --flutter" :
          profile === "tauri" ? "The Tauri profile needs a verified app from build --tauri" :
          "The ARM64 window test needs a verified app from build --bundle-id");
      }
    }
    if (!interactive) notes.push("Checks " + window.steps.length + " window states on a private display");
  }
  if (!target.archs.includes(arch)) missing.push("No " + arch + " slice in " + target.name);
  if (selected?.platform === "iOS Simulator") {
    missing.push("Running this build requires an iOS Simulator runtime. Only building and verification are supported");
  } else if (!uikit && (flat || selected?.platform === "iOS")) {
    missing.push("iOS requires a signed ARM64 device app with a UIKit window recipe");
  } else if (selected?.platform && selected.platform !== "macOS" && !uikit) {
    missing.push("Platform is " + selected.platform + ". A macOS slice is required");
  }
  if (selected && !selected.entry) missing.push("No executable entry point");
  if (selected?.chainedFixups) notes.push("Needs dyld chained fixups");
  if (selected?.objcSections) notes.push("Uses Objective-C metadata");
  if (selected?.swiftSections) notes.push("Uses Swift metadata");
  if (info) {
    for (const file of info.embedded) {
      if (!file.slices.some(s => s.arch === arch)) notes.push(file.name + " has no " + arch + " slice");
    }
  }

  missing.push(...recipeMismatches(target, recipe));
  if (mode === "test" && recipe && !recipe.checks && !matchesProfile && !window) missing.push("Manual recipe. Use run and follow the checklist");
  if (mode === "test" && !recipe && !ripgrep && !mediaCommand && !tool && !target.metal &&
      (!target.suite || (runtime !== "probe" && target.suite !== "aapt2"))) {
    missing.push("Specify --recipe with automated checks");
  }
  if (target.suite === "aapt2" && !target.file) missing.push(...health.missing.aapt2);
  if (target.suite === "hello" && (recipe || interactive)) missing.push("Use test hello for the Intel fixtures");
  if (target.suite === "counter" && recipe?.checks) missing.push("Use test counter for mouse input and snapshots");

  let prefix: string | undefined;
  let translator: string | null = null;
  if (options.vm && arch === "arm64" && !guest) {
    missing.push("The VM needs a supported target or standalone macOS CLI and managed ARM64 Darling on Intel Linux");
  }
  if (runtime === "probe") {
    if (options.prefix) missing.push("Prefixes apply to Darling only");
    if (!known) missing.push("Probe accepts only its pinned binaries");
    missing.push(...platform.missing);
    translator = platform.translator;
    if (target.suite === "counter") {
      missing.push(...health.missing.counter);
      if (platform.prepared && !platform.prepared.window) missing.push("This runtime is CLI-only");
    }
    if (target.suite === "hello") missing.push(...health.missing.hello);
  } else if (guest) {
    translator = guest.emulator;
    missing.push(...guest.missing);
    if (options.prefix) missing.push("The ARM64 VM always uses a disposable prefix");
    notes.push("ARM64 Linux VM with managed Darling, no network or host filesystem mount");
    if (!target.metal && !matchesProfile && !window) {
      notes.push("CLI guest without stdin. Streams limited to 64 KiB. Use run --input to copy a directory and --collect with --artifacts to save named files");
    }
  } else {
    if (target.suite === "counter" || target.suite === "hello") missing.push("These fixtures require the probe");
    missing.push(...health.missing.darling);
    if (!health.tools.darling) missing.push(health.darlingError ?? "Darling launcher with exec support. Run bun mac.ts setup darling");
    if (arch !== health.host) {
      missing.push("No verified Darling translator for " + arch + " on " + health.host);
    }
    const state = process.env.XDG_STATE_HOME || join(homedir(), ".local/state");
    const key = recipe?.id ?? target.sha256?.slice(0, 16) ?? (target.metal ? "metal" : "app");
    const base = managed ? join(runnerHome(), "prefixes", managed.build) : join(state, "mac-runner", "prefixes");
    prefix = resolve(options.prefix ?? join(base, key, arch));
    if ((profile || window || (tool && !options.prefix)) && mode === "test") prefix = undefined;
    if (managed) notes.push("Managed Darling " + managed.build + ", unprivileged mode");
    notes.push("Darling selects the slice for a direct launch on this host");
    if (info && info.main.slices.length > 1) notes.push("Darling slice selection is unverified for universal files");
  }

  if (mode !== "test" || (!guest && (runtime === "darling" || recipe))) {
    for (const tool of health.missing.launcher) if (!missing.includes(tool)) missing.push(tool);
  }
  return {
    name: target.name, host: health.host, arch, runtime, translator, prefix, mediaCommand, cliCommand: tool,
    vm: guest ? "linux-arm64" : undefined, viewer,
    standaloneVm: guest && standalone ? true : undefined,
    managedBuild: managed?.build,
    runnerSha256: runtime === "probe" ? platform.prepared?.sha256 : managed?.sha256,
    file: target.file, sha256: target.sha256, recipe: recipe?.id, compatibility: recipe?.compatibility, metal: target.metal,
    manual: guest && matchesProfile ? undefined : recipe?.manual, missing, notes,
  };
}

export type Plan = ReturnType<typeof plan> & { dependencies?: DependencyCheck };
export type Job = { plan: Plan; target: Target; recipe?: Recipe };
