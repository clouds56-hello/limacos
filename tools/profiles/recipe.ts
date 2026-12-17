import { strict as assert } from "node:assert";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { resourceName } from "../build/app";
import { sha256 } from "../build/probe";
import { temporary, type Evidence } from "../core/process";
import { diagnostic } from "../core/privacy";
import { isChromiumApp, type ChromiumApp } from "./chromium/releases";
import { captureNative, type NativeLaunch } from "../testing/native";
import { windowTest, type WindowTest } from "../testing/window";

type Check = {
  name: string;
  args: string[];
  exit: number;
  stdoutContains?: string;
  stderrContains?: string;
  stdoutEquals?: string;
  stderrEquals?: string;
  timeoutMs?: number;
};

export type Recipe = {
  id: string;
  bundleId?: string;
  version?: string;
  sha256?: string;
  compatibility?: "deephud" | "butterfly" | ChromiumApp | "tauri" | "flutter" | "uikit";
  build?: { name: string; bin?: string; resources?: string };
  window?: WindowTest;
  inputs?: Record<string, string>;
  checks?: Check[];
  manual?: string[];
};

function fields(value: unknown, names: string[]): asserts value is Record<string, unknown> {
  assert.ok(value && typeof value === "object" && !Array.isArray(value), "Expected a JSON object");
  for (const name of Object.keys(value)) assert.ok(names.includes(name), "Unknown recipe field " + name);
}

function strings(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(v => typeof v === "string" && !v.includes("\0"));
}

function checkInput(name: string, content: unknown) {
  assert.ok(!name.includes("\0") && !name.includes("\\") && !/^[a-z]:/i.test(name) &&
    name.split("/").every(segment => segment && segment !== "." && segment !== "..") &&
    typeof content === "string", "Expected relative input names with text content");
}

// Ingredients are data only. No command strings or hooks run on the host.
export function readRecipe(path: string): Recipe {
  const recipe: unknown = JSON.parse(readFileSync(path, "utf8"));
  fields(recipe, ["id", "bundleId", "version", "sha256", "checks", "manual", "compatibility", "inputs", "window", "build"]);
  assert.ok(typeof recipe.id === "string" && /^[a-z0-9][a-z0-9-]{0,62}$/.test(recipe.id), "Invalid recipe ID");
  for (const key of ["bundleId", "version", "sha256"]) {
    if (key in recipe) assert.ok(typeof recipe[key] === "string" && recipe[key], "Expected " + key);
  }
  if ("sha256" in recipe) assert.match(recipe.sha256 as string, /^[a-f0-9]{64}$/);
  if ("manual" in recipe) assert.ok(strings(recipe.manual) && recipe.manual.length, "Invalid manual checklist");
  const development = recipe.compatibility === "tauri" || recipe.compatibility === "flutter" || recipe.compatibility === "uikit";
  if ("window" in recipe) {
    assert.ok(recipe.bundleId && (!("compatibility" in recipe) || development) && !("checks" in recipe),
      "A window recipe needs a bundle ID and its own window steps");
    windowTest(recipe.window);
  }
  if ("compatibility" in recipe) {
    assert.ok((development && "window" in recipe) ||
      ((recipe.compatibility === "deephud" || recipe.compatibility === "butterfly" || isChromiumApp(recipe.compatibility)) &&
        recipe.id === recipe.compatibility && !("checks" in recipe)),
      "Unknown compatibility profile or conflicting checks");
  }
  if ("inputs" in recipe) {
    assert.ok("checks" in recipe && recipe.inputs && typeof recipe.inputs === "object" && !Array.isArray(recipe.inputs),
      "Expected recipe input files for automated checks");
    for (const [name, content] of Object.entries(recipe.inputs)) checkInput(name, content);
  }
  if ("checks" in recipe) {
    assert.ok(Array.isArray(recipe.checks) && recipe.checks.length, "Empty checks");
    const names = new Set();
    for (const check of recipe.checks) {
      fields(check, ["name", "args", "exit", "stdoutContains", "stderrContains", "stdoutEquals", "stderrEquals", "timeoutMs"]);
      assert.ok(typeof check.name === "string" && check.name && !names.has(check.name), "Expected distinct check names");
      names.add(check.name);
      assert.ok(strings(check.args), "Each check needs an argument array");
      assert.ok(typeof check.exit === "number" && Number.isInteger(check.exit) && check.exit >= 0 && check.exit <= 255,
        "Expected an exit code from 0 to 255");
      for (const key of ["stdoutContains", "stderrContains"]) {
        if (key in check) assert.ok(typeof check[key] === "string" && check[key], "Expected " + key);
      }
      for (const key of ["stdoutEquals", "stderrEquals"]) {
        if (key in check) assert.ok(typeof check[key] === "string", "Expected " + key);
      }
      if ("timeoutMs" in check) {
        assert.ok(typeof check.timeoutMs === "number" && Number.isSafeInteger(check.timeoutMs)
          && check.timeoutMs > 0 && check.timeoutMs <= 2_147_483_647, "Invalid timeoutMs");
      }
    }
  }
  // Only the explicit check command builds the user's project. A recipe
  // never chooses a project directory, compiler, command line or output path.
  if ("build" in recipe) {
    fields(recipe.build, ["name", "bin", "resources"]);
    const build = recipe.build;
    assert.ok(("window" in recipe || "checks" in recipe) && (!("compatibility" in recipe) || development),
      "Build recipes need automated checks for a development project");
    assert.ok(typeof build.name === "string" && resourceName(build.name) && build.name.length <= 120,
      "Expected a product name without a path or .app suffix");
    if ("resources" in build) {
      assert.ok("window" in recipe && recipe.compatibility !== "flutter" && typeof build.resources === "string" &&
        build.resources.split("/").every(resourceName), "Expected a project-relative resources directory");
    }
    if ("bin" in build) {
      assert.ok(recipe.compatibility !== "flutter" && recipe.compatibility !== "uikit" &&
        typeof build.bin === "string" && /^[A-Za-z0-9_][A-Za-z0-9_-]*$/.test(build.bin), "Expected a Rust binary target");
    }
    if ("checks" in recipe) assert.ok(!recipe.bundleId && !recipe.version, "A CLI build has no bundle metadata");
  }
  return recipe as Recipe;
}

