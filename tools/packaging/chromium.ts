import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { basename, join } from "node:path";
import type { ChromiumApp } from "../profiles/chromium/releases";
import type { ManagedDarling } from "../setup/darling";
import { compileGuest, libraryDirectory } from "./compat";
import { frameworkPaths, prepareFramework } from "./frameworks";
import { treeHash } from "./inventory";

const hashes: Record<string, string | undefined> = {
  AuthenticationServices: "e7b00405900330209c30d535da8525fac4842ad609138d5d25fd2fec0605e011",
  CoreServices: "357adcacb3552947363c4ca94b1e959b52df4f9e2c9a56fbe8642bd18ff99416",
  MediaPlayer: "1106e739b919aac4473e9d26afd681265ae5b6c485c3182d4ab202928ea63391",
  CoreVideo: "980b91853f08defe4855ec9fc2d8d69d807958d3027c54f3a67a2ab2162d3f83",
  CoreGraphics: "1be18aa812376bcc9be3fcac17fea726edb0001cdaeb18ad683ae360f78b34af",
  CoreMIDI: "41067d2c18ef56969d0eb9e97b4f22b0681a165eafed8b4b4d4f8d993ff23450",
  UserNotifications: "9c0303bc4a0070579238cadc9829c32783c0b6d97ca16ea4bffe3d2807c36fdc",
  VideoToolbox: "5b667061bc0fcb0d874480960912222ab21203f6afeb46b0921c618d41b9c089",
  CFNetwork: "e0d9139b30804538162fdef26bd7eab2a851c3c30e4b64beac6592603f173726",
  CoreText: "752513ed9ac3b7908a6baba0df24b0f49baf4d58d919925d2baa11ba9d88c56e",
};

const backends = "0aecd1c49152173d7cae31d899782e71a5861fe6dc4f7bdc6daa716a74b07a15";
const shared = ["Accessibility", "AuthenticationServices", "CoreText", "CoreVideo", "MediaPlayer"];
const editor = [...shared, "CoreServices"];
const browser = [...shared, "CFNetwork", "CoreGraphics", "CoreMIDI", "LocalAuthenticationEmbeddedUI",
  "UserNotifications", "VideoToolbox"];

function frameworks(app: ChromiumApp) {
  return app === "vscode" ? editor : browser;
}

// Store the selected defaults in the package for both launchers.
export function desktopArgs(app: ChromiumApp, execution: "native" | "vm" = "native") {
  // Keep the verified installation pinned between launches.
  // Fresh profiles would otherwise open the sign-in walkthrough every
  // time, even in the offline guest.
  if (app === "vscode") return ["--disable-gpu", "--disable-updates", "--disable-telemetry",
    "--skip-release-notes", "--skip-welcome"];
  const flags = ["--disable-gpu", "--disable-background-networking", "--disable-component-update",
    "--no-first-run", "--no-default-browser-check"];
  // Slow emulation can exceed Chromium's 15-second child connection
  // deadline. A renderer that already exited cannot paint the first page.
  if (execution === "vm") flags.push("--ipc-connection-timeout=120");
  return flags;
}

export function chromiumFrameworks(app: ChromiumApp) {
  return frameworks(app).flatMap(frameworkPaths);
}

function imports(name: string) {
  // Darling exports NSNetService and NSNetServiceBrowser from Foundation.
  if (name === "CFNetwork") return ["-reexport_framework", "Foundation"];
  if (name === "LocalAuthenticationEmbeddedUI") return ["-framework", "AppKit"];
  if (name === "Accessibility") return ["-framework", "Foundation"];
  return ["-framework", "CoreFoundation"];
}

export function withChromium<T>(
  runtime: ManagedDarling, app: ChromiumApp, prefix: string, fn: (settings: string[]) => T,
  execution: "native" | "vm" = "native",
) {
  const dir = mkdtempSync(join(libraryDirectory(prefix), ".browser-"));
  const guest = join("/usr/local/lib", basename(dir));
  try {
    for (const name of frameworks(app)) {
      const { file, link } = prepareFramework(runtime, dir, guest, name, hashes[name]);
      compileGuest(runtime, dir, "chromium/frameworks.m", file, [...link, ...imports(name)], "12.0",
        ["-DBUILD_" + name, "-Werror"]);
    }
    if (app === "chromium") {
      // The private CoreGraphics image locates its display backends by path.
      const source = join(runtime.system, "System/Library/Frameworks/CoreGraphics.framework/Versions/A/Resources");
      if (treeHash(source) !== backends) throw new Error("Unexpected CoreGraphics display backends");
      cpSync(source, join(dir, "Resources"), { recursive: true, verbatimSymlinks: true });
    }
    const library = "Desktop.dylib";
    const paceEditor = execution === "vm" && app === "vscode";
    compileGuest(runtime, dir, "chromium/desktop.m", library, [
      "-dylib", "-install_name", "@rpath/" + library, "-framework", "Foundation", "-framework", "AppKit",
      ...(app === "chromium" ? ["-framework", "AVFoundation"] : []),
      ...(paceEditor ? ["-framework", "QuartzCore"] : []),
    ], "12.0", ["-Werror", ...(app === "vscode" ? ["-DVSCODE"] : []),
      ...(paceEditor ? ["-DTRANSLATED_EDITOR"] : [])]);
    return fn(["DYLD_FRAMEWORK_PATH=" + guest, "DYLD_INSERT_LIBRARIES=" + join(guest, library)]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
