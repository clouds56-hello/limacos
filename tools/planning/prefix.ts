import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { runnerHome } from "../core/runtime";
import type { Request, Route } from "./runtime";
import type { Target } from "./target";

export function prefixKey(target: Pick<Target, "sha256" | "metal">, recipe?: string) {
  return recipe ?? target.sha256?.slice(0, 16) ?? (target.metal ? "metal" : "app");
}

export function prefixFor({ target, arch, mode, options }: Request, route: Route) {
  if (route.runtime === "probe" || route.guest) return;
  const { prefix, recipe } = options;
  if (mode === "test") {
    if (recipe?.compatibility || recipe?.window) return;
    if (route.command?.kind === "homebrew" && !prefix) return;
  }
  if (prefix !== undefined) return resolve(prefix);
  const state = process.env.XDG_STATE_HOME || join(homedir(), ".local/state");
  const base = route.managed ? join(runnerHome(), "prefixes", route.managed.build) : join(state, "mac-runner", "prefixes");
  return resolve(base, prefixKey(target, recipe?.id), arch);
}
