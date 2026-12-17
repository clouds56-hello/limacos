import { expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { isButterfly } from "./profile";
import { discardPrompt, drawn, editor, pen, templates } from "./canvas";
import type { Target } from "../../planning/target";
import { temporary } from "../../core/process";
import { readRecipe } from "../recipe";
import { root } from "../../core/runtime";

test("the Butterfly profile requires the pinned app and every embedded binary", () => {
  const recipe = readRecipe(join(root, "recipes/butterfly.json"));
  expect(recipe.compatibility).toEqual("butterfly");
  const incomplete = {
    bundleId: recipe.bundleId, version: recipe.version,
    main: { name: "Contents/MacOS/butterfly", sha256: recipe.sha256,
      slices: [{ arch: "arm64", platform: "macOS" }] },
    embedded: [],
  } as unknown as NonNullable<Target["inventory"]>;
  expect(isButterfly(incomplete, "arm64")).toBe(false);
  incomplete.embedded = Array(8).fill(incomplete.main);
  expect(isButterfly(incomplete, "arm64")).toBe(false);
  expect(isButterfly(incomplete, "x86_64")).toBe(false);
  temporary(directory => {
    const file = join(directory, "test.json");
    for (const bad of [{ id: "deephud" }, { checks: [] }, { library: "replace.dylib" }]) {
      writeFileSync(file, JSON.stringify({ ...recipe, ...bad }));
      expect(() => readRecipe(file)).toThrow();
    }
  });
});

test.skipIf(!Bun.which("magick"))("real Butterfly frames distinguish the toolbar, ink, Undo and a blank window", () => {
  function load(name: string) {
    const file = join(root, "tests/evidence/butterfly", name + ".png");
    const r = Bun.spawnSync(["magick", file, "-depth", "8", "rgb:-"]);
    expect(r.exitCode).toBe(0);
    return { width: 800, height: 600, pixels: r.stdout };
  }
  const home = load("templates"), plain = load("plain"), blank = load("canvas"), mark = load("stroke"), undo = load("undo");
  expect(templates(home)).toBe(true);
  expect(templates(blank)).toBe(false);
  expect(editor(home)).toBe(false);
  expect(editor(plain) && !pen(plain)).toBe(true);
  // During the slide into the editor the left edge of the pen button
  // can still be to the right of the worker's click at x=482.
  for (let y = 0; y < plain.height; ++y) {
    const row = 3 * y * plain.width;
    plain.pixels.copyWithin(row + 3 * 27, row, row + 3 * (plain.width - 27));
  }
  expect(editor(plain)).toBe(false);
  expect(editor(blank) && pen(blank)).toBe(true);
  expect(drawn(blank)).toBe(false);
  expect(drawn(mark)).toBe(true);
  expect(editor(mark)).toBe(false);
  expect(editor(undo) && pen(undo)).toBe(true);
  expect(drawn(undo)).toBe(false);
  for (const shot of [home, blank, mark, undo]) expect(discardPrompt(shot)).toBe(false);
  // Missing the first arm must fail even when the longer arm has enough ink.
  for (let y = 148; y < 470; y++) mark.pixels.fill(255, 3 * y * 800, 3 * (y * 800 + 335));
  expect(drawn(mark)).toBe(false);
  blank.pixels.fill(255);
  expect(editor(blank) || templates(blank) || drawn(blank) || discardPrompt(blank)).toBe(false);
});
