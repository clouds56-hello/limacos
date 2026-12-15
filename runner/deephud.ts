import {
  existsSync, lstatSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync,
} from "node:fs";
import { join } from "node:path";
import { inspect } from "../experiments/macho/inspect";
import { type ManagedDarling } from "./darling";
import { obtain, runnerHome, type Asset } from "./download";
import { capture } from "./process";
import { root } from "./runtime";
import type { Arch } from "./platform";

const release = "1.0.0";
const bundleId = "com.deepworkhud.desktop";
const platforms = {
  x86_64: {
    archive: "DeepHUD_x64.app.tar.gz",
    sha256: "f19a038d61138e35139d426451e5f0a767fc9d8407bcad4e6a273b818a098e2b",
    executable: "e5cbaa7d9e52c5a3bde8d129119a7957b4dd2246c21053f59e6151b17d73aa59",
  },
  arm64: {
    archive: "DeepHUD_aarch64.app.tar.gz",
    sha256: "4d091bbb5ff81d845e5034a3696075b3e3837464055641d18c4e7c0b059bac74",
    executable: "a0ce867d34187e7804e1e495306049e98bae8d3f1e193c504c97a5b4936bd323",
  },
};

export function deepHudPath(arch: Arch) {
  return join(runnerHome(), "apps", "deephud", release, arch, "DeepHUD.app");
}

export function isDeepHud(info: Awaited<ReturnType<typeof inspect>> | undefined, arch: Arch) {
  return !!info && "bundleId" in info && info.bundleId === bundleId && info.version === release &&
    info.main.name === "Contents/MacOS/deephud" && info.main.sha256 === platforms[arch].executable &&
    info.main.slices.length === 1 && info.main.slices[0].arch === arch;
}

export async function setupDeepHud(archs: Arch[], from?: string) {
  const apps = [];
  for (const arch of archs) {
    const directory = join(runnerHome(), "apps", "deephud", release, arch);
    const destination = deepHudPath(arch);
    const pin = platforms[arch];
    const reused = existsSync(destination);
    if (!reused) {
      const asset: Asset = {
        name: pin.archive, sha256: pin.sha256,
        url: "https://github.com/hktjayaranga/deephud/releases/download/v" + release + "/" + pin.archive,
      };
      const archive = obtain(asset, from);
      mkdirSync(directory, { recursive: true, mode: 0o700 });
      const scratch = mkdtempSync(join(directory, ".unpack-"));
      try {
        const result = capture(["tar", "--no-same-owner", "--no-same-permissions", "-xzf", archive],
          scratch, { PATH: process.env.PATH }, undefined, 60_000);
        if (result.status !== 0) throw new Error("Cannot unpack DeepHUD. " + result.stderr.toString().slice(-512));
        const bundle = join(scratch, "DeepHUD.app");
        if (!isDeepHud(await inspect(bundle), arch)) throw new Error("Unexpected DeepHUD bundle");
        renameSync(bundle, destination);
      } finally {
        rmSync(scratch, { recursive: true, force: true });
      }
    }
    if (!isDeepHud(await inspect(destination), arch)) throw new Error("Unexpected DeepHUD installation");
    apps.push({ name: "DeepHUD", system: "macos", arch, reused, release, bundleId, sha256: pin.executable });
  }
  return apps;
}

export function deepHudRequirements(runtime: ManagedDarling | undefined, automated: boolean) {
  const missing: string[] = [];
  if (!runtime) missing.push("DeepHUD compatibility needs managed Darling. Unset DARLING_BIN and run setup deephud");
  else for (const framework of ["AppKit", "WebKit"]) {
    if (!runtime.frameworks.includes(framework)) missing.push(framework);
  }
  const tools = ["clang", "ld64.lld"];
  if (automated) tools.push("xvfb-run", "Xvfb", "xauth", "xdotool", "xwd", "dbus-run-session", "busctl", "magick");
  return missing.concat(tools.filter(tool => !Bun.which(tool)));
}

// Only the managed prefix receives this library. Never install into a
// symlinked host directory, the shared runtime or the application itself.
export function prepareDeepHud(runtime: ManagedDarling, prefix: string) {
  let directory = realpathSync(prefix);
  for (const part of ["usr", "local", "lib"]) {
    directory = join(directory, part);
    if (!existsSync(directory)) mkdirSync(directory, { mode: 0o755 });
    if (!lstatSync(directory).isDirectory()) throw new Error("Unsafe DeepHUD library directory");
  }
  const stage = mkdtempSync(join(directory, ".compat-"));
  const name = "mac-runner-deephud.dylib";
  try {
    const commands = [
      ["clang", "-target", runtime.arch + "-apple-macos11.0", "-fblocks", "-nostdinc", "-O2", "-Wall", "-Wextra",
        "-c", join(root, "experiments/darling/deephud.m"), "-o", "compat.o"],
      ["ld64.lld", "-dylib", "-install_name", "@rpath/" + name, "-arch", runtime.arch,
        "-platform_version", "macos", "11.0", "15.5", "-no_fixup_chains", "-syslibroot", runtime.system,
        "-L" + join(runtime.system, "usr/lib"), "-lSystem.B", "-lobjc.A", "-o", name, "compat.o"],
    ];
    for (const cmd of commands) {
      const result = capture(cmd, stage, { PATH: process.env.PATH, HOME: stage }, undefined, 60_000);
      if (result.status !== 0) throw new Error("DeepHUD compatibility build failed. " + result.stderr.toString().slice(-1024));
    }
    renameSync(join(stage, name), join(directory, name));
    return "/usr/local/lib/" + name;
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}
