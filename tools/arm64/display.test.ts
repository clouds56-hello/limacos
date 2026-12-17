import { expect, test } from "bun:test";
import { join } from "node:path";
import { writeFileSync } from "node:fs";
import { buildViewer } from "./display";
import { temporary } from "../core/process";
import { root } from "../core/runtime";

const available = process.platform === "linux" && process.arch === "x64" && Bun.which("c++") &&
  Bun.which("pkg-config") && Bun.spawnSync(["pkg-config", "--exists", "Qt6Widgets"]).exitCode === 0;

test.skipIf(!Bun.which("c++"))("initial browser frames need visible detail beyond borders and X11 padding", () => {
  temporary(stage => {
    const check = join(stage, "first-paint");
    const build = Bun.spawnSync(["c++", "-std=c++17", "-I", join(root, "native/display"),
      "-x", "c++", "-", "-o", check], { cwd: stage, stdin: Buffer.from(`
#include "first-paint.h"
#include <cstdio>
int main() {
  constexpr FrameHeader frame = {FRAME_MAGIC, 1280, 800, 1280 * 800 * 4};
  static char pixels[frame.bytes];
  if (std::fread(pixels, 1, frame.bytes, stdin) != frame.bytes) return 2;
  return hasWindowControls(frame, pixels) ? 0 : 1;
}
`) });
    expect(build.exitCode).toBe(0);
    const inspect = (pixels: Buffer) => Bun.spawnSync([check], { cwd: stage, stdin: pixels }).exitCode;
    const blank = Buffer.alloc(1280 * 800 * 4, 0x1f);
    for (let i = 3; i < blank.length; i += 8) blank[i] = 0;
    // Reproduce the dark editor surface, a narrow divider and an unpainted band.
    for (let y = 0; y < 800; y++) blank.writeUInt32LE(0, 4 * (y * 1280 + 320));
    blank.fill(0, 0, 4 * 1280 * 22);
    expect(inspect(blank)).toBe(1);
    for (let i = 4 * 1280 * 30; i < 4 * 1280 * 46; i += 8) blank[i] = 0xff;
    expect(inspect(blank)).toBe(0);
    if (!Bun.which("magick")) return;
    for (const app of ["vscode", "chromium"]) {
      const shot = join(root, "tests/evidence", app, "arm64.png");
      const pixels = Bun.spawnSync(["magick", shot, "-depth", "8", "rgba:-"]).stdout;
      expect(pixels.length).toBe(blank.length);
      expect(inspect(pixels)).toBe(0);
    }
  });
}, 30_000);

test.skipIf(!available)("the Qt viewer accepts fragmented pixels and rejects malformed or unsolicited frames", () => {
  temporary(stage => {
    const viewer = buildViewer(stage);
    // Use an offscreen Qt window and a local process instead of booting a VM.
    // The child is only allowed the emulator environment, even on a desktop.
    writeFileSync(join(stage, "fixture.ts"), [
      'import { readSync, writeSync, readFileSync } from "node:fs";',
      'if (process.env.DISPLAY || process.env.WAYLAND_DISPLAY || process.env.XAUTHORITY) process.exit(4);',
      'writeSync(2, "private emulator path " + process.cwd() + "\\n");',
      'const data = readFileSync("frame");',
      'writeSync(1, data.subarray(0, 3));',
      'await Bun.sleep(25);',
      'writeSync(1, data.subarray(3));',
      'const request = Buffer.alloc(16);',
      'if (readSync(0, request, 0, 16, null) !== 16 || request.readUInt32LE() !== 1) process.exit(5);',
      'const tail = readFileSync("ending");',
      'if (tail.length) {',
      '  writeSync(1, tail.subarray(0, 5));',
      '  await Bun.sleep(25);',
      '  writeSync(1, tail.subarray(5));',
      '  await Bun.sleep(120);',
      '  if (process.argv.includes("--error")) process.exit(6);',
      '}',
    ].join("\n"));
    const send = (data: Buffer, ending: Buffer = Buffer.alloc(0), error = false) => {
      writeFileSync(join(stage, "frame"), data);
      writeFileSync(join(stage, "ending"), ending);
      const cmd = [viewer, "Test", process.execPath, "fixture.ts", "-display", "none"];
      if (error) cmd.push("--error");
      const result = Bun.spawnSync(cmd, {
        cwd: stage, env: { PATH: process.env.PATH, HOME: stage, QT_QPA_PLATFORM: "offscreen",
          DISPLAY: ":9901", WAYLAND_DISPLAY: "unavailable", XAUTHORITY: "private" },
        stdin: "ignore", stderr: "pipe", timeout: 5000,
      });
      expect(result.exitedDueToTimeout).toBe(false);
      const errors = result.stderr.toString();
      expect(errors).not.toContain("private emulator path");
      expect(errors).not.toContain(stage);
      expect(errors).not.toContain("QStandardPaths");
      return result;
    };
    const frame = Buffer.from("4d5257310200000001000000080000001020300040506000", "hex");
    expect(send(frame).exitCode).toBe(0);
    // A closed window is a display event. A subsequent VM error must
    // still fail, and the terminal header cannot contain pixel data.
    const closed = Buffer.alloc(16);
    closed.write("MRC1");
    expect(send(frame, closed).exitCode).toBe(0);
    expect(send(frame, closed, true).exitCode).toBe(1);
    expect(send(frame, Buffer.concat([closed, frame])).exitCode).toBe(1);
    for (const offset of [4, 8, 12]) {
      const malformed = Buffer.from(closed);
      malformed.writeUInt32LE(1, offset);
      expect(send(frame, malformed).exitCode).toBe(1);
    }
    // A blank startup image must allow another frame request before
    // the viewer has allocated a visible screen for pointer input.
    const empty = Buffer.from(frame);
    empty.fill(0, 16);
    expect(send(empty).exitCode).toBe(0);
    for (const [offset, value] of [[0, 1], [4, 0], [4, 1281], [8, 801], [8, 0xffffffff], [12, 1]]) {
      const changed = Buffer.from(frame);
      changed.writeUInt32LE(value, offset);
      const result = send(changed);
      expect(result.exitCode).toBe(1);
      expect(result.stderr.toString()).toContain("unsupported frame format");
    }
    expect(send(Buffer.concat([frame, frame])).exitCode).toBe(1);
  });
}, 120_000);
