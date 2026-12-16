import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { launcher } from "../build/linux";
import { packagedAapt } from "../build/probe";
import type { Health } from "../core/doctor";
import type { Arch } from "../core/platform";
import { capture, temporary } from "../core/process";
import { uiKitFramework } from "../packaging/compat";
import { chromiumFrameworks } from "../packaging/chromium";
import { flutterFrameworks } from "../packaging/flutter";
import { isButterfly } from "../profiles/butterfly/profile";
import { matchesChromiumApp } from "../profiles/chromium/profile";
import { isChromiumApp } from "../profiles/chromium/releases";
import type { Job } from "./plan";
import { appRoot, recipeMismatches, type Target } from "./target";
import type { Recipe } from "../profiles/recipe";

type Status = "resolved" | "planned" | "missing" | "wrong-arch" | "invalid" | "outside-root" | "unchecked";
type Import = {
  kind: "load" | "reexport" | "upward" | "weak" | "lazy";
  required: boolean;
  name: string;
  status: Status;
  target?: string;
  attempts?: { path: string; status: Status; declaredBy?: string }[];
};
type Summary = {
  resolved: number;
  requiredFailures: number;
  optionalFailures: number;
  unchecked: number;
  overrides: string[];
  plannedOverrides: string[];
};
type Graph = {
  arch: Arch;
  entry: string;
  entryStatus: Status;
  systemChecked: boolean;
  summary: Summary;
  images: { path: string; rpaths: string[]; dependencies: Import[] }[];
};
type Settings = {
  system?: string;
  frameworkPath?: string;
  recipe?: Recipe;
};

function wrappers(profile: Recipe["compatibility"]) {
  if (isChromiumApp(profile)) return chromiumFrameworks(profile);
  if (profile === "flutter" || profile === "butterfly") return flutterFrameworks;
  if (profile === "uikit") return [uiKitFramework];
  // Tauri and DeepHUD inject a library without replacing any framework.
  return [];
}

// A recipe describes future staging. Only model its frameworks for an
// eligible slice, even when the caller requests a different CPU explicitly.
export function wrapperIssue(target: Target, arch: Arch, recipe: Recipe) {
  const mismatch = recipeMismatches(target, recipe)[0];
  if (mismatch) return mismatch;
  const info = target.inventory;
  const platform = info?.main.slices.find(s => s.arch === arch)?.platform;
  if (recipe.compatibility === "uikit") {
    if (arch !== "arm64" || platform !== "iOS" || !info || !("flat" in info && info.flat)) {
      return "UIKit needs a flat ARM64 iOS device app";
    }
  } else if (isChromiumApp(recipe.compatibility)) {
    if (!matchesChromiumApp(recipe.compatibility, info, arch)) {
      return recipe.compatibility + " needs its pinned executable and framework for this CPU";
    }
  } else if (recipe.compatibility === "butterfly") {
    if (!isButterfly(info, arch)) return "Butterfly needs its pinned executable and frameworks";
  } else if (platform !== "macOS" || !info || !("bundleId" in info)) {
    return "Flutter needs a macOS application bundle";
  }
}

