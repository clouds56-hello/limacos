#!/usr/bin/env bun
import { parseArgs } from "node:util";
import { join } from "node:path";
import { existsSync, lstatSync } from "node:fs";
import { inspect } from "./experiments/macho/inspect";
import { architectures, chooseArch, doctor, hostArch, type Health } from "./runner/platform";
import { prepare } from "./runner/prepare";
import { setupDarling } from "./runner/darling";
import { setupGraphics } from "./runner/graphics";
import { setupArmGraphics } from "./runner/arm-graphics";
import { butterflyPath, isButterfly, setupButterfly } from "./runner/butterfly";
import { setupArmGuest } from "./runner/arm-guest";
import { buildRust } from "./runner/build";
import { buildFlutter } from "./runner/flutter-build";
import { buildIOS } from "./runner/ios-build";
import { setupFlutter } from "./runner/flutter-sdk";
import { verifyBundle } from "./runner/app";
import { verifyFile } from "./runner/signature";
import { setupSigning } from "./runner/signing";
import { deepHudPath, isDeepHud, setupDeepHud } from "./runner/deephud";
import { isRipgrep, ripgrepPath, setupRipgrep } from "./runner/ripgrep";
import { buildProbe } from "./runner/probe";
import { execute } from "./runner/launch";
import { plan, resolveTarget, type Plan } from "./runner/plan";
import { checkProject } from "./runner/project";
import { readRecipe } from "./runner/recipe";
import { diagnostic, forDisplay } from "./runner/privacy";
import { packaged, readBundle, root } from "./runner/runtime";
import { runTests, type Job, type Verification } from "./runner/test";

const help = `Build and test macOS and selected iOS applications on Linux

  bun mac.ts doctor [--json]
  bun mac.ts setup darling [--arch native|both] [--vm] [--from directory] [--json]
  bun mac.ts setup desktop [--arch native|both] [--vm] [--from directory] [--json]
  bun mac.ts setup flutter [--arch native|both] [--vm] [--from directory] [--json]
  bun mac.ts setup metal [--arch native|both] [--vm] [--from directory] [--json]
  bun mac.ts setup butterfly [--arch native|both] [--vm] [--from directory] [--json]
  bun mac.ts setup deephud [--arch native|both] [--vm] [--from directory] [--json]
  bun mac.ts setup ripgrep [--arch native|both] [--vm] [--from directory] [--json]
  bun mac.ts setup signing [--from directory] [--json]
  bun mac.ts prepare <new-directory> [--arch both] [--cli-only]
  bun mac.ts check <project> --recipe <file> [--arch both] [--vm] [--artifacts directory] [--json]
  bun mac.ts build <Cargo project> [--bin name] [--arch both] [--output file]
  bun mac.ts build <Cargo project> --bundle-id <id> [--resources dir] [--output name.app] [--arch both]
  bun mac.ts build <Tauri project> --tauri [--output name.app] [--arch both]
  bun mac.ts build <Flutter project> --flutter --bundle-id <id> [--output name.app] [--arch both]
  bun mac.ts build <Cargo project> --platform ios|ios-simulator --bundle-id <id> [--resources dir] [--output name.app]
  bun mac.ts verify-signature <file|bundle.app> [--json]
  bun mac.ts inspect <file|bundle.app>
  bun mac.ts plan <target> [options]
  bun mac.ts run <target> [options] [-- guest arguments...]
  bun mac.ts test [target] [options] [--artifacts directory]

Targets
  aapt2, counter, metal, ripgrep, deephud, butterfly, a local Mach-O executable or a .app directory
  test also supports all (default), cli and hello (Intel fixtures)

Options
  --arch      arm64 | x86_64 | native | auto | both (plan, test, setup, check, build or prepare)
  --platform  macos (default) | ios (ARM64 UIKit subset) | ios-simulator (build only)
  --from      install pinned archives offline from a local directory
  --vm        include ARM64 guest assets at setup or use the VM for ARM64 runs and tests
  --bin       select a Rust binary target for build
  --output    destination file or new app directory for build
  --bundle-id build and ad hoc sign an application with this identifier
  --tauri     build a windowed Tauri app with its local frontend and tauri.conf.json
  --flutter   build a release Flutter widget app from pubspec.yaml and lib/main.dart
  --resources copy plain files into Resources on macOS or Assets on iOS
  --runtime   probe | darling (default selects by executable)
  --recipe    JSON file with identity checks and test cases
  --prefix    Darling prefix directory (default per app and CPU)
  --input     copy this directory into the temporary ARM64 CLI guest for run
  --collect   return a named guest file on success (repeatable, needs --artifacts)
  --json      machine-readable output for commands other than run
  --artifacts save test results or collected guest files in a fresh subdirectory

Examples
  bun mac.ts run aapt2 --arch arm64 -- version
  bun mac.ts run ripgrep --vm --input ./recipes -- -n bundleId .
  bun mac.ts check experiments/ios-app --recipe recipes/trail-kit.json
  bun mac.ts run "./dist/Trail Kit.app" --vm --recipe recipes/trail-kit.json
  bun mac.ts test --arch both --artifacts ./results
  bun mac.ts plan ./DeepHUD.app --recipe recipes/deephud.json`;

