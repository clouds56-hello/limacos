import type { Health } from "../core/doctor";
import type { Arch } from "../core/platform";
import type { Recipe } from "../profiles/recipe";
import type { DependencyCheck } from "./dependencies";
import { prefixFor } from "./prefix";
import { requirements } from "./requirements";
import { selectRuntime, type Mode, type PlanOptions } from "./runtime";
import type { Target } from "./target";

export function plan(target: Target, arch: Arch, health: Health, mode: Mode, options: PlanOptions = {}) {
  const request = { target, arch, health, mode, options };
  const route = selectRuntime(request);
  const { runtime, translator, platform, guest, managed, viewer, standalone, command, matchesProfile } = route;
  const { recipe } = options;
  const { missing, notes } = requirements(request, route);
  const prefix = prefixFor(request, route);

  return {
    name: target.name, host: health.host, arch, runtime, translator, prefix,
    mediaCommand: command?.kind === "ffmpeg" ? command.name : undefined,
    cliCommand: command?.kind === "homebrew" ? command.name : undefined,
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
