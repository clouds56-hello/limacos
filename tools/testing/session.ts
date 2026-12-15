// Automated checks can share a prefix across multiple commands, capture
// frames and compare a whole batch in one VM. Interactive runs use crates/launcher.
import {
  closeSync, existsSync, mkdirSync, openSync, readFileSync, symlinkSync, writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { installation, verifyDarling, type ManagedDarling } from "../setup/darling";
import { buildMetal, prepareTauri, withUIKit } from "../packaging/compat";
import { verifyBundle } from "../build/app";
import { softwareMetal } from "../setup/graphics";
import { verifyButterfly } from "../profiles/butterfly";
import { withFlutter } from "../packaging/flutter";
import { checkedVm, runArmGuest } from "../arm64/guest";
import { sha256, verifiedProgram } from "../build/probe";
import { capture, temporary } from "../core/process";
import type { Launch } from "../profiles/recipe";
import type { Plan } from "../profiles/plan";

// Give the host-side launcher a separate home. Keep desktop integration but
// avoid inheriting build secrets, other Darling profiles or loader overrides.
export function managedEnvironment(launcher: string, prefix: string) {
  const home = prefix + ".home";
  mkdirSync(home, { mode: 0o700, recursive: true });
  const env: NodeJS.ProcessEnv = {
    HOME: home, PATH: dirname(launcher) + ":" + process.env.PATH,
    DPREFIX: prefix, DARLING_NONROOT: "1", XDG_RUNTIME_DIR: home,
  };
  for (const name of ["LANG", "LC_ALL", "TZ", "TERM", "DISPLAY", "XAUTHORITY",
    "DBUS_SESSION_BUS_ADDRESS", "LIBGL_ALWAYS_SOFTWARE"]) {
    if (process.env[name]) env[name] = process.env[name];
  }
  const authority = join(homedir(), ".Xauthority");
  if (env.DISPLAY && !env.XAUTHORITY && existsSync(authority)) env.XAUTHORITY = authority;
  return env;
}

// Linux limits a pathname socket to 107 bytes plus the terminating NUL.
// Keep a short alias alive through shutdown, including for deep checkouts.
export function withPrefix<T>(prefix: string, fn: (alias: string) => T): T {
  mkdirSync(prefix, { recursive: true, mode: 0o700 });
  const fd = openSync(prefix, "r");
  try {
    // flock locks the open file description that the child inherits on
    // stdin. Keeping fd open protects this prefix until shutdown completes.
    const lock = Bun.spawnSync({ cmd: ["flock", "-n", "0"], stdin: fd, stderr: "pipe" });
    if (lock.exitCode !== 0) throw new Error("Cannot lock Darling prefix. It may already be in use");
    if (Buffer.byteLength(prefix + "/.darlingserver.sock") <= 107) return fn(prefix);
    return temporary(dir => {
      const link = join(dir, "p");
      if (Buffer.byteLength(link + "/.darlingserver.sock") > 107) {
        throw new Error("Choose a shorter TMPDIR for the Darling server socket");
      }
      symlinkSync(resolve(prefix), link, "dir");
      return fn(link);
    });
  } finally {
    closeSync(fd);
  }
}

function withDarling<T>(plan: Plan, runner: string[], fn: (env: NodeJS.ProcessEnv, runtime?: ManagedDarling) => T): T {
  const prefix = plan.prefix!;
  if (!prefix) throw new Error("Darling requires a prefix");
  if ((plan.compatibility || plan.metal) && !plan.managedBuild) throw new Error("Compatibility requires managed Darling");
  if (!plan.managedBuild) {
    mkdirSync(prefix, { recursive: true, mode: 0o700 });
    return fn({ ...process.env, DPREFIX: prefix });
  }
  if (process.getuid?.() === 0) throw new Error("Run managed Darling as an ordinary user");
  const runtime = verifyDarling(installation(plan.arch), plan.arch);
  if (runner[0] !== runtime.launcher || plan.runnerSha256 !== runtime.sha256) {
    throw new Error("Managed Darling changed after planning");
  }
  return withPrefix(prefix, alias => {
    const env = managedEnvironment(runtime.launcher, prefix);
    env.DPREFIX = alias;
    // This launcher's help command initializes an empty prefix without starting
    // the server. Keep that diagnostic separate from the guest's byte streams.
    const help = capture([...runner, "--help"], env.HOME!, env, undefined, 120_000);
    if (!(help.stdout.includes("exec <") || help.stderr.includes("exec <"))) {
      throw new Error("Darling setup failed. " + help.stderr.toString().slice(-512));
    }
    let completed = false;
    try {
      const launchEnv = plan.compatibility === "deephud" || plan.compatibility === "tauri"
        ? { ...env, DYLD_INSERT_LIBRARIES: prepareTauri(runtime, prefix, plan.compatibility, basename(plan.file!)) } : env;
      const result = fn(launchEnv, runtime);
      completed = true;
      return result;
    } finally {
      const stop = capture([...runner, "shutdown"], env.HOME!, env, undefined, 20_000);
      if (completed && stop.status !== 0) throw new Error("Darling shutdown failed. " + stop.stderr.toString().slice(-512));
    }
  });
}

// Pass an argument vector to the launcher, never a shell command. "darling
// exec" resolves a host file and calls spawnBinary in the current launcher.
export function withLaunch<T>(
  plan: Plan, runner: string[], fn: (launch: Launch) => T,
): T {
  if (plan.missing.length) throw new Error(plan.missing.join(", "));
  if (plan.vm) throw new Error("The ARM64 guest needs a complete workload");
  if (plan.runtime === "probe") {
    const env = { ...process.env };
    if (!plan.file && plan.name === "counter") return fn({ cmd: [...runner, "--window"], env });
    return fn({ cmd: runner, env, input: verifiedProgram(plan) });
  }

  return withDarling(plan, runner, (env, runtime) => {
    const launch = (...args: string[]) => fn({ cmd: [...runner, "exec", ...args], env });
    if (plan.metal && runtime) {
      return temporary(dir => {
        return launch(...softwareMetal(plan.arch, plan.prefix!, buildMetal(runtime, dir)));
      });
    }
    if (plan.file) {
      if (plan.sha256 && sha256(readFileSync(plan.file)) !== plan.sha256) throw new Error("Guest changed after inspection");
      if (plan.compatibility === "uikit" && runtime) {
        const file = plan.file;
        const app = verifyBundle(dirname(file));
        if (app.mobile !== "ios" || app.sha256 !== plan.sha256) throw new Error("iOS bundle changed after inspection");
        return withUIKit(runtime, plan.prefix!, settings =>
          launch(join(plan.prefix!, "usr/bin/env"), ...settings, "/Volumes/SystemRoot" + file));
      }
      if ((plan.compatibility === "butterfly" || plan.compatibility === "flutter") && runtime) {
        const file = plan.file;
        if (plan.compatibility === "butterfly") verifyButterfly(file);
        return withFlutter(runtime, plan.prefix!, settings => temporary(stage =>
          launch(...softwareMetal(plan.arch, plan.prefix!, file, settings, stage))),
        plan.compatibility === "flutter" ? file : undefined);
      }
      return launch(plan.file);
    }
    return temporary(dir => {
      const path = join(dir, "aapt2");
      writeFileSync(path, verifiedProgram(plan), { mode: 0o700 });
      return launch(path);
    });
  });
}

export function virtualCli(plan: Plan, cwd: string, cases: string[][], outputs: string[], timeouts?: number[]) {
  const vm = checkedVm(plan);
  return runArmGuest(vm, verifiedProgram(plan), cwd, cases, outputs, timeouts);
}

export function virtualMetal(plan: Plan) {
  const vm = checkedVm(plan);
  if (!plan.metal) throw new Error("Expected the Metal test");
  return temporary(dir => {
    const work = join(dir, "work");
    mkdirSync(work);
    return runArmGuest(vm, readFileSync(buildMetal(vm.runtime, dir)), work, [[]], [], [240_000], "metal").cases[0];
  });
}