function showHealth(h: Health) {
  console.log("Linux " + h.host + "  •  Bun " + h.tools.bun + "  •  " + (h.tools.rust || "Rust missing"));
  for (const p of h.platforms) {
    const route = p.native ? "native" : (p.translator ?? "missing translator") + "  " + p.sysroot;
    console.log("Probe " + p.arch + "  " + route + (p.vendor ? "  (nightly build-std)" : "")
      + (p.prepared ? (p.prepared.window ? "  (prepared)" : "  (CLI-only)") : ""));
    if (p.missing.length) console.log("  Needs " + p.missing.join(", "));
  }
  console.log("Darling  " + (h.managed ? h.managed.build + "  " + h.managed.arch + "  " + h.managed.frameworks.join(" ")
    : h.darlingError ?? h.tools.darling ?? "missing, use bun mac.ts setup darling"));
  if (h.armGuest) console.log("ARM64 VM  " + (h.armGuest.missing.length
    ? "needs " + h.armGuest.missing.join(", ") : "CLI prerequisites found"));
  for (const [group, deps] of Object.entries(h.missing)) {
    if (group === "darling" && !deps.length) continue;
    console.log(group.padEnd(12) + (deps.length ? "needs " + deps.join(", ") : "prerequisites found"));
  }
}

function showPlan(p: Plan) {
  console.log((p.missing.length ? "BLOCKED" : "PLAN") + "  " + p.name + "  " + p.arch + " on " + p.host);
  console.log("  Runtime " + p.runtime + (p.translator ? " via " + p.translator : ""));
  if (p.file) console.log("  File " + p.file);
  if (p.sha256) console.log("  SHA-256 " + p.sha256);
  if (p.prefix) console.log("  DPREFIX " + p.prefix);
  for (const line of [...p.notes, ...p.missing]) console.log("  " + line);
  for (const step of p.manual ?? []) console.log("  [ ] " + step);
}

function showSignature(report: Verification) {
  if (report.signature === "ad hoc (rcodesign)") {
    if (report.mobile === "ios") console.log("ARM64 iOS device target for compatibility tests. No provisioning profile");
    if (report.mobile === "ios-simulator") console.log("iOS Simulator target. Build and verification only");
    console.log("Verified bundle " + report.identifier + " and " + report.resourceCount + " resources");
    for (const lib of report.frameworks ?? []) {
      console.log("Verified " + lib.name + ".framework  " + lib.slices.map(s => s.arch).join(", ") +
        "  " + lib.resourceCount + " resources");
    }
  }
  console.log("Executable SHA-256 " + report.sha256);
  for (const slice of report.slices) {
    console.log("Verified " + slice.arch + " ad hoc signature  " + slice.pages + " pages");
  }
}

function showReport(report: ReturnType<typeof runTests>) {
  if (report.verification) showSignature(report.verification);
  for (const r of report.results) {
    const route = r.runtime + (r.translator ? " via " + r.translator : "");
    console.log(r.status.toUpperCase().padEnd(8) + " " + r.arch + " " + r.name + "  " + route + "  " + r.elapsedMs + "ms");
    for (const line of r.checks) console.log("  ✓ " + line);
    for (const reason of r.missing) console.log("  " + reason);
    if (r.error) console.log("  " + r.error);
  }
  if (report.artifacts) console.log("Saved " + report.artifacts);
}

const print = (value: unknown) => console.log(JSON.stringify(value, null, 2));

