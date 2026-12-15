import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { packagedAapt, sha256 } from "./probe";
import { temporary } from "./process";
import type { Launch } from "./recipe";
import type { Plan } from "./plan";

// Pass an argument vector to the launcher, never a shell command. "darling
// exec" resolves a host file and calls spawnBinary in the current launcher.
export function withLaunch<T>(
  plan: Plan, runner: string[], fn: (launch: Launch) => T,
): T {
  if (plan.missing.length) throw new Error(plan.missing.join(", "));
  const env = { ...process.env };
  if (plan.runtime === "probe") {
    if (!plan.file && plan.name === "counter") return fn({ cmd: [...runner, "--window"], env });
    const input = plan.file ? readFileSync(plan.file) : packagedAapt("macosx");
    if (sha256(input) !== plan.sha256) throw new Error("Guest changed after inspection");
    return fn({ cmd: runner, env, input });
  }

  const prefix = plan.prefix!;
  mkdirSync(prefix, { recursive: true, mode: 0o700 });
  env.DPREFIX = prefix;
  const launch = (path: string) => fn({ cmd: [...runner, "exec", path], env });
  if (plan.file) return launch(plan.file);
  return temporary(dir => {
    const path = join(dir, "aapt2");
    writeFileSync(path, packagedAapt("macosx"), { mode: 0o700 });
    return launch(path);
  });
}

export function execute(plan: Plan, runner: string[], args: string[]) {
  if (plan.runtime === "probe") {
    if (plan.name === "counter" && args.length) throw new Error("The counter takes no arguments");
    if (args[0] === "--window") throw new Error("Use run counter for the window");
  }
  return withLaunch(plan, runner, launch => {
    const result = Bun.spawnSync({
      cmd: [...launch.cmd, ...args], env: launch.env, stdin: launch.input ?? "inherit",
      stdout: "inherit", stderr: "inherit",
    });
    if (result.signalCode) throw new Error("Guest stopped with " + result.signalCode);
    return result.exitCode ?? 1;
  });
}
