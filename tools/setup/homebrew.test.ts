import { expect, test } from "bun:test";
import { readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { temporary } from "../core/process";
import { ffmpegBottles } from "./ffmpeg-bottles";
import { bottleAsset, bottleImports, relocateBottle, unpackBottle } from "./homebrew";

const ffmpeg = ffmpegBottles[0];
const links = bottleImports(ffmpegBottles);
const codec = "libavcodec.63.dylib";
const prefix = "@@HOMEBREW_PREFIX@@/opt/ffmpeg/lib/" + codec;
const cellar = "@@HOMEBREW_CELLAR@@/ffmpeg/9.0.1_1/lib/" + codec;
const system = "/usr/lib/libSystem.B.dylib";

function image(kind: number, commands: [number, string][]) {
  const bytes = Buffer.alloc(32 + 128 * commands.length);
  bytes.writeUInt32LE(0xfeedfacf);
  bytes.writeUInt32LE(0x0100000c, 4);
  bytes.writeUInt32LE(kind, 12);
  bytes.writeUInt32LE(commands.length, 16);
  bytes.writeUInt32LE(commands.length * 128, 20);
  commands.forEach(([cmd, name], i) => {
    const start = 32 + 128 * i;
    bytes.writeUInt32LE(cmd, start);
    bytes.writeUInt32LE(128, start + 4);
    bytes.writeUInt32LE(24, start + 8);
    bytes.write(name, start + 24);
  });
  return bytes;
}

test("Sonoma pins distinguish both Mac CPUs, versioned formulas and bottle rebuilds", () => {
  const assets = ffmpegBottles.flatMap(b => [bottleAsset(b, "arm64"), bottleAsset(b, "x86_64")]);
  expect(assets.length).toBe(24);
  expect(new Set(assets.map(a => a.name)).size).toBe(24);
  expect(new Set(assets.map(a => a.sha256)).size).toBe(24);
  expect(new Set(links.values()).size).toBe(19);
  expect(assets.every(a => /^[a-f0-9]{64}$/.test(a.sha256) && a.url.endsWith("/blobs/sha256:" + a.sha256))).toBe(true);
  expect(assets[0].name).toBe("ffmpeg-9.0.1_1.arm64_sonoma.bottle.tar.gz");
  expect(assets[1].name).toBe("ffmpeg-9.0.1_1.sonoma.bottle.tar.gz");
  const ssl = assets.find(a => a.name === "openssl@3-3.6.3.arm64_sonoma.bottle.1.tar.gz");
  expect(ssl?.url).toContain("/homebrew/core/openssl/3/blobs/");
  expect(() => bottleImports([ffmpeg, ffmpeg])).toThrow("Invalid bottle library");
});

test("offline setup fails before extraction on a missing or corrupt bottle", () => {
  temporary(dir => {
    const file = bottleAsset(ffmpeg, "arm64").name;
    const read = () => unpackBottle(ffmpeg, "arm64", dir, ["ffmpeg"], dir);
    expect(read).toThrow("Missing");
    writeFileSync(join(dir, file), "wrong bottle");
    expect(read).toThrow("SHA-256");
    expect(readdirSync(dir)).toEqual([file]);
  });
});

test("relocation uses local loader paths and leaves framework names and non-import bytes intact", () => {
  const input = image(2, [[12, prefix], [12, cellar], [12, system], [0x8000001c, "@loader_path/../lib"]]);
  const before = Buffer.from(input);
  const bytes = Buffer.concat([input, Buffer.from(prefix)]);
  const relocated = relocateBottle(bytes, "arm64", "ffmpeg", links);
  for (const at of [56, 184]) {
    expect(relocated.toString("utf8", at, relocated.indexOf(0, at))).toBe("@loader_path/lib/" + codec);
  }
  expect(relocated.subarray(288, input.length)).toEqual(before.subarray(288));
  expect(relocated.subarray(input.length).toString()).toBe(prefix);
  const lib = image(6, [[13, prefix], [12, "@@HOMEBREW_PREFIX@@/opt/opus/lib/libopus.0.dylib"]]);
  const local = relocateBottle(lib, "arm64", codec, links);
  expect(local.includes("@loader_path/" + codec + "\0")).toBe(true);
  expect(local.includes("@loader_path/libopus.0.dylib\0")).toBe(true);
});

test("invalid imports, identities, CPU and truncated commands never leave partial edits", () => {
  for (const bad of [
    image(2, [[12, cellar], [12, cellar.replace("9.0.1_1", "9.0")]]),
    image(2, [[12, prefix], [12, prefix.replace("ffmpeg", "other")]]),
    image(2, [[12, prefix], [13, prefix]]),
    image(2, [[12, prefix], [12, system]]).subarray(0, 192),
  ]) {
    const original = Buffer.from(bad);
    expect(() => relocateBottle(bad, "arm64", "ffmpeg", links)).toThrow();
    expect(bad).toEqual(original);
  }
  expect(() => relocateBottle(image(2, [[12, prefix]]), "x86_64", "ffmpeg", links)).toThrow("CPU");
  expect(() => relocateBottle(image(6, [[13, prefix]]), "arm64", "other.dylib", links)).toThrow("identity");
  expect(() => relocateBottle(image(6, [[12, prefix]]), "arm64", codec, links)).toThrow();
  const unterminated = image(2, [[12, system]]);
  unterminated.fill(65, 56);
  expect(() => relocateBottle(unterminated, "arm64", "ffprobe", links)).toThrow();
});
