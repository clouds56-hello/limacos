import { cliNames } from "../profiles/registry";
import type { Health } from "../core/doctor";
import { dependencyLine, dependencyProblem, type Dependencies } from "../planning/dependencies";
import type { Plan } from "../planning/plan";
import type { runTests, Verification } from "../testing/test";

export const help = `Build and test macOS and selected iOS applications on Linux

  bun mac.ts doctor [--json]
  bun mac.ts setup darling [--arch native|both] [--vm] [--from directory] [--json]
  bun mac.ts setup desktop [--arch native|both] [--vm] [--from directory] [--json]
  bun mac.ts setup flutter [--arch native|both] [--vm] [--from directory] [--json]
  bun mac.ts setup metal [--arch native|both] [--vm] [--from directory] [--json]
  bun mac.ts setup <butterfly|vscode|chromium> [--arch native|both] [--vm] [--from directory] [--json]
  bun mac.ts setup deephud [--arch native|both] [--vm] [--from directory] [--json]
  bun mac.ts setup ripgrep [--arch native|both] [--vm] [--from directory] [--json]
  bun mac.ts setup ffmpeg [--arch native|both] [--vm] [--from directory] [--json]
  bun mac.ts setup <interpreters|python|node> [--arch native|both] [--vm] [--from directory] [--json]
  bun mac.ts setup <cli-tools|tool-name> [--arch native|both] [--vm] [--from directory] [--json]
  bun mac.ts setup signing [--from directory] [--json]
  bun mac.ts prepare <new-directory> [--arch both] [--cli-only]
  bun mac.ts check <project> --recipe <file> [--arch both] [--vm] [--artifacts directory] [--json]
  bun mac.ts build <Cargo project> [--bin name] [--arch both] [--output file]
  bun mac.ts build <Cargo project> --bundle-id <id> [--resources dir] [--output name.app] [--arch both]
  bun mac.ts build <Tauri project> --tauri [--output name.app] [--arch both]
  bun mac.ts build <Flutter project> --flutter --bundle-id <id> [--output name.app] [--arch both]
  bun mac.ts build <Cargo project> --platform ios|ios-simulator --bundle-id <id> [--resources dir] [--output name.app]
  bun mac.ts verify-signature <file|bundle.app> [--json]
  bun mac.ts inspect <file|bundle.app> [--deps] [--arch both]
  bun mac.ts deps <target> [--arch both] [--recipe file] [--json]
  bun mac.ts plan <target> [options]
  bun mac.ts stage <target> --output <new-directory> [options]
  ./mac [run] [--arch native|arm64|x86_64] [--vm] [-- guest arguments...]  (in a staged directory)
  ./mac --verify
  ./mac deps <Mach-O file> [--root directory] [--arch arm64|x86_64] [--system directory]
  bun mac.ts run <target> [options] [-- guest arguments...]
  bun mac.ts test [target] [options] [--artifacts directory]

Targets
  aapt2, counter, metal, ripgrep, ffmpeg, ffprobe, deephud, butterfly, vscode, chromium, a local Mach-O executable or a .app directory
  setup ffmpeg installs both ffmpeg and ffprobe from the macOS Homebrew bottles
  Python (python or python3) and Node.js (node or nodejs) are available together as interpreters
  interpreters and cli-tools work with setup, deps, plan and test. Use an individual name to run or stage
  ${cliNames.join(", ")}
  test also supports all (default), cli and hello (Intel fixtures)

Options
  --arch      arm64 | x86_64 | native | auto | both
  --deps      include resolved dependency graphs in inspect output
  --system    guest filesystem to check with deps (defaults to managed Darling when available)
  --framework-path  inspect an existing override directory with deps
  --platform  macos (default) | ios (ARM64 UIKit subset) | ios-simulator (build only)
  --from      install pinned archives offline from a local directory
  --vm        include ARM64 guest assets at setup or use the VM for ARM64 runs and tests
  --bin       select a Rust binary target for build
  --output    output for build or new directory for stage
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
  bun mac.ts stage ripgrep --vm --output dist/rg
  ./dist/rg/mac --input recipes -- -n bundleId .
  bun mac.ts run aapt2 --arch arm64 -- version
  bun mac.ts run ripgrep --vm --input ./recipes -- -n bundleId .
  bun mac.ts test cli-tools --arch both
  bun mac.ts test interpreters --arch both
  bun mac.ts run python -- -c 'import sys; print(sys.platform)'
  bun mac.ts run node --vm -- -p 'process.arch'
  bun mac.ts run vscode -- ./README.md
  bun mac.ts run chromium -- ./examples/desktop/preview.html
  bun mac.ts test chromium --arch both --artifacts ./results
  bun mac.ts run jq -- '.[]' data.json
  bun mac.ts test ffmpeg --arch both
  bun mac.ts run ffprobe -- -v error -show_streams sample.mp4
  bun mac.ts check examples/ios-app --recipe recipes/trail-kit.json
  bun mac.ts run "./dist/Trail Kit.app" --vm --recipe recipes/trail-kit.json
  bun mac.ts test --arch both --artifacts ./results
  bun mac.ts deps butterfly --arch both
  bun mac.ts plan ./DeepHUD.app --recipe recipes/deephud.json`;

