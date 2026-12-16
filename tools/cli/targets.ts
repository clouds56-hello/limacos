import { existsSync } from "node:fs";
import { join } from "node:path";
import { launcher } from "../build/linux";
import { doctor } from "../core/doctor";
import { architectures, hostArch, type Arch } from "../core/platform";
import { chooseArch, requestedArch, targetArchitectures } from "../planning/architecture";
import { diagnostic, forDisplay } from "../core/privacy";
import { packaged, readBundle, root } from "../core/runtime";
import { runNative, stage } from "../packaging/stage";
import { desktopProfile, installedProfile, targetGroup } from "../profiles/registry";
import { dependencies, preflight } from "../planning/dependencies";
import { plan, type Job } from "../planning/plan";
import type { Mode } from "../planning/runtime";
import { resolveTarget, type Target } from "../planning/target";
import { readRecipe } from "../profiles/recipe";
import { discoverDarling } from "../setup/darling";
import { runTests } from "../testing/test";
import type { Options } from "./arguments";
import { print, showDependencies, showReport, showPlan } from "./output";

export async function targets(mode: Mode | "deps", input: string, values: Options, trailing: string[]) {
  if (mode === "run" && values.json) throw new Error("run forwards guest output. Use plan --json or test --json");
  const runtime = values.runtime ?? (values.vm ? "darling" : undefined);
  if (runtime !== undefined && runtime !== "darling" && runtime !== "probe") throw new Error("Expected --runtime probe or darling");
  const bundle = packaged ? readBundle(root) : undefined;
  const cliOnly = bundle && !Object.values(bundle.builds).some(b => b?.renderer);
  const name = input ?? (mode === "test" ? (runtime === "darling" ? "aapt2" : cliOnly ? "cli" : "all") : "");
  if (!name) throw new Error("Provide an executable, a bundle or a built-in target");
  const group = mode === "test" && (name === "all" || name === "cli");
  const tools = targetGroup(name);
  if (tools && (mode === "stage" || mode === "run")) {
    throw new Error(mode + " needs one CLI name, such as " + tools[0]);
  }
  if ((group || tools) && values.recipe) throw new Error("A recipe needs one target");
  const recipe = values.recipe ? readRecipe(values.recipe)
    : desktopProfile(name) ? readRecipe(join(root, "recipes", name + ".json")) : undefined;
  const host = hostArch();
  const requested = requestedArch(host, runtime, values.arch, values.vm);
  const suites = tools ?? (group ? (name === "all" ? ["aapt2", "counter", "hello"] : ["aapt2", "hello"]) : [name]);
  const inputs: { target: Target; arch: Arch }[] = [];
  for (const suite of suites) {
    const profile = installedProfile(suite);
    if (profile) {
      for (const arch of chooseArch(requested ?? "native", architectures, host)) {
        const path = profile.path(arch);
        if (!existsSync(path)) {
          throw new Error("Run bun mac.ts setup " + (tools ? name : profile.setup.name) + " --arch " + arch);
        }
        const target = await resolveTarget(path);
        if (!profile.matches(target, arch)) throw new Error("Unexpected installed " + suite + " executable for " + arch);
        inputs.push({ target, arch });
      }
      continue;
    }
    const target = await resolveTarget(suite);
    const selected = targetArchitectures(target, {
      host, mode, runtime, requested, group, recipe: Boolean(recipe), builds: bundle?.builds,
    });
    for (const arch of selected) {
      inputs.push({ target, arch });
    }
  }
  if (mode === "deps") {
    const mac = launcher();
    const systems = new Map<Arch, string | undefined>();
    for (const arch of new Set(inputs.map(input => input.arch))) {
      systems.set(arch, values.system ?? discoverDarling(arch).managed?.system);
    }
    const reports = inputs.map(({ target, arch }) => dependencies(mac, target, arch, {
      recipe, frameworkPath: values["framework-path"],
      system: systems.get(arch),
    }));
    if (values.deps) print(forDisplay({ ...inputs[0].target.inventory, dependencies: reports }));
    else if (values.json) print(forDisplay(reports));
    else forDisplay(reports).forEach(showDependencies);
    return reports.some(report => report.summary.requiredFailures) ? 1 : 0;
  }
  const health = doctor();
  const jobs: Job[] = inputs.map(({ target, arch }) => ({
    target, recipe, plan: plan(target, arch, health, mode, { runtime, recipe, prefix: values.prefix, vm: values.vm }),
  }));
  preflight(jobs, health);
  if (mode === "plan") {
    const plans = forDisplay(jobs.map(j => j.plan));
    values.json ? print(plans) : plans.forEach(showPlan);
    return jobs.some(j => j.plan.missing.length) ? 2 : 0;
  }
  if (mode === "test") {
    const report = runTests(jobs, health, {
      destination: values.artifacts,
      onStart: tools && !values.json ? (plan, index) => {
        console.error("Testing " + index + "/" + jobs.length + "  " + plan.name + "  " + plan.arch);
      } : undefined,
    });
    values.json ? print(report) : showReport(report);
    return report.passed ? 0 : 1;
  }
  if (mode === "stage") {
    const missing = [...new Set(jobs.flatMap(job => job.plan.missing))];
    if (missing.length) throw new Error(missing.join("\n"));
    const result = forDisplay(stage(values.output!, jobs, health));
    if (values.json) print(result);
    else console.log("Staged " + result.architectures.join(" and ") + " in " + result.destination + ". Run ./mac there.");
    return 0;
  }
  if (jobs.length !== 1) throw new Error("run needs one architecture. Use test for a matrix");
  const selected = jobs[0].plan;
  if (selected.missing.length) throw new Error(selected.missing.join("\n"));
  for (const warning of selected.dependencies?.warnings ?? []) console.error(diagnostic(warning));
  const desktop = desktopProfile(selected.compatibility);
  if (desktop) console.error(desktop.warning);
  if (selected.compatibility === "tauri") console.error("Tauri compatibility enabled. Exclusive fullscreen is unsupported.");
  if (selected.compatibility === "uikit") console.error("Experimental UIKit subset using AppKit under Darling.");
  if (selected.compatibility === "flutter") console.error("Flutter uses Skia on software Vulkan. MPS image scaling is unavailable.");
  for (const step of selected.manual ?? []) console.error("[ ] " + diagnostic(step));
  return runNative(jobs[0], health, trailing, values);
}
