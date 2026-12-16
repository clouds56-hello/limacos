import { existsSync } from "node:fs";
import { join } from "node:path";
import { launcher } from "../build/linux";
import { architectures, chooseArch, doctor, hostArch, type Arch } from "../core/platform";
import { diagnostic, forDisplay } from "../core/privacy";
import { packaged, readBundle, root } from "../core/runtime";
import { runNative, stage } from "../packaging/stage";
import { deepHudPath, isDeepHud } from "../profiles/deephud";
import { ffmpegCommand, ffmpegPath } from "../profiles/ffmpeg";
import { isRipgrep, ripgrepPath } from "../profiles/ripgrep";
import { butterflyPath, isButterfly } from "../profiles/butterfly";
import { dependencies, preflight } from "../profiles/dependencies";
import { plan, resolveTarget, type Job, type Mode, type Target } from "../profiles/plan";
import { readRecipe } from "../profiles/recipe";
import { discoverDarling } from "../setup/darling";
import { runTests } from "../testing/test";
import type { Options } from "./arguments";
import { print, showDependencies, showReport, showPlan } from "./output";

export async function targets(mode: Mode | "deps", input: string, values: Options, trailing: string[]) {
  if (mode === "run" && values.json) throw new Error("run forwards guest output. Use plan --json or test --json");
  const runtime = values.runtime ?? (values.vm ? "darling" : undefined);
  if (runtime !== undefined && runtime !== "darling" && runtime !== "probe") throw new Error("Expected --runtime probe or darling");
  // Prepared runtimes can deliberately contain one CPU or just the CLI.
  // Derive defaults from the locked inventory, never from whichever binaries
  // happen to pass validation. Explicit requests are always enforced.
  const bundle = packaged ? readBundle(root) : undefined;
  const cliOnly = bundle && !Object.values(bundle.builds).some(b => b?.renderer);
  const name = input ?? (mode === "test" ? (runtime === "darling" ? "aapt2" : cliOnly ? "cli" : "all") : "");
  if (!name) throw new Error("Provide an executable, a bundle or a built-in target");
  const group = mode === "test" && (name === "all" || name === "cli");
  if (group && values.recipe) throw new Error("A recipe needs one test target");
  const recipe = values.recipe ? readRecipe(values.recipe)
    : ["deephud", "butterfly"].includes(name) ? readRecipe(join(root, "recipes", name + ".json")) : undefined;
  const host = hostArch();
  if (values.vm && (runtime !== "darling" || host !== "x86_64" ||
      (values.arch && !["arm64", "both"].includes(values.arch)))) {
    throw new Error("--vm needs Darling on Intel Linux and --arch arm64 or both");
  }
  const requested = values.arch ?? (values.vm ? "arm64" : undefined);
  const suites = group ? (name === "all" ? ["aapt2", "counter", "hello"] : ["aapt2", "hello"]) : [name];
  const inputs: { target: Target; arch: Arch }[] = [];
  for (const suite of suites) {
    const media = suite === "ffmpeg" || suite === "ffprobe";
    if (suite === "deephud" || suite === "ripgrep" || suite === "butterfly" || media) {
      for (const arch of chooseArch(requested ?? "native", [...architectures], host)) {
        const path = media ? ffmpegPath(suite, arch) : suite === "deephud" ? deepHudPath(arch) :
          suite === "butterfly" ? butterflyPath() : ripgrepPath("macos", arch);
        if (!existsSync(path)) throw new Error("Run bun mac.ts setup " + (media ? "ffmpeg" : suite) + " --arch " + arch);
        const target = await resolveTarget(path);
        const valid = media ? ffmpegCommand(target.sha256, arch) === suite :
          suite === "deephud" ? isDeepHud(target.inventory, arch) :
          suite === "butterfly" ? isButterfly(target.inventory, arch) : isRipgrep(target.sha256, arch);
        if (!valid) {
          throw new Error("Unexpected installed " + suite + " executable for " + arch);
        }
        inputs.push({ target, arch });
      }
      continue;
    }
    const target = await resolveTarget(suite);
    const matrix = mode === "test" && !target.file && target.suite && target.suite !== "hello" && !recipe && runtime !== "darling";
    const built = architectures.filter(arch => bundle?.builds[arch]);
    const soleBuild = built.length === 1 ? built[0] : undefined;
    const choice = requested ?? (mode !== "deps" && soleBuild && target.suite && !target.file && runtime !== "darling"
      ? soleBuild : (matrix ? "both" : "auto"));
    for (const arch of chooseArch(choice, target.archs, host)) {
      // Only x86_64 versions of the two legacy Go samples exist.
      if (group && suite === "hello" && arch !== "x86_64") continue;
      inputs.push({ target, arch });
    }
  }
  if (mode === "deps") {
    const mac = launcher();
    const reports = inputs.map(({ target, arch }) => dependencies(mac, target, arch, {
      recipe, frameworkPath: values["framework-path"],
      system: values.system ?? discoverDarling(arch).managed?.system,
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
    const report = runTests(jobs, health, values.artifacts);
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
  if (selected.compatibility === "deephud") console.error("DeepHUD compatibility enabled. Audio playback is unavailable.");
  if (selected.compatibility === "tauri") console.error("Tauri compatibility enabled. Exclusive fullscreen is unsupported.");
  if (selected.compatibility === "uikit") console.error("Experimental UIKit subset using AppKit under Darling.");
  if (selected.compatibility === "butterfly") console.error("Butterfly uses Skia on software Vulkan. MPS image scaling is unavailable.");
  if (selected.compatibility === "flutter") console.error("Flutter uses Skia on software Vulkan. MPS image scaling is unavailable.");
  for (const step of selected.manual ?? []) console.error("[ ] " + diagnostic(step));
  return runNative(jobs[0], health, trailing, values);
}