export function showHealth(h: Health) {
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

export function showDependencies(report: Dependencies) {
  console.log(report.arch + "  " + report.entry);
  console.log("  " + dependencyLine(report.summary));
  if (report.entryStatus !== "resolved") console.log("  Entry " + report.entryStatus);
  if (report.profileWarning) console.log("  Skipped planned overrides. " + report.profileWarning);
  if (!report.systemChecked) console.log("  Guest libraries unchecked. Supply --system or install managed Darling");
  for (const image of report.images) {
    console.log("  " + image.path);
    let system = 0;
    for (const dep of image.dependencies) {
      if (dep.target?.startsWith("system/") && dep.name.startsWith("system/")) {
        system++;
        continue;
      }
      const kind = dep.kind === "load" ? (dep.required ? "" : "optional ") : dep.kind + " ";
      const detail = dep.target ? dep.status + " " + dep.name + " -> " + dep.target : dependencyProblem(image.path, dep);
      console.log("    " + kind + detail);
    }
    if (system) console.log("    " + system + " system imports resolved");
  }
  for (const file of report.embeddedOnly) {
    console.log("  Embedded only  " + file.path + (file.hasSlice ? "" : " (no " + report.arch + " slice)"));
  }
}

export function showPlan(p: Plan) {
  console.log((p.missing.length ? "BLOCKED" : "PLAN") + "  " + p.name + "  " + p.arch + " on " + p.host);
  console.log("  Runtime " + p.runtime + (p.translator ? " via " + p.translator : ""));
  if (p.file) console.log("  File " + p.file);
  if (p.sha256) console.log("  SHA-256 " + p.sha256);
  if (p.prefix) console.log("  DPREFIX " + p.prefix);
  if (p.dependencies) {
    console.log("  " + dependencyLine(p.dependencies));
    for (const path of p.dependencies.plannedOverrides) console.log("  Planned wrapper  " + path);
    for (const warning of p.dependencies.warnings) console.log("  " + warning);
  }
  for (const line of [...p.notes, ...p.missing]) console.log("  " + line);
  for (const step of p.manual ?? []) console.log("  [ ] " + step);
}

export function showSignature(report: Verification) {
  if (report.signature === "ad hoc (rcodesign)") {
    if (report.mobile === "ios") console.log("ARM64 iOS device target for compatibility tests. No provisioning profile");
    if (report.mobile === "ios-simulator") console.log("iOS Simulator target. Build and verification only");
    console.log("Verified bundle " + report.identifier + " and " + report.resourceCount + " resources");
    for (const lib of report.frameworks ?? []) {
      console.log("Verified " + lib.name + ".framework  " + lib.slices.map(s => s.arch).join(", ") +
        "  " + lib.resourceCount + " resources");
    }
  }
  const standalone = report.signature === "ad hoc (standalone rcodesign)" || report.signature === "ad hoc (linker)";
  if (standalone) console.log("Verified " + report.signature);
  console.log((standalone ? "Mach-O" : "Executable") + " SHA-256 " + report.sha256);
  for (const slice of report.slices) {
    console.log("Verified " + slice.arch + " ad hoc signature  " + slice.pages + " pages");
  }
}

export function showReport(report: ReturnType<typeof runTests>) {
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

export const print = (value: unknown) => console.log(JSON.stringify(value, null, 2));
