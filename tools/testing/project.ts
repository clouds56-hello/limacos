import { lstatSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { join } from "node:path";
import { resourceName, verifyBundle } from "../build/app";
import { buildRust } from "../build/rust";
import { runnerHome } from "../setup/download";
import { buildFlutter } from "../build/flutter";
import { buildIOS } from "../build/ios";
import { plan, resolveTarget } from "../profiles/plan";
import { preflight } from "../profiles/dependencies";
import { architectures, chooseArch, doctor, type Arch } from "../core/platform";
import type { Recipe } from "../profiles/recipe";
import { verifyFile } from "../build/signature";
import { runTests } from "./test";

type CheckOptions = { arch?: string; vm?: boolean; artifacts?: string };

export function checkArchitectures(host: Arch, mobile: boolean, options: CheckOptions) {
  const requested = options.arch ?? (mobile || options.vm ? "arm64" : "native");
  const archs = chooseArch(requested, mobile ? ["arm64"] : [...architectures], host);
  if (mobile && archs.includes("x86_64")) throw new Error("UIKit checks need an ARM64 device build");
  if (options.vm && (host !== "x86_64" || !archs.includes("arm64"))) {
    throw new Error("--vm needs an Intel Linux host and an ARM64 build");
  }
  if (host === "arm64" && archs.includes("x86_64")) throw new Error("No Intel Darling translator on ARM64 Linux");
  return archs;
}

export function projectResources(root: string, path: string) {
  let dir = root;
  for (const part of path.split("/")) {
    if (!resourceName(part) || !lstatSync(join(dir, part), { throwIfNoEntry: false })?.isDirectory()) {
      throw new Error("Resources must be a real directory inside the project");
    }
    dir = join(dir, part);
  }
  return dir;
}

// Only check builds from source. Test and run continue to consume already
// built executables, even when the same JSON recipe has build settings.
export async function checkProject(input: string, recipe: Recipe, options: CheckOptions) {
  const { build, compatibility, bundleId } = recipe;
  if (!build || !resourceName(build.name)) throw new Error("Use a project recipe with a build section");
  const project = realpathSync(input);
  if (!lstatSync(project).isDirectory()) throw new Error("Expected a project directory");
  const resources = build.resources ? projectResources(project, build.resources) : undefined;
  const health = doctor();
  const mobile = compatibility === "uikit";
  const archs = checkArchitectures(health.host, mobile, options);
  mkdirSync(runnerHome(), { recursive: true, mode: 0o700 });
  const scratch = mkdtempSync(join(runnerHome(), ".check-"));
  try {
    const file = join(scratch, build.name + (recipe.window ? ".app" : ""));
    const product = mobile ? buildIOS(project, archs, "ios", bundleId!, file, resources)
      : compatibility === "flutter" ? await buildFlutter(project, archs, bundleId!, file)
      : buildRust(project, archs, build.bin, file, recipe.window
        ? { identifier: bundleId, resources, tauri: compatibility === "tauri" } : undefined);
    const verification = recipe.window ? verifyBundle(file) : verifyFile(file);
    const target = await resolveTarget(file);
    if (product.sha256 !== verification.sha256 || target.sha256 !== verification.sha256) {
      throw new Error("Product changed between build and inspection");
    }
    const jobs = archs.map(arch => {
      const vm = health.host === "x86_64" && arch === "arm64";
      const selected = plan(target, arch, health, "test", { recipe, runtime: "darling", vm });
      return { target, recipe, plan: selected };
    });
    preflight(jobs, health);
    return runTests(jobs, health, options.artifacts, verification);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}
