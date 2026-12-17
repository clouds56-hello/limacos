import { lstatSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { capture } from "../core/process";

export type NativeLaunch = { cmd: string[]; input?: Buffer; env: NodeJS.ProcessEnv; managed?: boolean };

// Only the default budget includes the Rust supervisor's two deadlines.
// An explicit recipe timeout still limits the entire invocation.
export function captureNative(launch: NativeLaunch, cwd: string, args: string[] = [],
  { defaultMs = 60_000, timeoutMs }: { defaultMs?: number; timeoutMs?: number } = {}) {
  const overhead = launch.managed ? 120_000 + 20_000 : 0;
  return capture([...launch.cmd, ...args], cwd, launch.env, launch.input, timeoutMs ?? defaultMs + overhead);
}

// A timeout can terminate the Rust supervisor before its shutdown step.
// Only address the private server for the failed test, before removing its
// working directory. Mirror the launcher's short prefix for long sockets.
export function stopTestSession(darling: string | undefined, prefix: string, env: NodeJS.ProcessEnv) {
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
