import { expect, test } from "bun:test";
import { join } from "node:path";
import { writeFileSync } from "node:fs";
import { buildViewer } from "./display";
import { temporary } from "../core/process";

const available = process.platform === "linux" && process.arch === "x64" && Bun.which("c++") &&
  Bun.which("pkg-config") && Bun.spawnSync(["pkg-config", "--exists", "Qt6Widgets"]).exitCode === 0;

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
    ].join("\n"));
    const send = (data: Buffer) => {
      writeFileSync(join(stage, "frame"), data);
      const result = Bun.spawnSync([viewer, "Test", process.execPath, "fixture.ts", "-display", "none"], {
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
