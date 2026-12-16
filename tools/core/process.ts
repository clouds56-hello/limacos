import { mkdtempSync, rmSync } from "node:fs";
import { basename, join } from "node:path";
import { workDirectory } from "./runtime";

export function temporary<T>(fn: (path: string) => T): T {
  const path = mkdtempSync(join(workDirectory(), ".work-"));
  try {
    return fn(path);
  } finally {
    rmSync(path, { recursive: true, force: true });
  }
}

export function capture(
  cmd: string[], cwd: string, env: NodeJS.ProcessEnv, input?: Buffer, timeout = 15_000,
) {
  const result = Bun.spawnSync({
    cmd, cwd, env, stdin: input ?? "ignore", stdout: "pipe", stderr: "pipe",
    maxBuffer: 16 * 1024 * 1024, timeout,
  });
  if (result.exitedDueToTimeout) throw new Error(basename(cmd[0]) + " timed out after " + timeout + " ms");
  if (result.signalCode || result.exitCode === null) {
    throw new Error(basename(cmd[0]) + " stopped (" + result.signalCode + ")\n" + result.stderr.toString().slice(-2048));
  }
  return { status: result.exitCode, stdout: result.stdout, stderr: result.stderr };
}

export type Evidence = {
  checks: string[];
  outputs: Record<string, string>;
  trace?: string;
  reference?: string;
  inputSha256?: string;
};

export function evidence(): Evidence {
  return { checks: [], outputs: {} };
}
