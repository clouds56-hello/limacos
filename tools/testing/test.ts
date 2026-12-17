import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { verify, verifyDarlingAapt } from "./probe";
import { virtualCli, virtualMetal } from "./guest";
import { withNative } from "../packaging/stage";
import { verifyDesktop } from "./desktop";
import { buildProbe } from "../build/probe";
import { evidence, temporary, type Evidence } from "../core/process";
import { matchCommand } from "../profiles/registry";
import type { Health } from "../core/doctor";
import type { Plan, Job } from "../planning/plan";
import type { verifyStandalone } from "../build/signature";
import type { verifyBundle } from "../build/app";
import { captureNative, stopTestSession, type NativeLaunch } from "./native";
import { checkRecipe } from "../profiles/recipe";
import { forDisplay } from "../core/privacy";

type Result = Plan & Evidence & {
  status: "passed" | "failed" | "blocked";
  elapsedMs: number;
  error?: string;
};

export type Verification = ReturnType<typeof verifyStandalone> | ReturnType<typeof verifyBundle>;

type TestOptions = {
  destination?: string;
  verification?: Verification;
  onStart?: (plan: Plan, index: number) => void;
};

export function runTests(jobs: Job[], health: Health, options: TestOptions = {}) {
  // Native Darling prefixes are large. Share a disposable prefix while
  // CLI checks pass, leaving explicitly selected prefixes alone.
  const disposable = jobs.some(({ plan }) => plan.cliCommand && !plan.vm && !plan.prefix && !plan.missing.length);
  return disposable ? temporary(dir => runJobs(jobs, health, options, join(dir, "prefix")))
    : runJobs(jobs, health, options);
}

function runJobs(jobs: Job[], health: Health, { destination, verification, onStart }: TestOptions, prefix?: string) {
  let artifacts: string | undefined;
  if (destination) {
    mkdirSync(destination, { recursive: true });
    artifacts = mkdtempSync(join(resolve(destination), "run-"));
  }
  const results: Result[] = [];
  const binaries = new Map<string, string[]>();
  const started = new Date().toISOString();
  for (const job of jobs) {
    const { plan, target, recipe } = job;
    const { arch, runtime } = plan;
    const item: Result = { ...plan, ...evidence(), status: "blocked", elapsedMs: 0 };
    results.push(item);
    onStart?.(plan, results.length);
    if (plan.missing.length) continue;
    const start = performance.now();
    const testPrefix = plan.cliCommand && !plan.prefix && !plan.vm ? prefix : undefined;
    try {
      const dir = artifacts && join(artifacts, arch, recipe?.id ?? plan.name);
      if (dir) mkdirSync(dir, { recursive: true });
      const local = testPrefix ? { ...job, plan: { ...plan, prefix: testPrefix } } : job;
      const native = <T>(fn: (launch: NativeLaunch) => T) => withNative(local, health, [], {}, (cmd, env) =>
        fn({ cmd, env, managed: Boolean(plan.managedBuild) }));
      if (plan.compatibility || recipe?.window) {
        verifyDesktop(job, health, item, dir);
      } else if (plan.metal) {
        const result = plan.vm ? virtualMetal(plan) : native(launch =>
          temporary(work => captureNative(launch, work)));
        const expected = "Metal blit completed. Matched 4096 bytes.";
        if (result.status !== 0 || result.stdout.toString().trim() !== expected) {
          throw new Error("Metal exited with " + result.status + ". " + result.stdout + result.stderr.toString().slice(-512));
        }
        item.checks.push(expected, "Software Vulkan and Darling exited cleanly");
      } else if (recipe) {
        if (plan.vm) {
          checkRecipe(recipe, (cwd, cases, timeouts) => virtualCli(plan, cwd, cases, [], timeouts).cases, item, dir);
        } else {
          native(launch => checkRecipe(recipe, launch, item, dir));
        }
      } else {
        const live = health.host === "x86_64" && !health.missing.aapt2.length;
        const command = matchCommand(plan.sha256, arch, plan.file);
        if (command) {
          item.inputSha256 = plan.sha256;
          const run = (cwd: string, cases: string[][]) => plan.vm ? virtualCli(plan, cwd, cases, []).cases
            : native(launch =>
              cases.map(args => captureNative(launch, cwd, args)));
          command.verify({ host: health.host, arch }, run, item, dir);
        } else if (plan.vm) {
          verifyDarlingAapt((cwd, cases, outputs) => virtualCli(plan, cwd, cases, outputs),
            arch, item, dir, live, target.sha256!);
        } else if (runtime === "darling" && target.suite === "aapt2") {
          native(launch => verifyDarlingAapt(launch, arch, item, dir, live, target.sha256!));
        } else {
          // Probe tests also need direct access to its trace and rejection paths.
          if (!binaries.has(arch)) {
            const window = jobs.some(j => j.plan.arch === arch && j.target.suite === "counter" && !j.plan.missing.length);
            binaries.set(arch, buildProbe(health.platforms.find(p => p.arch === arch)!, window));
          }
          verify(target.suite!, arch, binaries.get(arch)!, item, dir, target.file, live);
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
      if (testPrefix) {
        // A failed initialization can leave a partial copy. Keep it out of
        // subsequent CLI checks. Explicit user prefixes never enter here.
        stopTestSession(health.managed?.launcher, testPrefix, { PATH: process.env.PATH });
        prefix = join(dirname(testPrefix), "prefix-" + results.length);
      }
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
