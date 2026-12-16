import { strict as assert } from "node:assert";
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { checkedVm, runArmGuest } from "../arm64/guest";
import { drawn, editor, pen, templates } from "../profiles/butterfly/canvas";
import { control, typedText } from "../profiles/chromium/interaction";
import { isChromiumApp } from "../profiles/chromium/releases";
import { toPng, unpackFrame } from "./frame";
import { withNative } from "../packaging/stage";
import type { Health } from "../core/doctor";
import type { Job, Plan } from "../planning/plan";
import { capture, temporary, type Evidence } from "../core/process";
import { sha256, workDirectory } from "../core/runtime";
import { savedTimer, timerImage } from "../profiles/deephud/timer";
import { matchesWindow, type WindowTest } from "./window";

const windows = {
  vscode: ["editor", "typed"],
  chromium: ["page", "clicked"],
  draw: ["templates", "canvas", "stroke", "undo"],
  first: ["ready", "running", "paused", "resumed", "compact"],
  reopen: ["recovery", "recovered"],
};
type Phase = keyof typeof windows | "window";

function names(phase: Phase, test?: WindowTest) {
  return phase === "window" ? test!.steps.map(step => step.name) : windows[phase];
}

function workerArgs(plan: Plan, phase: Phase, test?: WindowTest) {
  return phase === "window" ? [plan.compatibility === "flutter" ? "flutter" : phase, JSON.stringify(test)] : [phase];
}

// A timeout can terminate the Rust supervisor before its shutdown step.
// Only address the private server for the failed test, before removing its
// working directory. Mirror the launcher's short prefix for long sockets.
export function stopTestDesktop(darling: string | undefined, prefix: string, env: NodeJS.ProcessEnv) {
  const socket = join(prefix, ".darlingserver.sock");
  if (!darling || !lstatSync(socket, { throwIfNoEntry: false })?.isSocket()) return;
  const home = prefix + ".home";
  const alias = Buffer.byteLength(socket) > 107 ? mkdtempSync(join(tmpdir(), "mac-")) : undefined;
  try {
    const path = alias ? join(alias, "p") : prefix;
    if (alias) symlinkSync(prefix, path);
    Bun.spawnSync([darling, "shutdown"], {
      cwd: home, env: { ...env, HOME: home, XDG_RUNTIME_DIR: home, DARLING_NONROOT: "1",
        DPREFIX: path, PATH: dirname(darling) + ":" + env.PATH },
      stdin: "ignore", stdout: "ignore", stderr: "ignore", timeout: 20_000,
    });
  } finally {
    if (alias) rmSync(alias, { recursive: true, force: true });
  }
}

function nativePhase(job: Job, health: Health, scratch: string, phase: Phase, test?: WindowTest) {
  const { plan } = job;
  const cwd = join(scratch, phase);
  const prefix = join(scratch, "prefix");
  mkdirSync(cwd);
  withNative({ ...job, plan: { ...plan, prefix } }, health, [], {}, (cmd, launch) => temporary(runtime => {
    const env: NodeJS.ProcessEnv = {
      HOME: runtime, XDG_RUNTIME_DIR: runtime, PATH: launch.PATH, DPREFIX: prefix,
      MAC_RUNNER_HOME: launch.MAC_RUNNER_HOME, LIBGL_ALWAYS_SOFTWARE: "1", LC_ALL: "C.UTF-8", TZ: "UTC",
    };
    try {
      const result = capture([
        "xvfb-run", "-a", "-s", "-screen 0 1280x800x24 -nolisten tcp", "dbus-run-session", "--",
        process.execPath, join(import.meta.dir, "desktop-worker.ts"), ...workerArgs(plan, phase, test), ...cmd,
      ], cwd, env, undefined, 360_000);
      if (result.status !== 0) throw new Error("Desktop test failed. " + result.stderr.toString().slice(-1536));
    } catch (error) {
      stopTestDesktop(health.managed?.launcher, prefix, env);
      throw error;
    }
  }));
  return {
    images: names(phase, test).map(name => readFileSync(join(cwd, name + ".png"))),
    stored: phase === "first" || phase === "reopen" ? savedTimer(prefix) : 0,
    text: phase === "vscode" ? readFileSync(join(cwd, "demo.txt")) : undefined,
  };
}

