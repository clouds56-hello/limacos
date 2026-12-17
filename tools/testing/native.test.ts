import { expect, spyOn, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { temporary } from "../core/process";
import { captureNative, stopTestSession } from "./native";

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
      writeFileSync(marker, "");
      stopTestSession(process.execPath, prefix, {});
      stopTestSession(undefined, prefix, {});
      expect(spawn).not.toHaveBeenCalled();
    } finally {
      spawn.mockRestore();
    }
  });
});
