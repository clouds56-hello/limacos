import { expect, test } from "bun:test";
import { appendFileSync, existsSync, mkdirSync, readdirSync, statfsSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { temporary } from "./process";
import { checkBundle, sha256 } from "./runtime";

test("workloads use private directories on disk and clean up after failures", () => {
  temporary(root => {
    const systemTemp = tmpdir();
    const saved = { MAC_RUNNER_HOME: process.env.MAC_RUNNER_HOME, MAC_RUNNER_WORKDIR: process.env.MAC_RUNNER_WORKDIR,
      TMPDIR: process.env.TMPDIR };
    try {
      const home = join(root, "install");
      const other = join(root, "other disk");
      process.env.MAC_RUNNER_HOME = home;
      process.env.TMPDIR = join(root, "unused");
      delete process.env.MAC_RUNNER_WORKDIR;
      temporary(dir => {
        expect(dirname(dir)).toBe(home);
        expect(statSync(dir).mode & 0o077).toBe(0);
      });
      expect(readdirSync(home)).toEqual([]);
      process.env.MAC_RUNNER_WORKDIR = other;
      expect(() => temporary(dir => {
        expect(dirname(dir)).toBe(other);
        writeFileSync(join(dir, "boot.img"), "short fixture");
        throw new Error("stopped");
      })).toThrow("stopped");
      expect(readdirSync(other)).toEqual([]);
      if (existsSync(systemTemp) && [0x01021994, 0x858458f6].includes(Number(statfsSync(systemTemp).type) >>> 0)) {
        process.env.MAC_RUNNER_WORKDIR = systemTemp;
        expect(() => temporary(() => {})).toThrow("RAM-backed");
      }
      process.env.MAC_RUNNER_WORKDIR = "";
      expect(() => temporary(() => {})).toThrow("MAC_RUNNER_WORKDIR");
    } finally {
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });
});

// These headers are inert test data and never launched. The renderer must be a
// host executable, while the loader must match the CPU of the Mach-O guest.
function elf(machine: number) {
  const data = Buffer.alloc(64);
  data.writeUInt32BE(0x7f454c46);
  data[4] = 2;
  data[5] = 1;
  data.writeUInt16LE(machine, 18);
  return data;
}

test("a prepared runtime distinguishes its host and guest executables", () => {
  temporary(dir => {
    const bin = join(dir, "libexec/arm64");
    mkdirSync(bin, { recursive: true });
    const runner = join(bin, "macho-probe");
    const renderer = join(bin, "qt-window");
    const guest = elf(183);
    const host = elf(62);
    writeFileSync(runner, guest, { mode: 0o700 });
    writeFileSync(renderer, host, { mode: 0o700 });
    writeFileSync(join(dir, "runtime.lock.json"), JSON.stringify({
      format: 1, host: "x86_64", builds: { arm64: { runner: sha256(guest), renderer: sha256(host) } },
    }));
    const check = () => checkBundle(dir, "x86_64", "arm64");
    expect(check().window).toBe(true);
    expect(() => checkBundle(dir, "arm64", "arm64")).toThrow("host CPU");
    expect(() => checkBundle(dir, "x86_64", "x86_64")).toThrow("No x86_64 build");
    writeFileSync(renderer, guest);
    expect(check).toThrow("x86_64 executable");
    writeFileSync(renderer, host);
    appendFileSync(renderer, "x");
    expect(check).toThrow("renderer checksum");
    writeFileSync(renderer, host);
    appendFileSync(runner, "x");
    expect(check).toThrow("Runner checksum");
  });
});
