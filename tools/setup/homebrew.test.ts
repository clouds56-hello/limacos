import { expect, test } from "bun:test";
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { temporary } from "../core/process";
import { ffmpegBottles } from "../profiles/ffmpeg/bottles";
import { installVerified } from "./installation";
import { bottleAsset, bottleImports, relocateBottle, unpackBottle } from "./homebrew";

const runPath = 0x8000001c;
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
    const offset = cmd === runPath ? 12 : 24;
    bytes.writeUInt32LE(offset, start + 8);
    bytes.write(name, start + offset);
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

test("bottle installations are published only after verification and verified again on reuse", () => {
  temporary(dir => {
    const dest = join(dir, "target");
    const build = (work: string) => {
      const target = join(work, "installed");
      mkdirSync(target);
      writeFileSync(join(target, "tool"), "verified");
      return target;
    };
    const verify = (path: string) => {
      if (readFileSync(join(path, "tool"), "utf8") !== "verified") throw new Error("corrupt");
    };
    expect(() => installVerified(dest, [], build, () => { throw new Error("incomplete"); })).toThrow("incomplete");
    expect(readdirSync(dir)).toEqual([]);
    expect(installVerified(dest, [], build, verify)).toBe(false);
    expect(readdirSync(dir)).toEqual(["target"]);
    expect(installVerified(dest, [], () => { throw new Error("unexpected rebuild"); }, verify)).toBe(true);
    writeFileSync(join(dest, "tool"), "changed");
    expect(() => installVerified(dest, [], build, verify)).toThrow("corrupt");
    expect(readFileSync(join(dest, "tool"), "utf8")).toBe("changed");
  });
});

test("relocation uses local loader paths and leaves framework names and non-import bytes intact", () => {
  const input = image(2, [[12, prefix], [12, cellar], [12, system], [runPath, "@loader_path/../lib"]]);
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

test("bottle run paths adapt to the private layout and retain the @rpath import", () => {
  const relative = "@rpath/" + codec;
  for (const path of ["@loader_path/../lib", "@@HOMEBREW_CELLAR@@/ffmpeg/9.0.1_1/lib"]) {
    const bytes = image(2, [[runPath, path], [12, relative]]);
    const original = Buffer.from(bytes);
    relocateBottle(bytes, "arm64", "tool", links, ffmpeg);
    expect(bytes.toString("utf8", 44, bytes.indexOf(0, 44))).toBe("@loader_path/lib");
    expect(bytes.subarray(160)).toEqual(original.subarray(160));
    const lib = image(6, [[13, prefix], [runPath, path]]);
    relocateBottle(lib, "arm64", codec, links, ffmpeg);
    expect(lib.toString("utf8", 172, lib.indexOf(0, 172))).toBe("@loader_path");
  }
});

test("bad run paths and unpinned @rpath names cannot partially rewrite a bottle", () => {
  const valid = "@loader_path/../lib";
  const offset = image(2, [[12, prefix], [runPath, valid]]);
  offset.writeUInt32LE(8, 168);
  const terminated = image(2, [[12, prefix], [runPath, valid]]);
  terminated.fill(65, 172);
  for (const bytes of [
    offset, terminated,
    image(2, [[12, prefix], [runPath, "@@HOMEBREW_CELLAR@@/ffmpeg/other/lib"]]),
    image(2, [[runPath, valid], [runPath, "@loader_path/../../foreign"]]),
    image(2, [[runPath, valid], [12, "@rpath/extra.dylib"]]),
    image(2, [[runPath, valid], [12, "@rpath/../" + codec]]),
  ]) {
    const before = Buffer.from(bytes);
    expect(() => relocateBottle(bytes, "arm64", "tool", links, ffmpeg)).toThrow();
    expect(bytes).toEqual(before);
  }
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
