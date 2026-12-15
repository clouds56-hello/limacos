import { strict as assert } from "node:assert";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { sha256 } from "./probe";
import { capture, temporary, type Evidence } from "./process";
import { diagnostic } from "./privacy";

type Check = {
  name: string;
  args: string[];
  exit: number;
  stdoutContains?: string;
  stderrContains?: string;
  timeoutMs?: number;
};

export type Recipe = {
  id: string;
  bundleId?: string;
  version?: string;
  sha256?: string;
  compatibility?: "deephud";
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

// Ingredients are data only. No command strings or hooks run on the host.
export function readRecipe(path: string): Recipe {
  const recipe: unknown = JSON.parse(readFileSync(path, "utf8"));
  fields(recipe, ["id", "bundleId", "version", "sha256", "checks", "manual", "compatibility"]);
  assert.ok(typeof recipe.id === "string" && /^[a-z0-9][a-z0-9-]{0,62}$/.test(recipe.id), "Invalid recipe ID");
  for (const key of ["bundleId", "version", "sha256"]) {
    if (key in recipe) assert.ok(typeof recipe[key] === "string" && recipe[key], "Expected " + key);
  }
  if ("sha256" in recipe) assert.match(recipe.sha256 as string, /^[a-f0-9]{64}$/);
  if ("manual" in recipe) assert.ok(strings(recipe.manual) && recipe.manual.length, "Invalid manual checklist");
  if ("compatibility" in recipe) {
    assert.ok(recipe.compatibility === "deephud" && recipe.id === "deephud" && !("checks" in recipe),
      "Unknown compatibility profile or conflicting checks");
  }
  if ("checks" in recipe) {
    assert.ok(Array.isArray(recipe.checks) && recipe.checks.length, "Empty checks");
    const names = new Set();
    for (const check of recipe.checks) {
      fields(check, ["name", "args", "exit", "stdoutContains", "stderrContains", "timeoutMs"]);
      assert.ok(typeof check.name === "string" && check.name && !names.has(check.name), "Expected distinct check names");
      names.add(check.name);
      assert.ok(strings(check.args), "Each check needs an argument array");
      assert.ok(typeof check.exit === "number" && Number.isInteger(check.exit) && check.exit >= 0 && check.exit <= 255,
        "Expected an exit code from 0 to 255");
      for (const key of ["stdoutContains", "stderrContains"]) {
        if (key in check) assert.ok(typeof check[key] === "string" && check[key], "Expected " + key);
      }
      if ("timeoutMs" in check) {
        assert.ok(typeof check.timeoutMs === "number" && Number.isSafeInteger(check.timeoutMs)
          && check.timeoutMs > 0 && check.timeoutMs <= 2_147_483_647, "Invalid timeoutMs");
      }
    }
  }
  return recipe as Recipe;
}

export type Launch = { cmd: string[]; input?: Buffer; env: NodeJS.ProcessEnv };
type Batch = (cwd: string, args: string[][], timeouts: number[]) => ReturnType<typeof capture>[];

export function checkRecipe(recipe: Recipe, launch: Launch | Batch, report: Evidence, artifacts?: string) {
  assert.ok(recipe.checks?.length, "This recipe only describes a manual test");
  const checks = recipe.checks;
  temporary(cwd => {
    const batch = typeof launch === "function"
      ? launch(cwd, checks.map(check => check.args), checks.map(check => check.timeoutMs ?? 15_000)) : undefined;
    if (batch) assert.equal(batch.length, checks.length, "Missing recipe results");
    for (const [index, check] of checks.entries()) {
      const r = typeof launch === "function" ? batch![index]
        : capture([...launch.cmd, ...check.args], cwd, launch.env, launch.input, check.timeoutMs);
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
      report.checks.push(check.name + " (exit " + r.status + ")");
    }
  });
}