export type Launch = NativeLaunch;
type Batch = (cwd: string, args: string[][], timeouts: number[]) => ReturnType<typeof captureNative>[];

export function checkRecipe(recipe: Recipe, launch: Launch | Batch, report: Evidence, artifacts?: string) {
  assert.ok(recipe.checks?.length, "This recipe only describes a manual test");
  const checks = recipe.checks;
  const defaultMs = 15_000;
  temporary(cwd => {
    // Materialize all inputs before running a guest. Only regular files can
    // be created in this fresh directory, including for a VM batch.
    for (const [name, content] of Object.entries(recipe.inputs ?? {})) {
      checkInput(name, content);
      const path = join(cwd, name);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, content, { flag: "wx", mode: 0o600 });
    }
    const batch = typeof launch === "function"
      ? launch(cwd, checks.map(check => check.args), checks.map(check => check.timeoutMs ?? defaultMs)) : undefined;
    if (batch) assert.equal(batch.length, checks.length, "Missing recipe results");
    for (const [index, check] of checks.entries()) {
      const r = typeof launch === "function" ? batch![index]
        : captureNative(launch, cwd, check.args, { defaultMs, timeoutMs: check.timeoutMs });
      for (const stream of ["stdout", "stderr"] as const) {
        const file = (index + 1) + "." + stream;
        // Match the original bytes below, then publish only sanitized text.
        const log = diagnostic(r[stream].toString());
        report.outputs[file] = sha256(log);
        if (artifacts) writeFileSync(join(artifacts, file), log);
      }
      assert.equal(r.status, check.exit, check.name + " exited " + r.status + ", expected " + check.exit
        + "\n" + r.stderr.toString().slice(-1024));
      if (check.stdoutContains) assert.ok(r.stdout.includes(check.stdoutContains), check.name + " stdout mismatch");
      if (check.stderrContains) assert.ok(r.stderr.includes(check.stderrContains), check.name + " stderr mismatch");
      if (check.stdoutEquals !== undefined) assert.ok(r.stdout.equals(Buffer.from(check.stdoutEquals)), check.name + " stdout mismatch");
      if (check.stderrEquals !== undefined) assert.ok(r.stderr.equals(Buffer.from(check.stderrEquals)), check.name + " stderr mismatch");
      report.checks.push(check.name + " (exit " + r.status + ")");
    }
  });
}