export async function main(argv: string[]): Promise<number> {
  const separator = argv.indexOf("--");
  const trailing = separator < 0 ? [] : argv.slice(separator + 1);
  const { positionals, values } = parseArgs({
    args: separator < 0 ? argv : argv.slice(0, separator), allowPositionals: true,
    options: {
      help: { type: "boolean", short: "h" }, json: { type: "boolean" },
      arch: { type: "string" }, runtime: { type: "string" }, recipe: { type: "string" },
      prefix: { type: "string" }, artifacts: { type: "string" },
      input: { type: "string" }, collect: { type: "string", multiple: true },
      from: { type: "string" }, vm: { type: "boolean" },
      bin: { type: "string" }, output: { type: "string" }, platform: { type: "string" },
      "bundle-id": { type: "string" }, resources: { type: "string" }, tauri: { type: "boolean" },
      "cli-only": { type: "boolean" }, flutter: { type: "boolean" },
    },
  });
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
  const buildFlags = [values.bin, values.output, values["bundle-id"], values.resources, values.tauri, values.flutter, values.platform];
  if (mode !== "build" && buildFlags.some(v => v !== undefined)) {
    throw new Error("--output, --bin, --bundle-id, --tauri, --flutter, --platform and --resources are for build");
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
  if (mode === "build" || mode === "verify-signature") {
    if (!input || values.from !== undefined || values.vm || values.prefix || values.recipe || values.runtime ||
      values["cli-only"] || (mode === "verify-signature" && values.arch)) {
      throw new Error("Expected " + mode + (mode === "build" ? " <project> [--arch both]" : " <file>"));
    }
    const identifier = values["bundle-id"];
    const platform = values.platform ?? "macos";
    if (platform !== "macos" && platform !== "ios" && platform !== "ios-simulator") {
      throw new Error("Expected --platform macos, ios or ios-simulator");
    }
    if (platform !== "macos" && (!identifier || values.tauri || values.flutter || values.bin !== undefined)) {
      throw new Error("iOS needs --bundle-id and a Rust staticlib with src/main.m. Omit --bin, --tauri and --flutter");
    }
    if (values.flutter && (!identifier || values.tauri || values.bin !== undefined || values.resources !== undefined)) {
      throw new Error("Use --flutter with --bundle-id and specify assets in pubspec.yaml. Rust options are unavailable");
    }
    if (values.resources !== undefined && ((!identifier && !values.tauri) || !values.resources)) {
      throw new Error("--resources needs a directory and --bundle-id or --tauri");
    }
    const archs = chooseArch(values.arch ?? (platform === "ios" ? "arm64" : "both"),
      platform === "ios" ? ["arm64"] : [...architectures]);
    const report = forDisplay(mode === "verify-signature"
      ? (lstatSync(input).isDirectory() ? verifyBundle(input) : verifyFile(input))
      : platform !== "macos" ? buildIOS(input, archs, platform, identifier!, values.output, values.resources)
      : values.flutter ? await buildFlutter(input, archs, identifier!, values.output)
      : buildRust(input, archs, values.bin, values.output, identifier !== undefined || values.tauri
        ? { identifier, resources: values.resources, tauri: values.tauri } : undefined));
    if (values.json) print(report);
    else {
      if ("output" in report) console.log("Built " + report.output);
      showSignature(report);
    }
    return 0;
  }
  if (mode === "setup") {
    if (!["darling", "desktop", "metal", "deephud", "butterfly", "ripgrep", "signing", "flutter"].includes(input) ||
        values.recipe || values.prefix || values.runtime || values["cli-only"]) {
      throw new Error("Expected setup darling, desktop, metal, ripgrep, deephud, butterfly, flutter or signing");
    }
    if (input === "signing") {
      if (values.arch !== undefined || values.vm) throw new Error("Signing uses only the Linux host CPU");
      const result = setupSigning(hostArch(), values.from);
      if (values.json) print(result);
      else console.log((result.reused ? "Verified" : "Installed") + " rcodesign " + result.version + "  " + result.host);
      return 0;
    }
    const archs = chooseArch(values.arch ?? (values.vm ? "both" : "native"), [...architectures]);
    if (values.vm && !archs.includes("arm64")) throw new Error("--vm needs an ARM64 Darling installation");
    const desktop = input === "deephud" || input === "butterfly" || input === "flutter"
      ? input : input === "desktop" ? "window" : undefined;
    const graphics = input === "metal" || input === "butterfly" || input === "flutter";
    const runtimes = input === "flutter" && !archs.includes(hostArch()) ? [...archs, hostArch()] : archs;
    const result = forDisplay({
      ...setupDarling(runtimes, values.from), boot: values.vm ? setupArmGuest(values.from) : undefined,
      flutter: input === "flutter" ? await setupFlutter(hostArch(), values.from) : undefined,
      signer: input === "flutter" ? setupSigning(hostArch(), values.from) : undefined,
      graphics: graphics ? archs.map(arch => setupGraphics(arch, values.from))
        : values.vm && desktop ? [setupGraphics("arm64", values.from)] : undefined,
      guestGraphics: values.vm && (graphics || desktop) ? setupArmGraphics(values.from, desktop) : undefined,
      apps: input === "deephud" ? await setupDeepHud(archs, values.from)
        : input === "butterfly" ? await setupButterfly(archs, values.from)
        : input === "ripgrep" ? setupRipgrep(hostArch(), archs, values.from) : undefined,
    });
    if (values.json) print(result);
    else for (const entry of result.builds) {
      console.log((entry.reused ? "Verified" : "Installed") + " Darling " + result.build + "  " + entry.arch);
    }
    if (!values.json && result.boot) console.log("Verified ARM64 Linux boot files");
    if (!values.json && result.flutter) console.log("Verified Flutter " + result.flutter.flutter + " and rcodesign " + result.signer!.version);
    if (!values.json && result.guestGraphics) console.log("Verified " + result.guestGraphics.length + " ARM64 graphics packages");
    if (!values.json) for (const build of result.graphics ?? []) console.log("Verified " + build.version + "  " + build.arch);
    if (!values.json) for (const app of result.apps ?? []) {
      console.log((app.reused ? "Verified " : "Installed ") + app.name + " " + app.release + "  " + app.system + " " + app.arch);
    }
    return 0;
  }
  if (values.from !== undefined) throw new Error("--from is for setup");
  if (values.vm && !["run", "test", "plan"].includes(mode)) throw new Error("--vm is for setup, plan, run or test");
  if (mode === "prepare") {
    if (!input || values.recipe || values.prefix || values.runtime) {
      throw new Error("Expected prepare <new-directory> [--arch both] [--cli-only]");
    }
    const archs = chooseArch(values.arch ?? "both", [...architectures]);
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
  if (mode !== "run" && mode !== "plan" && mode !== "test") throw new Error("Unknown command. Run bun mac.ts --help");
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
  const health = doctor();
  if (values.vm && (runtime !== "darling" || health.host !== "x86_64" ||
      (values.arch && !["arm64", "both"].includes(values.arch)))) {
    throw new Error("--vm needs Darling on Intel Linux and --arch arm64 or both");
  }
  const requested = values.arch ?? (values.vm ? "arm64" : undefined);
  const suites = group ? (name === "all" ? ["aapt2", "counter", "hello"] : ["aapt2", "hello"]) : [name];
  const jobs: Job[] = [];
  for (const suite of suites) {
    if (suite === "deephud" || suite === "ripgrep" || suite === "butterfly") {
      for (const arch of chooseArch(requested ?? "native", [...architectures], health.host)) {
        const path = suite === "deephud" ? deepHudPath(arch) :
          suite === "butterfly" ? butterflyPath() : ripgrepPath("macos", arch);
        if (!existsSync(path)) throw new Error("Run bun mac.ts setup " + suite + " --arch " + arch);
        const target = await resolveTarget(path);
        const valid = suite === "deephud" ? isDeepHud(target.inventory, arch) :
          suite === "butterfly" ? isButterfly(target.inventory, arch) : isRipgrep(target.sha256, arch);
        if (!valid) {
          throw new Error("Unexpected installed " + suite + " executable for " + arch);
        }
        const selected = plan(target, arch, health, mode, { runtime, recipe, prefix: values.prefix, vm: values.vm });
        jobs.push({ target, plan: selected, recipe });
      }
      continue;
    }
    const target = await resolveTarget(suite);
    const matrix = mode === "test" && !target.file && target.suite && target.suite !== "hello" && !recipe && runtime !== "darling";
    const built = architectures.filter(arch => bundle?.builds[arch]);
    const soleBuild = built.length === 1 ? built[0] : undefined;
    const choice = requested ?? (soleBuild && target.suite && !target.file && runtime !== "darling"
      ? soleBuild : (matrix ? "both" : "auto"));
    for (const arch of chooseArch(choice, target.archs, health.host)) {
      // Only x86_64 versions of the two legacy Go samples exist.
      if (group && suite === "hello" && arch !== "x86_64") continue;
      const selected = plan(target, arch, health, mode, { runtime, recipe, prefix: values.prefix, vm: values.vm });
      jobs.push({ target, plan: selected, recipe });
    }
  }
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
  if (jobs.length !== 1) throw new Error("run needs one architecture. Use test for a matrix");
  const selected = jobs[0].plan;
  if (selected.missing.length) throw new Error(selected.missing.join("\n"));
  if (selected.compatibility === "deephud") console.error("DeepHUD compatibility enabled. Audio playback is unavailable.");
  if (selected.compatibility === "tauri") console.error("Tauri compatibility enabled. Exclusive fullscreen is unsupported.");
  if (selected.compatibility === "uikit") console.error("Experimental UIKit subset using AppKit under Darling.");
  if (selected.compatibility === "butterfly") console.error("Butterfly uses Skia on software Vulkan. MPS image scaling is unavailable.");
  if (selected.compatibility === "flutter") console.error("Flutter uses Skia on software Vulkan. MPS image scaling is unavailable.");
  for (const step of selected.manual ?? []) console.error("[ ] " + diagnostic(step));
  const runner = selected.runtime === "probe"
    ? buildProbe(health.platforms.find(p => p.arch === selected.arch)!, jobs[0].target.suite === "counter")
    : [health.tools.darling!];
  return execute(selected, runner, trailing, values);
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
