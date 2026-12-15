import { strict as assert } from "node:assert";
import { cpSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { probeDir as root, hostArch, type Arch } from "../../runner/platform";
import { packagedAapt, sha256 } from "../../runner/probe";
import { capture, temporary, type Evidence } from "../../runner/process";
import type { Launch } from "../../runner/recipe";
import type { decodeGuest } from "../../runner/arm-guest";

export type Suite = "hello" | "aapt2" | "counter";

function context(arch: Arch, probe: string[], scratch: string, result: Evidence, artifacts?: string) {
  const env = { PATH: process.env.PATH, HOME: scratch, XDG_RUNTIME_DIR: scratch, TZ: "UTC", LC_ALL: "C" };
  function run(cmd: string[], cwd: string, input?: Buffer, extraEnv: Record<string, string> = {}) {
    return capture(cmd, cwd, { ...env, ...extraEnv }, input);
  }
  function save(file: string, bytes: Buffer) {
    result.outputs[file] = sha256(bytes);
    if (artifacts) {
      const path = join(artifacts, file);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, bytes);
    }
  }
  return { arch, probe, scratch, result, run, save };
}
type Context = ReturnType<typeof context>;

export function verify(suite: Suite, arch: Arch, cmd: string[], report: Evidence, artifacts?: string,
  file?: string, live = hostArch() === "x86_64") {
  const check = { hello: checkHello, aapt2: (ctx: Context) => checkAapt(ctx, live, file), counter: checkWindow }[suite];
  temporary(scratch => check(context(arch, cmd, scratch, report, artifacts)));
}

function checkHello(ctx: Context) {
  const {run, probe, scratch, result: report} = ctx;
  const goroot = run(["go", "env", "GOROOT"], scratch).stdout.toString().trim();
  for (const [name, entry] of [
    ["clang-amd64-darwin-exec-with-rpath", "LC_MAIN"],
    ["gcc-amd64-darwin-exec", "LC_UNIXTHREAD"],
    ["fat-gcc-386-amd64-darwin-exec", "LC_UNIXTHREAD"],
  ]) {
    const path = join(goroot, "src/debug/macho/testdata", name + ".base64");
    const bytes = Buffer.from(readFileSync(path, "utf8"), "base64");
    const result = run(probe, scratch, bytes, { MACHO_TRACE: "1" });
    assert.equal(result.status, 0, result.stderr.toString());
    assert.equal(result.stdout.toString(), "hello, world\n");
    assert.ok(result.stderr.includes(entry));
    report.checks.push(`${name} via ${entry}`);

    bytes[bytes.length - 1] ^= 1;
    const rejected = run(probe, scratch, bytes);
    assert.equal(rejected.status, 1);
    assert.match(rejected.stderr.toString(), /unknown SHA-256/);
    assert.equal(rejected.stdout.length, 0);
  }
  report.checks.push("rejected three altered inputs");
}

function checkWindow(ctx: Context) {
  const {run, probe, scratch, arch, result: report} = ctx;
  const result = run([...probe, "--window"], scratch, undefined, {
    MACHO_TRACE: "1", MACHO_WINDOW_TEST: "1", MACHO_SNAPSHOTS: scratch,
    QT_QPA_PLATFORM: "offscreen", QT_SCALE_FACTOR: "1",
  });
  assert.equal(result.status, 0, result.stderr.toString());
  assert.ok(result.stderr.toString().startsWith(arch + ", "), "wrong guest CPU");
  report.trace = result.stderr.toString().trim();
  assert.match(result.stderr.toString(), /text bytes intact/);
  assert.match(result.stderr.toString(), /LC_MAIN/);
  assert.equal(result.stdout.toString(), "00\n01\n02\n01\n00\n");
  const before = readFileSync(join(scratch, "start.png"));
  const after = readFileSync(join(scratch, "two.png"));
  assert.ok(!before.equals(after), "window did not change after input");
  for (const png of [before, after]) {
    assert.equal(png.readUInt32BE(16), 400);
    assert.equal(png.readUInt32BE(20), 276);
  }
  for (const [name, bytes] of [["start.png", before], ["two.png", after]] as const) {
    ctx.save(name, bytes);
  }
  report.checks.push("offscreen counter, two increments, decrement, reset and Done");
}

function checkAapt(ctx: Context, live: boolean, file?: string) {
  const {run, probe, scratch, arch, result: report} = ctx;
  const darwin = file ? readFileSync(file) : packagedAapt("macosx");

  // The Rust probe checks the macOS universal file and its selected slice.
  const changed = Buffer.from(darwin);
  changed[changed.length - 1] ^= 1;
  const rejected = run([...probe, "version"], scratch, changed);
  assert.equal(rejected.status, 1);
  assert.match(rejected.stderr.toString(), /unknown SHA-256/);
  assert.equal(rejected.stdout.length, 0);
  const unsupported = run([...probe, "link"], scratch, darwin);
  assert.equal(unsupported.status, 1);
  assert.match(unsupported.stderr.toString(), /AAPT2 experiment covers/);
  report.checks.push("rejected altered macOS AAPT2 and unsupported link command");

  const traced = run([...probe, "version"], scratch, darwin, { MACHO_TRACE: "1" });
  assert.equal(traced.status, 0, traced.stderr.toString());
  assert.equal(traced.stdout.length, 0);
  assert.match(traced.stderr.toString(), /Android Asset Packaging Tool/);
  const expected = arch === "arm64" ? ["4358144", "0x127c"] : ["4665344", "0x1380"];
  report.trace = traced.stderr.toString().trim();
  report.inputSha256 = sha256(darwin);
  assert.ok(report.trace.startsWith(arch + ", " + expected[0] + " text bytes intact, 218 import slots, 20 initializers\nLC_MAIN at " + expected[1] + "\n"), report.trace);
  report.checks.push(arch + " entry, import slots, initializers and intact text segment");

  compareAapt(ctx, live, (args, cwd) => run([...probe, ...args], cwd, darwin));
}

