import { strict as assert } from "node:assert";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { temporary, type capture, type Evidence } from "../core/process";
import { sha256 } from "../core/runtime";
import { ffmpegRelease, type FFmpegCommand } from "../profiles/ffmpeg";

type Run = (cwd: string, cases: string[][]) => ReturnType<typeof capture>[];

// A quarter second of mono, signed 16-bit samples. Construct the RIFF header
// here so that even the ffprobe test needs no media tools on the Linux host.
export function waveFixture() {
  const wave = Buffer.alloc(44 + 4000 * 2);
  wave.write("RIFF");
  wave.writeUInt32LE(wave.length - 8, 4);
  wave.write("WAVEfmt ", 8);
  wave.writeUInt32LE(16, 16);
  wave.writeUInt16LE(1, 20);
  wave.writeUInt16LE(1, 22);
  wave.writeUInt32LE(16000, 24);
  wave.writeUInt32LE(32000, 28);
  wave.writeUInt16LE(2, 32);
  wave.writeUInt16LE(16, 34);
  wave.write("data", 36);
  wave.writeUInt32LE(wave.length - 44, 40);
  for (let i = 0; i < 4000; i++) wave.writeInt16LE((Math.abs(i % 32 - 16) - 8) * 1500 + i, 44 + i * 2);
  return wave;
}

function frames() {
  const bytes = Buffer.alloc(64 * 48 * 3 / 2 * 5);
  for (let i = 0; i < bytes.length; i++) bytes[i] = (i * 3 + (i % 71) * 61) & 255;
  return bytes;
}

const input = "input tone.wav";
const transcode = [
  ["-i", input, "-c:a", "flac", "tone.flac"],
  ["-i", "tone.flac", "-f", "s16le", "pipe:1"],
  ["-f", "rawvideo", "-pix_fmt", "yuv420p", "-s", "64x48", "-r", "20", "-i", "source.yuv",
    "-i", "tone.flac", "-c:v", "libx264", "-qp", "0", "-preset", "ultrafast", "-c:a", "copy", "clip.mkv"],
  ["-i", "clip.mkv", "-map", "0:v:0", "-f", "rawvideo", "pipe:1"],
  ["-i", "clip.mkv", "-map", "0:a:0", "-af", "areverse", "-f", "s16le", "pipe:1"],
].map(args => ["-nostdin", ...args]);

export function verifyFFmpeg(command: FFmpegCommand, run: Run, report: Evidence, artifacts?: string) {
  const save = (name: string, data: Buffer) => {
    report.outputs[name] = sha256(data);
    if (artifacts) writeFileSync(join(artifacts, name), data);
  };
  temporary(cwd => {
    const wave = waveFixture();
    const pixels = frames();
    writeFileSync(join(cwd, input), wave);
    const probe = command === "ffprobe";
    if (!probe) writeFileSync(join(cwd, "source.yuv"), pixels);
    const jobs = probe ? [["-of", "json", "-show_entries",
      "stream=codec_name,codec_type,sample_rate,channels,duration_ts", input]] : transcode;
    const missing = probe ? ["missing.wav"] : ["-nostdin", "-i", "missing.wav", "-f", "null", "-"];
    const cases = [["-version"], ...jobs, missing].map(args => ["-v", "error", ...args]);
    const results = run(cwd, cases);
    assert.equal(results.length, cases.length, "Missing media test results");
    for (const [i, result] of results.entries()) {
      const last = i === results.length - 1;
      const diagnostic = result.stderr.toString().slice(-512);
      assert.equal(result.status, last ? (probe ? 1 : 254) : 0, "Unexpected status for " + cases[i].join(" ") + "\n" + diagnostic);
      if (last) {
        assert.match(diagnostic, /No such file or directory/);
        assert.ok(diagnostic.includes("missing.wav"));
      } else assert.equal(result.stderr.length, 0, diagnostic);
    }
    const version = command + " version " + ffmpegRelease.split("_")[0];
    assert.ok(results[0].stdout.toString().startsWith(version + " "), "Unexpected " + command + " release");
    report.checks.push(version, "Rejected missing input with exit " + results.at(-1)!.status);
    if (probe) {
      const { streams } = JSON.parse(results[1].stdout.toString());
      assert.deepEqual(streams, [
        { codec_name: "pcm_s16le", codec_type: "audio", sample_rate: "16000", channels: 1, duration_ts: 4000 },
      ]);
      report.checks.push("Read 4000 mono PCM samples at 16 kHz from a WAVE file");
      save("streams.json", Buffer.from(JSON.stringify(streams, null, 2) + "\n"));
    } else {
      const pcm = wave.subarray(44);
      const reverse = Buffer.alloc(pcm.length);
      for (let i = 0; i < pcm.length; i += 2) reverse.writeInt16LE(pcm.readInt16LE(i), pcm.length - 2 - i);
      // Compare the decoded streams. Encoders may choose different valid
      // bitstreams on each CPU, and Matroska can generate random track IDs.
      const checks: [number, string, Buffer, string][] = [
        [2, "tone.pcm", pcm, "FLAC round trip matched all 4000 PCM samples"],
        [4, "video.yuv", pixels, "Lossless libx264 in Matroska matched all five 64x48 YUV420P frames"],
        [5, "reverse.pcm", reverse, "Demuxed FLAC and reversed the samples with the areverse filter"],
      ];
      for (const [index, name, expected, description] of checks) {
        const output = results[index].stdout;
        assert.ok(output.equals(expected), "Unexpected decoded bytes in " + name);
        report.checks.push(description);
        save(name, output);
      }
    }
  });
}
