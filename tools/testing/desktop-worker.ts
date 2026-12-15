// The desktop test starts this worker on a private X display and session bus.
// Everything it observes comes from the running app's window and tray menu.
import { strict as assert } from "node:assert";
import { closeSync, fstatSync, openSync, readFileSync, readSync, writeFileSync } from "node:fs";
import { capture } from "../core/process";
import { packFrame, readWindow, toPng, type Frame } from "./frame";
import { active, compactHovered, digits, partialRecovery, pausedTimer, ready, recoveryDialog, savedTimer } from "./timer";
import { discardPrompt, drawn, editor, pen, stroke, templates } from "./canvas";
import { matchesWindow, windowPattern, windowTest } from "./window";

const cwd = process.cwd();
const translated = process.env.MAC_RUNNER_ARM_GUEST === "1";

function command(cmd: string[]) {
  const result = capture(cmd, cwd, process.env, undefined, translated ? 90_000 : 5_000);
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
  return readWindow(command(["xwd", "-silent", "-id", id]));
}

function save(frame: Frame, name: string) {
  if (translated) {
    packFrame(frame).forEach((bytes, index) => writeFileSync(name + "." + index, bytes));
  } else {
    writeFileSync(name + ".png", toPng(frame));
  }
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
  const call = ["busctl", "--user", translated ? "--timeout=30" : "--timeout=3", "--json=short",
    "call", service, menuPath, menuInterface];
  const layout = JSON.parse(command([...call, "GetLayout", "iias", "0", "1", "0"]).toString());
  const ids = trayIds(layout);
  return (item: keyof typeof ids) => {
    command([...call, "Event", "isvu", String(ids[item]), "clicked", "i", "0", "0"]);
  };
}

function checkSkia() {
  const log = readFileSync("guest.log", "utf8");
  assert.ok(log.includes("Using the Skia rendering backend (Metal)"), "Expected Flutter's Skia renderer");
  assert.doesNotMatch(log, /Shader compilation error|MPSImageBilinearScale is unavailable/,
    "Flutter encountered an unsupported graphics operation");
}

