#!/usr/bin/env bun
// End-to-end check for the Rust CLI, from either the checkout or the
// prepared developer package. Only the test driver and staging use Bun.
import { strict as assert } from "node:assert";
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { architectures, hostArch, probeDir } from "../tools/core/platform";
import { diagnostic } from "../tools/core/privacy";
import { temporary } from "../tools/core/process";
import { root, sha256 } from "../tools/core/runtime";
import { fileHash, runnerHome } from "../tools/setup/download";

function verify(work: string, vm: boolean, media: boolean) {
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
    const run = (args: string[], status = 0, extra: NodeJS.ProcessEnv = {}, cwd = join(root, "recipes")) => {
      const r = Bun.spawnSync([mac, ...args], {
        env: { ...env, ...extra }, cwd, stdin: "ignore", stdout: "pipe", stderr: "pipe",
      });
      assert.equal(r.exitCode, status, name + " returned " + r.exitCode + ". " + r.stderr);
      return r;
    };
    run(["--verify"]);
    // Keep at most one staged VM image alongside the per-run boot copy.
    return { moved, run, discard: () => rmSync(moved, { recursive: true }) };
  }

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
  if (media) {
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
    const results = vm ? join(dest, readdirSync(dest)[0]) : input;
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
  const entries = readdirSync(out);
  assert.equal(entries.length, 1);
  assert.equal(fileHash(join(out, entries[0], "res.zip")), reference.outputs["res.zip"]);
  console.log("Matched the ARM64 resource archive SHA-256");
}

if (import.meta.main) {
  try {
    const args = process.argv.slice(2);
    if (args.some(arg => !["--vm", "--ffmpeg"].includes(arg)) || new Set(args).size !== args.length) {
      throw new Error("Expected bun tests/verify-launch.ts [--vm] [--ffmpeg]");
    }
    if (args.includes("--vm") && hostArch() !== "x86_64") throw new Error("--vm requires Intel Linux");
    temporary(work => verify(work, args.includes("--vm"), args.includes("--ffmpeg")));
  } catch (error) {
    console.error(diagnostic(error instanceof Error ? error.message : String(error)));
    process.exitCode = 1;
  }
}
