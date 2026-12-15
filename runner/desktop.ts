import { strict as assert } from "node:assert";
import { Database } from "bun:sqlite";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { runnerHome } from "./download";
import { withLaunch } from "./launch";
import type { Plan } from "./plan";
import { capture, temporary, type Evidence } from "./process";
import { sha256 } from "./runtime";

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

export function verifyDesktop(plan: Plan, runner: string[], report: Evidence, artifacts?: string) {
  assert.ok(plan.managedBuild && plan.compatibility && !plan.prefix && !plan.missing.length);
  const scratch = mkdtempSync(join(runnerHome(), ".desktop-"));
  const prefix = join(scratch, "prefix");
  try {
    let elapsed = 0;
    const phases = plan.compatibility === "butterfly" ? ["draw"] : ["first", "reopen"];
    for (const phase of phases) {
      const cwd = join(scratch, phase);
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
      const names = phase === "draw" ? ["templates", "canvas", "stroke", "undo"] :
        phase === "first" ? ["ready", "running", "paused", "resumed", "compact"] : ["recovery", "recovered"];
      for (const name of names) {
        const file = name + ".png";
        const bytes = readFileSync(join(cwd, file));
        report.outputs[file] = sha256(bytes);
        if (artifacts) writeFileSync(join(artifacts, file), bytes);
      }
      if (phase === "draw") {
        const log = readFileSync(join(cwd, "guest.log"), "utf8");
        assert.ok(log.includes("Using the Skia rendering backend (Metal)"), "Expected Flutter's Skia renderer");
        assert.doesNotMatch(log, /Shader compilation error|MPSImageBilinearScale is unavailable/,
          "Butterfly encountered an unsupported graphics operation");
        report.checks.push("Opened the Plain template in Butterfly with Skia and Metal",
          "Selected the pen and matched both arms of a drawn check mark",
          "Undo cleared the canvas and the window closed with status 0");
        continue;
      }
      const stored = savedTimer(prefix);
      if (phase === "first") {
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
