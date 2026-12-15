import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { existsSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type ManagedDarling } from "./darling";
import { isDeepHud } from "./deephud";
import { prepareTauri } from "./compat";
import { partialRecovery, recoveryDialog, savedTimer, timerImage } from "./timer";
import { trayIds } from "./desktop-worker";
import { root } from "./runtime";
import { readRecipe } from "./recipe";
import { temporary } from "./process";
import type { Target } from "./plan";

test("the desktop profile is limited to known individual release executables", () => {
  const bundle = {
    version: "1.0.0", bundleId: "com.deepworkhud.desktop",
    main: {
      name: "Contents/MacOS/deephud",
      sha256: "e5cbaa7d9e52c5a3bde8d129119a7957b4dd2246c21053f59e6151b17d73aa59",
      slices: [{ arch: "x86_64" }],
    },
  } as NonNullable<Target["inventory"]>;
  expect(isDeepHud(bundle, "x86_64")).toBe(true);
  expect(isDeepHud(bundle, "arm64")).toBe(false);
  expect(isDeepHud({ ...bundle, version: "1.1.0" }, "x86_64")).toBe(false);
  expect(isDeepHud({ ...bundle, bundleId: "other" }, "x86_64")).toBe(false);
  bundle.main.sha256 = "0".repeat(64);
  expect(isDeepHud(bundle, "x86_64")).toBe(false);
  expect(isDeepHud(undefined, "x86_64")).toBe(false);
});

test("recipes cannot supply a library name or mix arbitrary checks with a built-in profile", () => {
  temporary(dir => {
    const path = join(dir, "recipe.json");
    const profile = { id: "deephud", compatibility: "deephud" };
    for (const input of [
      { ...profile, compatibility: "lib.dylib" }, { ...profile, id: "some-app" },
      { ...profile, checks: [{ name: "test", args: [], exit: 0 }] },
    ]) {
      writeFileSync(path, JSON.stringify(input));
      expect(() => readRecipe(path)).toThrow("compatibility");
    }
  });
});

test("a symlink in the prefix cannot redirect the library installation", () => {
  temporary(dir => {
    const host = join(dir, "outside");
    const prefix = join(dir, "prefix");
    mkdirSync(host);
    mkdirSync(prefix);
    symlinkSync(host, join(prefix, "usr"));
    expect(() => prepareTauri({} as ManagedDarling, prefix, "deephud", "deephud")).toThrow("Unsafe");
    expect(() => prepareTauri({} as ManagedDarling, prefix, "tauri", "bad/name")).toThrow("executable");
    expect(() => prepareTauri({} as ManagedDarling, prefix, "deephud", "other")).toThrow("executable");
    expect(existsSync(join(host, "local"))).toBe(false);
  });
});

test("tray actions are selected by label and enabled state even if IDs change", () => {
  const entry = (id: number, label: string, enabled = true) =>
    ({ data: [id, { label: { data: label }, enabled: { data: enabled } }] });
  const layout = (...entries: unknown[]) => ({ data: [1, [0, {}, entries]] });
  const toggle = entry(42, "Start / Pause");
  expect(trayIds(layout(entry(2, "Show"), entry(5, "Quit"), toggle))).toEqual({ toggle: 42, quit: 5 });
  expect(() => trayIds(layout(toggle))).toThrow("unavailable");
  expect(() => trayIds(layout(toggle, entry(3, "Quit", false)))).toThrow("unavailable");
});

test.skipIf(!Bun.which("magick"))("recovery requires the complete resized window", () => {
  const file = join(root, "experiments/darling/evidence/recovery.png");
  const loaded = Bun.spawnSync(["magick", file, "-depth", "8", "rgb:-"]);
  expect(loaded.exitCode).toBe(0);
  const frame = { width: 420, height: 420, pixels: loaded.stdout };
  expect(recoveryDialog(frame)).toBe(true);
  // During a resize, Xvfb can show a fragment of the dialog with the
  // left part of the Resume button in place and the old frame above it.
  frame.pixels.fill(0, 0, 420 * 60 * 3);
  expect(partialRecovery(frame)).toBe(true);
  expect(recoveryDialog(frame)).toBe(false);
});

test.skipIf(!Bun.which("magick"))("the host can distinguish each ARM64 timer state after transfer", () => {
  for (const name of ["ready", "running", "paused", "resumed", "compact", "recovery", "recovered"]) {
    const file = join(root, "experiments/darling/evidence/arm64/deephud", name + ".png");
    const loaded = Bun.spawnSync(["magick", file, "-depth", "8", "rgb:-"]);
    expect(loaded.exitCode).toBe(0);
    const [width, height] = name === "compact" || name === "recovered" ? [280, 86] :
      name === "recovery" ? [420, 420] : [340, 286];
    const frame = { width, height, pixels: loaded.stdout };
    expect(timerImage(frame, name)).toBe(true);
    expect(timerImage(frame, name === "running" || name === "resumed" ? "paused" : "running")).toBe(false);
  }
});

test("recovery evidence requires persisted compact mode and paused elapsed time", () => {
  temporary(dir => {
    const user = join(dir, "Users", "test");
    mkdirSync(user, { recursive: true });
    expect(() => savedTimer(dir)).toThrow("one WebKit store");
    const db = new Database(join(user, "localstorage.sqlite3"));
    try {
      db.run("CREATE TABLE ItemTable (key TEXT PRIMARY KEY, value BLOB)");
      const set = (key: string, value: unknown) => db.query("REPLACE INTO ItemTable VALUES (?, ?)")
        .run(key, Buffer.from(JSON.stringify(value), "utf16le"));
      const state = (status: string) => ({ timer: { mode: "stopwatch", status, elapsedMs: 2400 } });
      set("deepwork-hud:settings:v1", { displayMode: "full" });
      set("deephud:active-session:v1", state("paused"));
      expect(() => savedTimer(dir)).toThrow();
      set("deepwork-hud:settings:v1", { displayMode: "compact" });
      expect(savedTimer(dir)).toBe(2400);
      set("deephud:active-session:v1", state("running"));
      expect(() => savedTimer(dir)).toThrow();
    } finally {
      db.close();
    }
  });
});
