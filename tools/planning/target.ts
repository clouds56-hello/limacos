import { realpathSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { macAaptHash, probeInputs } from "../build/probe";
import { inspect } from "../core/inspect";
import { architectures } from "../core/platform";
import type { Recipe } from "../profiles/recipe";

export type Suite = "hello" | "aapt2" | "counter";

type Inventory = Awaited<ReturnType<typeof inspect>>;

export type Target = {
  name: string;
  metal?: boolean;
  suite?: Suite;
  archs: string[];
  file?: string;
  sha256?: string;
  inventory?: Inventory;
};

export function appRoot(target: Target) {
  const info = target.inventory;
  if (!target.file || !info || !("bundleId" in info)) return;
  const suffix = "/" + info.main.name;
  if (!target.file.endsWith(suffix)) throw new Error("Unexpected bundle layout");
  return target.file.slice(0, -suffix.length);
}

export async function resolveTarget(name: string): Promise<Target> {
  if (name === "metal") return { name, metal: true, archs: [...architectures] };
  if (name === "aapt2" || name === "counter" || name === "hello") {
    return {
      name, suite: name, archs: name === "hello" ? ["x86_64"] : [...architectures],
      sha256: name === "aapt2" ? macAaptHash : undefined,
    };
  }
  const path = realpathSync(name);
  const inventory = await inspect(path);
  return {
    name: basename(path),
    suite: probeInputs.has(inventory.main.sha256) ? "aapt2" : undefined,
    archs: inventory.main.slices.map(slice => slice.arch),
    file: statSync(path).isDirectory() ? join(path, inventory.main.name) : path,
    sha256: inventory.main.sha256,
    inventory,
  };
}

export function recipeMismatches(target: Target, recipe: Recipe | undefined) {
  const info = target.inventory;
  const bundleId = info && "bundleId" in info ? info.bundleId : undefined;
  const version = info && "version" in info ? info.version : undefined;
  const missing: string[] = [];
  if (recipe?.bundleId && recipe.bundleId !== bundleId) missing.push("Expected bundle " + recipe.bundleId);
  if (recipe?.version && recipe.version !== version) missing.push("Expected version " + recipe.version);
  if (recipe?.sha256 && recipe.sha256 !== target.sha256) missing.push("Executable SHA-256 differs from recipe");
  return missing;
}
