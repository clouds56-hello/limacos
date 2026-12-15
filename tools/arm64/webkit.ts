import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { ManagedDarling } from "../setup/darling";
import { verifyHash } from "../setup/download";
import { capture } from "../core/process";
import { sha256 } from "../core/runtime";

// On this pinned build, Apple's direct thread-specific data reads still use
// TPIDRRO_EL0. Darling's ARM64 libsystem_pthread loads a pointer at a slot
// of the Linux thread pointer instead. The guest checks the slot on two
// threads before it starts the application. Only adapt copies of these four
// Darling libraries for this guest. Both source and result digests are pinned.
export const threadSlot = 392;
const base = "libexec/darling/System/Library/Frameworks/";
const webkit = "WebKit.framework/Versions/A/";
export const webLibraries = [
  {
    name: "JavaScriptCore.framework/Versions/A/JavaScriptCore", start: 0xee90, size: 0x175bb6c, reads: 785,
    source: "45827bb9f77610f720aaec59642c4fbbd5e6be8590ce1486be9cabc6cf55ead2",
    result: "9483dad72f54a596037e19dc577b9d524d3979d0efc53f9a896da1e05fdbda68",
  },
  {
    name: webkit + "WebKit", start: 0x3e1b4, size: 0x10af718, reads: 8,
    source: "9af20dd4b0caa5e0e32f4104e9e0c1b89ae8c7378e118a169345a8393c7c6d4e",
    result: "e79b837d126cff4eb0221abb949119281c48993911bda3e9f76458ec70fe400b",
  },
  {
    name: webkit + "Frameworks/WebCore.framework/Versions/A/WebCore", start: 0x370d8, size: 0x260eacc, reads: 2126,
    source: "17c118c137c02945166fbf776b283cc1e0e66bbe34b8139a1877990b8d0f04f9",
    result: "a616f77ca04ee2c8d581db1f4a43f4089efc384d793e9bc1651d49786b7983bc",
  },
  {
    name: webkit + "Frameworks/WebKitLegacy.framework/Versions/A/WebKitLegacy", start: 0x30b34, size: 0x194ed4, reads: 1277,
    source: "93e617e53c0214b31283c812ae46a120665bb4e56958c575c4640877fd0ce2e7",
    result: "85f0315ff8adf08daa60cb0064d2f500d9300491b05f462486d07360ea2f566b",
  },
].map(lib => ({ ...lib, path: join("arm64", base, lib.name) }));

export function translateThreadReads(text: Buffer, expected: number) {
  let count = 0;
  for (let i = 0; i < text.length; i += 4) {
    const instruction = text.readUInt32LE(i);
    // mrs xN, tpidrro_el0 followed by and xN, xN, #-8
    if (instruction >>> 5 !== 0xd53bd060 >>> 5) continue;
    const reg = instruction & 31;
    const registers = (reg << 5) | reg;
    if (reg === 31 || i + 8 > text.length || text.readUInt32LE(i + 4) !== 0x927df000 + registers) {
      throw new Error("Unexpected ARM64 thread read");
    }
    // mrs xN, tpidr_el0 followed by ldr xN, [xN, #threadSlot]
    text.writeUInt32LE(0xd53bd040 + reg, i);
    text.writeUInt32LE(0xf9400000 + ((threadSlot / 8) << 10) + registers, i + 4);
    ++count;
    i += 4;
  }
  if (count !== expected) throw new Error("Unexpected number of ARM64 thread reads");
}

export function prepareArmWebKit(runtime: ManagedDarling, scratch: string) {
  for (const lib of webLibraries) {
    const original = join(runtime.system, "System/Library/Frameworks", lib.name);
    verifyHash(original, lib.source);
    const target = join(scratch, lib.path);
    mkdirSync(dirname(target), { recursive: true });
    const r = capture(["llvm-lipo", "-thin", "arm64", original, "-output", target],
      scratch, { PATH: process.env.PATH }, undefined, 60_000);
    if (r.status !== 0) throw new Error("Cannot select ARM64 WebKit");
    const thin = readFileSync(target);
    translateThreadReads(thin.subarray(lib.start, lib.start + lib.size), lib.reads);
    if (sha256(thin) !== lib.result) throw new Error("Unexpected translated WebKit digest");
    writeFileSync(target, thin);
    chmodSync(target, 0o755);
  }
}
