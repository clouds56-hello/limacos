import {
  chmodSync, copyFileSync, cpSync, linkSync, mkdirSync, readFileSync, readdirSync, writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { checkedVm, stageArmGuest } from "../arm64/guest";
import { verifyBundle } from "../build/app";
import { compileProbe, verifiedProgram } from "../build/probe";
import type { Health } from "../core/doctor";
import { temporary } from "../core/process";
import { checkBundle, root, verifyElf } from "../core/runtime";
import { verifyButterfly } from "../profiles/butterfly/profile";
import { verifyChromiumApp } from "../profiles/chromium/profile";
import { isChromiumApp, type ChromiumApp } from "../profiles/chromium/releases";
import { desktopProfile, matchCommand } from "../profiles/registry";
import type { Plan } from "../planning/plan";
import { prefixKey } from "../planning/prefix";
import { appRoot, type Target } from "../planning/target";
import { installation, runtimePins, verifyDarling, type ManagedDarling } from "../setup/darling";
import { fileHash, verifyHash } from "../setup/download";
import { addFenceWait, nativeGraphics } from "../setup/graphics";
import { desktopArgs, withChromium } from "./chromium";
import { buildMetal, prepareTauri, withUIKit } from "./compat";
import { withFlutter } from "./flutter";
import { writeCli, type CliProgram } from "./cli";

type Adapter =
  | { kind: "tauri" | "flutter"; directory: string; library: string }
  | { kind: "chromium"; app: ChromiumApp; directory: string; defaults: string[] }
  | { kind: "uikit"; directory: string }
  | { kind: "metal" };

export type Route =
  | { kind: "probe"; window: boolean }
  | { kind: "vm"; viewer?: string; metal: boolean }
  | { kind: "darling"; state: string; file?: string; sha256: string;
      managed?: ReturnType<typeof runtimePins>; adapter?: Adapter };

function probe(directory: string, plan: Plan, health: Health, window: boolean): Route {
  const platform = health.platforms.find(p => p.arch === plan.arch)!;
  const prepared = platform.prepared && checkBundle(root, health.host, plan.arch);
  const { file, renderer } = prepared
    ? { file: prepared.runner, renderer: prepared.window ? join(dirname(prepared.runner), "qt-window") : undefined }
    : compileProbe(platform, window);
  const runner = join(directory, "macho-probe");
  copyFileSync(file, runner);
  const hash = verifyElf(runner, plan.arch);
  if (prepared && plan.runnerSha256 !== hash) throw new Error("Probe changed after planning");
  if (window) {
    if (!renderer) throw new Error("Missing counter renderer");
    const view = join(directory, "qt-window");
    copyFileSync(renderer, view);
    verifyElf(view, health.host);
  } else writeFileSync(join(directory, "program"), verifiedProgram(plan), { mode: 0o600 });
  return { kind: "probe", window };
}

export function verifiedCli(plan: Plan): CliProgram {
  const executable = verifiedProgram(plan);
  const libraries = matchCommand(plan.sha256, plan.arch, plan.file)?.resources?.libraries(plan.file!, plan.arch);
  return { executable, libraries };
}

function vm(directory: string, plan: Plan): Route {
  const guest = checkedVm(plan);
  const viewer = plan.viewer?.replaceAll("{arch}", "arm64");
  if (viewer) {
    if (!plan.file || !plan.sha256) throw new Error("Missing ARM64 application");
    stageArmGuest(directory, guest, {
      profile: plan.compatibility ?? "window", file: plan.file, sha256: plan.sha256,
    }, { viewer: desktopProfile(plan.compatibility)?.initialWindow ?? viewer });
  } else if (plan.metal) {
    const bytes = temporary(dir => readFileSync(buildMetal(guest.runtime, dir)));
    stageArmGuest(directory, guest, { executable: bytes }, "metal");
  } else stageArmGuest(directory, guest, verifiedCli(plan));
  return { kind: "vm", viewer, metal: Boolean(plan.metal) };
}

function graphics(directory: string, runtime: ManagedDarling, flutter: boolean) {
  const source = nativeGraphics(runtime.arch);
  const dest = join(directory, "graphics");
  mkdirSync(dest);
  for (const file of readdirSync(source)) {
    if (file !== "libLLVM-21.so") copyFileSync(join(source, file), join(dest, file));
  }
  linkSync(join(dest, "libLLVM.so.21.1"), join(dest, "libLLVM-21.so"));
  if (flutter) addFenceWait("clang", dest, runtime.arch);
}

// Compile in a disposable prefix. Private library IDs include this
// guest directory name, which must also be used in the real prefix at launch.
function adapter(directory: string, runtime: ManagedDarling, plan: Plan, file: string): Adapter | undefined {
  if (plan.metal) {
    graphics(directory, runtime, false);
    return { kind: "metal" };
  }
  const profile = plan.compatibility;
  if (!profile) return;
  return temporary<Adapter>(prefix => {
    const libs = join(prefix, "usr/local/lib");
    const dest = join(directory, "compat");
    if (profile === "tauri" || profile === "deephud") {
      const library = basename(prepareTauri(runtime, prefix, profile, basename(file)));
      mkdirSync(dest);
      copyFileSync(join(libs, library), join(dest, library));
      return { kind: "tauri", directory: ".tauri-" + plan.sha256!.slice(0, 16), library };
    }
    const save = (settings: string[]): Adapter => {
      const directory = basename(settings[0]);
      cpSync(join(libs, directory), dest, {
        recursive: true, verbatimSymlinks: true, filter: path => !path.endsWith(".o"),
      });
      if (isChromiumApp(profile)) return { kind: "chromium", app: profile, directory, defaults: desktopArgs(profile) };
      return profile === "uikit" ? { kind: "uikit", directory }
        : { kind: "flutter", directory, library: basename(settings[1]) };
    };
    if (profile === "uikit") {
      const app = verifyBundle(dirname(file));
      if (app.mobile !== "ios" || app.sha256 !== plan.sha256) throw new Error("iOS bundle changed after inspection");
      return withUIKit(runtime, prefix, save);
    }
    if (isChromiumApp(profile)) {
      verifyChromiumApp(profile, plan.arch, dirname(dirname(dirname(file))));
      return withChromium(runtime, profile, prefix, save);
    }
    if (profile === "butterfly") verifyButterfly(file);
    graphics(directory, runtime, true);
    return withFlutter(runtime, prefix, save, profile === "flutter" ? file : undefined);
  });
}

function direct(directory: string, target: Target, plan: Plan, transient: boolean): Route {
  const runtime = plan.managedBuild ? verifyDarling(installation(plan.arch), plan.arch) : undefined;
  if (runtime && plan.runnerSha256 !== runtime.sha256) throw new Error("Managed Darling changed after planning");
  if (!runtime && (plan.compatibility || plan.metal)) throw new Error("Compatibility requires managed Darling");
  let file: string | undefined;
  if (plan.file) {
    const command = plan.mediaCommand ?? plan.cliCommand;
    if (command) {
      const app = join(directory, "app");
      mkdirSync(app);
      writeCli(app, command, verifiedCli(plan));
      file = join("app", command);
    } else if (!transient) {
      const bundle = appRoot(target);
      mkdirSync(join(directory, "app"));
      if (bundle) {
        const path = join("app", basename(bundle));
        cpSync(bundle, join(directory, path), { recursive: true, verbatimSymlinks: true });
        file = join(path, target.inventory!.main.name);
      } else {
        file = join("app", basename(plan.file));
        copyFileSync(plan.file, join(directory, file));
      }
    }
  } else {
    file = "program";
    const dest = join(directory, file);
    if (plan.metal) temporary(tmp => copyFileSync(buildMetal(runtime!, tmp), dest));
    else writeFileSync(dest, verifiedProgram(plan));
    chmodSync(dest, 0o700);
  }
  const executable = file ? join(directory, file) : plan.file!;
  if (plan.sha256) verifyHash(executable, plan.sha256);
  return {
    kind: "darling", file, sha256: plan.sha256 ?? fileHash(executable),
    state: prefixKey(plan, plan.recipe),
    managed: runtime && runtimePins(plan.arch),
    adapter: runtime && adapter(directory, runtime, plan, executable),
  };
}

export function payload(directory: string, target: Target, plan: Plan, health: Health, transient: boolean): Route {
  if (plan.runtime === "probe") return probe(directory, plan, health, target.suite === "counter");
  if (!transient) matchCommand(plan.sha256, plan.arch, plan.file)?.resources?.copyLicenses(plan.file!, directory);
  if (plan.vm) return vm(directory, plan);
  return direct(directory, target, plan, transient);
}
