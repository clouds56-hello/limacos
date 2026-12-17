import { expect, spyOn, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { evidence, temporary } from "../core/process";
import { checkRecipe, readRecipe } from "./recipe";

test("only the default managed recipe timeout includes Darling startup and shutdown", () => {
  const check = { name: "default", args: ["-e", "process.exit(0)"], exit: 0 };
  const recipe = { id: "timeouts", checks: [check, { ...check, name: "explicit", timeoutMs: 12_345 }] };
  const spawn = spyOn(Bun, "spawnSync");
  try {
    for (const managed of [false, true]) {
      checkRecipe(recipe, { cmd: [process.execPath], env: {}, managed }, evidence());
    }
    expect(spawn.mock.calls.map(([options]) => (options as { timeout?: number }).timeout))
      .toEqual([15_000, 12_345, 15_000 + 120_000 + 20_000, 12_345]);
  } finally {
    spawn.mockRestore();
  }
  checkRecipe(recipe, (_, cases, timeouts) => {
    expect(timeouts).toEqual([15_000, 12_345]);
    return cases.map(() => ({ status: 0, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) }));
  }, evidence());
});

test("text fixtures and exact output checks use byte equality in native and batched recipes", () => {
  temporary(dir => {
    const file = join(dir, "test.json");
    const input = "one\ntwo\n第三行";
    const test = {
      id: "text", inputs: { "sub/notes file.txt": input },
      checks: [{ name: "text", args: ["-e", "require('node:fs').writeSync(1, await Bun.file(process.argv[1]).text())",
        "sub/notes file.txt"], exit: 0, stdoutEquals: input, stderrEquals: "" }],
    };
    writeFileSync(file, JSON.stringify(test));
    const recipe = readRecipe(file);
    const native = evidence();
    checkRecipe(recipe, { cmd: [process.execPath], env: {} }, native);
    const batch = evidence();
    checkRecipe(recipe, (cwd, cases, timeouts) => {
      expect(cases).toEqual([test.checks[0].args]);
      expect(timeouts).toEqual([15000]);
      return [{ status: 0, stdout: readFileSync(join(cwd, "sub/notes file.txt")), stderr: Buffer.alloc(0) }];
    }, batch);
    expect(batch.outputs).toEqual(native.outputs);
    expect(() => checkRecipe(recipe, () => [
      { status: 0, stdout: Buffer.from(input + "\n"), stderr: Buffer.alloc(0) },
    ], evidence())).toThrow("stdout mismatch");
    expect(() => checkRecipe(recipe, () => [], evidence())).toThrow("Missing recipe results");
    for (const name of ["", "..", "../escape", "a/../b", "a//b", "a/", "/input", "a\\b", "D:/input", "bad\0name"]) {
      writeFileSync(file, JSON.stringify({ ...test, inputs: { [name]: input } }));
      expect(() => readRecipe(file)).toThrow("relative input");
    }
  });
});

test("reject unrecognized recipe fields, invalid timeouts and duplicate checks", () => {
  temporary(dir => {
    const file = join(dir, "recipe.json");
    const check = { name: "test", args: ["--version"], exit: 0 };
    for (const invalid of [
      { id: "recipe", command: "unknown" }, { id: "../outside" }, { id: "empty", checks: [] },
      { id: "recipe", checks: [check, check] },
      { id: "recipe", checks: [{ ...check, timeoutMs: -1 }] },
      { id: "recipe", checks: [{ ...check, exit: 256 }] },
    ]) {
      writeFileSync(file, JSON.stringify(invalid));
      expect(() => readRecipe(file)).toThrow();
    }
  });
});

test("a failed check keeps the real diagnostic and cannot count as a pass", () => {
  temporary(dir => {
    const record = evidence();
    expect(() => checkRecipe({
      id: "negative", checks: [{
        name: "failure", args: ["-e", "console.error('expected failure'); process.exit(3)"], exit: 0,
      }],
    }, { cmd: [process.execPath], env: {} }, record, dir)).toThrow("expected failure");
    expect(record.checks).toHaveLength(0);
    expect(readFileSync(join(dir, "1.stderr"), "utf8")).toContain("expected failure");
  });
});
