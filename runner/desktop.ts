import { strict as assert } from "node:assert";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { runArmGuest } from "./arm-guest";
import { drawn, editor, pen, templates } from "./canvas";
import { runnerHome } from "./download";
import { toPng, unpackFrame } from "./frame";
import { checkedVm, withLaunch } from "./launch";
import type { Plan } from "./plan";
import { capture, temporary, type Evidence } from "./process";
import { sha256 } from "./runtime";
import { savedTimer, timerImage } from "./timer";

const windows = {
  draw: ["templates", "canvas", "stroke", "undo"],
  first: ["ready", "running", "paused", "resumed", "compact"],
  reopen: ["recovery", "recovered"],
};
type Phase = keyof typeof windows;

function nativePhase(plan: Plan, runner: string[], scratch: string, phase: Phase) {
  const cwd = join(scratch, phase);
  const prefix = join(scratch, "prefix");
  mkdirSync(cwd);
  withLaunch({ ...plan, prefix }, runner, launch => temporary(runtime => {
    const env: NodeJS.ProcessEnv = {
      ...launch.env, XDG_RUNTIME_DIR: runtime, LIBGL_ALWAYS_SOFTWARE: "1", LC_ALL: "C.UTF-8", TZ: "UTC",
    };
    for (const key of ["DISPLAY", "XAUTHORITY", "DBUS_SESSION_BUS_ADDRESS"]) delete env[key];
    const result = capture([
      "xvfb-run", "-a", "-s", "-screen 0 1280x800x24 -nolisten tcp", "dbus-run-session", "--",
      process.execPath, join(import.meta.dir, "desktop-worker.ts"), phase, ...launch.cmd,
    ], cwd, env, undefined, 180_000);
    if (result.status !== 0) throw new Error("Desktop test failed. " + result.stderr.toString().slice(-1536));
  }));
  return {
    images: windows[phase].map(name => readFileSync(join(cwd, name + ".png"))),
    stored: phase === "draw" ? 0 : savedTimer(prefix),
  };
}

function virtualPhases(plan: Plan, scratch: string, phases: Phase[]) {
  assert.ok(plan.compatibility && plan.file && plan.sha256);
  const program = { profile: plan.compatibility, file: plan.file, sha256: plan.sha256 };
  const outputs = phases.flatMap(phase => windows[phase].flatMap(name => [name + ".0", name + ".1"]));
  const { cases, files } = runArmGuest(checkedVm(plan), program, scratch, phases.map(p => [p]), outputs,
    phases.map(() => 660_000));
  let offset = 0;
  return phases.map((phase, index) => {
    const result = cases[index];
    assert.equal(result.status, 0, "ARM64 desktop worker failed");
    const stored = Number(result.stdout.toString());
    if (phase !== "draw") assert.ok(Number.isFinite(stored) && stored >= 1000, "Missing saved timer in guest");
    const images = windows[phase].map(name => {
      const [width, height] = phase === "draw" ? [800, 600] : name === "recovery" ? [420, 420]
        : name === "compact" || name === "recovered" ? [280, 86] : [340, 286];
      const frame = unpackFrame(files.slice(offset, offset + 2), width, height);
      offset += 2;
      const matches = phase !== "draw" ? timerImage(frame, name) : name === "templates" ? templates(frame)
        : name === "stroke" ? drawn(frame) : editor(frame) && pen(frame);
      assert.ok(matches, "Unexpected ARM64 screenshot for " + name);
      return toPng(frame);
    });
    return { images, stored };
  });
}

export function verifyDesktop(plan: Plan, runner: string[], report: Evidence, artifacts?: string) {
  assert.ok(plan.managedBuild && plan.compatibility && !plan.prefix && !plan.missing.length);
  const scratch = mkdtempSync(join(runnerHome(), ".desktop-"));
  try {
    let elapsed = 0;
    const phases: Phase[] = plan.compatibility === "butterfly" ? ["draw"] : ["first", "reopen"];
    const guest = plan.vm ? virtualPhases(plan, scratch, phases) : undefined;
    for (const [index, phase] of phases.entries()) {
      const { images, stored } = guest?.[index] ?? nativePhase(plan, runner, scratch, phase);
      for (const [i, name] of windows[phase].entries()) {
        const file = name + ".png";
        report.outputs[file] = sha256(images[i]);
        if (artifacts) writeFileSync(join(artifacts, file), images[i]);
      }
      if (phase === "draw") {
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
