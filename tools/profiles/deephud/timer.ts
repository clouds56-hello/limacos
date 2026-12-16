import { strict as assert } from "node:assert";
import { Database } from "bun:sqlite";
import { join } from "node:path";
import type { Frame } from "../../testing/frame";
import { sha256 } from "../../core/runtime";

// The v1.0.0 release starts in the mint theme in a new prefix. Check the
// foreground and background of the actual play/pause icon, not wall time.
function green(frame: Frame, x: number, y: number) {
  const p = (y * frame.width + x) * 3;
  const [r, g, b] = frame.pixels.subarray(p, p + 3);
  return g > 175 && g > r + 40 && g > b + 25;
}

function neutral(frame: Frame, x: number, y: number, low: number, high = 255) {
  const i = 3 * (frame.width * y + x);
  return frame.pixels.subarray(i, i + 3).every(c => c >= low && c <= high);
}

// During the 340 x 286 to 420 x 420 resize, X11 can return a mixture of
// the old and new surfaces. Require the backdrop, dialog and both ends of
// the resume button to be painted before accepting the frame.
export function recoveryDialog(frame: Frame) {
  return frame.width === 420 && frame.height === 420 &&
    [40, 210, 380].every(x => [40, 375].every(y => neutral(frame, x, y, 77, 120))) &&
    [30, 390].every(x => [114, 307].every(y => neutral(frame, x, y, 240))) &&
    green(frame, 70, 272) && green(frame, 350, 272);
}

export function active(frame: Frame, running: boolean, compact = false) {
  const [w, h, x, y] = compact ? [280, 86, 206, 43] : [340, 286, 130, 251];
  if (frame.width !== w || frame.height !== h || !green(frame, x - 8, y)) return false;
  return running ? green(frame, x, y) && neutral(frame, x - 3, y, 0, 155) && neutral(frame, x + 2, y, 0, 155)
    : [-2, 0, 2].every(dx => neutral(frame, x + dx, y, 0, 72));
}

// The pause notification animates over this button. The unhovered minus
// can still be visible through it. On hover WebKit moves the glyph up
// one pixel, darkens it and changes the button's background.
export function compactHovered(frame: Frame) {
  return active(frame, false) && neutral(frame, 278, 21, 213, 233) &&
    [276, 278, 280].every(x => neutral(frame, x, 27, 0, 64));
}

// Exclude notifications, controls and the rest of the animated UI. Compare
// the shapes of the digits in the same small region on successive frames.
export function digits(frame: Frame) {
  const [left, top, width, height] = frame.width === 280 ? [68, 37, 90, 20] : [110, 108, 120, 34];
  const mask = Buffer.alloc(width * height);
  let ink = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const offset = (frame.width * (y + top) + x + left) * 3;
      if (frame.pixels[offset + 1] < 115) {
        mask[y * width + x] = 1;
        ink++;
      }
    }
  }
  assert.ok(ink > 100 && ink < mask.length / 2, "Timer digits are not visible");
  return sha256(mask);
}

// A single frame with a play icon is insufficient evidence of a pause.
// Require multiple identical digit masks throughout a settled interval.
export function pausedTimer(compact: boolean) {
  let previous = "";
  let since = 0;
  let samples = 0;
  return (frame: Frame, now = performance.now()) => {
    if (!active(frame, false, compact)) {
      previous = "";
      return false;
    }
    const current = digits(frame);
    if (previous !== current) {
      previous = current;
      since = now;
      samples = 0;
    }
    return ++samples >= 3 && now - since >= 2100;
  };
}

export function ready(frame: Frame) {
  return frame.width === 340 && frame.height === 286 && neutral(frame, 40, 200, 240) && green(frame, 82, 251);
}

export function partialRecovery(frame: Frame) {
  return frame.width === 420 && frame.height === 420 && green(frame, 70, 272);
}

export function timerImage(frame: Frame, name: string) {
  if (name === "recovery") return recoveryDialog(frame);
  if (name === "ready") return ready(frame);
  const running = ["running", "resumed", "recovered"].includes(name);
  return (running || name === "paused" || name === "compact") &&
    active(frame, running, name === "compact" || name === "recovered") && Boolean(digits(frame));
}

// Inspect only the isolated test profile. Wait for a write before quitting,
// then verify the data again after Darling shuts down.
// No database, application log, or other user state goes into the report.
export function savedTimer(prefix: string) {
  const cwd = join(prefix, "Users");
  const files = [...new Bun.Glob("**/localstorage.sqlite3").scanSync({ cwd, dot: true, followSymlinks: false })];
  assert.equal(files.length, 1, "Expected one WebKit store in the test prefix");
  const db = new Database(join(cwd, files[0]), { readonly: true });
  try {
    const query = db.query<{ value: Uint8Array }, [string]>("SELECT value FROM ItemTable WHERE key = ?");
    function value(key: string) {
      const row = query.get(key);
      assert.ok(row, "Missing DeepHUD state");
      return JSON.parse(Buffer.from(row.value).toString("utf16le"));
    }
    assert.equal(value("deepwork-hud:settings:v1").displayMode, "compact");
    const timer = value("deephud:active-session:v1").timer;
    assert.equal(timer.mode, "stopwatch");
    assert.equal(timer.status, "paused");
    assert.ok(Number.isFinite(timer.elapsedMs) && timer.elapsedMs >= 1000, "No saved elapsed time");
    return timer.elapsedMs as number;
  } finally {
    db.close();
  }
}
