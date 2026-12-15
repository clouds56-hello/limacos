import { expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { isButterfly } from "../profiles/butterfly";
import { discardPrompt, drawn, editor, pen, templates } from "../testing/canvas";
import { setPrivateId } from "./flutter";
import type { Target } from "../profiles/plan";
import { temporary } from "../core/process";
import { readRecipe } from "../profiles/recipe";
import { root } from "../core/runtime";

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

test("a private framework copy accepts one exact install name and preserves other regions", () => {
  const data = Buffer.alloc(128);
  data.writeUInt32LE(0xfeedfacf);
  data.writeUInt32LE(6, 12);
  data.writeUInt32LE(1, 16);
  data.writeUInt32LE(64, 20);
  data.writeUInt32LE(13, 32);
  data.writeUInt32LE(64, 36);
  data.writeUInt32LE(24, 40);
  data.write("LongName.dylib", 56);
  data.fill(255, 96);
  const original = Buffer.from(data);
  expect(() => setPrivateId(data, "Other.dylib", "short")).toThrow();
  expect(() => setPrivateId(data, "LongName.dylib", "a".repeat(40))).toThrow();
  expect(() => setPrivateId(data, "LongName.dylib", "a\0b")).toThrow();
  for (const [offset, value] of [[0, 0], [12, 2], [16, 2], [20, 97], [32, 12], [36, 0], [36, 80], [40, 4]]) {
    const broken = Buffer.from(data);
    broken.writeUInt32LE(value, offset);
    expect(() => setPrivateId(broken, "LongName.dylib", "short")).toThrow();
  }
  expect(data.equals(original)).toBe(true);
  setPrivateId(data, "LongName.dylib", "short");
  expect(data.subarray(0, 56)).toEqual(original.subarray(0, 56));
  expect(data.toString("utf8", 56, 61)).toBe("short");
  expect(data.subarray(61, 96)).toEqual(Buffer.alloc(35));
  expect(data.subarray(96)).toEqual(original.subarray(96));
});

test.skipIf(!Bun.which("magick"))("real Butterfly frames distinguish the toolbar, ink, Undo and a blank window", () => {
  function load(name: string) {
    const file = join(root, "tests/evidence/butterfly", name + ".png");
    const r = Bun.spawnSync(["magick", file, "-depth", "8", "rgb:-"]);
    expect(r.exitCode).toBe(0);
    return { width: 800, height: 600, pixels: r.stdout };
  }
  const home = load("templates"), blank = load("canvas"), mark = load("stroke"), undo = load("undo");
  expect(templates(home)).toBe(true);
  expect(templates(blank)).toBe(false);
  expect(editor(home)).toBe(false);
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

test.skipIf(!Bun.which("cc"))("Skia translation preserves the inputs and rejects unknown forms", () => {
  temporary(dir => {
    const file = join(dir, "check.c");
    writeFileSync(file, String.raw`#include "skia.h"
int main(void) {
    if (rewriteSkia("unrelated") || rewriteSkia(0)) return 1;
    const char *simple = "struct Inputs {\n};\nstruct Globals {\nconstant uniformBuffer* _anonInterface0;\n};\n"
        "fragment Outputs main(Inputs _in [[stage_in]], constant uniformBuffer& _anonInterface0) {\n"
        "Globals _globals{&_anonInterface0};\n(void)_globals;\nreturn _globals._anonInterface0->value;}";
    char *result = rewriteSkia(simple);
    if (!result || !strstr(result, "return _anonInterface0.value;") || strstr(result, "Inputs")) return 2;
    free(result);
    const char *other = "struct Globals {\nconstant uniformBuffer* _anonInterface0;\n};\n"
        "Globals _globals{&_anonInterface0};\n(void)_globals;\nreturn _globals.unknown;";
    if (rewriteSkia(other)) return 3;
    const char *sample = "struct sampler2D { float b=-0.475); };struct Inputs { float value; };\n"
        "struct Globals {\nconstant uniformBuffer* _anonInterface0;\n};\n"
        "Globals _globals{&_anonInterface0};\n(void)_globals;\n"
        "return sample(_globals.uTextureSampler_0_S1, float2(1, _globals._anonInterface0->value));";
    result = rewriteSkia(sample);
    if (!result || !strstr(result, "uTextureSampler_0_S1_Tex.sample(uTextureSampler_0_S1_Smplr, "
        "float2(1, _anonInterface0.value), bias(-0.475))")) return 4;
    free(result);
    return 0;
}`);
    const testProgram = join(dir, "check");
    const build = Bun.spawnSync(["cc", "-Wall", "-Werror", "-I", join(root, "compat/flutter"),
      file, "-o", testProgram]);
    expect(build.exitCode).toBe(0);
    expect(Bun.spawnSync([testProgram]).exitCode).toBe(0);
  });
});
