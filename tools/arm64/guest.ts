import {
  appendFileSync, closeSync, chmodSync, constants, copyFileSync, cpSync, existsSync, mkdirSync,
  mkdtempSync, openSync, readFileSync, renameSync, statSync, rmSync, writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { addArmGraphics } from "./graphics";
import { stageDesktop, type DesktopProgram } from "./desktop";
import { stageRuntimeSlices } from "./slices";
import { prepareArmWebKit, webLibraries } from "./webkit";
import { installation, verifyDarling, type ManagedDarling } from "../setup/darling";
import { cacheAsset, fileHash, runnerHome, verifyHash, type Asset } from "../setup/download";
import { buildDisplayClient, buildViewer } from "./display";
import { checkCollectedNames } from "./files";
import { capture } from "../core/process";
import type { Plan } from "../planning/plan";
import { writeCli, type CliProgram } from "../packaging/cli";
import { root, sha256, verifyElf, workDirectory } from "../core/runtime";

// Boot just the Debian installer kernel and its in-memory userspace. The
// installer itself never runs. The runner supplies its own init and payload.
const base = "https://deb.debian.org/debian/dists/trixie/main/installer-arm64/20250803+deb13u8/images/netboot/debian-installer/arm64/";
export const bootFiles: Asset[] = [
  { name: "debian-linux", url: base + "linux", sha256: "0c57da85c644612106cba32d3528151c73b752ad72eb0f20b898f677406e5e65" },
  { name: "debian-initrd.gz", url: base + "initrd.gz", sha256: "f4a107c98f557563d7129926a2c5314889cc5f1a2561d9a0b4eb916d749e6a1c" },
];

export function setupArmGuest(from?: string) {
  for (const asset of bootFiles) cacheAsset(asset, from);
  return bootFiles.map(({ name, sha256 }) => ({ name, sha256 }));
}

function privateQemu() {
  return join(runnerHome(), "tools/qemu");
}

export function armGuest() {
  const cache = join(runnerHome(), "downloads");
  const emulator = process.env.QEMU_SYSTEM_AARCH64 ? Bun.which(process.env.QEMU_SYSTEM_AARCH64)
    : Bun.which("qemu-system-aarch64") ?? Bun.which(join(privateQemu(), "bin/qemu-system-aarch64"));
  const compiler = Bun.which("aarch64-linux-gnu-gcc");
  const missing = ["cpio", "find"].filter(tool => !Bun.which(tool));
  if (!emulator) missing.push("qemu-system-aarch64");
  if (!compiler) missing.push("aarch64-linux-gnu-gcc with static libc");
  const sysroot = resolve(process.env.AARCH64_SYSROOT ?? "/usr/aarch64-linux-gnu");
  const libraries = ["libgcc_s.so.1", "libstdc++.so.6"].map(name => {
    const path = ["lib", "lib64", "lib/aarch64-linux-gnu", "usr/lib/aarch64-linux-gnu"]
      .map(dir => join(sysroot, dir, name)).find(existsSync);
    if (!path) missing.push("ARM64 sysroot " + name);
    return { name, path };
  });
  const [kernel, initrd] = bootFiles.map(asset => join(cache, asset.name));
  let runtime: ManagedDarling | undefined;
  if (!existsSync(installation("arm64")) || !existsSync(kernel) || !existsSync(initrd)) {
    missing.push("Run bun mac.ts setup darling --arch arm64 --vm");
  } else {
    try {
      runtime = verifyDarling(installation("arm64"), "arm64");
    } catch (error) {
      missing.push(error instanceof Error ? error.message : String(error));
    }
  }
  return { emulator, compiler, kernel, initrd, runtime, libraries, missing };
}

export function checkedVm(plan: Plan) {
  const vm = armGuest();
  if (plan.vm !== "linux-arm64" || plan.missing.length || vm.emulator !== plan.translator ||
      !vm.runtime || vm.runtime.sha256 !== plan.runnerSha256) {
    throw new Error("ARM64 guest configuration changed after planning");
  }
  return { ...vm, runtime: vm.runtime };
}

export type ArmGuest = ReturnType<typeof armGuest>;

// Only the host defines output names. Treat console text as data,
// require the exact number of frames and reject truncated or replayed runs.
export function decodeGuest(consoleText: string, steps: number, outputs: number) {
  const lines = consoleText.replaceAll("\r", "").split("\n").filter(line => line.startsWith("MR1 "));
  if (lines.includes("MR1 TIMEOUT")) throw new Error("Darling command timed out inside the ARM64 VM");
  if (lines.includes("MR1 OUTPUT ERROR")) {
    throw new Error("Missing or invalid guest output. Expected a regular file of at most 64 KiB");
  }
  const desktop = lines.find(line => line.startsWith("MR1 DESKTOP "));
  if (desktop) {
    const detail = Buffer.from((desktop.split(" ")[4] ?? "").slice(-3072), "hex").toString();
    throw new Error("ARM64 desktop worker failed. " + detail);
  }
  const error = lines.find(line => line.startsWith("MR1 ERROR "));
  if (error) throw new Error("Guest startup failed. " + Buffer.from(error.split(" ")[4] ?? "", "hex").toString().slice(-512));
  if (lines.at(-1) !== "MR1 END 0") {
    const tail = consoleText.split("\n").filter(line => !line.startsWith("MR1 ")).join("\n").trim();
    throw new Error("ARM64 guest did not finish. " + tail.slice(-512));
  }
  let cursor = 0;
  function data(type: string, index: number) {
    const fields = lines[cursor++]?.split(" ");
    if (fields?.length !== 5 || fields[1] !== type || fields[2] !== String(index) ||
      !/^[0-9a-f]*$/.test(fields[4]) || fields[4].length > 2 * 65536 ||
      fields[4].length % 2 || fields[3] !== String(fields[4].length / 2)) {
      throw new Error("Invalid guest frame for " + type + " " + index);
    }
    return Buffer.from(fields[4], "hex");
  }
  const machine = data("MACHINE", 0).toString().trim().split("\n").at(-1);
  if (machine !== "arm64") throw new Error("Darling did not report arm64");
  const cases = Array.from({ length: steps }, (_, i) => {
    const frame = /^MR1 CASE (\d+) (\d+) (\d+)$/.exec(lines[cursor++]);
    if (!frame || frame[1] !== String(i) || Number(frame[2]) > 255) {
      throw new Error("Invalid guest case " + i);
    }
    return {
      status: Number(frame[2]), count: Number(frame[3]),
      stdout: data("STDOUT", i), stderr: data("STDERR", i),
    };
  });
  const skipped = outputs > 0 && steps === 1 && cases[0].status !== 0 && lines[cursor] === "MR1 SKIP FILES";
  if (skipped) cursor++;
  const files = Array.from({ length: skipped ? 0 : outputs }, (_, i) => data("FILE", i));
  if (cursor !== lines.length - 1) throw new Error("Unexpected guest frames");
  return { cases, files };
}

// Appending a newc archive to the Debian initramfs avoids repacking the
// installer. Only the WebKit workload needs the larger boot image.
const common = String.raw`Python\.framework|Ruby\.framework|SwiftUI\.framework|Perl|Applications|usr/share/man|usr/share/doc|usr/share/perl|usr/share/locale|usr/share/i18n`;
const web = String.raw`WebKit\.framework|JavaScriptCore\.framework|`;

function pathsForArchive(cwd: string, paths: string[]) {
  const list = capture(["find", ...paths, "-print0"], cwd, { PATH: process.env.PATH }, undefined, 60_000);
  if (list.status !== 0) throw new Error("Cannot enumerate guest files. " + list.stderr.toString().slice(-512));
  return list.stdout;
}

function appendArchive(destination: string, cwd: string, paths: Buffer, owner = "0:0") {
  if (!paths.length) return;
  const fd = openSync(destination, "a");
  try {
    const result = Bun.spawnSync({
      cmd: ["cpio", "--null", "-o", "--quiet", "--format=newc", "--owner=" + owner,
        "--reproducible", "--io-size=65536"],
      cwd, stdin: paths, stdout: fd, stderr: "pipe", timeout: 480_000,
    });
    if (result.exitCode !== 0) throw new Error("Could not prepare ARM64 initrd. " + result.stderr.toString().slice(-512));
  } finally {
    closeSync(fd);
  }
}

function addArchive(destination: string, cwd: string, paths: string[], owner = "0:0") {
  appendArchive(destination, cwd, pathsForArchive(cwd, paths), owner);
}

// The expensive part is walking the whole runtime tree. Keep just the
// read-only base in the cache. Never persist argv, guest state or test data.
function baseImage(runtime: ManagedDarling, initrd: string, webkit: boolean) {
  const prune = ".*/(" + (webkit ? "" : web) + common + ")";
  const images = join(runnerHome(), "images");
  const libraries = webkit ? webLibraries : [];
  const key = sha256([runtime.build, runtime.sha256, bootFiles[1].sha256, prune, "newc-arm64-v2",
    ...libraries.map(lib => lib.result)].join("\n"));
  const destination = join(images, key);
  const file = join(destination, "base.img");
  if (!existsSync(destination)) {
    mkdirSync(images, { recursive: true, mode: 0o700 });
    const scratch = mkdtempSync(join(images, ".preparing-"));
    try {
      const image = join(scratch, "base.img");
      copyFileSync(initrd, image);
      appendFileSync(image, Buffer.alloc((-statSync(image).size) & 3));
      const source = dirname(installation("arm64"));
      const paths = pathsForArchive(source, ["arm64", "-regextype", "posix-extended",
        "-regex", prune, "-prune", "-o", ...libraries.flatMap(lib => ["!", "-path", lib.path])]);
      const staged = stageRuntimeSlices(source, scratch, paths);
      appendArchive(image, source, staged.originals);
      appendArchive(image, scratch, staged.copies);
      if (webkit) {
        prepareArmWebKit(runtime, scratch);
        addArchive(image, scratch, libraries.map(lib => lib.path));
      }
      rmSync(join(scratch, "arm64"), { recursive: true, force: true });
      writeFileSync(join(scratch, "sha256"), fileHash(image));
      try {
        renameSync(scratch, destination);
      } catch (error) {
        if (!existsSync(destination)) throw error; // Another job may have won the rename.
      }
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  }
  const hash = readFileSync(join(destination, "sha256"), "utf8");
  verifyHash(file, hash);
  return file;
}

type GuestProgram = DesktopProgram | CliProgram;

// Only automated tests embed their cases, scripts and input data at build time.
// An interactive package carries the native session and the fixed window title.
// For CLI launches the Rust host supplies a separate per-run newc archive.
function withImage<T>(
  guest: ArmGuest, program: GuestProgram, work: string | undefined, cases: string[][],
  outputs: string[], timeouts: number[], graphics: "metal" | { viewer: string } | undefined,
  finish: (scratch: string, boot: string, emulator: string) => T,
) {
  checkCollectedNames(outputs);
  if (!guest.emulator || !guest.compiler || !guest.runtime || guest.missing.length) {
    throw new Error("ARM64 guest unavailable. " + guest.missing.join(", "));
  }
  const installationDir = installation("arm64");
  const runtime = verifyDarling(installationDir, "arm64");
  if (runtime.sha256 !== guest.runtime.sha256) throw new Error("ARM64 runtime changed after planning");
  verifyHash(guest.kernel, bootFiles[0].sha256);
  verifyHash(guest.initrd, bootFiles[1].sha256);
  const scratch = mkdtempSync(join(workDirectory(), ".guest-"));
  try {
    const boot = join(scratch, "boot.img");
    const env = { PATH: process.env.PATH, HOME: scratch, TMPDIR: scratch, LC_ALL: "C", TZ: "UTC" };
    const entry = join(scratch, "entry");
    const compiled = capture([guest.compiler, "-std=c11", "-O2", "-Wall", "-Wextra", "-static",
      ...(work && "profile" in program ? ["-DAUTOMATED_DESKTOP"] : []),
      "-o", entry, join(root, "native/guest/init.c")], scratch, env, undefined, 60_000);
    if (compiled.status !== 0) throw new Error("Cannot build guest init. " + compiled.stderr.toString().slice(-512));
    verifyElf(entry, "arm64");
    const libs = "usr/lib/aarch64-linux-gnu";
    mkdirSync(join(scratch, libs), { recursive: true });
    for (const { name, path } of guest.libraries) {
      const local = join(scratch, libs, name);
      copyFileSync(path!, local);
      chmodSync(local, 0o755);
      verifyElf(local, "arm64");
    }

    const input = join(scratch, "input");
    mkdirSync(input);
    const desktop = "profile" in program ? program.profile : undefined;
    const viewer = typeof graphics === "object" ? graphics.viewer : undefined;
    if (work) cpSync(work, join(input, "work"), { recursive: true });
    else if (viewer) mkdirSync(join(input, "work"));
    if (viewer && (!desktop || cases.length !== 1 || cases[0][0] !== "live" || outputs.length)) {
      throw new Error("An interactive VM needs a single desktop application");
    }
    let launch: string[] = [];
    if ("profile" in program) launch = stageDesktop(runtime, program, input, scratch, Boolean(viewer));
    else writeCli(input, "program", program);
    if (work || viewer) writeFileSync(join(input, "outputs"), outputs.map(name => name + "\n").join(""));
    for (const [index, values] of cases.entries()) {
      const args = [...values, ...launch];
      const vector = args.map(arg => arg + "\0").join("");
      if (args.length > 128 || Buffer.byteLength(vector) + 4 > 65536 || args.some(arg => arg.includes("\0"))) {
        throw new Error("Invalid ARM64 guest arguments");
      }
      const header = Buffer.alloc(4);
      header.writeUInt32LE(timeouts[index] ?? 60_000);
      writeFileSync(join(input, "case-" + index), Buffer.concat([header, Buffer.from(vector)]));
    }

    copyFileSync(baseImage(runtime, guest.initrd, desktop === "deephud" || desktop === "tauri"),
      boot, constants.COPYFILE_FICLONE);
    chmodSync(boot, 0o600);
    if (graphics || desktop) addArmGraphics(scratch, guest.compiler, desktop, Boolean(viewer));
    if (viewer) buildDisplayClient(scratch, guest.compiler);
    addArchive(boot, scratch, ["entry", graphics || desktop ? "usr" : libs, ...(desktop ? ["etc"] : [])]);
    addArchive(boot, scratch, ["input"], "1000:1000");

    return finish(scratch, boot, guest.emulator);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

export function sessionArgs(title: string, profile: DesktopProgram["profile"]) {
  return profile === "chromium" ? ["live", title, "--chromium"] : ["live", title];
}

export function stageArmGuest(
  directory: string, guest: ArmGuest, program: GuestProgram, graphics?: "metal" | { viewer: string },
) {
  const cases = typeof graphics === "object" && "profile" in program ? [sessionArgs(graphics.viewer, program.profile)] : [];
  withImage(guest, program, undefined, cases, [], [0], graphics, (scratch, boot) => {
    const kernel = join(directory, "kernel");
    copyFileSync(guest.kernel, kernel);
    verifyHash(kernel, bootFiles[0].sha256);
    copyFileSync(boot, join(directory, "boot.img"), constants.COPYFILE_FICLONE);
    if (typeof graphics === "object") {
      const profile = "profile" in program ? program.profile : undefined;
      copyFileSync(buildViewer(scratch, profile), join(directory, "viewer"));
    }
  });
}

export function runArmGuest(
  guest: ArmGuest, program: GuestProgram, work: string, cases: string[][], outputs: string[], timeouts: number[] = [],
  graphics?: "metal",
) {
  return withImage(guest, program, work, cases, outputs, timeouts, graphics, (scratch, boot, qemu) => {
    const desktop = "profile" in program;
    const emulatorEnv: NodeJS.ProcessEnv = { PATH: process.env.PATH, HOME: scratch, TMPDIR: scratch, LC_ALL: "C", TZ: "UTC" };
    if (qemu === join(privateQemu(), "bin/qemu-system-aarch64")) {
      emulatorEnv.LD_LIBRARY_PATH = join(privateQemu(), "lib");
    }
    const emulator = [qemu, "-M", "virt", "-accel", "tcg,thread=multi", "-cpu", "max",
      "-m", desktop ? "8192" : "5120", "-smp", "4", "-nodefaults", "-display", "none", "-no-reboot",
      "-serial", "stdio", "-nic", "none", "-kernel", guest.kernel, "-initrd", boot,
      "-append", "rdinit=/entry console=ttyAMA0 panic=1 rootfstype=ramfs loglevel=4"];
    const result = capture(emulator, scratch, emulatorEnv, undefined, desktop ? 1500_000 : 600_000);
    if (result.status !== 0) throw new Error("QEMU failed. " + result.stderr.toString().slice(-512));
    return decodeGuest(result.stdout.toString(), cases.length, outputs.length);
  });
}
