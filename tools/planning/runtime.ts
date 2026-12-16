import { probeInputs } from "../build/probe";
import type { Health } from "../core/doctor";
import type { Arch } from "../core/platform";
import type { Recipe } from "../profiles/recipe";
import { desktopProfile, matchCommand } from "../profiles/registry";
import type { Target } from "./target";

export type Runtime = "probe" | "darling";
export type Mode = "plan" | "stage" | "run" | "test";
export type PlanOptions = { runtime?: Runtime; recipe?: Recipe; prefix?: string; vm?: boolean };

export type Request = {
  target: Target;
  arch: Arch;
  health: Health;
  mode: Mode;
  options: PlanOptions;
};

export function selectRuntime({ target, arch, health, mode, options }: Request) {
  const { recipe, vm } = options;
  const pinned = Boolean(target.sha256 && probeInputs.has(target.sha256));
  const known = Boolean(target.suite || pinned);
  const runtime: Runtime = options.runtime ?? (known && !vm ? "probe" : "darling");
  const platform = health.platforms.find(p => p.arch === arch)!;
  const info = target.inventory;
  const selected = info?.main.slices.find(slice => slice.arch === arch);
  const bundleId = info && "bundleId" in info ? info.bundleId : undefined;
  const flat = Boolean(info && "flat" in info && info.flat);
  const desktop = desktopProfile(recipe?.compatibility);
  const matchesProfile = desktop?.matches(target, arch);
  const command = matchCommand(target.sha256, arch, target.file);
  const cliCommand = command?.kind === "homebrew" || command?.kind === "interpreter" ? command.name : undefined;

  // Reviewed targets can select a managed guest automatically. Other CLIs
  // and project windows require an explicit VM request.
  const standalone = Boolean(vm && target.file && info && !("bundleId" in info) &&
    selected?.platform === "macOS" && selected.entry && !recipe?.compatibility);
  const supported = standalone || target.metal || command || matchesProfile ||
    (target.suite === "aapt2" && pinned) || (recipe?.window && vm && bundleId);
  const guest = runtime === "darling" && health.host === "x86_64" && arch === "arm64" && supported
    ? health.armGuest : undefined;
  const managed = guest ? guest.runtime : runtime === "darling" ? health.managed : undefined;
  const translator = runtime === "probe" ? platform.translator : guest?.emulator ?? null;
  const interactive = mode === "run" || mode === "stage";
  const viewer = guest && interactive && (matchesProfile || recipe?.window)
    ? recipe?.window?.title ?? desktop?.title : undefined;

  return {
    runtime, translator, platform, guest, managed, interactive, viewer, standalone,
    known, selected, bundleId, flat, command, cliCommand, desktop, matchesProfile,
  };
}

export type Route = ReturnType<typeof selectRuntime>;
