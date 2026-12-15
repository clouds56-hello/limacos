import { expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { temporary } from "../core/process";
import { readRecipe } from "../profiles/recipe";
import { root } from "../core/runtime";
import { matchesWindow, windowPattern, windowTest } from "./window";

const start = { name: "start", pixels: [[1, 0, "#e7292A"]] };
const next = { name: "next", click: [0, 1], pixels: [[1, 1, "#aa8899"]] };
const spec = { title: "A.({arch})?", size: [2, 2], steps: [start, next], quit: [1, 1] };

test("window checks read RGB triples and match a literal title for the requested CPU", () => {
  const input = windowTest(spec);
  const pattern = new RegExp(windowPattern(input.title, "arm64"));
  expect(pattern.test("A.(arm64)?")).toBe(true);
  for (const title of ["Abarm64", "A.(x86_64)?", "A.(arm64)", "A.(arm64)?   "]) expect(pattern.test(title)).toBe(false);
  const frame = { width: 2, height: 2, pixels: Buffer.from("000000e7292a000000000000", "hex") };
  expect(matchesWindow(frame, input, input.steps[0])).toBe(true);
  expect(matchesWindow(frame, input, input.steps[1])).toBe(false);
  frame.pixels.set([0xaa, 0x88, 0x99], 9);
  expect(matchesWindow(frame, input, input.steps[1])).toBe(true);
  expect(matchesWindow({ ...frame, height: 3 }, input, input.steps[1])).toBe(false);
  const recipe = readRecipe(join(root, "recipes/color-notes.json"));
  expect(recipe.window?.steps.length).toBe(4);
  expect(recipe.window?.steps.map(step => step.pixels.length)).toEqual([5, 5, 5, 5]);
});

test("only bounded, declarative window recipes with a target bundle are accepted", () => {
  for (const invalid of [
    { title: "" }, { title: "a\nb" }, { command: "run" }, { size: [1281, 800] }, { size: [0, 2] },
    { quit: [-1, 1] }, { quit: [2, 0] }, { quit: "1,1" }, { steps: [] }, { steps: [next] },
    { steps: [start, start] }, { steps: [start, next, next] }, { steps: [{ ...start, name: "../name" }] },
    { steps: [start, { ...next, click: [0, 2] }] }, { steps: [{ ...start, pixels: [[0, 0, "#000"]] }] },
    { steps: [{ ...start, pixels: [[1, 0.1, "#222222"]] }] }, { steps: [{ ...start, pixels: [] }] },
    { steps: [{ ...start, pixels: [[1, 2, "#222222"]] }] }, { steps: [{ ...start, args: [] }] },
  ]) expect(() => windowTest({ ...spec, ...invalid })).toThrow();
  temporary(dir => {
    const file = join(dir, "app.json");
    for (const extra of [{}, { bundleId: "app", compatibility: "deephud" },
      { bundleId: "app", checks: [] }, { bundleId: "app", inputs: { data: "" } }]) {
      writeFileSync(file, JSON.stringify({ id: "app", window: spec, ...extra }));
      expect(() => readRecipe(file)).toThrow();
    }
  });
});
