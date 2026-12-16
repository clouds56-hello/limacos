// Automated ARM64 cases share one guest and can check a sequence of files.
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { checkedVm, runArmGuest } from "../arm64/guest";
import { verifiedCli } from "../packaging/payload";
import { temporary } from "../core/process";
import { buildMetal } from "../packaging/compat";
import type { Plan } from "../planning/plan";

export function virtualCli(plan: Plan, cwd: string, cases: string[][], outputs: string[], timeouts?: number[]) {
  const vm = checkedVm(plan);
  return runArmGuest(vm, verifiedCli(plan), cwd, cases, outputs, timeouts);
}

export function virtualMetal(plan: Plan) {
  const vm = checkedVm(plan);
  if (!plan.metal) throw new Error("Expected the Metal test");
  return temporary(dir => {
    const work = join(dir, "work");
    mkdirSync(work);
    const executable = readFileSync(buildMetal(vm.runtime, dir));
    return runArmGuest(vm, { executable }, work, [[]], [], [240_000], "metal").cases[0];
  });
}
