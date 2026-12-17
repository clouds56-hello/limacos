#!/usr/bin/env bun
// End-to-end check for the Rust CLI, from either the checkout or the
// prepared developer package. Only the test driver and staging use Bun.
import { strict as assert } from "node:assert";
import { copyFileSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { architectures, hostArch, probeDir } from "../tools/core/platform";
import { diagnostic } from "../tools/core/privacy";
import { temporary } from "../tools/core/process";
import { root, sha256 } from "../tools/core/runtime";
import { extensionDocument, extensionProject } from "../tools/profiles/chromium/interaction";
import { codeRevision, releases } from "../tools/profiles/chromium/releases";
import { readTotals, totals } from "../tools/profiles/interpreters/checks";
import { installation, verifyDarling } from "../tools/setup/darling";
import { fileHash, runnerHome } from "../tools/setup/download";
import { stopTestSession } from "../tools/testing/native";
import { prepareExtension } from "./vscode-extension";

function makeStager(work: string, vm: boolean) {
  const path = join(work, "bin");
  mkdirSync(path);
  // Only the two possible QEMU commands may be looked up by name. The
  // managed Darling launcher and all other helpers use verified paths.
  const translator = hostArch() === "x86_64" ? "qemu-aarch64" : "qemu-x86_64";
  const tools = [translator, ...(vm ? ["qemu-system-aarch64"] : [])];
  for (const tool of tools) {
    const file = Bun.which(tool);
    if (file) symlinkSync(file, join(path, tool));
  }
  const { AARCH64_SYSROOT, X86_64_SYSROOT, QEMU_SYSTEM_AARCH64 } = process.env;
  const env = {
    HOME: work, XDG_RUNTIME_DIR: work, PATH: path, LC_ALL: "C.UTF-8", TZ: "UTC",
    MAC_RUNNER_HOME: runnerHome(), MAC_RUNNER_WORKDIR: work, AARCH64_SYSROOT, X86_64_SYSROOT,
    QEMU_SYSTEM_AARCH64: QEMU_SYSTEM_AARCH64 ? Bun.which(QEMU_SYSTEM_AARCH64) ?? QEMU_SYSTEM_AARCH64 : undefined,
  };

  function stage(target: string, name: string, options = ["--arch", "both"]) {
    const source = join(work, "staging");
    const result = Bun.spawnSync([process.execPath, join(root, "mac.ts"), "stage", target, ...options,
      "--output", source], { stdin: "ignore", stdout: "pipe", stderr: "pipe" });
    assert.equal(result.exitCode, 0, result.stderr.toString());
    const moved = join(work, "moved " + name);
    renameSync(source, moved);
    const mac = join(moved, "mac");
    const run = (args: string[], status = 0, extra: NodeJS.ProcessEnv = {}, cwd = join(root, "recipes"), stdin?: Buffer) => {
      const r = Bun.spawnSync([mac, ...args], {
        env: { ...env, ...extra }, cwd, stdin: stdin ?? "ignore", stdout: "pipe", stderr: "pipe",
      });
      assert.equal(r.exitCode, status, name + " returned " + r.exitCode + ". " + r.stderr);
      return r;
    };
    const runOnDisplay = (cwd: string, args: string[]) => {
      const prefix = join(cwd, name);
      // Both apps initialize AppKit, even for Chromium's --dump-dom. Only
      // the display and bus helpers get the host's executable search path.
      const result = Bun.spawnSync([
        "xvfb-run", "-a", "-s", "-screen 0 1280x800x24 -nolisten tcp", "dbus-run-session", "--",
        "env", "PATH=" + path, mac, "--prefix", prefix, "--", ...args,
      ], {
        cwd, env: { ...env, PATH: process.env.PATH, TMPDIR: process.env.TMPDIR, LIBGL_ALWAYS_SOFTWARE: "1" },
        stdin: "ignore", stdout: "pipe", stderr: "pipe", timeout: 360_000,
      });
      if (result.exitCode !== 0 || result.exitedDueToTimeout) {
        const arch = hostArch();
        stopTestSession(verifyDarling(installation(arch), arch).launcher, prefix, env);
        if (result.exitedDueToTimeout) throw new Error(name + " display command timed out");
      }
      assert.equal(result.exitCode, 0, name + " display command failed. " + result.stderr.toString().slice(-500));
      return result;
    };
    run(["--verify"]);
    // Keep at most one staged VM image alongside the per-run boot copy.
    return { moved, run, runOnDisplay, discard: () => rmSync(moved, { recursive: true }) };
  }

  return stage;
}

function collected(directory: string) {
  const entries = readdirSync(directory);
  assert.equal(entries.length, 1, "Expected one collection directory");
  return join(directory, entries[0]);
}

// Run the other CPU's bytecode, including a 64-bit integer and a double.
// The output contains NULs and non-UTF-8 bytes on purpose.
function verifyLua(work: string, vm: boolean, stage: ReturnType<typeof makeStager>, native: string[]) {
  const options = vm ? ["--arch", "both", "--vm"] : ["--arch", "native"];
  const code = join(work, "bytecode");
  const output = join(work, "returned");
  mkdirSync(code);
  writeFileSync(join(code, "pack.lua"), 'io.write(string.pack("<i8d", 0x0102030405060708, 1.25))\n');
  const luac = stage("luac", "compile", options);
  luac.run([...native, "--", "-s", "-o", "local.luac", "pack.lua"], 0, {}, code);
  const local = readFileSync(join(code, "local.luac"));
  assert.ok(local.subarray(0, 4).equals(Buffer.from("\x1bLua")));
  if (vm) {
    luac.run(["--vm", "--input", code, "--collect", "guest.luac", "--artifacts", output,
      "--", "-s", "-o", "guest.luac", "pack.lua"]);
    assert.ok(local.equals(readFileSync(join(collected(output), "guest.luac"))), "Lua bytecode differs");
  }
  luac.discard();

  const lua = stage("lua", "interpret", options);
  const result = lua.run([...native, "--", "-E", vm ? "guest.luac" : "local.luac"], 0, {}, vm ? collected(output) : code);
  assert.equal(result.stdout.toString("hex"), "0807060504030201000000000000f43f");
  if (vm) {
    const guest = lua.run(["--vm", "--input", code, "--", "-E", "local.luac"]);
    assert.ok(guest.stdout.equals(result.stdout), "Lua binary output differs");
  }
  lua.discard();
  console.log("Verified Lua bytecode and binary output");
}

// Exercise real state across separate launches. When the VM is selected,
// ARM64 modifies an Intel database and decompresses its exported JSON.
function verifyTools(work: string, vm: boolean, stage: ReturnType<typeof makeStager>) {
  const options = vm ? ["--arch", "both", "--vm"] : ["--arch", "native"];
  const native = ["--arch", "native", "--prefix", join(work, "cli-prefix")];
  const database = join(work, "database");
  const updated = join(work, "updated");
  mkdirSync(database);
  const sqlite = stage("sqlite3", "database", options);
  sqlite.run([...native, "--", "-batch", "-bail", "rows.db",
    "CREATE TABLE item(kind TEXT, n INTEGER); INSERT INTO item VALUES ('ok',4),('skip',1);"], 0, {}, database);
  const writer = vm ? ["--vm", "--input", database, "--collect", "rows.db", "--artifacts", updated] : native;
  const transaction = sqlite.run([...writer, "--", "-batch", "-bail", "rows.db",
    "BEGIN; INSERT INTO item VALUES ('ok',8); COMMIT; PRAGMA integrity_check;"], 0, {}, database);
  assert.equal(transaction.stdout.toString(), "ok\n");
  const db = vm ? collected(updated) : database;
  const data = sqlite.run([...native, "--", "-batch", "-json", "rows.db",
    "SELECT kind,n FROM item ORDER BY rowid;"], 0, {}, db).stdout.toString();
  assert.deepEqual(JSON.parse(data), [{ kind: "ok", n: 4 }, { kind: "skip", n: 1 }, { kind: "ok", n: 8 }]);
  sqlite.discard();

  const source = join(work, "compressed");
  const dest = join(work, "decompressed");
  mkdirSync(source);
  writeFileSync(join(source, "data.json"), data);
  const zstd = stage("zstd", "compress", options);
  const libs = join(zstd.moved, hostArch(), "app/lib");
  assert.deepEqual(readdirSync(libs).sort(), ["liblz4.1.dylib", "liblzma.5.dylib", "libzstd.1.dylib"]);
  zstd.run([...native, "--", "-q", "-T1", "data.json", "-o", "rows.zst"], 0, {}, source);
  const decoder = vm ? ["--vm", "--input", source, "--collect", "rows.json", "--artifacts", dest] : native;
  zstd.run([...decoder, "--", "-qd", "rows.zst", "-o", "rows.json"], 0, {}, source);
  const results = vm ? collected(dest) : source;
  assert.equal(readFileSync(join(results, "rows.json"), "utf8"), data);
  zstd.discard();

  const jq = stage("jq", "query", options);
  const query = ["--", '[.[] | select(.kind | test("^ok$")) | .n] | add', "rows.json"];
  const matches = jq.run([...native, ...query], 0, {}, results);
  assert.equal(matches.stdout.toString(), "12\n");
  if (vm) {
    const guest = jq.run(["--vm", "--input", results, ...query]);
    assert.ok(guest.stdout.equals(matches.stdout), "Different jq query results");
  }
  const dir = join(jq.moved, hostArch());
  assert.deepEqual(readdirSync(join(dir, "licenses")).sort(), ["jq", "oniguruma"]);
  writeFileSync(join(dir, "app/lib/libonig.5.dylib"), "changed");
  jq.run(["--verify"], 2);
  jq.run([...native, ...query], 2, {}, results);
  jq.discard();
  console.log("Verified SQLite updates, zstd and jq transfers and rejection of a changed transitive dependency");
  verifyLua(work, vm, stage, native);
}

// Read each Python report with Node on the other CPU. Discard Python before
// staging Node so only one boot image is needed at a time.
function verifyInterpreters(work: string, vm: boolean, stage: ReturnType<typeof makeStager>) {
  const options = vm ? ["--arch", "both", "--vm"] : ["--arch", "native"];
  const native = ["--arch", "native", "--prefix", join(work, "prefix"), "--"];
  const input = join(work, "orders");
  const returned = join(work, "returned");
  mkdirSync(input);
  for (const file of ["orders.json", "totals.py"]) {
    copyFileSync(join(root, "examples/interpreters", file), join(input, file));
  }
  const python = stage("python3", "python", options);
  const piped = [...native, "-", "two words", "茶"];
  const py = python.run(piped, 0, {}, input, Buffer.from("import sys; print(sys.platform, *sys.argv[1:])\n"));
  assert.equal(py.stdout.toString(), "darwin two words 茶\n");
  const args = ["totals.py", "orders.json", "local.z"];
  const result = python.run([...native, ...args], 0, {}, input);
  assert.equal(result.stdout.toString(), sha256(totals) + "\n");
  const repeat = python.run([...native, ...readTotals("python", "local.z")], 0, {}, input);
  assert.equal(repeat.stdout.toString(), totals + "\n");
  python.run(["--verify"]);
  if (vm) {
    const other = python.run(["--vm", "--input", input, "--collect", "guest.z", "--artifacts", returned,
      "--", "totals.py", "orders.json", "guest.z"]);
    assert.ok(other.stdout.equals(result.stdout), "Different Python totals");
  }
  const dir = join(python.moved, hostArch());
  assert.ok(readFileSync(join(dir, "licenses/python/LICENSE")).length > 0);
  writeFileSync(join(dir, "app/lib/python314.zip"), "changed");
  python.run(["--verify"], 2);
  python.run([...native, "--version"], 2);
  python.discard();

  const node = stage("nodejs", "node", options);
  const js = node.run(piped, 0, {}, input, Buffer.from("console.log(process.platform, ...process.argv.slice(2));\n"));
  assert.ok(js.stdout.equals(py.stdout), "Stdin script or Unicode argument mismatch");
  const local = node.run([...native, ...readTotals("node", vm ? "guest.z" : "local.z")], 0, {}, vm ? collected(returned) : input);
  assert.ok(local.stdout.equals(repeat.stdout), "Node failed to read the Python report");
  if (vm) {
    const other = node.run(["--vm", "--input", input, "--", ...readTotals("node", "local.z")]);
    assert.ok(other.stdout.equals(repeat.stdout), "Node guest failed to read the Python report");
  }
  assert.ok(readFileSync(join(node.moved, hostArch(), "licenses/node/LICENSE")).length > 0);
  node.run(["--verify"]);
  node.discard();
  console.log("Verified relocated Python and Node.js, report transfers and rejection of a changed standard library");
}

// The editor and browser use their real macOS CLI entry points here.
// Mutate only our throwaway staged copy after both version checks.
function verifyChromiumApps(work: string, stage: ReturnType<typeof makeStager>) {
  const options = ["--arch", "native"];
  const browser = stage("chromium", "browser", options);
  const chrome = browser.run(["--prefix", join(work, "browser"), "--", "--version"]);
  assert.equal(chrome.stdout.toString().trim(), "Chromium " + releases.chromium.version);
  // This combination of switches used to open a second document through
  // AppKit and leave Chromium running after it printed the correct HTML.
  const dump = (page: string) => browser.runOnDisplay(work, [
    "--headless", "--dump-dom", "--disable-extensions", "--disable-sync", "--host-resolver-rules=MAP * ~NOTFOUND",
    page]).stdout.toString();
  const dom = dump("data:text/html,<p>pending</p><script>document.querySelector('p').textContent=6*7</script>");
  assert.match(dom, /<p>42<\/p>/);

  const code = stage("vscode", "editor", options);
  const native = ["--prefix", join(work, "editor"), "--"];
  const version = code.run([...native, "--version"]);
  assert.deepEqual(version.stdout.toString().trim().split("\n"), [releases.vscode.version, codeRevision, process.arch]);
  assert.ok(code.run([...native, "--help"]).stdout.includes("Usage: code"));
  const project = "./" + extensionProject;
  const saved = prepareExtension(work);
  const listing = code.run([...native, "--extensions-dir=./extensions", "--user-data-dir=./data",
    "--list-extensions", "--show-versions"], 0, {}, work);
  assert.ok(listing.stdout.toString().trim().split("\n").includes("runner.sample@1.2.3"));
  // Test activation in the real extension host. The development extension
  // opens its own document, edits it through VS Code and saves it to disk.
  code.runOnDisplay(work, ["--disable-extensions", "--extensionDevelopmentPath=" + project,
    "--extensionTestsPath", project + "/suite.js"]);
  const expected = ["darwin", process.arch, releases.vscode.version, 42].join(" ");
  assert.equal(readFileSync(saved, "utf8"), expected);
  // Reopen the saved document by its relative path in the other macOS app.
  const rendered = dump("./" + extensionDocument);
  assert.equal(/<pre\b[^>]*>([^<]+)<\/pre>/.exec(rendered)?.[1], expected, "Chromium did not render the editor's file");
  browser.discard();

  const script = join(code.moved, hostArch(), "app", releases.vscode.title + ".app/Contents/Resources/app/out/cli.js");
  writeFileSync(script, "changed");
  code.run(["--verify"], 2);
  code.run([...native, "--version"], 2);
  code.discard();
  console.log("Verified Chromium DOM, VS Code CLI, extension save, shared document and rejection of a changed editor script");
}

function verify(work: string, flags: string[]) {
  const vm = flags.includes("--vm");
  const stage = makeStager(work, vm);
  const reference = JSON.parse(readFileSync(join(probeDir, "aapt2-reference.json"), "utf8"));
  const probe = stage("aapt2", "probe");
  const counter = stage("counter", "counter");
  for (const cpu of architectures) {
    const analysis = probe.run(["deps", join(probe.moved, cpu, "program"), "--arch", cpu]);
    const graph = JSON.parse(analysis.stdout.toString());
    assert.equal(graph.arch, cpu);
    assert.equal(graph.entry, "app/program");
    assert.equal(graph.summary.requiredFailures, 0);
    assert.ok(graph.summary.unchecked > 0 && !graph.systemChecked);
    const version = probe.run(["run", "--arch", cpu, "--", "version"]);
    assert.equal(sha256(version.stderr), reference.steps[0].stderrSha256);
    const images = join(work, cpu);
    mkdirSync(images);
    const gui = counter.run(["--arch", cpu], 0, {
      MACHO_TRACE: "1", MACHO_WINDOW_TEST: "1", MACHO_SNAPSHOTS: images,
      QT_QPA_PLATFORM: "offscreen", QT_SCALE_FACTOR: "1",
    });
    assert.ok(gui.stderr.toString().startsWith(cpu + ", "));
    assert.equal(gui.stdout.toString(), "00\n01\n02\n01\n00\n");
    assert.notEqual(fileHash(join(images, "start.png")), fileHash(join(images, "two.png")));
    console.log("Passed " + cpu + " probe and counter");
  }
  writeFileSync(join(probe.moved, hostArch(), "program"), "changed");
  probe.run(["--verify"], 2);
  probe.run(["--", "version"], 2);
  console.log("Rejected changed payload at verification and launch");
  probe.discard();
  counter.discard();
  if (flags.includes("--cli-tools")) temporary(dir => verifyTools(dir, vm, stage));
  if (flags.includes("--chromium-apps")) temporary(dir => verifyChromiumApps(dir, stage));
  if (flags.includes("--interpreters")) temporary(dir => verifyInterpreters(dir, vm, stage));
  if (flags.includes("--ffmpeg")) {
    const options = vm ? ["--arch", "both", "--vm"] : ["--arch", "native"];
    const ffmpeg = stage("ffmpeg", "ffmpeg", options);
    const input = join(work, "inputs");
    mkdirSync(input);
    const start = ["--", "-nostdin", "-v", "error"];
    ffmpeg.run(["--arch", "native", ...start, "-f", "lavfi", "-i",
      "sine=frequency=1000:sample_rate=48000:duration=1", "-c:a", "pcm_s16le", "input tone.wav"], 0, {}, input);
    const wav = readFileSync(join(input, "input tone.wav"));
    const dest = join(work, "output");
    const files = ["tone.flac", "tone.pcm", "clip.mp4"];
    const transfer = vm ? ["--vm", "--input", input, "--artifacts", dest,
      ...files.flatMap(file => ["--collect", file])] : [];
    ffmpeg.run([...transfer, ...start, "-i", "input tone.wav", "-f", "lavfi", "-i",
      "testsrc2=size=320x180:rate=24:duration=1", "-map", "0:a", "-c:a", "flac", "tone.flac",
      "-map", "0:a", "-f", "s16le", "tone.pcm", "-map", "1:v", "-map", "0:a", "-c:v", "libx264",
      "-threads:v", "2", "-preset", "ultrafast", "-c:a", "aac", "-b:a", "96k", "-movflags", "+faststart",
      "clip.mp4"], 0, {}, input);
    const results = vm ? collected(dest) : input;
    const pcm = readFileSync(join(results, "tone.pcm"));
    assert.equal(pcm.length, 96000);
    assert.ok(pcm.equals(wav.subarray(-pcm.length)), "PCM samples changed in transit");
    ffmpeg.run(["--arch", "native", ...start, "-xerror", "-i", "clip.mp4", "-map", "0:v", "-map", "0:a",
      "-f", "null", "-"], 0, {}, results);
    writeFileSync(join(ffmpeg.moved, hostArch(), "app/lib/libavcodec.63.dylib"), "changed");
    ffmpeg.run(["--verify"], 2);
    ffmpeg.run(["--arch", "native", "--", "-version"], 2);
    ffmpeg.discard();
    const ffprobe = stage("ffprobe", "ffprobe", options);
    const streams = (file: string, fields: string, ...extra: string[]) => {
      const query = ["--", "-v", "error", "-show_entries", "stream=" + fields, ...extra, "-of", "json", file];
      const native = ffprobe.run(["--arch", "native", ...query], 0, {}, results);
      if (vm) {
        const arm = ffprobe.run(["--vm", "--input", results, ...query]);
        assert.ok(native.stdout.equals(arm.stdout), "Different FFprobe metadata for " + file);
      }
      return JSON.parse(native.stdout.toString()).streams;
    };
    assert.deepEqual(streams("tone.flac", "codec_name,sample_rate,duration_ts"),
      [{ codec_name: "flac", sample_rate: "48000", duration_ts: 48000 }]);
    assert.deepEqual(streams("clip.mp4", "codec_name,sample_rate,width,height,nb_read_frames,duration", "-count_frames"), [
      { codec_name: "h264", width: 320, height: 180, duration: "1.000000", nb_read_frames: "24" },
      { codec_name: "aac", sample_rate: "48000", duration: "1.000000", nb_read_frames: "47" },
    ]);
    ffprobe.discard();
    console.log("Verified relocated FFmpeg, H.264/AAC, FLAC, 96000 PCM bytes and rejection of a changed library");
  }
  if (!vm) return;

  const rg = stage("ripgrep", "search", ["--arch", "both", "--vm"]);
  const search = ["--", "--sort", "path", "-n", "bundleId", "."];
  const native = rg.run(["--arch", "native", ...search]);
  const guest = rg.run(["--vm", "--input", join(root, "recipes"), ...search]);
  assert.ok(native.stdout.includes("bundleId"));
  assert.ok(native.stdout.equals(guest.stdout), "Guest and native search results differ");
  console.log("Matched native and ARM64 macOS ripgrep results");
  rg.discard();

  const aapt = stage("aapt2", "compiler", ["--vm"]);
  const out = join(work, "collected");
  aapt.run(["--input", join(probeDir, "inputs"), "--collect", "res.zip", "--artifacts", out,
    "--", "compile", "--dir", "res", "-o", "res.zip"]);
  assert.equal(fileHash(join(collected(out), "res.zip")), reference.outputs["res.zip"]);
  console.log("Matched the ARM64 resource archive SHA-256");
}

if (import.meta.main) {
  try {
    const args = process.argv.slice(2);
    if (args.some(arg => !["--vm", "--ffmpeg", "--cli-tools", "--interpreters", "--chromium-apps"].includes(arg)) ||
        new Set(args).size !== args.length) {
      throw new Error("Expected bun tests/verify-launch.ts [--vm] [--ffmpeg] [--cli-tools] [--interpreters] [--chromium-apps]");
    }
    if (args.includes("--vm") && hostArch() !== "x86_64") throw new Error("--vm requires Intel Linux");
    temporary(work => verify(work, args));
  } catch (error) {
    console.error(diagnostic(error instanceof Error ? error.message : String(error)));
    process.exitCode = 1;
  }
}
