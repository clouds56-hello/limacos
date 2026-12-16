import { architectures, hostArch, type Arch } from "../core/platform";
import type { Bundle } from "../core/runtime";
import type { Mode, Runtime } from "./runtime";
import type { Target } from "./target";

export function chooseArch(choice: string, available: readonly string[], host = hostArch()): Arch[] {
  if (choice === "both") return [...architectures];
  if (choice === "native") return [host];
  if (choice === "auto") {
    if (available.includes(host)) return [host];
    const other = architectures.find(arch => available.includes(arch));
    if (other) return [other];
    throw new Error("No arm64 or x86_64 slice available");
  }
  if (choice === "arm64" || choice === "x86_64") return [choice];
  throw new Error("Expected --arch arm64, x86_64, native, auto or both");
}

export function requestedArch(host: Arch, runtime: Runtime | undefined, arch?: string, vm?: boolean) {
  if (vm && (runtime !== "darling" || host !== "x86_64" || (arch && !["arm64", "both"].includes(arch)))) {
    throw new Error("--vm needs Darling on Intel Linux and --arch arm64 or both");
  }
  return arch ?? (vm ? "arm64" : undefined);
}

type Selection = {
  host: Arch;
  mode: Mode | "deps";
  runtime?: Runtime;
  requested?: string;
  group?: boolean;
  recipe?: boolean;
  builds?: Bundle["builds"];
};

export function targetArchitectures(target: Target, selection: Selection) {
  const { host, mode, runtime, requested, group, recipe, builds } = selection;
  let choice = requested;
  if (choice === undefined && target.suite && !target.file && runtime !== "darling" && mode !== "deps") {
    // Use the locked CPU inventory even if a prepared executable fails validation.
    const built = architectures.filter(arch => builds?.[arch]);
    if (built.length === 1) choice = built[0];
    else if (mode === "test" && target.suite !== "hello" && !recipe) choice = "both";
  }
  const selected = chooseArch(choice ?? "auto", target.archs, host);
  // Group runs skip the Intel-only Go fixtures on ARM64. A direct request
  // still reaches planning and reports the missing slice.
  return group && target.suite === "hello" ? selected.filter(arch => arch === "x86_64") : selected;
}

export function checkArchitectures(host: Arch, mobile: boolean, options: { arch?: string; vm?: boolean }) {
  const requested = options.arch ?? (mobile || options.vm ? "arm64" : "native");
  const archs = chooseArch(requested, mobile ? ["arm64"] : architectures, host);
  if (mobile && archs.includes("x86_64")) throw new Error("UIKit checks need an ARM64 device build");
  if (options.vm && (host !== "x86_64" || !archs.includes("arm64"))) {
    throw new Error("--vm needs an Intel Linux host and an ARM64 build");
  }
  if (host === "arm64" && archs.includes("x86_64")) throw new Error("No Intel Darling translator on ARM64 Linux");
  return archs;
}
