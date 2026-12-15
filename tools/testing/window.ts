import { strict as assert } from "node:assert";
import type { Frame } from "./frame";
import type { Arch } from "../core/platform";

type Point = [number, number];
type Pixel = [number, number, string];
type Step = { name: string; click?: Point; pixels: Pixel[] };
export type WindowTest = { title: string; size: Point; steps: Step[]; quit: Point };

function keys(value: unknown, allowed: string[]): asserts value is Record<string, unknown> {
  assert.ok(value && typeof value === "object" && !Array.isArray(value), "Expected a window test object");
  for (const key of Object.keys(value)) assert.ok(allowed.includes(key), "Unknown window field " + key);
}

function point(value: unknown, width: number, height: number) {
  assert.ok(Array.isArray(value) && value.length === 2 && value.every(Number.isInteger) &&
    value[0] >= 0 && value[1] >= 0 && value[0] < width && value[1] < height, "Window point out of bounds");
}

// Recipes select one visible app window by literal title. All pointer events
// and screenshot reads are relative to that window on a private display.
export function windowTest(value: unknown): WindowTest {
  keys(value, ["title", "size", "steps", "quit"]);
  assert.ok(typeof value.title === "string" && value.title.length > 0 && value.title.length <= 128 &&
    !/[\x00-\x1f]/.test(value.title), "Expected a literal window title");
  point(value.size, 1281, 801);
  const [width, height] = value.size as Point;
  point(value.quit, width, height);
  assert.ok(Array.isArray(value.steps) && value.steps.length && value.steps.length <= 16, "Expected 1 to 16 window steps");
  const names = new Set();
  for (const [index, step] of value.steps.entries()) {
    keys(step, ["name", "click", "pixels"]);
    assert.ok(typeof step.name === "string" && /^[a-z0-9][a-z0-9_-]{0,39}$/.test(step.name) && !names.has(step.name),
      "Expected distinct window step names");
    names.add(step.name);
    if (index === 0) assert.ok(!("click" in step), "The first step must check the initial window");
    else point(step.click, width, height);
    assert.ok(Array.isArray(step.pixels) && step.pixels.length && step.pixels.length <= 64, "Expected 1 to 64 RGB samples");
    for (const pixel of step.pixels) {
      assert.ok(Array.isArray(pixel) && pixel.length === 3 && typeof pixel[2] === "string" &&
        /^#[a-fA-F0-9]{6}$/.test(pixel[2]), "Expected [x, y, #RRGGBB] in window test");
      point(pixel.slice(0, 2), width, height);
    }
  }
  return value as WindowTest;
}

export function windowPattern(title: string, arch: Arch) {
  const literal = title.replaceAll("{arch}", arch);
  return "^" + literal.replace(/[.*+?^\x24{}()|[\]\\]/g, "\\$&") + "$";
}

export function matchesWindow(frame: Frame, test: WindowTest, step: Step) {
  const [w, h] = test.size;
  if (frame.width !== w || frame.height !== h || frame.pixels.length !== w * h * 3) return false;
  return step.pixels.every(([x, y, rgb]) =>
    frame.pixels.readUIntBE(3 * (w * y + x), 3) === Number.parseInt(rgb.slice(1), 16));
}