export function dependencies(mac: string, target: Target, arch: Arch, settings: Settings) {
  const root = appRoot(target);
  const profile = settings.recipe?.compatibility;
  const planned = wrappers(profile);
  if (settings.frameworkPath && planned.length) throw new Error("Choose a recipe or an existing framework directory");
  const profileWarning = planned.length && settings.recipe ? wrapperIssue(target, arch, settings.recipe) : undefined;
  function read(file: string): Graph {
    const cmd = [mac, "deps", file, "--arch", arch,
      ...(root ? ["--root", root] : []),
      ...(settings.system ? ["--system", settings.system] : []),
      ...(settings.frameworkPath ? ["--framework-path", settings.frameworkPath] : []),
      ...(profileWarning ? [] : planned.flatMap(path => ["--plan-framework", path]))];
    const result = capture(cmd, process.cwd(), process.env, undefined, 30_000);
    if (result.status !== 0 && result.status !== 1) {
      throw new Error("Dependency analysis failed. " + result.stderr.toString().trim());
    }
    const graph: Graph = JSON.parse(result.stdout.toString());
    if (graph.arch !== arch || (graph.summary.requiredFailures > 0) !== (result.status === 1)) {
      throw new Error("Unexpected native dependency report");
    }
    return graph;
  }

  if (!target.file && target.suite !== "aapt2") throw new Error("Expected an installed app or a Mach-O file");
  const graph = target.file ? read(target.file) : temporary(dir => {
    const file = join(dir, "aapt2");
    writeFileSync(file, packagedAapt("macosx"));
    return read(file);
  });
  const linked = new Set(graph.images.map(image => image.path));
  const embeddedOnly = (target.inventory?.embedded ?? []).map(file => ({
    path: "app/" + file.name, hasSlice: file.slices.some(slice => slice.arch === arch),
  })).filter(file => !linked.has(file.path));
  return { ...graph, profile, profileWarning, embeddedOnly };
}

export type Dependencies = ReturnType<typeof dependencies>;
export type DependencyCheck = Summary & {
  systemChecked: boolean; images: number; embeddedOnly: number; warnings: string[];
};

export function dependencyLine(summary: Summary) {
  return "Imports  " + summary.resolved + " resolved, " + summary.plannedOverrides.length + " planned wrappers, "
    + summary.requiredFailures + " required failures, " + summary.optionalFailures + " optional failures, "
    + summary.unchecked + " unchecked";
}

export function dependencyProblem(loader: string, dep: Import) {
  const tried = dep.attempts?.slice(0, 4).map(a => a.path).join(", ");
  const detail = tried ? " (tried " + tried + ")" : dep.name.startsWith("@rpath/") ? " (no run paths)" : "";
  return dep.status + " " + dep.name + " from " + loader + detail;
}

export function applyDependencies(job: Job, report: Dependencies) {
  const { plan, target } = job;
  const warnings: string[] = [];
  plan.dependencies = { ...report.summary, warnings, systemChecked: report.systemChecked,
    images: report.images.length, embeddedOnly: report.embeddedOnly.length };
  if (report.entryStatus !== "resolved") warnings.push("Dependency inspection " + report.entryStatus + " for " + report.entry);
  for (const image of report.images) {
    for (const dep of image.dependencies) {
      if (!dep.required || !["missing", "wrong-arch", "invalid"].includes(dep.status)) continue;
      // System prefixes and external launchers can supply other locations.
      // Only block a managed bundle when its own static search is conclusive.
      const local = plan.managedBuild && appRoot(target) && dep.name.startsWith("@")
        && (dep.attempts ?? []).every(attempt => attempt.path.startsWith("app/"));
      const message = dependencyProblem(image.path, dep);
      if (local) plan.missing.push(message);
      else warnings.push("Check dependency " + message);
    }
  }
}

// Keep planning usable when the optional static analysis cannot run. A
// prepared toolkit uses the same checksum-verified launcher as staging.
export function preflight(jobs: Job[], health: Health) {
  const inputs = jobs.filter(({ target, plan }) => plan.runtime === "darling"
    && (target.file || target.suite === "aapt2") && target.archs.includes(plan.arch));
  if (!inputs.length || health.missing.launcher.length) return;
  let mac: string;
  try {
    mac = launcher();
  } catch {
    for (const { plan } of inputs) plan.notes.push("Dependency check unavailable. Use deps to diagnose the launcher");
    return;
  }
  for (const job of inputs) {
    const { arch } = job.plan;
    const runtime = arch === health.host ? health.managed : health.armGuest?.runtime;
    try {
      applyDependencies(job, dependencies(mac, job.target, arch, { system: runtime?.system, recipe: job.recipe }));
    } catch {
      job.plan.notes.push("Dependency check unavailable. Use deps for details");
    }
  }
}
