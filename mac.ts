#!/usr/bin/env bun
import { realpathSync } from "node:fs";
import { parse } from "./tools/cli/arguments";
import { build } from "./tools/cli/build";
import { help, print, showHealth, showReport } from "./tools/cli/output";
import { setup } from "./tools/cli/setup";
import { targets } from "./tools/cli/targets";
import { inspect } from "./tools/core/inspect";
import { doctor } from "./tools/core/doctor";
import { architectures } from "./tools/core/platform";
import { chooseArch } from "./tools/planning/architecture";
import { diagnostic, forDisplay } from "./tools/core/privacy";
import { prepare } from "./tools/packaging/prepare";
import { readRecipe } from "./tools/profiles/recipe";
import { checkProject } from "./tools/testing/project";

export async function main(argv: string[]): Promise<number> {
  const { positionals, values, separator, trailing } = parse(argv);
  const [mode, input] = positionals;
  if (!mode || values.help || mode === "help") { console.log(help); return 0; }
  if (positionals.length > 2 || (separator >= 0 && mode !== "run")) {
    throw new Error("Only run accepts extra guest arguments after --");
  }
  if ((values.input !== undefined || values.collect) && mode !== "run") {
    throw new Error("--input and --collect are for run in the ARM64 CLI guest");
  }
  if (values.artifacts !== undefined && !["run", "test", "check"].includes(mode)) {
    throw new Error("--artifacts is for check, test or run with --collect");
  }
  if (mode === "stage" && (!input || !values.output || values.prefix !== undefined)) {
    throw new Error("Expected stage <target> --output <new-directory> [--arch both] [--vm] [--recipe file]. Set --prefix at launch");
  }
  if (values.output !== undefined && mode !== "build" && mode !== "stage") throw new Error("--output is for build or stage");
  if (values.deps && mode !== "inspect") throw new Error("--deps is for inspect");
  const analyze = mode === "deps" || (mode === "inspect" && values.deps);
  if (!analyze && (values.system !== undefined || values["framework-path"] !== undefined)) {
    throw new Error("--system and --framework-path are for deps or inspect --deps");
  }
  const buildFlags = [values.bin, values["bundle-id"], values.resources, values.tauri, values.flutter, values.platform];
  if (mode !== "build" && buildFlags.some(v => v !== undefined)) {
    throw new Error("--bin, --bundle-id, --tauri, --flutter, --platform and --resources are for build");
  }
  if (mode === "check") {
    if (!input || !values.recipe || values.from !== undefined || values.runtime !== undefined ||
      values.prefix !== undefined || values["cli-only"]) {
      throw new Error("Expected check <project> --recipe <file> [--arch both] [--vm] [--artifacts directory]");
    }
    const report = await checkProject(input, readRecipe(values.recipe), values);
    values.json ? print(report) : showReport(report);
    return report.passed ? 0 : 1;
  }
  if (mode === "build" || mode === "verify-signature") return build(mode, input, values);
  if (mode === "setup") return setup(input, values);
  if (values.from !== undefined) throw new Error("--from is for setup");
  if (analyze) {
    if (!input || values.prefix !== undefined || values.runtime !== undefined || values["cli-only"] ||
      values.system === "" || values["framework-path"] === "") {
      throw new Error("Expected a dependency target, optional architecture, recipe and search directories");
    }
    return targets("deps", values.deps ? realpathSync(input) : input, values, []);
  }
  if (values.vm && !["run", "test", "plan", "stage"].includes(mode)) throw new Error("--vm is for setup, plan, stage, run or test");
  if (mode === "prepare") {
    if (!input || values.recipe || values.prefix || values.runtime) {
      throw new Error("Expected prepare <new-directory> [--arch both] [--cli-only]");
    }
    const archs = chooseArch(values.arch ?? "both", architectures);
    const result = forDisplay(prepare(input, archs, doctor(), !values["cli-only"]));
    if (values.json) print(result);
    else console.log("Prepared " + archs.join(" and ") + " in " + result.destination);
    return 0;
  }
  if (values["cli-only"]) throw new Error("--cli-only is for prepare");
  if (mode === "inspect" || mode === "doctor") {
    if (values.arch || values.runtime || values.recipe || values.prefix) throw new Error("Unexpected options for " + mode);
    if (mode === "inspect") {
      if (!input) throw new Error("Expected inspect <file or .app>");
      print(forDisplay(await inspect(input)));
    } else {
      if (input) throw new Error("doctor takes no target");
      const health = forDisplay(doctor());
      values.json ? print(health) : showHealth(health);
    }
    return 0;
  }
  if (mode !== "run" && mode !== "plan" && mode !== "test" && mode !== "stage") throw new Error("Unknown command. Run bun mac.ts --help");
  return targets(mode, input, values, trailing);
}

if (import.meta.main) {
  try {
    process.exitCode = await main(process.argv.slice(2));
  } catch (error) {
    const message = diagnostic(error instanceof Error ? error.message : String(error));
    if (process.argv.includes("--json")) print({ error: message });
    else console.error(message);
    process.exitCode = 2;
  }
}
