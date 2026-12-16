import { expect, test } from "bun:test";
import { mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { evidence, temporary } from "../../core/process";
import { sha256 } from "../../core/runtime";
import { writeCli } from "../../packaging/cli";
import { ffmpegBottles } from "./bottles";
import { verifyFFmpeg, waveFixture } from "./checks";
import { matchCommand } from "../registry";
import { ffmpegLibraries } from "./profile";

test("only the pinned command and CPU can select the media profile", () => {
  const ffmpeg = "05ae2139d06ec89c0526bc35b58ee5dee7db03c1589db6ac30615efc3f05e17d";
  const ffprobe = "37542d1c3dc191c03a7eae62f01d78181c99bb73707a8e12b4a51bdcdbd44df9";
  expect(matchCommand(ffmpeg, "arm64")?.name).toBe("ffmpeg");
  expect(matchCommand(ffmpeg, "x86_64")).toBeUndefined();
  expect(matchCommand(ffprobe, "x86_64")?.name).toBe("ffprobe");
  expect(matchCommand(ffprobe, "arm64")).toBeUndefined();
  expect(matchCommand(undefined, "arm64")).toBeUndefined();
  expect(matchCommand(sha256("ffmpeg"), "arm64")).toBeUndefined();
});

test("the media profile rejects missing, modified and linked libraries before launch", () => {
  temporary(dir => {
    const read = () => ffmpegLibraries(join(dir, "ffprobe"), "arm64");
    const lib = join(dir, "lib");
    expect(read).toThrow("library directory");
    mkdirSync(lib);
    expect(read).toThrow("Missing or invalid");
    for (const bottle of ffmpegBottles) {
      for (const [name] of bottle.libraries) writeFileSync(join(lib, name), "changed");
    }
    expect(read).toThrow("SHA-256 mismatch");
  });
  temporary(dir => {
    symlinkSync(".", join(dir, "lib"));
    expect(() => ffmpegLibraries(join(dir, "ffmpeg"), "x86_64")).toThrow("library directory");
  });
});

test("CLI snapshots copy only the named local libraries and preserve their exact bytes", () => {
  temporary(dir => {
    const executable = Buffer.from("program");
    const library = Buffer.from([0, 255, 1]);
    writeCli(dir, "program", { executable, libraries: { "example.dylib": library } });
    expect(readFileSync(join(dir, "program"))).toEqual(executable);
    expect(readdirSync(join(dir, "lib"))).toEqual(["example.dylib"]);
    expect(readFileSync(join(dir, "lib/example.dylib"))).toEqual(library);
  });
  temporary(dir => {
    expect(() => writeCli(dir, "program", {
      executable: Buffer.alloc(1), libraries: { "../outside.dylib": Buffer.alloc(0) },
    })).toThrow("library name");
  });
});

test("media checks require actual decoded samples and structured stream metadata", () => {
  const ok = (stdout: string | Buffer) => ({ stdout: Buffer.from(stdout), stderr: Buffer.alloc(0), status: 0 });
  const missing = (status: number) => ({
    stdout: Buffer.alloc(0), stderr: Buffer.from("missing.wav: No such file or directory"), status,
  });
  const version = (name: string) => ok(name + " version 9.0.1 test");
  const metadata = { codec_name: "pcm_s16le", codec_type: "audio", sample_rate: "16000", channels: 1, duration_ts: 4000 };
  const probe = (channels: number) => verifyFFmpeg("ffprobe", () => [
    version("ffprobe"), ok(JSON.stringify({ streams: [{ ...metadata, channels }] })), missing(1),
  ], evidence());
  expect(() => probe(1)).not.toThrow();
  expect(() => probe(2)).toThrow();
  expect(() => verifyFFmpeg("ffmpeg", () => [
    version("ffmpeg"), ok(""), ok(waveFixture().subarray(44, -1)), ok(""), ok(""), ok(""), missing(254),
  ], evidence())).toThrow("tone.pcm");
  expect(() => verifyFFmpeg("ffmpeg", () => [], evidence())).toThrow("Missing media test results");
});
