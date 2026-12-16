import {
  lstatSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { hostArch, type Arch } from "../core/platform";
import { sha256 } from "../core/runtime";
import { compileGuest } from "../packaging/compat";
import { installation, verifyDarling } from "../setup/darling";
import { fileHash, runnerHome } from "../setup/download";
import { ffmpegBottles } from "../setup/ffmpeg-bottles";
import { bottleImports, relocateBottle, unpackBottle } from "../setup/homebrew";
import { signStaged } from "../setup/signing";

const commands = ["ffmpeg", "ffprobe"] as const;
export type FFmpegCommand = typeof commands[number];
export const ffmpegRelease = ffmpegBottles[0].version;
const coreMedia = "libFFCoreMedia.dylib";
const libraries = ffmpegBottles.flatMap(b => b.libraries.map(([name]) => name)).sort();

// Digests after relocation and ad hoc signing with the pinned rcodesign.
// The library digest includes the relative names in sorted order.
const builds = {
  arm64: {
    ffmpeg: "05ae2139d06ec89c0526bc35b58ee5dee7db03c1589db6ac30615efc3f05e17d",
    ffprobe: "05d7178b577ee77dc40b9dbd6192db71f1a54c692fef92adaa4e8d22d6a3a957",
    libraries: "ba45a90f0e4b4356eea8e127a852130af14ea0a5f1163afbc12d2fefefcd18b9",
  },
  x86_64: {
    ffmpeg: "a3f4308b7ac2b7f9f8645dee9c7d11f201eb63305e6b0689680d08a4d89718d9",
    ffprobe: "37542d1c3dc191c03a7eae62f01d78181c99bb73707a8e12b4a51bdcdbd44df9",
    libraries: "fdb39bfbabd915deabf7e80aecffffaa10a3cbd2c40713dc914c396d18a38f10",
  },
};

export function ffmpegCommand(hash: string | undefined, arch: Arch) {
  return commands.find(command => builds[arch][command] === hash);
}

export function ffmpegPath(command: FFmpegCommand, arch: Arch) {
  return join(runnerHome(), "apps", "ffmpeg", ffmpegRelease, arch, command);
}

function readRegular(dir: string, name: string) {
  const path = join(dir, name);
  if (!lstatSync(path, { throwIfNoEntry: false })?.isFile()) throw new Error("Missing or invalid FFmpeg file " + name);
  return readFileSync(path);
}

function libraryDigest(files: Record<string, Buffer>) {
  return sha256(libraries.map(name => name + " " + sha256(files[name])).join("\n"));
}

// Return the exact verified bytes for the native snapshot or the guest image.
// The local compiler can differ between machines, so the private re-export
// library has a separate build receipt. Staging seals it in launch.json.
export function ffmpegLibraries(executable: string, arch: Arch) {
  const dir = join(dirname(executable), "lib");
  if (!lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()) throw new Error("Missing FFmpeg library directory");
  const files = Object.fromEntries(libraries.map(name => [name, readRegular(dir, name)]));
  if (libraryDigest(files) !== builds[arch].libraries) throw new Error("FFmpeg library SHA-256 mismatch for " + arch);
  files[coreMedia] = readRegular(dir, coreMedia);
  if (readRegular(dir, coreMedia + ".sha256").toString() !== sha256(files[coreMedia])) {
    throw new Error("Private CoreMedia library SHA-256 mismatch");
  }
  return files;
}

export function copyFFmpegLicenses(executable: string, dest: string) {
  for (const { formula, licenses } of ffmpegBottles) {
    const dir = join("licenses", formula);
    mkdirSync(join(dest, dir), { recursive: true });
    for (const name of licenses) writeFileSync(join(dest, dir, name), readRegular(join(dirname(executable), dir), name));
  }
}

function buildFFmpeg(arch: Arch, scratch: string, from?: string) {
  const runtime = verifyDarling(installation(arch), arch);
  const target = join(scratch, "installed");
  const lib = join(target, "lib");
  mkdirSync(lib, { recursive: true });
  const links = bottleImports(ffmpegBottles);
  for (const bottle of ffmpegBottles) {
    const bins = bottle.formula === "ffmpeg" ? [...commands] : [];
    const read = unpackBottle(bottle, arch, scratch, bins, from);
    for (const bin of bins) {
      writeFileSync(join(target, bin), relocateBottle(read("bin/" + bin), arch, bin, links), { mode: 0o755 });
    }
    for (const [name, member] of bottle.libraries) {
      // Only libavcodec imports the missing CoreMedia dictionary key.
      const imports = name === "libavcodec.63.dylib" ? new Map(links).set(
        "/System/Library/Frameworks/CoreMedia.framework/Versions/A/CoreMedia", coreMedia) : links;
      writeFileSync(join(lib, name), relocateBottle(read("lib/" + (member ?? name)), arch, name, imports));
    }
    const dir = join(target, "licenses", bottle.formula);
    mkdirSync(dir, { recursive: true });
    for (const name of bottle.licenses) writeFileSync(join(dir, name), read(name));
  }
  compileGuest(runtime, scratch, "ffmpeg/CoreMedia.c", coreMedia, [
    "-dylib", "-install_name", "@loader_path/" + coreMedia, "-compatibility_version", "1.0", "-current_version", "1.0",
    "-reexport_framework", "CoreMedia", "-framework", "CoreFoundation",
  ], "14.0", ["-Werror"]);
  renameSync(join(scratch, coreMedia), join(lib, coreMedia));
  signStaged(hostArch(), ...commands.map(name => join(target, name)),
    ...[...libraries, coreMedia].map(name => join(lib, name)));
  writeFileSync(join(lib, coreMedia + ".sha256"), fileHash(join(lib, coreMedia)));
  return target;
}

function verifyInstallation(directory: string, arch: Arch) {
  if (!lstatSync(directory).isDirectory()) throw new Error("Invalid FFmpeg installation");
  for (const name of commands) {
    if (sha256(readRegular(directory, name)) !== builds[arch][name]) throw new Error("SHA-256 mismatch for " + name);
  }
  ffmpegLibraries(join(directory, "ffmpeg"), arch);
}

export function setupFFmpeg(archs: Arch[], from?: string) {
  return archs.flatMap(arch => {
    const dest = dirname(ffmpegPath("ffmpeg", arch));
    const reused = Boolean(lstatSync(dest, { throwIfNoEntry: false }));
    if (!reused) {
      const missing = ["tar", "clang", "ld64.lld"].filter(tool => !Bun.which(tool));
      if (missing.length) throw new Error("FFmpeg setup needs " + missing.join(", "));
      mkdirSync(dirname(dest), { recursive: true, mode: 0o700 });
      const scratch = mkdtempSync(join(dirname(dest), ".extract-"));
      try {
        const result = buildFFmpeg(arch, scratch, from);
        verifyInstallation(result, arch);
        renameSync(result, dest);
      } finally {
        rmSync(scratch, { recursive: true, force: true });
      }
    } else verifyInstallation(dest, arch);
    return commands.map(name => ({ name, release: ffmpegRelease, system: "macos", arch, reused, sha256: builds[arch][name] }));
  });
}
