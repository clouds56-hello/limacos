import { expect, spyOn, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { temporary } from "../core/process";
import { nativePrefixState, nativeWindowBudget } from "./desktop-worker";
import { captureNative, stopTestSession } from "./native";

test("native windows share a deadline with prefix creation and get time to draw after a late socket", async () => {
  for (const [copied, started, serverBudget, drawBudget] of [
    [2_000, 12_000, 148_000, 138_000],
    [75_000, 142_600, 75_000, 60_000],
    [129_000, 175_000, 60_000, 60_000],
  ]) {
    let state: ReturnType<typeof nativePrefixState> = "copying";
    let elapsed = 0;
    const waits: number[] = [];
    const budget = await nativeWindowBudget(150_000, () => state, async (_, ready, timeout) => {
      waits.push(timeout);
      expect(ready()).toBeUndefined();
      const copying = state === "copying";
      state = copying ? "starting" : "running";
      elapsed = copying ? copied : started;
      expect(ready()).toBeTrue();
    }, () => elapsed);
    expect(waits).toEqual([150_000, serverBudget]);
    expect(budget).toBe(drawBudget);
  }
});

test("a missing native startup milestone stops the worker at that step", async () => {
  for (const state of ["copying", "starting"] as const) {
    const waiting = nativeWindowBudget(150_000, () => state, async (name, ready, timeout) => {
      expect(timeout).toBe(150_000);
      if (!ready()) throw new Error("Timed out waiting for " + name);
    }, () => 0);
    await expect(waiting).rejects.toThrow(state === "copying" ? "install dyld" : "server socket");
  }
});

test("only managed commands get additional Darling startup and shutdown time", () => {
  temporary(cwd => {
    const spawn = spyOn(Bun, "spawnSync");
    try {
      const cmd = [process.execPath, "-e", "process.exit(23)"];
      for (const managed of [false, true]) {
        const result = captureNative({ cmd, env: { HOME: cwd }, managed }, cwd);
        expect(result.status).toBe(23);
      }
      expect(spawn.mock.calls.map(([options]) => (options as { timeout?: number }).timeout))
        .toEqual([60_000, 60_000 + 120_000 + 20_000]);
    } finally {
      spawn.mockRestore();
    }
  });
});

test("a missing or non-socket marker cannot trigger a test server shutdown", () => {
  temporary(prefix => {
    const marker = join(prefix, ".darlingserver.sock");
    const spawn = spyOn(Bun, "spawnSync");
    try {
      stopTestSession(process.execPath, prefix, {});
      expect(nativePrefixState(prefix)).toBe("copying");
      mkdirSync(join(prefix, "usr/lib"), { recursive: true });
      writeFileSync(join(prefix, "usr/lib/dyld"), "test");
      writeFileSync(marker, "");
      expect(nativePrefixState(prefix)).toBe("starting");
      stopTestSession(process.execPath, prefix, {});
      stopTestSession(undefined, prefix, {});
      expect(spawn).not.toHaveBeenCalled();
    } finally {
      spawn.mockRestore();
    }
  });
});
