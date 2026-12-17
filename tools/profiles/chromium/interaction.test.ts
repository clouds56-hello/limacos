import { expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { temporary } from "../../core/process";
import { root } from "../../core/runtime";
import { nativeWindowBudget, waitingButtonOnQuit } from "../../testing/desktop-worker";
import type { Frame } from "../../testing/frame";
import { chromiumExit, control, extensionDocument, extensionProject, fixture, keepWaiting, modifiedTab } from "./interaction";
import type { ChromiumApp } from "./releases";

function captured(app: ChromiumApp, name: string, guest = false): Frame {
  const path = join(root, "tests/evidence", guest ? "arm64" : "", app, name + ".png");
  const result = Bun.spawnSync(["magick", path, "-depth", "8", "rgb:-"]);
  expect(result.exitCode).toBe(0);
  return { width: 1280, height: 800, pixels: result.stdout };
}

test("the extension fixture leaves the result for the command and uses a separate offline profile", () => {
  temporary(dir => {
    mkdirSync(join(dir, extensionProject), { recursive: true });
    const result = join(dir, extensionDocument);
    writeFileSync(result, "pending");
    const args = fixture("extension", dir);
    const project = join("/Volumes/SystemRoot", dir, extensionProject);
    expect(args).toContain("--extensionDevelopmentPath=" + project);
    expect(args).toContain("--extensionTestsPath=" + join(project, "suite.js"));
    expect(args).toContain("--user-data-dir=./data");
    expect(readFileSync(result, "utf8")).toBe("pending");
    expect(existsSync(join(dir, "demo.txt"))).toBeFalse();
    expect(existsSync(join(dir, extensionProject, "data"))).toBeFalse();
    const settings = JSON.parse(readFileSync(join(dir, "data/User/settings.json"), "utf8"));
    expect(settings["chat.disableAIFeatures"]).toBeTrue();
    expect(settings["workbench.startupEditor"]).toBe("none");
    expect(settings["window.title"]).toBeUndefined();
  });
});

test("the desktop interaction checks reject empty frames and other viewport sizes", () => {
  const frame = { width: 1280, height: 800, pixels: Buffer.alloc(1280 * 800 * 3) };
  for (const app of ["vscode", "chromium"] as const) {
    expect(control(frame, app, false)).toBeUndefined();
    expect(control({ ...frame, width: 1200 }, app, true)).toBeUndefined();
    expect(control({ ...frame, pixels: Buffer.alloc(0) }, app, false)).toBeUndefined();
  }
});

test("only late native server startup extends the window budget, and only once", () => {
  const early = nativeWindowBudget(150_000, () => true);
  expect(early(2_000)).toBe(150_000);
  expect(early(149_000)).toBe(150_000);

  let socket = false;
  const late = nativeWindowBudget(150_000, () => socket);
  const missing = nativeWindowBudget(150_000, () => socket);
  expect(late(142_000)).toBe(150_000);
  expect(missing(149_999)).toBe(150_000);
  socket = true;
  expect(missing(150_000)).toBe(150_000);
  expect(late(142_600)).toBe(202_600);
  expect(late(149_000)).toBe(202_600);
  socket = false;
  expect(late(202_600)).toBe(202_600);
});

test("only a closed Chromium window gets more time and its exit status is preserved", async () => {
  const budgets: number[] = [];
  const run = (visible: boolean, ...results: (number | null)[]) => {
    budgets.length = 0;
    return chromiumExit(async ms => {
      budgets.push(ms);
      return results.shift() ?? null;
    }, () => visible);
  };
  expect(await run(true, 0)).toBe(0);
  expect(budgets).toEqual([90_000]);
  expect(await run(false, 1)).toBe(1);
  expect(budgets).toEqual([90_000]);
  await expect(run(true, null, 0)).rejects.toThrow("still visible");
  expect(budgets).toEqual([90_000]);
  expect(await run(false, null, 0)).toBe(0);
  expect(budgets).toEqual([90_000, 390_000]);
  expect(await run(false, null, 9)).toBe(9);
  await expect(run(false, null, null)).rejects.toThrow("did not exit");
  expect(budgets).toEqual([90_000, 390_000]);
});

test.skipIf(!Bun.which("magick"))("real app frames distinguish the editor and the button before and after input", () => {
  for (const [app, initial, result, guest] of [
    ["vscode", "editor", "typed"], ["vscode", "editor", "typed", true],
    ["chromium", "page", "clicked"], ["chromium", "page", "clicked", true],
  ] as const) {
    const before = captured(app, initial, guest);
    const after = captured(app, result, guest);
    const target = control(before, app, false)!;
    expect(target.x).toBeGreaterThan(100);
    expect(target.y).toBeGreaterThan(50);
    expect(control(after, app, true)).toBeDefined();
    expect(control(before, app, true)).toBeUndefined();
    expect(control(after, app, false)).toBeUndefined();
    expect(control(before, app === "vscode" ? "chromium" : "vscode", false)).toBeUndefined();
  }
});

test.skipIf(!Bun.which("magick"))("Chromium's toolbar can appear without any page content", () => {
  const blank = captured("chromium", "blank", true);
  expect(control(blank, "chromium", false)).toBeUndefined();
  expect(control(blank, "chromium", true)).toBeUndefined();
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

test("detects the continuous border of a modified editor tab", () => {
  const frame = { width: 20, height: 3, pixels: Buffer.alloc(20 * 3 * 3) };
  for (let x = 0; x < frame.width; x += 2) frame.pixels.writeUIntBE(0xff8954, x * 3, 3);
  expect(modifiedTab(frame)).toBeFalse();
  frame.pixels.fill(Buffer.from([0xff, 0x89, 0x54]), 60, 120);
  expect(modifiedTab(frame)).toBeTrue();
});

test("a disappearing pixmap only skips one optional shutdown probe", () => {
  const read = (message: string) => () => { throw new Error(message); };
  const gone = "xwd failed. X Error of failed request:  BadDrawable (invalid Pixmap or Window parameter)\n" +
    "  Major opcode of failed request:  73 (X_GetImage)";
  expect(waitingButtonOnQuit(read(gone))).toBeUndefined();
  for (const other of [gone.replace("BadDrawable", "BadAccess"), gone.replace("X_GetImage", "X_CopyArea"),
    gone.replace("xwd", "xdotool"), "Missing XWD header"]) {
    expect(() => waitingButtonOnQuit(read(other))).toThrow(other);
  }
});

test.skipIf(!Bun.which("magick"))("only select Keep Waiting on the matching editor sheet", () => {
  const frame = captured("vscode", "waiting");
  expect(keepWaiting(frame)).toEqual({ x: 524, y: 106 });
  expect(waitingButtonOnQuit(() => frame)).toEqual({ x: 524, y: 106 });
  const shifted = Buffer.alloc(frame.pixels.length);
  frame.pixels.copy(shifted, 3 * (frame.width * 22 + 40));
  expect(keepWaiting({ ...frame, pixels: shifted })).toEqual({ x: 564, y: 128 });
  for (const [x, y] of [[512, 106], [500, 23]]) {
    const pixels = Buffer.from(frame.pixels);
    pixels[3 * (frame.width * y + x)] ^= 255;
    expect(keepWaiting({ ...frame, pixels })).toBeUndefined();
  }
  expect(keepWaiting(captured("vscode", "typed"))).toBeUndefined();
  expect(keepWaiting({ ...frame, height: 600 })).toBeUndefined();
  expect(keepWaiting({ ...frame, pixels: Buffer.alloc(0) })).toBeUndefined();
});