type VmWorkload = (cwd: string, cases: string[][], outputs: string[]) => ReturnType<typeof decodeGuest>;
type Command = (args: string[], cwd: string) => ReturnType<typeof capture>;

export function verifyDarlingAapt(launch: Launch | VmWorkload, arch: Arch, report: Evidence, artifacts: string | undefined,
  live: boolean, inputSha256: string) {
  report.inputSha256 = inputSha256;
  temporary(scratch => {
    const ctx = context(arch, [], scratch, report, artifacts);
    if (typeof launch === "function") compareAapt(ctx, live, { vm: launch });
    else compareAapt(ctx, live, (args, cwd) => capture([...launch.cmd, ...args], cwd, launch.env, undefined, 60_000));
  });
}

// Keep the resource workload identical across backends. Only the probe
// exposes loader traces and enforces the embedded input allowlist.
function compareAapt(ctx: Context, live: boolean, execute: Command | { vm: VmWorkload }) {
  const { scratch, run, result: report } = ctx;
  // The Linux build in the JAR is x86_64 only. A native ARM64 machine
  // should never need Intel emulation just to check its own binaries.
  const baseline: {
    linuxSha256: string;
    steps: { args: string[]; status: number; stderrSha256: string }[];
    outputs: Record<string, string>;
  } = JSON.parse(readFileSync(join(root, "aapt2-reference.json"), "utf8"));
  const reference = join(scratch, "aapt2");
  report.reference = live ? "Linux x86_64 AAPT2 and recorded hashes" : "Recorded Linux AAPT2 hashes";
  if (live) {
    const linux = packagedAapt("linux");
    assert.equal(sha256(linux), baseline.linuxSha256);
    writeFileSync(reference, linux, { mode: 0o700 });
  }
  const nativeDir = join(scratch, "linux");
  const guestDir = join(scratch, "macos");
  for (const dir of live ? [nativeDir, guestDir] : [guestDir]) {
    cpSync(join(root, "inputs"), dir, { recursive: true });
    mkdirSync(join(dir, "out"));
  }
  assert.equal(baseline.steps.length, 6);
  const files = Object.keys(baseline.outputs);
  const vm = typeof execute === "function" ? undefined : execute.vm(guestDir, baseline.steps.map(s => s.args), files);
  if (vm) report.checks.push("Darling reports arm64 in the isolated Linux VM");
  for (const [index, {args, status, stderrSha256}] of baseline.steps.entries()) {
    const guest = typeof execute === "function" ? execute(args, guestDir) : vm!.cases[index];
    assert.equal(guest.status, status, guest.stderr.toString());
    assert.equal(guest.stdout.length, 0);
    assert.equal(sha256(guest.stderr), stderrSha256, guest.stderr.toString());
    const count = vm ? vm.cases[index].count : readdirSync(join(guestDir, "out")).length;
    assert.equal(count, index < 4 ? 0 : 6, "Unexpected resource count after " + args.join(" "));
    if (live) {
      const linux = run([reference, ...args], nativeDir);
      assert.equal(linux.status, status, linux.stderr.toString());
      assert.deepEqual(guest.stdout, linux.stdout);
      assert.deepEqual(guest.stderr, linux.stderr);
      if (status !== 0) assert.deepEqual(readdirSync(join(nativeDir, "out")), []);
    }
    report.checks.push("aapt2 " + args.join(" ") + " (exit " + status + ")");
  }
  if (vm) {
    for (const [index, name] of files.entries()) {
      assert.equal(sha256(vm.files[index]), baseline.outputs[name], "different hash for " + name);
      writeFileSync(join(guestDir, name), vm.files[index]);
    }
  }
  const individual = files.filter(file => file.startsWith("out/")).map(file => file.slice(4)).sort();
  assert.equal(individual.length, 6);
  assert.deepEqual(readdirSync(join(guestDir, "out")).sort(), individual);
  if (live) assert.deepEqual(readdirSync(join(nativeDir, "out")).sort(), individual);
  for (const file of files) {
    const actual = readFileSync(join(guestDir, file));
    ctx.save(file, actual);
    assert.equal(sha256(actual), baseline.outputs[file], "different hash for " + file);
    if (live) assert.ok(actual.equals(readFileSync(join(nativeDir, file))), "different bytes in " + file);
  }
  report.checks.push(live ? "6 individual resource files match byte for byte" : "6 resource hashes match");
  const archive = readFileSync(join(guestDir, "res.zip"));
  report.checks.push("ZIP matches, " + archive.length + " bytes, SHA-256 " + sha256(archive));
}
