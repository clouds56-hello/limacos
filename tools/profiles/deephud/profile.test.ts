import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { existsSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type ManagedDarling } from "../../setup/darling";
import { isDeepHud } from "./profile";
import { prepareTauri } from "../../packaging/compat";
import { compactHovered, partialRecovery, pausedTimer, recoveryDialog, savedTimer, timerImage } from "./timer";
import { tray, trayIds } from "../../testing/desktop-worker";
import { root } from "../../core/runtime";
import { readRecipe } from "../recipe";
import { temporary } from "../../core/process";
import type { Target } from "../../planning/target";

test("the DeepHUD recipe matches the plists shipped in both v1.0.0 macOS archives", () => {
  // The base Tauri configuration uses a different identifier from the release plists.
  const recipe = readRecipe(join(root, "recipes/deephud.json"));
  expect(recipe).toMatchObject({ bundleId: "com.deepworkhud.desktop", version: "1.0.0" });
});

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

const entry = (id: number, label: string, enabled = true) =>
  ({ data: [id, { label: { data: label }, enabled: { data: enabled } }] });
const layout = (...entries: unknown[]) => ({ data: [1, [0, {}, entries]] });

test("tray actions are selected by label and enabled state even if IDs change", () => {
  const toggle = entry(42, "Start / Pause");
  expect(trayIds(layout(entry(2, "Show"), entry(5, "Quit"), toggle))).toEqual({ toggle: 42, quit: 5 });
  expect(() => trayIds(layout(toggle))).toThrow("unavailable");
  expect(() => trayIds(layout(toggle, entry(3, "Quit", false)))).toThrow("unavailable");
});

test("a delayed guest tray event gets one longer wait and a timeout never resends the click", () => {
  for (const guest of [false, true]) {
    const calls: string[][] = [];
    const click = tray(guest, args => {
      calls.push(args);
      if (args.at(-1) === "list") return Buffer.from("org.kde.StatusNotifierItem-1-1\n");
      if (args.includes("GetLayout")) {
        return Buffer.from(JSON.stringify(layout(entry(5, "Quit"), entry(42, "Start / Pause"))));
      }
      throw new Error("Connection timed out");
    });
    expect(() => click("toggle")).toThrow("Connection timed out");
    expect(calls).toHaveLength(3);
    expect(calls[1]).toContain(guest ? "--timeout=30" : "--timeout=3");
    expect(calls[2]).toContain(guest ? "--timeout=72" : "--timeout=3");
    expect(calls[2].slice(-7)).toEqual(["Event", "isvu", "42", "clicked", "i", "0", "0"]);
  }
});

test.skipIf(!Bun.which("magick"))("recovery requires the complete resized window", () => {
  const file = join(root, "tests/evidence/recovery.png");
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

test("the compact button must respond to the pointer before a paused timer can be resized", () => {
  const frame = { width: 340, height: 286, pixels: Buffer.alloc(340 * 286 * 3, 250) };
  const pixel = (x: number, y: number, ...rgb: number[]) => frame.pixels.set(rgb, 3 * (340 * y + x));
  pixel(122, 251, 91, 228, 158);
  for (const x of [128, 130, 132]) pixel(x, 251, 16, 32, 24);
  // The previous single-pixel check accepted this visible but unhovered icon.
  pixel(278, 28, 100, 113, 128);
  expect(compactHovered(frame)).toBe(false);
  for (const x of [276, 278, 280]) pixel(x, 27, 23, 26, 32);
  expect(compactHovered(frame)).toBe(false);
  pixel(278, 21, 225, 226, 229);
  expect(compactHovered(frame)).toBe(true);
  pixel(130, 251, 91, 228, 158);
  expect(compactHovered(frame)).toBe(false);
});

test("each changed digit or unpaused frame restarts the full pause observation", () => {
  const frame = { width: 280, height: 86, pixels: Buffer.alloc(280 * 86 * 3, 250) };
  const at = (x: number, y: number) => 3 * (280 * y + x);
  frame.pixels.set([91, 228, 158], at(198, 43));
  frame.pixels.fill(32, at(204, 43), at(209, 43));
  for (let y = 38; y < 52; y++) frame.pixels.fill(20, at(80, y), at(92, y));
  const paused = pausedTimer(true);
  expect(paused(frame, 0)).toBe(false);
  expect(paused(frame, 1500)).toBe(false);
  frame.pixels.fill(20, at(94, 38), at(102, 38));
  expect(paused(frame, 2100)).toBe(false);
  expect(paused(frame, 4200)).toBe(false); // Two observations are insufficient.
  expect(paused(frame, 4400)).toBe(true);
  frame.pixels.set([91, 228, 158], at(206, 43));
  expect(paused(frame, 4600)).toBe(false);
  frame.pixels.fill(32, at(206, 43), at(207, 43));
  expect(paused(frame, 4800)).toBe(false);
  expect(paused(frame, 5000)).toBe(false);
  expect(paused(frame, 6899)).toBe(false);
  expect(paused(frame, 6900)).toBe(true);
});

test.skipIf(!Bun.which("magick"))("the host can distinguish each ARM64 timer state after transfer", () => {
  for (const name of ["ready", "running", "paused", "resumed", "compact", "recovery", "recovered"]) {
    const file = join(root, "tests/evidence/arm64/deephud", name + ".png");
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
