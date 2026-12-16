import { expect, test } from "bun:test";
import { join } from "node:path";
import { root } from "../../core/runtime";
import type { Frame } from "../../testing/frame";
import { control } from "./interaction";
import type { ChromiumApp } from "./releases";

function captured(app: ChromiumApp, name: string): Frame {
  const path = join(root, "tests/evidence", app, name + ".png");
  const result = Bun.spawnSync(["magick", path, "-depth", "8", "rgb:-"]);
  expect(result.exitCode).toBe(0);
  return { width: 1280, height: 800, pixels: result.stdout };
}

test("the desktop interaction checks reject empty frames and other viewport sizes", () => {
  const frame = { width: 1280, height: 800, pixels: Buffer.alloc(1280 * 800 * 3) };
  for (const app of ["vscode", "chromium"] as const) {
    expect(control(frame, app, false)).toBeUndefined();
    expect(control({ ...frame, width: 1200 }, app, true)).toBeUndefined();
    expect(control({ ...frame, pixels: Buffer.alloc(0) }, app, false)).toBeUndefined();
  }
});

test.skipIf(!Bun.which("magick"))("real app frames distinguish the editor and the button before and after input", () => {
  for (const [app, initial, result] of [
    ["vscode", "editor", "typed"], ["chromium", "page", "clicked"],
  ] as const) {
    const before = captured(app, initial);
    const after = captured(app, result);
    const target = control(before, app, false)!;
    expect(target.x).toBeGreaterThan(100);
    expect(target.y).toBeGreaterThan(50);
    expect(control(after, app, true)).toBeDefined();
    expect(control(before, app, true)).toBeUndefined();
    expect(control(after, app, false)).toBeUndefined();
    expect(control(before, app === "vscode" ? "chromium" : "vscode", false)).toBeUndefined();
  }
});

test.skipIf(!Bun.which("magick"))("a highlighted line without the insertion cursor is too early to type", () => {
  const frame = captured("vscode", "editor");
  const line = control(frame, "vscode", false)!;
  const start = 3 * frame.width * line.y;
  for (let i = start; i < start + 3 * frame.width; i += 3) {
    if (frame.pixels.readUIntBE(i, 3) === 0xffc764) frame.pixels.writeUIntBE(0x23456a, i, 3);
  }
  expect(control(frame, "vscode", false)).toBeUndefined();
});
