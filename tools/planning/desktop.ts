import { existsSync } from "node:fs";
import { basename, dirname } from "node:path";
import { armGraphicsRequirements } from "../arm64/graphics";
import { verifyBundle } from "../build/app";
import { desktopRequirements } from "../packaging/compat";
import { graphicsHome } from "../setup/graphics";
import type { Diagnostics } from "./requirements";
import type { Request, Route } from "./runtime";

export function checkDesktop(request: Request, route: Route, { missing, notes }: Diagnostics) {
  const { desktop, matchesProfile, guest, managed, viewer, runtime } = route;
  if (!desktop) return;
  const { arch, health, mode, options } = request;
  if (!matchesProfile) missing.push(desktop.mismatch);
  if (desktop.setup.graphics && !existsSync(graphicsHome(arch))) {
    missing.push("Missing software Vulkan. Run bun mac.ts setup " + desktop.setup.name);
  }
  notes.push(desktop.note);
  if (runtime !== "darling") missing.push("Desktop compatibility requires Darling");
  if (mode === "test" && options.prefix) missing.push("The desktop test always uses a fresh prefix");
  if (guest) {
    missing.push(...desktopRequirements(desktop.name, managed, false), ...armGraphicsRequirements(desktop.name, Boolean(viewer)));
    missing.push(...(desktop.guestTools ?? []).filter(tool => !Bun.which(tool)));
    if (!desktop.setup.graphics && !existsSync(graphicsHome(arch))) {
      missing.push("Run bun mac.ts setup " + desktop.setup.name + " --vm");
    }
    if (!viewer) notes.push("Headless desktop test in the ARM64 guest. Use run --vm for a live window");
  } else if (arch === health.host) missing.push(...desktopRequirements(desktop.name, health.managed, mode === "test"));
  if (mode === "test") notes.push("Uses a disposable prefix, virtual X display and private D-Bus session");
}

export function checkWindow(request: Request, route: Route, { missing, notes }: Diagnostics) {
  const { target, arch, health, mode, options } = request;
  const window = options.recipe?.window;
  if (!window) return;
  const profile = options.recipe?.compatibility;
  const uikit = profile === "uikit";
  const { runtime, guest, managed, interactive, viewer, selected, bundleId, flat } = route;
  const desktop = profile ?? "window";
  if (runtime !== "darling" || !target.file || !bundleId) missing.push("Window tests need a .app and Darling");
  if (mode === "test" && options.prefix) missing.push("The window test always uses a fresh prefix");
  const imports = selected?.dylibs.map(d => basename(d.name)) ?? [];
  if (uikit) {
    if (!imports.includes("UIKit") || !imports.includes("Foundation")) missing.push("Expected UIKit and Foundation imports");
    if (!flat || selected?.platform !== "iOS" || arch !== "arm64") {
      missing.push("The UIKit profile requires a flat ARM64 iOS device app");
    }
    if (health.host === "x86_64" && !options.vm) missing.push("Use --vm for ARM64 iOS apps on Intel Linux");
    notes.push("Experimental UIKit subset using AppKit in Darling. No Apple device or simulator services");
  }
  if (profile === "tauri") {
    if (!imports.includes("WebKit") || !imports.includes("AppKit")) missing.push("Expected WebKit and AppKit imports");
    if (guest && !Bun.which("llvm-lipo")) missing.push("llvm-lipo");
    notes.push("Windowed Tauri compatibility enabled. Exclusive fullscreen display restoration is unsupported");
  }
  if (profile === "flutter") {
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
