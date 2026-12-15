// The desktop test starts this worker on a private X display and session bus.
// Everything it observes comes from the running app's window and tray menu.
import { strict as assert } from "node:assert";
import { closeSync, fstatSync, openSync, readSync, writeFileSync } from "node:fs";
import { capture } from "./process";
import { sha256 } from "./runtime";
import { savedTimer } from "./desktop";
import { discardPrompt, drawn, editor, pen, stroke, templates } from "./canvas";

type Frame = { width: number; height: number; pixels: Buffer; image: Buffer };
const cwd = process.cwd();

function command(cmd: string[], input?: Buffer) {
  const result = capture(cmd, cwd, process.env, input, 5_000);
  if (result.status !== 0) throw new Error(cmd[0] + " failed. " + result.stderr.toString().slice(-256));
  return result.stdout;
}

function guestDiagnostic() {
  const file = openSync("guest.log", "r");
  try {
    const size = fstatSync(file).size;
    const bytes = Buffer.alloc(Math.min(size, 768));
    readSync(file, bytes, 0, bytes.length, size - bytes.length);
    return bytes.toString();
  } finally {
    closeSync(file);
  }
}

function screenshot(id: string): Frame {
  const image = command(["xwd", "-silent", "-id", id]);
  // XWD stores header fields in network byte order.
  const width = image.readUInt32BE(16);
  const height = image.readUInt32BE(20);
  const pixels = command(["magick", "xwd:-", "-depth", "8", "rgb:-"], image);
  assert.equal(pixels.length, 3 * width * height);
  return { width, height, pixels, image };
}

function save(frame: Frame, name: string) {
  const png = command(["magick", "xwd:-", "-strip", "-define", "png:exclude-chunks=date,time", "png24:-"], frame.image);
  writeFileSync(name + ".png", png);
}

// The v1.0.0 release starts in the mint theme in a new prefix. Check the
// foreground and background of the actual play/pause icon, not wall time.
function green(frame: Frame, x: number, y: number) {
  const p = (y * frame.width + x) * 3;
  const [r, g, b] = frame.pixels.subarray(p, p + 3);
  return g > 175 && g > r + 40 && g > b + 25;
}

function active(frame: Frame, running: boolean, compact = false) {
  const [w, h, x, y] = compact ? [280, 86, 206, 43] : [340, 286, 130, 251];
  return frame.width === w && frame.height === h && green(frame, x - 8, y) && green(frame, x, y) === running;
}

