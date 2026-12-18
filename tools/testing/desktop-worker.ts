// The desktop test starts this worker on a private X display and session bus.
// Check real windows, tray events and the files saved by the application.
import { strict as assert } from "node:assert";
import {
  closeSync, fstatSync, lstatSync, mkdtempSync, openSync, readFileSync, readSync, rmSync, symlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { capture } from "../core/process";
import { packFrame, readWindow, toPng, type Frame } from "./frame";
import { active, compactHovered, digits, partialRecovery, pausedTimer, ready, recoveryDialog, savedTimer } from "../profiles/deephud/timer";
import { corner, discardPrompt, drawn, editor, pen, reachedCorner, stroke, templates } from "../profiles/butterfly/canvas";
import { isChromiumApp } from "../profiles/chromium/releases";
import {
  checkEditor, chromiumExit, control, extensionDocument, fixture, keepWaiting, modifiedTab, titles, typedText,
} from "../profiles/chromium/interaction";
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

export function nativePrefixState(prefix: string) {
  const present = (file: string) => lstatSync(join(prefix, file), { throwIfNoEntry: false });
  if (present(".darlingserver.sock")?.isSocket()) return "running";
  return present("usr/lib/dyld")?.isFile() ? "starting" : "copying";
}

// In non-root mode Darling copies the system into a fresh prefix before
// creating its socket. Wait for those steps before polling X11. A late
// milestone leaves a minute for the next step, once per milestone.
export async function nativeWindowBudget(startup: number, state: () => ReturnType<typeof nativePrefixState>,
  until: (name: string, ready: () => true | undefined, timeout: number) => Promise<unknown>,
  now = () => performance.now()) {
  const end = now() + startup;
  const remaining = () => Math.max(60_000, end - now());
  await until("Darling to install dyld", () => state() !== "copying" || undefined, startup);
  await until("the Darling server socket", () => state() === "running" || undefined, remaining());
  return remaining();
}

// While the editor is quitting, xwd can lose a pixmap between enumerating
// the windows and reading the pixels. Retry this optional dialog check on
// the next tick. The required screenshots and exit deadline are unchanged.
export function waitingButtonOnQuit(screen: () => Frame) {
  try {
    return keepWaiting(screen());
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("xwd failed.") &&
        error.message.includes("BadDrawable") && error.message.includes("(X_GetImage)")) return;
    throw error;
  }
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

export function tray(guest = translated, run: (args: string[]) => Buffer = command) {
  const services = run(["busctl", "--user", "--no-pager", "--no-legend", "list"]).toString();
  const service = services.split("\n").map(line => line.trim().split(/\s+/)[0])
    .find(name => name.includes("StatusNotifierItem"));
  if (!service) throw new Error("No tray service yet");
  const call = (method: "GetLayout" | "Event", ...args: string[]) => {
    // Layout reads can be polled. A second click could reverse the first.
    // Give a single guest event the same 12 x 6 seconds as a UI change.
    const seconds = !guest ? 3 : method === "Event" ? 72 : 30;
    return run(["busctl", "--user", "--timeout=" + seconds, "--json=short",
      "call", service, menuPath, menuInterface, method, ...args]);
  };
  const layout = JSON.parse(call("GetLayout", "iias", "0", "1", "0").toString());
  const ids = trayIds(layout);
  return (item: keyof typeof ids) => {
    call("Event", "isvu", String(ids[item]), "clicked", "i", "0", "0");
  };
}

function checkSkia() {
  const log = readFileSync("guest.log", "utf8");
  assert.ok(log.includes("Using the Skia rendering backend (Metal)"), "Expected Flutter's Skia renderer");
  assert.doesNotMatch(log, /Shader compilation error|MPSImageBilinearScale is unavailable/,
    "Flutter encountered an unsupported graphics operation");
}

async function desktop(phase: string, cmd: string[], alias?: string) {
  const reopen = phase === "reopen";
  const butterfly = phase === "draw";
  const flutter = phase === "flutter";
  const steps = phase === "window" || flutter ? windowTest(JSON.parse(cmd.shift()!)) : undefined;
  const browser = isChromiumApp(phase) ? phase : undefined;
  const workload = translated && phase === "extension" ? phase : browser;
  // Each frame or tray query starts an emulated process. Give Chromium
  // and DeepHUD time to paint between probes in the guest.
  const pollMs = translated && (workload || phase === "first" || reopen) ? 1500 : 200;
  const name = workload ? titles[workload] : steps?.title ?? (butterfly ? "Linwood Butterfly" : "DeepHUD");
  const expected = translated ? cmd[1] === "exec" : cmd[1] === "--source" && cmd.at(-1) === "--";
  if (!process.env.DISPLAY || !process.env.DBUS_SESSION_BUS_ADDRESS || !expected) {
    throw new Error("Run the desktop worker through the test command");
  }
  if (workload) cmd.push(...fixture(workload, cwd, alias && join("/Volumes/SystemRoot", alias, "work/data")));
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
      await Bun.sleep(pollMs);
    } while (performance.now() < deadline);
    throw new Error("Timed out waiting for " + message + (last ? ". " + last : ""));
  }

  try {
    // Managed native launches initialize a fresh prefix before AppKit runs.
    const startup = translated ? (workload ? 80_000 : 60_000) : 150_000;
    const windowId = (pattern: string, timeout: number) => until("a visible window", () => {
      const ids = command(["xdotool", "search", "--onlyvisible", "--name", pattern]);
      return ids.toString().trim().split("\n").find(id => /^\d+$/.test(id));
    }, timeout);
    const pattern = windowPattern(name, process.arch === "arm64" ? "arm64" : "x86_64");
    if (translated && (workload === "vscode" || workload === "extension")) {
      // Limit software rendering before the first editor paint. The initial
      // title can already have changed to the one from our settings.
      const extension = workload === "extension";
      const initial = await windowId("Visual Studio Code|" + pattern, extension ? 60_000 : startup);
      const size = extension ? ["650", "450"] : ["720", "500"];
      command(["xdotool", "windowsize", initial, ...size, "windowfocus", initial]);
    }
    const prefix = process.env.DPREFIX;
    const budget = !translated && prefix
      ? await nativeWindowBudget(startup, () => nativePrefixState(prefix), until) : startup;
    const id = await windowId(pattern, budget);
    if (workload === "extension") {
      command(["xdotool", "windowfocus", id]);
      // VS Code runs the suite inside its extension host, then exits. A
      // successful exit alone doesn't prove that the command ran.
      assert.equal(await app.exited, 0, "VS Code extension suite failed");
      if (readFileSync(extensionDocument, "utf8") === "pending") {
        throw new Error("VS Code exited before the extension saved its document");
      }
      return;
    }
    const frame = (name: string, check: (image: Frame) => boolean, timeout?: number) => until(name, () => {
      const shot = screenshot(id);
      return check(shot) ? shot : undefined;
    }, timeout);
    const click = (x: number, y: number) => command(["xdotool", "mousemove", "--window", id, String(x), String(y),
      "sleep", butterfly || flutter ? "0.23" : "0.08", "click", "1", "sleep", "0.2", "mousemove",
      ...(butterfly ? ["--window", id, "660", "160"] : ["100", "400"])]);

    const screen = () => readWindow(command(["xwd", "-root", "-silent"]));
    const waitForQuit = async () => {
      const wait = (ms: number) => Promise.race([
        app.exited,
        new Promise<null>(resolve => setTimeout(() => resolve(null), ms).unref()),
      ]);
      // Native status includes up to 20 seconds for Darling shutdown.
      const timeout = translated ? (browser === "vscode" ? 180_000 : 90_000) : 35_000;
      const stopped = translated && browser === "chromium" ? chromiumExit(wait, () => {
        // The title changed after the click. Check the original X11 ID.
        const ids = command(["xdotool", "search", "--onlyvisible", "--name", ""]);
        return ids.toString().trim().split("\n").includes(id);
      }) : wait(timeout);
      if (translated && browser === "vscode") {
        // The sheet can outlive the editor window. Act on the private
        // display only while quitting, keeping the original exit deadline.
        const tick = () => new Promise<void>(resolve => setTimeout(resolve, 9_000).unref());
        while (await Promise.race([stopped, tick()]) === undefined) {
          const point = waitingButtonOnQuit(screen);
          if (point && app.exitCode === null && !app.signalCode) {
            command(["xdotool", "mousemove", String(point.x), String(point.y), "click", "1"]);
          }
        }
      }
      const status = await stopped;
      if (status === null) throw new Error(name + " did not quit within " + timeout / 1000 + " seconds");
      assert.equal(status, 0, name + " did not quit cleanly");
    };
    if (browser) {
      const code = browser === "vscode";
      const keys = (...args: string[]) => command(["xdotool", ...args]);
      if (code) keys("windowfocus", id);
      const { before, point } = await until(code ? "the editor cursor on the first line" : "the JavaScript button", () => {
        const before = screen();
        const point = control(before, browser, false);
        if (point) return { before, point };
      }, 40_000);
      save(before, code ? "editor" : "page");
      if (code) {
        // The caret already identifies the focused editor. A startup
        // banner can move the line between a screenshot and a mouse click.
        await Bun.sleep(translated ? 1200 : 250);
        keys("type", "--delay", translated ? "140" : "65", typedText);
        await until("the modified editor tab", () => modifiedTab(screen()) || undefined, 25_000);
        // Queue one explicit save after all the keystrokes. Under emulation
        // even a short line can span several editor auto-save intervals.
        keys("key", "--clearmodifiers", "Super_L+s");
      } else {
        keys("windowfocus", id, "mousemove", String(point.x), String(point.y), "sleep", "0.3", "click", "1");
      }
      keys("mousemove", "1200", "760");
      const after = await until(code ? "the saved editor text" : "a JavaScript title and color change", () => {
        // The bytes can reach disk while VS Code still shows a dirty title
        // and is flushing the file. Let it acknowledge the save before quit.
        if (code && !checkEditor()) throw new Error("The file does not contain the complete input");
        const title = keys("getwindowname", id).toString().trim();
        if (title !== (code ? titles.vscode : "Runner Result 42")) {
          throw new Error(code ? "The file is on disk but the editor still marks it as unsaved"
            : "The page title did not report the expected button text 42");
        }
        const after = screen();
        if (code && modifiedTab(after)) throw new Error("The editor has not yet repainted the saved tab");
        if (!control(after, browser, true)) throw new Error(code ? "The saved text is not visible" : "The page did not repaint");
        return after;
      }, code ? 75_000 : 35_000);
      save(after, code ? "typed" : "clicked");
      keys("windowfocus", id);
      if (code) keys("key", "--clearmodifiers", "Super_L+q");
      else {
        // Chromium can require a sustained Command-Q to confirm quitting.
        keys("keydown", "Super_L", "keydown", "q", "sleep", translated ? "5" : "2.5",
          "keyup", "q", "keyup", "Super_L");
      }
      await waitForQuit();
      return;
    }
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
      const down = [...move(stroke[0]), "mousedown", "1", ...stroke.slice(1, corner + 1).flatMap(move)];
      const up = [...stroke.slice(corner + 1).flatMap(move), "mouseup", "1", "mousemove", "--window", id, "650", "270"];
      if (translated) {
        command(["xdotool", ...down]);
        await frame("ink at the bend of the check mark", reachedCorner, 15_000);
        command(["xdotool", ...up]);
      } else {
        command(["xdotool", ...down, ...up]);
      }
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
    // These apps log full file URLs and private profile paths. Retain the
    // failed interaction or exit status without copying their logs to reports.
    if (workload) throw error;
    const detail = guestDiagnostic();
    throw new Error((error instanceof Error ? error.message : String(error)) + "\n" + detail);
  } finally {
    if (app.exitCode === null && !app.signalCode) app.kill("SIGTERM");
  }
}

if (import.meta.main) {
  // The editor listens on a Unix socket below the data directory. Use
  // just a short link in temporary storage and keep all contents on disk.
  const alias = process.argv[2] === "vscode" && !translated ? mkdtempSync(join(tmpdir(), "mac-")) : undefined;
  try {
    if (alias) symlinkSync(cwd, join(alias, "work"));
    await desktop(process.argv[2], process.argv.slice(3), alias);
    if (translated) {
      command(["darling", "shutdown"]);
      if (["first", "reopen"].includes(process.argv[2])) process.stdout.write(String(savedTimer(process.env.DPREFIX!)));
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  } finally {
    if (alias) rmSync(alias, { recursive: true, force: true });
  }
}