function virtualPhases(plan: Plan, scratch: string, phases: Phase[], test?: WindowTest) {
  const profile = plan.compatibility ?? (test ? "window" : undefined);
  assert.ok(profile && plan.file && plan.sha256);
  const program = { profile, file: plan.file, sha256: plan.sha256 } as const;
  const outputs = phases.flatMap(phase => names(phase, test).flatMap(name => [name + ".0", name + ".1"]));
  if (profile === "vscode") outputs.push("demo.txt");
  const { cases, files } = runArmGuest(checkedVm(plan), program, scratch, phases.map(p => workerArgs(plan, p, test)), outputs,
    phases.map(phase => phase === "vscode" ? 1200_000 : phase === "chromium" ? 1080_000 : 660_000));
  let offset = 0;
  return phases.map((phase, index) => {
    const result = cases[index];
    assert.equal(result.status, 0, "ARM64 desktop worker failed");
    const stored = Number(result.stdout.toString());
    if (phase === "first" || phase === "reopen") {
      assert.ok(Number.isFinite(stored) && stored >= 1000, "Missing saved timer in guest");
    }
    const images = names(phase, test).map((name, i) => {
      const [width, height] = test ? test.size : isChromiumApp(phase) ? [1280, 800]
        : phase === "draw" ? [800, 600] : name === "recovery" ? [420, 420]
        : name === "compact" || name === "recovered" ? [280, 86] : [340, 286];
      const frame = unpackFrame(files.slice(offset, offset + 2), width, height);
      offset += 2;
      const matches = test ? matchesWindow(frame, test, test.steps[i])
        : isChromiumApp(phase) ? control(frame, phase, i > 0)
        : phase !== "draw" ? timerImage(frame, name) : name === "templates" ? templates(frame)
        : name === "stroke" ? drawn(frame) : editor(frame) && pen(frame);
      assert.ok(matches, "Unexpected ARM64 screenshot for " + name);
      return toPng(frame);
    });
    return { images, stored, text: phase === "vscode" ? files.at(-1) : undefined };
  });
}

export function verifyDesktop(job: Job, health: Health, report: Evidence, artifacts?: string) {
  const { plan, recipe } = job;
  const test = recipe?.window;
  assert.ok(plan.managedBuild && (plan.compatibility || test) && !plan.prefix && !plan.missing.length);
  const scratch = mkdtempSync(join(workDirectory(), ".desktop-"));
  try {
    let elapsed = 0;
    const phases: Phase[] = test ? ["window"] : isChromiumApp(plan.compatibility) ? [plan.compatibility]
      : plan.compatibility === "butterfly" ? ["draw"] : ["first", "reopen"];
    const guest = plan.vm ? virtualPhases(plan, scratch, phases, test) : undefined;
    for (const [index, phase] of phases.entries()) {
      const { images, stored, text } = guest?.[index] ?? nativePhase(job, health, scratch, phase, test);
      for (const [i, name] of names(phase, test).entries()) {
        const file = name + ".png";
        report.outputs[file] = sha256(images[i]);
        if (artifacts) writeFileSync(join(artifacts, file), images[i]);
      }
      if (test) {
        if (plan.compatibility === "uikit") report.checks.push("Launched the ARM64 iOS device executable with the UIKit adapter");
        if (plan.compatibility === "flutter") report.checks.push("Flutter used the Skia Metal renderer");
        for (const step of test.steps) report.checks.push(step.name + " matched " + step.pixels.length + " RGB samples");
        report.checks.push("Quit by mouse and exited with status 0");
      } else if (phase === "vscode") {
        assert.ok(text && text.equals(Buffer.from(typedText)), "Unexpected text saved by the editor");
        report.outputs["demo.txt"] = sha256(text);
        if (artifacts) writeFileSync(join(artifacts, "demo.txt"), text);
        report.checks.push("Opened a local file and located the VS Code insertion cursor",
          "Typed, saved with Command-S and verified the exact file contents",
          "Quit with Command-Q and exited with status 0");
      } else if (phase === "chromium") {
        report.checks.push("Rendered a local HTML page and found the button",
          "Clicked the button and verified 42 in the title, the smaller button and the new page color",
          "Quit with Command-Q and exited with status 0");
      } else if (phase === "draw") {
        report.checks.push("Opened the Plain template in Butterfly with Skia and Metal",
          "Selected the pen and matched both arms of a drawn check mark",
          "Undo cleared the canvas and the window closed with status 0");
      } else if (phase === "first") {
        elapsed = stored;
        report.checks.push("Started the timer by mouse and observed two distinct ticks",
          "Paused from the tray, verified stable digits, resumed and paused again",
          "Switched to compact mode and quit with status 0");
      } else {
        assert.ok(stored > elapsed, "The recovered session did not advance past its saved time");
        report.checks.push("Reopened the saved session in compact mode after a full shutdown",
          "Verified two more ticks, paused and quit with increased elapsed time");
      }
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}