// Exclude notifications, controls and the rest of the animated UI. Compare
// the shapes of the digits in the same small region on successive frames.
function digits(frame: Frame) {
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

const menuPath = "/StatusNotifierItem/Menu";
const menuInterface = "com.canonical.dbusmenu";

export function trayIds(layout: unknown) {
  const entries = (layout as { data: [number, [number, unknown, unknown[]]] }).data[1][2];
  const ids = new Map<string, number>();
  for (const entry of entries) {
    const [id, attributes] = (entry as { data: [number, { label?: { data: string }; enabled?: { data: boolean } }] }).data;
    if (attributes.label && attributes.enabled?.data !== false && Number.isInteger(id)) ids.set(attributes.label.data, id);
  }
  const toggle = ids.get("Start / Pause");
  const quit = ids.get("Quit");
  if (toggle === undefined || quit === undefined || toggle === quit) throw new Error("DeepHUD tray actions unavailable");
  return { toggle, quit };
}

function tray() {
  const services = command(["busctl", "--user", "--no-pager", "--no-legend", "list"]).toString();
  const service = services.split("\n").map(line => line.trim().split(/\s+/)[0])
    .find(name => name.includes("StatusNotifierItem"));
  if (!service) throw new Error("No tray service yet");
  const call = ["busctl", "--user", "--timeout=3", "--json=short", "call", service, menuPath, menuInterface];
  const layout = JSON.parse(command([...call, "GetLayout", "iias", "0", "1", "0"]).toString());
  const ids = trayIds(layout);
  return (item: keyof typeof ids) => {
    command([...call, "Event", "isvu", String(ids[item]), "clicked", "i", "0", "0"]);
  };
}

async function desktop(phase: string, cmd: string[]) {
  const reopen = phase === "reopen";
  const butterfly = phase === "draw";
  const name = butterfly ? "Linwood Butterfly" : "DeepHUD";
  if (!process.env.DISPLAY || !process.env.DBUS_SESSION_BUS_ADDRESS || cmd[1] !== "exec") {
    throw new Error("Run the desktop worker through the test command");
  }
  const fd = openSync("guest.log", "w", 0o600);
  const app = Bun.spawn({ cmd, stdin: "ignore", stdout: fd, stderr: fd });
  closeSync(fd);

  async function until<T>(message: string, sample: () => T | undefined, timeout = 12_000) {
    const deadline = performance.now() + timeout;
    let last = "";
    do {
      if (app.exitCode !== null || app.signalCode) throw new Error(name + " exited before " + message);
      try {
        const result = sample();
        if (result !== undefined) return result;
      } catch (error) {
        last = String(error);
      }
      await Bun.sleep(200);
    } while (performance.now() < deadline);
    throw new Error("Timed out waiting for " + message + (last ? ". " + last : ""));
  }

  try {
    const id = await until("a visible window", () => {
      const ids = command(["xdotool", "search", "--onlyvisible", "--name", "^" + name + "$"]);
      return ids.toString().trim().split("\n").find(id => /^\d+$/.test(id));
    }, 60_000);
    const frame = (name: string, check: (image: Frame) => boolean, timeout?: number) => until(name, () => {
      const shot = screenshot(id);
      return check(shot) ? shot : undefined;
    }, timeout);
    const click = (x: number, y: number) => command(["xdotool", "mousemove", "--window", id, String(x), String(y),
      "sleep", butterfly ? "0.23" : "0.08", "click", "1", "sleep", "0.2", "mousemove",
      ...(butterfly ? ["--window", id, "660", "160"] : ["100", "400"])]);

    const waitForQuit = async () => {
      const deadline = new Promise<number>(resolve => setTimeout(() => resolve(-1), 15_000).unref());
      const status = await Promise.race([app.exited, deadline]);
      assert.equal(status, 0, name + " did not quit cleanly");
    };
    if (butterfly) {
      command(["xdotool", "windowfocus", id]);
      save(await frame("Quickstart templates", templates, 45_000), "templates");
      click(137, 505);
      await frame("a new Plain document", editor, 30_000);
      click(482, 42);
      const blank = (shot: Frame) => editor(shot) && pen(shot);
      save(await frame("the pen palette", blank), "canvas");
      const move = ([x, y]: [number, number]) => ["mousemove", "--window", id, String(x), String(y), "sleep", "0.10"];
      command(["xdotool", ...move(stroke[0]), "mousedown", "1", ...stroke.slice(1).flatMap(move),
        "mouseup", "1", "mousemove", "--window", id, "650", "270"]);
      save(await frame("a check mark on the canvas", drawn, 25_000), "stroke");
      click(610, 29);
      save(await frame("Undo to restore the blank canvas", blank), "undo");
      command(["xdotool", "mousemove", "--window", id, "780", "20", "sleep", "0.23", "click", "1"]);
      // This worker runs in a fresh disposable profile. A delayed autosave
      // sometimes prompts about this test's untitled document after Undo.
      const end = performance.now() + 10_000;
      while (app.exitCode === null && !app.signalCode && performance.now() < end) {
        await Bun.sleep(250);
        let dialog = false;
        try { dialog = discardPrompt(screenshot(id)); }
        catch { break; } // X11 removes the window before process exit.
        if (dialog) {
          command(["xdotool", "mousemove", "--window", id, "563", "346", "sleep", "0.2", "click", "1"]);
          break;
        }
      }
      await waitForQuit();
      return;
    }

    const event = await until("the tray menu", tray, 30_000);
    if (reopen) {
      const recovery = await frame("the recovery dialog",
        f => f.width === 420 && f.height === 420 && green(f, 70, 272), 40_000);
      save(recovery, "recovery");
      click(190, 274);
    } else {
      const idle = await frame("the stopwatch", f => f.width === 340 && f.height === 286 && green(f, 82, 251), 40_000);
      save(idle, "ready");
      click(91, 251);
    }

    let current = await frame("running timer", f => active(f, true, reopen));
    const seen = new Set([digits(current)]);
    for (let i = 0; i < 2; i++) {
      current = await frame("a timer tick", f => active(f, true, reopen) && !seen.has(digits(f)));
      seen.add(digits(current));
    }
    save(current, reopen ? "recovered" : "running");

    event("toggle");
    const paused = await frame("pause via tray", f => active(f, false, reopen));
    const time = digits(paused);
    await Bun.sleep(2100);
    const later = screenshot(id);
    assert.ok(active(later, false, reopen) && digits(later) === time, "Timer changed while paused");

    if (!reopen) {
      save(paused, "paused");
      event("toggle");
      const resumed = await frame("resume via tray", f => active(f, true) && digits(f) !== time);
      save(resumed, "resumed");
      event("toggle");
      // A pause notification covers the compact-mode control temporarily.
      await frame("compact-mode button", f => active(f, false) && f.pixels[3 * (28 * f.width + 278) + 1] < 160);
      click(278, 28);
      const small = await frame("compact mode", f => active(f, false, true));
      save(small, "compact");
    }

    // WebKit persists localStorage asynchronously. A resized window can
    // predate that write. Quitting immediately would race the settings save.
    await until("a persisted compact, paused timer", () => savedTimer(process.env.DPREFIX!));
    event("quit");
    await waitForQuit();
  } catch (error) {
    const detail = guestDiagnostic();
    throw new Error((error instanceof Error ? error.message : String(error)) + "\n" + detail);
  } finally {
    if (app.exitCode === null && !app.signalCode) app.kill("SIGTERM");
  }
}

if (import.meta.main) {
  try {
    await desktop(process.argv[2], process.argv.slice(3));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