async function desktop(phase: string, cmd: string[]) {
  const reopen = phase === "reopen";
  const butterfly = phase === "draw";
  const flutter = phase === "flutter";
  const steps = phase === "window" || flutter ? windowTest(JSON.parse(cmd.shift()!)) : undefined;
  const live = translated && phase === "live";
  const name = live ? cmd.shift()! : steps?.title ?? (butterfly ? "Linwood Butterfly" : "DeepHUD");
  if (!process.env.DISPLAY || !process.env.DBUS_SESSION_BUS_ADDRESS || cmd[1] !== "exec") {
    throw new Error("Run the desktop worker through the test command");
  }
  const fd = openSync("guest.log", "w", 0o600);
  const app = Bun.spawn({ cmd, stdin: "ignore", stdout: fd, stderr: fd });
  closeSync(fd);

  async function until<T>(message: string, sample: () => T | undefined, timeout = 12_000) {
    const deadline = performance.now() + timeout * (translated ? 6 : 1);
    let last = "";
    do {
      if (app.exitCode !== null || app.signalCode) {
        throw new Error(name + " exited with " + (app.signalCode ?? app.exitCode) + " before " + message);
      }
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
      const pattern = windowPattern(name, process.arch === "arm64" ? "arm64" : "x86_64");
      const ids = command(["xdotool", "search", "--onlyvisible", "--name", pattern]);
      return ids.toString().trim().split("\n").find(id => /^\d+$/.test(id));
    }, 60_000);
    if (live) {
      command(["xdotool", "windowfocus", id]);
      const display = Bun.spawn({
        cmd: ["mac-runner-display", id], stdin: "ignore", stdout: "ignore", stderr: "inherit",
      });
      try {
        const first = await Promise.race([app.exited.then(() => "app"), display.exited.then(() => "display")]);
        if (first === "display") {
          assert.equal(display.exitCode, 0, "Display channel stopped");
          const deadline = new Promise<number>(resolve => setTimeout(() => resolve(-1), 30_000).unref());
          assert.notEqual(await Promise.race([app.exited, deadline]), -1, "App remained open without its main window");
        }
        return await app.exited;
      } finally {
        if (display.exitCode === null) display.kill("SIGTERM");
        await display.exited;
      }
    }
    const frame = (name: string, check: (image: Frame) => boolean, timeout?: number) => until(name, () => {
      const shot = screenshot(id);
      return check(shot) ? shot : undefined;
    }, timeout);
    const click = (x: number, y: number) => command(["xdotool", "mousemove", "--window", id, String(x), String(y),
      "sleep", butterfly || flutter ? "0.23" : "0.08", "click", "1", "sleep", "0.2", "mousemove",
      ...(butterfly ? ["--window", id, "660", "160"] : ["100", "400"])]);

    const waitForQuit = async () => {
      const deadline = new Promise<number>(resolve => setTimeout(() => resolve(-1), translated ? 90_000 : 15_000).unref());
      const status = await Promise.race([app.exited, deadline]);
      assert.equal(status, 0, name + " did not quit cleanly");
    };
    if (steps) {
      command(["xdotool", "windowfocus", id]);
      for (const step of steps.steps) {
        if (step.click) click(...step.click);
        const image = await frame(step.name + " pixels", f => matchesWindow(f, steps, step), 30_000);
        save(image, step.name);
      }
      click(...steps.quit);
      await waitForQuit();
      if (flutter) checkSkia();
      return;
    }
    if (butterfly) {
      command(["xdotool", "windowfocus", id]);
      save(await frame("Quickstart templates", templates, 45_000), "templates");
      click(137, 505);
      await frame("a new Plain document", editor, 30_000);
      click(482, 42);
      const blank = (shot: Frame) => editor(shot) && pen(shot);
      save(await frame("the pen palette", blank), "canvas");
      const move = ([x, y]: [number, number]) => ["mousemove", "--window", id, String(x), String(y), "sleep",
        translated ? (y === 397 ? "3.25" : "1.25") : "0.10"];
      command(["xdotool", ...move(stroke[0]), "mousedown", "1", ...stroke.slice(1).flatMap(move),
        "mouseup", "1", "mousemove", "--window", id, "650", "270"]);
      save(await frame("a check mark on the canvas", drawn, 25_000), "stroke");
      click(610, 29);
      save(await frame("Undo to restore the blank canvas", blank), "undo");
      command(["xdotool", "mousemove", "--window", id, "780", "20", "sleep", "0.23", "click", "1"]);
      // This worker runs in a fresh disposable profile. A delayed autosave
      // sometimes prompts about this test's untitled document after Undo.
      const end = performance.now() + (translated ? 60_000 : 10_000);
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
      checkSkia();
      return;
    }

    const event = await until("the tray menu", tray, 30_000);
    if (reopen) {
      // On some resizes WebKit retains tiles from the smaller surface.
      // Ask X11 for a fresh layout in this test window only. Restore the
      // original size and check every region again before clicking Resume.
      let partialSince = 0;
      let resized = false;
      const recovery = await frame("the recovery dialog", shot => {
        if (recoveryDialog(shot)) return true;
        if (!resized && partialRecovery(shot)) {
          partialSince ||= performance.now();
          if (performance.now() - partialSince > (translated ? 4_000 : 1_200)) {
            command(["xdotool", "windowsize", id, "422", "422", "sleep", translated ? "1.5" : "0.35",
              "windowsize", id, "420", "420"]);
            resized = true;
          }
        }
        return false;
      }, 40_000);
      save(recovery, "recovery");
      click(190, 274);
    } else {
      const idle = await frame("the stopwatch", ready, 40_000);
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
    const paused = await frame("2.1 seconds of stable digits after tray pause", pausedTimer(reopen));

    if (!reopen) {
      const time = digits(paused);
      save(paused, "paused");
      event("toggle");
      const resumed = await frame("resume via tray", f => active(f, true) && digits(f) !== time);
      save(resumed, "resumed");
      event("toggle");
      await frame("second pause via tray", f => active(f, false));
      command(["xdotool", "mousemove", "--window", id, "278", "28"]);
      // A passing notification can intercept the click. Require sustained
      // hover feedback before pressing the button.
      let hoveredSince = 0;
      await frame("hover over the compact-mode button", f => {
        if (!compactHovered(f)) {
          hoveredSince = 0;
          return false;
        }
        hoveredSince ||= performance.now();
        return performance.now() - hoveredSince >= 500;
      });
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
    const status = await desktop(process.argv[2], process.argv.slice(3));
    if (translated) {
      command(["darling", "shutdown"]);
      if (process.argv[2] === "live") process.stdout.write(String(status));
      if (["first", "reopen"].includes(process.argv[2])) process.stdout.write(String(savedTimer(process.env.DPREFIX!)));
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
