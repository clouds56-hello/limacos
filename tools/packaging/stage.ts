import {
  copyFileSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readlinkSync, realpathSync,
  renameSync, rmSync, writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { checkCollectedNames } from "../arm64/files";
import { launcher } from "../build/linux";
import type { Health } from "../core/doctor";
import type { Arch } from "../core/platform";
import { temporary } from "../core/process";
import { verifyElf } from "../core/runtime";
import type { Job, Plan } from "../planning/plan";
import { appRoot } from "../planning/target";
import { fileHash, runnerHome } from "../setup/download";
import { payload, type Route } from "./payload";

type Build = { launch: Route; files: Record<string, string> };
type RunFiles = { input?: string; collect?: string[]; artifacts?: string };

function contains(parent: string, path: string) {
  const name = relative(parent, path);
  return !isAbsolute(name) && name !== ".." && !name.startsWith("../");
}

// Keep all host paths out of the manifest. Relative framework links are
// part of the payload, including empty directories and link destinations.
export function inventory(directory: string) {
  const root = realpathSync(directory);
  const files: Record<string, string> = Object.create(null);
  function walk(dir: string) {
    for (const entry of readdirSync(dir).sort()) {
      const path = join(dir, entry);
      const name = relative(root, path);
      const st = lstatSync(path);
      if (/[\0-\x1f\x7f]/.test(name) || st.mode & 0o6000) throw new Error("Invalid staged file name or mode");
      if (st.isDirectory()) {
        files[name] = "directory";
        walk(path);
      } else if (st.isSymbolicLink()) {
        const link = readlinkSync(path);
        if (isAbsolute(link) || !contains(root, resolve(dir, link)) || !contains(root, realpathSync(path))) {
          throw new Error("Staged link escapes its directory");
        }
        files[name] = "link:" + link;
      } else if (st.isFile()) files[name] = fileHash(path);
      else throw new Error("Unsupported staged file type");
    }
  }
  walk(root);
  return files;
}

function assemble(root: string, jobs: Job[], health: Health, transient: boolean) {
  const builds: Partial<Record<Arch, Build>> = {};
  const mac = join(root, "mac");
  copyFileSync(launcher(), mac);
  const hash = verifyElf(mac, health.host);
  for (const { target, plan } of jobs) {
    if (plan.missing.length) throw new Error(plan.missing.join("\n"));
    const dir = join(root, plan.arch);
    mkdirSync(dir);
    const launch = payload(dir, target, plan, health, transient);
    builds[plan.arch] = { launch, files: inventory(dir) };
  }
  const manifest = { format: 1, host: health.host, launcher: hash, builds };
  writeFileSync(join(root, "launch.json"), JSON.stringify(manifest, null, 2) + "\n", { mode: 0o600 });
  return mac;
}

function requireNew(path: string) {
  if (lstatSync(path, { throwIfNoEntry: false })) throw new Error("Choose a new directory for stage");
}

export function stage(path: string, jobs: Job[], health: Health) {
  const destination = resolve(path);
  requireNew(destination);
  const parent = dirname(destination);
  // Check the nearest existing ancestor before making any directories.
  // This also catches symlinks pointing back into the application bundle.
  let ancestor = parent;
  while (!lstatSync(ancestor, { throwIfNoEntry: false })) ancestor = dirname(ancestor);
  for (const { target } of jobs) {
    const bundle = appRoot(target);
    if (bundle && contains(bundle, realpathSync(ancestor))) throw new Error("Stage outside the input bundle");
  }
  mkdirSync(parent, { recursive: true });
  const root = mkdtempSync(join(parent, ".staging-"));
  try {
    const mac = assemble(root, jobs, health, false);
    // Verify the public, serialized contract with the exact executable that
    // will ship. This never boots an emulator or starts an application.
    const result = Bun.spawnSync([mac, "--verify"], {
      env: { ...process.env, MAC_RUNNER_HOME: runnerHome() }, stdin: "ignore", stdout: "pipe", stderr: "pipe",
    });
    if (result.exitCode !== 0) throw new Error("Invalid staged application. " + result.stderr.toString().trim());
    requireNew(destination);
    renameSync(root, destination);
    return { destination, host: health.host, architectures: jobs.map(j => j.plan.arch), launcher: "mac" };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

export function validateRun(plan: Plan, args: string[], { input, collect = [], artifacts }: RunFiles) {
  if (input !== undefined || collect.length || artifacts !== undefined) {
    if (!plan.vm || plan.viewer || plan.metal) throw new Error("File transfer requires an ARM64 CLI run in the VM");
    if ((artifacts !== undefined || collect.length) && (!artifacts || !collect.length)) {
      throw new Error("Use --collect with --artifacts to save files from the guest");
    }
    checkCollectedNames(collect);
  }
  if (plan.metal && args.length) throw new Error("The Metal test takes no arguments");
  if (plan.viewer && args.length) throw new Error("An interactive ARM64 window takes no guest arguments");
}

// Keep the original source path for one-off native invocations unless the
// profile provides its own verified snapshot of the executable and libraries.
export function withNative<T>(job: Job, health: Health, args: string[], files: RunFiles,
  run: (cmd: string[], env: NodeJS.ProcessEnv) => T) {
  const { plan } = job;
  validateRun(plan, args, files);
  return temporary(root => {
    const mac = assemble(root, [job], health, true);
    const cmd = [mac];
    if (plan.runtime === "darling" && !plan.vm && plan.file && !plan.mediaCommand && !plan.cliCommand) {
      cmd.push("--source", plan.file);
    }
    if (plan.prefix) cmd.push("--prefix", plan.prefix);
    if (files.input !== undefined) cmd.push("--input", files.input);
    for (const name of files.collect ?? []) cmd.push("--collect", name);
    if (files.artifacts) cmd.push("--artifacts", files.artifacts);
    // The command may run from a fixture directory. Resolve a relative
    // work location against the original caller before changing directories.
    return run([...cmd, "--", ...args], {
      ...process.env, MAC_RUNNER_HOME: runnerHome(), MAC_RUNNER_WORKDIR: dirname(root),
    });
  });
}

export function runNative(job: Job, health: Health, args: string[], files: RunFiles) {
  return withNative(job, health, args, files, (cmd, env) => {
    const result = Bun.spawnSync({
      cmd, env,
      stdin: "inherit", stdout: "inherit", stderr: "inherit",
    });
    if (result.signalCode) throw new Error("Launcher stopped with " + result.signalCode);
    return result.exitCode ?? 1;
  });
}
