import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { verify, verifyDarlingAapt } from "./probe";
import { virtualCli, virtualMetal, withLaunch } from "../packaging/launch";
import { verifyDesktop } from "./desktop";
import { buildProbe } from "../build/probe";
import { capture, evidence, type Evidence } from "../core/process";
import { isRipgrep, verifyRipgrep } from "../profiles/ripgrep";
import type { Health } from "../core/platform";
import type { Plan, Target } from "../profiles/plan";
import type { verifyFile } from "../build/signature";
import type { verifyBundle } from "../build/app";
import { checkRecipe, type Recipe } from "../profiles/recipe";
import { forDisplay } from "../core/privacy";

export type Job = { plan: Plan; target: Target; recipe?: Recipe };
type Result = Plan & Evidence & {
  status: "passed" | "failed" | "blocked";
  elapsedMs: number;
  error?: string;
};

export type Verification = ReturnType<typeof verifyFile> | ReturnType<typeof verifyBundle>;

export function runTests(jobs: Job[], health: Health, destination?: string, verification?: Verification) {
  let artifacts: string | undefined;
  if (destination) {
    mkdirSync(destination, { recursive: true });
    artifacts = mkdtempSync(join(resolve(destination), "run-"));
  }
  const results: Result[] = [];
  const binaries = new Map<string, string[]>();
  const started = new Date().toISOString();
  for (const { plan, target, recipe } of jobs) {
    const { arch, runtime } = plan;
    const item: Result = { ...plan, ...evidence(), status: "blocked", elapsedMs: 0 };
    results.push(item);
    if (plan.missing.length) continue;
    const start = performance.now();
    try {
      const dir = artifacts && join(artifacts, arch, recipe?.id ?? plan.name);
      if (dir) mkdirSync(dir, { recursive: true });
      let runner = [health.tools.darling!];
      if (runtime === "probe") {
        // Reuse one build for a combined suite, while keeping CLI-only runs Qt-free.
        const window = jobs.some(j => j.plan.arch === arch && j.target.suite === "counter" && !j.plan.missing.length);
        if (!binaries.has(arch)) {
          binaries.set(arch, buildProbe(health.platforms.find(p => p.arch === arch)!, window));
        }
        runner = binaries.get(arch)!;
      }
      if (plan.compatibility || recipe?.window) {
        verifyDesktop(plan, runner, item, dir, recipe?.window);
      } else if (plan.metal) {
        const result = plan.vm ? virtualMetal(plan) : withLaunch(plan, runner, launch =>
          capture(launch.cmd, launch.env.HOME!, launch.env, undefined, 60_000));
        const expected = "Metal blit completed. Matched 4096 bytes.";
        if (result.status !== 0 || result.stdout.toString().trim() !== expected) {
          throw new Error("Metal exited with " + result.status + ". " + result.stdout + result.stderr.toString().slice(-512));
        }
        item.checks.push(expected, "Software Vulkan and Darling exited cleanly");
      } else if (recipe) {
        if (plan.vm) {
          checkRecipe(recipe, (cwd, cases, timeouts) => virtualCli(plan, cwd, cases, [], timeouts).cases, item, dir);
        } else {
          withLaunch(plan, runner, launch => checkRecipe(recipe, launch, item, dir));
        }
      } else {
        const live = health.host === "x86_64" && !health.missing.aapt2.length;
        if (isRipgrep(plan.sha256, arch)) {
          item.inputSha256 = plan.sha256;
          verifyRipgrep(health.host, (cwd, cases) => plan.vm ? virtualCli(plan, cwd, cases, []).cases
            : withLaunch(plan, runner, launch =>
              cases.map(args => capture([...launch.cmd, ...args], cwd, launch.env, undefined, 60_000))), item, dir);
        } else if (plan.vm) {
          verifyDarlingAapt((cwd, cases, outputs) => virtualCli(plan, cwd, cases, outputs),
            arch, item, dir, live, target.sha256!);
        } else if (runtime === "darling" && target.suite === "aapt2") {
          withLaunch(plan, runner, launch => verifyDarlingAapt(launch, arch, item, dir, live, target.sha256!));
        } else {
          verify(target.suite!, arch, runner, item, dir, target.file, live);
        }
        // Compare only the deterministic built-in workflows. User recipes
        // can legitimately print a CPU name or other architecture-specific data.
        const prior = results.find(r => r.name === plan.name && r.status === "passed" && r.arch !== arch);
        if (prior && Object.keys(item.outputs).length) {
          if (!isDeepStrictEqual(prior.outputs, item.outputs)) throw new Error("Output hashes differ from " + prior.arch);
          item.checks.push("Output hashes match " + prior.arch);
        }
      }
      item.status = "passed";
    } catch (error) {
      item.status = "failed";
      item.error = error instanceof Error ? error.message : String(error);
    } finally {
      item.elapsedMs = Math.round(performance.now() - start);
    }
  }
  const report = forDisplay({
    started, host: health.host, tools: health.tools, artifacts, verification, results,
    passed: results.length > 0 && results.every(r => r.status === "passed"),
  });
  if (artifacts) writeFileSync(join(artifacts, "report.json"), JSON.stringify(report, null, 2) + "\n");
  return report;
}
