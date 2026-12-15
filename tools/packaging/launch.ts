import {
  closeSync, existsSync, mkdirSync, openSync, readFileSync, symlinkSync, writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { installation, verifyDarling, type ManagedDarling } from "../setup/darling";
import { compileGuest, prepareTauri, withUIKit } from "./compat";
import { verifyBundle } from "../build/app";
import { softwareMetal } from "../setup/graphics";
import { verifyButterfly } from "../profiles/butterfly";
import { withFlutter } from "./flutter";
import { ViewerClosed } from "../arm64/display";
import { checkCollectedNames, copyGuestInputs, saveGuestFiles } from "../arm64/files";
import { armGuest, runArmGuest } from "../arm64/guest";
import { packagedAapt, sha256 } from "../build/probe";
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
    const input = plan.file ? readFileSync(plan.file) : packagedAapt("macosx");
    if (sha256(input) !== plan.sha256) throw new Error("Guest changed after inspection");
    return fn({ cmd: runner, env, input });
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
      writeFileSync(path, packagedAapt("macosx"), { mode: 0o700 });
      return launch(path);
    });
  });
}

function buildMetal(runtime: ManagedDarling, directory: string) {
  compileGuest(runtime, directory, "metal/metal.m", "metal", ["-framework", "Foundation", "-framework", "Metal"]);
  return join(directory, "metal");
}

export function checkedVm(plan: Plan) {
  const vm = armGuest();
  if (plan.vm !== "linux-arm64" || plan.missing.length || vm.emulator !== plan.translator ||
      !vm.runtime || vm.runtime.sha256 !== plan.runnerSha256) {
    throw new Error("ARM64 guest configuration changed after planning");
  }
  return { ...vm, runtime: vm.runtime };
}

export function virtualCli(plan: Plan, cwd: string, cases: string[][], outputs: string[], timeouts?: number[]) {
  const vm = checkedVm(plan);
  const input = plan.file ? readFileSync(plan.file) : packagedAapt("macosx");
  if (sha256(input) !== plan.sha256) throw new Error("Guest changed after inspection");
  return runArmGuest(vm, input, cwd, cases, outputs, timeouts);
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

type RunFiles = { input?: string; collect?: string[]; artifacts?: string };

// VM streams are already bounded and buffered. Finish both writes before
// returning the guest's status, including when a caller captures a pipe.
function forwardGuest(result: { stdout: Buffer; stderr: Buffer }) {
  if (result.stdout.length) writeFileSync(1, result.stdout);
  if (result.stderr.length) writeFileSync(2, result.stderr);
}

export function execute(plan: Plan, runner: string[], args: string[], files: RunFiles = {}) {
  const { input, collect = [], artifacts } = files;
  if (input !== undefined || collect.length || artifacts !== undefined) {
    if (!plan.vm || plan.viewer || plan.metal) throw new Error("File transfer requires an ARM64 CLI run in the VM");
    if ((artifacts !== undefined || collect.length) && (!artifacts || !collect.length)) {
      throw new Error("Use --collect with --artifacts to save files from the guest");
    }
    checkCollectedNames(collect);
  }
  if (plan.metal && args.length) throw new Error("The Metal test takes no arguments");
  if (plan.vm) {
    if (plan.viewer) {
      if (args.length) throw new Error("An interactive ARM64 window takes no guest arguments");
      const vm = checkedVm(plan);
      const { viewer, file, sha256 } = plan;
      if (!file || !sha256) throw new Error("Missing ARM64 application");
      const app = { profile: plan.compatibility ?? "window", file, sha256 } as const;
      console.error("Opening a temporary ARM64 window. Closing the viewer discards this VM and its files.");
      try {
        const result = temporary(work => runArmGuest(vm, app, work, [["live", viewer]], [], [0],
          { viewer: viewer.replaceAll("{arch}", "arm64") }).cases[0]);
        const code = result.stdout.toString();
        if (result.status || !/^\d{1,3}$/.test(code) || Number(code) > 255) {
          throw new Error("Missing ARM64 app exit status");
        }
        return Number(code);
      } catch (error) {
        if (error instanceof ViewerClosed) return 130;
        throw error;
      }
    }
    if (plan.metal) {
      const result = virtualMetal(plan);
      forwardGuest(result);
      return result.status;
    }
    return temporary(cwd => {
      if (input !== undefined) copyGuestInputs(input, cwd);
      const { cases: [result], files } = virtualCli(plan, cwd, [args], collect);
      forwardGuest(result);
      if (result.status === 0 && artifacts) {
        const saved = saveGuestFiles(artifacts, collect, files);
        console.error("Saved " + files.length + (files.length === 1 ? " guest file in " : " guest files in ") + saved);
      }
      return result.status;
    });
  }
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
