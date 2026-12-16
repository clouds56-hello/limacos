import { existsSync } from "node:fs";
import { viewerRequirements } from "../arm64/display";
import { armGraphicsRequirements } from "../arm64/graphics";
import { graphicsHome } from "../setup/graphics";
import { checkDesktop, checkWindow } from "./desktop";
import type { Request, Route } from "./runtime";
import { recipeMismatches } from "./target";

export type Diagnostics = { missing: string[]; notes: string[] };

function checkViewer(request: Request, route: Route, { missing, notes }: Diagnostics) {
  const { mode } = request;
  const { viewer, guest, matchesProfile } = route;
  if (viewer) {
    missing.push(...viewerRequirements(mode !== "stage"));
    notes.push("Interactive ARM64 window. Closing the viewer discards the VM and its temporary files");
  } else if (guest && mode === "plan" && (matchesProfile || request.options.recipe?.window)) {
    const required = viewerRequirements();
    notes.push(required.length ? "Interactive run --vm also needs " + required.join(", ") :
      "Interactive ARM64 viewer prerequisites found");
  }
}

function checkMetal(request: Request, route: Route, { missing, notes }: Diagnostics) {
  const { arch, options: { recipe } } = request;
  const { managed, guest } = route;
  if (recipe) missing.push("The Metal test has its own checks");
  if (!managed || !existsSync(graphicsHome(arch))) {
    missing.push("Metal needs managed Darling and Mesa. Unset DARLING_BIN and run bun mac.ts setup metal");
  }
  if (guest) missing.push(...armGraphicsRequirements());
  missing.push(...["clang", "ld64.lld"].filter(tool => !Bun.which(tool)));
  notes.push("Copies 4096 bytes with a Metal blit encoder on Mesa software Vulkan");
}

function checkCommand(request: Request, route: Route, { missing, notes }: Diagnostics) {
  const { target, arch, health, mode, options: { recipe } } = request;
  const { command } = route;
  if (mode === "test" && !recipe && command?.testRequirements) missing.push(...command.testRequirements(health.host));
  if (command?.resources) {
    notes.push(command.resources.note);
    try {
      if (!target.file) throw new Error("Missing " + command.name + " executable");
      command.resources.libraries(target.file, arch);
    } catch (error) {
      missing.push(error instanceof Error ? error.message : String(error));
    }
  }
}

function checkSlice(request: Request, route: Route, { missing, notes }: Diagnostics) {
  const { target, arch, options } = request;
  const { selected, flat } = route;
  const info = target.inventory;
  const uikit = options.recipe?.compatibility === "uikit";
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
}

function checkTests(request: Request, route: Route, { missing }: Diagnostics) {
  const { target, health, mode, options: { recipe } } = request;
  const { command, matchesProfile, runtime, interactive } = route;
  missing.push(...recipeMismatches(target, recipe));
  if (mode === "test" && recipe && !recipe.checks && !matchesProfile && !recipe.window) {
    missing.push("Manual recipe. Use run and follow the checklist");
  }
  if (mode === "test" && !recipe && !command && !target.metal &&
      (!target.suite || (runtime !== "probe" && target.suite !== "aapt2"))) {
    missing.push("Specify --recipe with automated checks");
  }
  if (target.suite === "aapt2" && !target.file) missing.push(...health.missing.aapt2);
  if (target.suite === "hello" && (recipe || interactive)) missing.push("Use test hello for the Intel fixtures");
  if (target.suite === "counter" && recipe?.checks) missing.push("Use test counter for mouse input and snapshots");
}

function checkRuntime(request: Request, route: Route, { missing, notes }: Diagnostics) {
  const { target, arch, health, mode, options } = request;
  const { recipe } = options;
  const { runtime, guest, managed, known, platform, matchesProfile } = route;
  if (options.vm && arch === "arm64" && !guest) {
    missing.push("The VM needs a supported target or standalone macOS CLI and managed ARM64 Darling on Intel Linux");
  }
  if (runtime === "probe") {
    if (options.prefix) missing.push("Prefixes apply to Darling only");
    if (!known) missing.push("Probe accepts only its pinned binaries");
    missing.push(...platform.missing);
    if (target.suite === "counter") {
      missing.push(...health.missing.counter);
      if (platform.prepared && !platform.prepared.window) missing.push("This runtime is CLI-only");
    }
    if (target.suite === "hello") missing.push(...health.missing.hello);
  } else if (guest) {
    missing.push(...guest.missing);
    if (options.prefix) missing.push("The ARM64 VM always uses a disposable prefix");
    notes.push("ARM64 Linux VM with managed Darling, no network or host filesystem mount");
    if (!target.metal && !matchesProfile && !recipe?.window) {
      notes.push("CLI guest without stdin. Streams limited to 64 KiB. Use run --input to copy a directory and --collect with --artifacts to save named files");
    }
  } else {
    if (target.suite === "counter" || target.suite === "hello") missing.push("These fixtures require the probe");
    missing.push(...health.missing.darling);
    if (!health.tools.darling) missing.push(health.darlingError ?? "Darling launcher with exec support. Run bun mac.ts setup darling");
    if (arch !== health.host) {
      missing.push("No verified Darling translator for " + arch + " on " + health.host);
    }
    if (managed) notes.push("Managed Darling " + managed.build + ", unprivileged mode");
    notes.push("Darling selects the slice for a direct launch on this host");
    if (target.inventory && target.inventory.main.slices.length > 1) notes.push("Darling slice selection is unverified for universal files");
  }

  if (mode !== "test" || (!guest && (runtime === "darling" || recipe))) {
    for (const tool of health.missing.launcher) if (!missing.includes(tool)) missing.push(tool);
  }
}

export function requirements(request: Request, route: Route) {
  const result: Diagnostics = { missing: [], notes: [] };
  checkViewer(request, route, result);
  if (request.target.metal) checkMetal(request, route, result);
  checkCommand(request, route, result);
  checkDesktop(request, route, result);
  checkWindow(request, route, result);
  checkSlice(request, route, result);
  checkTests(request, route, result);
  checkRuntime(request, route, result);
  return result;
}
