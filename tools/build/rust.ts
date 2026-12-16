import {
  chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, realpathSync,
  readFileSync, renameSync, rmSync, statSync, symlinkSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { createBundle, metadata, type AppInfo } from "./app";
import { installation, verifyDarling } from "../setup/darling";
import { fileHash, runnerHome } from "../setup/download";
import { hostArch, type Arch } from "../core/platform";
import { capture } from "../core/process";
import { sha256, workDirectory } from "../core/runtime";
import { verifyFile } from "./signature";
import { verifiedSigner } from "../setup/signing";

type Package = {
  manifest_path: string;
  version: string;
  targets: { kind: string[]; name: string }[];
  dependencies: { name: string }[];
};

export function command(cmd: string[], cwd: string, env: NodeJS.ProcessEnv) {
  const result = capture(cmd, cwd, env, undefined, 900_000);
  if (result.status !== 0) throw new Error(basename(cmd[0]) + " failed. " + result.stderr.toString().slice(-4096));
  return result.stdout.toString();
}

// rust-src includes the standard library's dependency sources. If a project
// has other offline dependencies, combine them without changing Cargo config.
export function buildStdArgs(library: string, dependencies: boolean, workspace: string, cache: string,
  env: NodeJS.ProcessEnv) {
  let vendor = join(library, "vendor");
  const flags = ["-Zbuild-std=std,panic_abort"];
  if (!existsSync(vendor)) return flags;
  if (dependencies) {
    // Resolve the lockfile offline before choosing a stable source directory.
    // A temporary vendor path can escape into panic locations in the binary.
    command(["cargo", "+nightly", "tree", "--offline", "--depth", "0"], workspace, env);
    const key = sha256(fileHash(join(workspace, "Cargo.lock")) + fileHash(join(library, "Cargo.lock")));
    const combined = join(cache, "sources-" + key.slice(0, 20));
    if (!existsSync(combined)) {
      const stage = mkdtempSync(join(cache, ".sources-"));
      try {
        command(["cargo", "+nightly", "vendor", "--locked", "--offline", "--versioned-dirs", stage], workspace, env);
        for (const name of readdirSync(vendor)) {
          const dest = join(stage, name);
          if (!existsSync(dest)) symlinkSync(join(vendor, name), dest);
        }
        try { renameSync(stage, combined); }
        catch (e) { if (!existsSync(combined)) throw e; }
      } finally {
        rmSync(stage, { recursive: true, force: true });
      }
    }
    vendor = combined;
  }
  return [...flags, "--config", 'source.crates-io.replace-with="runner-vendor"',
    "--config", "source.runner-vendor.directory=" + JSON.stringify(vendor)];
}

function crossFlags(system: string, paths: [string, string][], tauri: boolean) {
  // Use LLD directly. Each path is a distinct argument even with spaces.
  const flags = [
    "-Zunstable-options", "-Clinker=ld64.lld", "-Clinker-flavor=darwin-lld",
    "-Clink-arg=-syslibroot", "-Clink-arg=" + system, "-Clink-arg=-no_fixup_chains",
    "-Clink-arg=-adhoc_codesign", "-Cpanic=abort", "-Cstrip=symbols",
    // Tao references this on return from exclusive fullscreen. The pinned
    // Darling lacks it. Leave just this one import for lazy binding.
    ...(tauri ? ["-Clink-arg=-U", "-Clink-arg=_CGRestorePermanentDisplayConfiguration"] : []),
    ...paths.map(([path, label]) => "--remap-path-prefix=" + path + "=" + label),
  ];
  return flags.join("\x1f");
}

// cc-rs builds both native helpers and target objects. Restrict the LLVM
// defaults to the macOS target. Preserve explicit cross-toolchain settings.
export function targetTools(target: string, env: NodeJS.ProcessEnv) {
  const tools: NodeJS.ProcessEnv = {};
  for (const [key, value] of [["CC", "clang"], ["CXX", "clang++"], ["AR", "llvm-ar"]]) {
    const suffix = key + "_" + target.replaceAll("-", "_");
    if (!env[key + "_" + target] && !env[suffix] && !env["TARGET_" + key]) tools[suffix] = value;
  }
  return tools;
}

type AppOptions = { identifier?: string; resources?: string; tauri?: boolean };

export function tauriId(dir: string, expected?: string) {
  const config = JSON.parse(readFileSync(join(dir, "tauri.conf.json"), "utf8"));
  if (typeof config.identifier !== "string" || !config.identifier ||
      (expected !== undefined && config.identifier !== expected)) {
    throw new Error("Expected a matching identifier in tauri.conf.json");
  }
  if (typeof config.build?.frontendDist !== "string" ||
      !existsSync(join(dir, config.build.frontendDist, "index.html"))) {
    throw new Error("Prepare the local frontendDist with an index.html before using --tauri");
  }
  return config.identifier as string;
}

export function cargoProject(project: string, tools: string[]) {
  const input = realpathSync(project);
  const manifest = statSync(input).isDirectory() ? join(input, "Cargo.toml") : input;
  if (!existsSync(manifest) || basename(manifest) !== "Cargo.toml") throw new Error("Expected a Cargo project or Cargo.toml");
  const cwd = dirname(manifest);
  const missing = ["cargo", "rustc", "ld64.lld", ...tools].filter(tool => !Bun.which(tool));
  if (missing.length) throw new Error("Rust build needs " + missing.join(", "));
  const env = { ...process.env, TMPDIR: workDirectory(), RUSTUP_AUTO_INSTALL: "0", CARGO_NET_OFFLINE: "true" };
  const sysroot = command(["rustc", "+nightly", "--print", "sysroot"], cwd, env).trim();
  const library = join(sysroot, "lib/rustlib/src/rust/library");
  if (!existsSync(join(library, "Cargo.toml"))) throw new Error("Install the nightly rust-src component");
  const data: { packages: Package[]; workspace_root: string } = JSON.parse(command([
    "cargo", "+nightly", "metadata", "--format-version=1", "--offline", "--no-deps",
  ], cwd, env));
  const current = data.packages.filter(p => p.manifest_path === manifest);
  const cache = join(runnerHome(), "cargo", sha256(data.workspace_root).slice(0, 16));
  const paths: [string, string][] = [
    [homedir(), "user"], [sysroot, "rust"], [process.env.CARGO_HOME ?? join(homedir(), ".cargo"), "cargo"],
    [data.workspace_root, "workspace"], [cwd, "project"], [cache, "build"],
  ];
  return { env, cwd, current, data, cache, paths, library };
}

export function buildRust(project: string, archs: Arch[], bin?: string, output?: string, app?: AppOptions) {
  const { env, cwd, current, data, cache, paths, library } = cargoProject(project, [
    ...(archs.length > 1 ? ["llvm-lipo"] : []), ...(app?.tauri ? ["clang", "llvm-ar"] : []),
  ]);
  const bins = (current.length ? current : data.packages).flatMap(p => p.targets.map(t => ({ ...t, version: p.version })))
    .filter(t => t.kind.includes("bin") && (bin === undefined || bin === t.name));
  if (bins.length !== 1) throw new Error("Choose a single Cargo binary with --bin <name>");
  const name = bins[0].name;
  const destination = resolve(output ?? join("dist", name + (app ? ".app" : "-macos")));
  let info: AppInfo | undefined;
  if (app) {
    if (!destination.endsWith(".app")) throw new Error("Use --output with a new .app directory");
    if (lstatSync(destination, { throwIfNoEntry: false })) throw new Error("Choose a new .app destination");
    if (app.tauri && !current.some(p => p.dependencies.some(d => d.name === "tauri"))) {
      throw new Error("Use --tauri with a Cargo package that depends on tauri");
    }
    const identifier = app.tauri ? tauriId(cwd, app.identifier) : app.identifier ?? "";
    info = { name: basename(destination, ".app"), identifier, executable: name,
      version: bins[0].version.split(/[-+]/)[0] };
    metadata(info);
    verifiedSigner(hostArch());
  } else if (destination.endsWith(".app")) {
    throw new Error("Provide --bundle-id to build an application");
  } else if (existsSync(destination)) {
    if (!lstatSync(destination).isFile()) throw new Error("Expected a regular output file");
    // A rebuild may replace a previous runner build, never unrelated data.
    try { verifyFile(destination); } catch { throw new Error("Choose a new --output file. Existing file is not a runner build"); }
  }
  // The Linux executables differ, but both archives use the same universal
  // Mach-O libraries. Cross-linking needs only one verified installation.
  const installed = (["x86_64", "arm64"] as const).find(arch => existsSync(installation(arch)));
  if (!installed) throw new Error("Run setup darling for the target libraries");
  const runtime = verifyDarling(installation(installed), installed);
  mkdirSync(cache, { recursive: true, mode: 0o700 });
  mkdirSync(dirname(destination), { recursive: true });
  const scratch = mkdtempSync(join(dirname(destination), ".rust-build-"));
  try {
    const std = buildStdArgs(library, data.packages.some(p => p.dependencies.length > 0), data.workspace_root, cache, env);
    const files: string[] = [];
    const signatures = new Map<Arch, string>();
    for (const arch of archs) {
      const target = (arch === "arm64" ? "aarch64" : "x86_64") + "-apple-darwin";
      const flags = crossFlags(runtime.system, paths, !!app?.tauri);
      const output = command(["cargo", "+nightly", "build", "--offline", "--release", "--target", target,
        "--bin", name, "--message-format=json-render-diagnostics", ...std,
        ...(app?.tauri ? ["--features", "tauri/custom-protocol"] : [])], cwd, {
        ...env, ...targetTools(target, env), CARGO_TARGET_DIR: cache, CARGO_ENCODED_RUSTFLAGS: flags,
        SDKROOT: runtime.system, MACOSX_DEPLOYMENT_TARGET: "11.0",
      });
      const file = output.trim().split("\n").map(line => JSON.parse(line))
        .find(item => item.reason === "compiler-artifact" && item.target.name === name && item.executable)?.executable;
      if (!file) throw new Error("Cargo did not produce " + name);
      const signed = verifyFile(file);
      if (signed.slices.length !== 1 || signed.slices[0].arch !== arch) {
        throw new Error("Unexpected Rust target CPU");
      }
      signatures.set(arch, signed.slices[0].codeDirectorySha256);
      files.push(file);
    }
    const file = join(scratch, "linked");
    if (files.length === 1) copyFileSync(files[0], file);
    else command(["llvm-lipo", "-create", ...files, "-output", file], scratch, env);
    const result = verifyFile(file);
    if (result.slices.length !== signatures.size ||
      result.slices.some(slice => signatures.get(slice.arch) !== slice.codeDirectorySha256)) {
      throw new Error("The linked slices differ from the individual builds");
    }
    if (app && info) {
      const stage = join(scratch, basename(destination));
      const signed = createBundle(hostArch(), stage, file, info, app.resources);
      if (signed.slices.length !== signatures.size || signed.slices.some(slice => !signatures.has(slice.arch))) {
        throw new Error("The signed app does not contain the requested CPUs");
      }
      renameSync(stage, destination);
      return { output: destination, ...signed, runtime: runtime.build };
    }
    chmodSync(file, 0o755);
    renameSync(file, destination);
    return { output: destination, ...result, runtime: runtime.build };
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}
