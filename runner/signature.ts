// Validate only the linker-generated, ad hoc SHA-256 form used by our build.
// The CodeDirectory covers the pages before LC_CODE_SIGNATURE's data. This
// checks their integrity against the embedded hashes, not publisher identity.
// Layouts follow XNU cs_blobs.h and LLD's MachO/CodeSignatureSection.
import { readFileSync } from "node:fs";
import { sha256 } from "./runtime";
import type { Arch } from "./platform";

function requireFormat(condition: unknown, detail: string): asserts condition {
  if (!condition) throw new Error("Invalid or unsupported Mach-O signature. " + detail);
}

function cpu(type: number): Arch {
  if (type === 0x01000007) return "x86_64";
  if (type === 0x0100000c) return "arm64";
  throw new Error("Expected a 64-bit Intel or ARM Mach-O executable");
}

function verifySlice(data: Buffer) {
  requireFormat(data.length >= 32 && data.readUInt32LE(0) === 0xfeedfacf && data.readUInt32LE(12) === 2,
    "Expected a little-endian 64-bit executable");
  const arch = cpu(data.readUInt32LE(4));
  const count = data.readUInt32LE(16);
  const end = 32 + data.readUInt32LE(20);
  requireFormat(end <= data.length, "Load commands out of bounds");
  let offset = 32;
  let blob = 0;
  let length = 0;
  for (let i = 0; i < count; i++) {
    requireFormat(offset + 8 <= end, "Truncated command");
    const command = data.readUInt32LE(offset);
    const size = data.readUInt32LE(offset + 4);
    requireFormat(size >= 8 && size % 8 === 0 && offset + size <= end, "Bad command size");
    if (command === 0x1d) { // LC_CODE_SIGNATURE
      requireFormat(!blob && size === 16, "Multiple or malformed signature commands");
      blob = data.readUInt32LE(offset + 8);
      length = data.readUInt32LE(offset + 12);
      requireFormat(blob >= end && length >= 20 + 88 && blob + length === data.length, "Invalid signature extent");
    }
    offset += size;
  }
  requireFormat(offset === end && blob, "No embedded signature");
  const signature = data.subarray(blob);
  requireFormat(signature.readUInt32BE(0) === 0xfade0cc0 && signature.readUInt32BE(4) === length &&
    signature.readUInt32BE(8) === 1 && signature.readUInt32BE(12) === 0, "Expected one primary CodeDirectory");
  const start = signature.readUInt32BE(16);
  requireFormat(start >= 20 && start + 88 <= length, "CodeDirectory out of bounds");
  const cd = signature.subarray(start);
  requireFormat(cd.readUInt32BE(0) === 0xfade0c02 && cd.readUInt32BE(4) === cd.length &&
    cd.readUInt32BE(8) === 0x20400 && cd.readUInt32BE(12) === 0x20002, "Expected an LLD ad hoc CodeDirectory");
  const hashes = cd.readUInt32BE(16);
  const id = cd.readUInt32BE(20);
  const pages = cd.readUInt32BE(28);
  const pageSize = 4096;
  requireFormat(cd.readUInt32BE(24) === 0 && cd.readUInt32BE(32) === blob &&
    cd[36] === 32 && cd[37] === 2 && cd[39] === 12 && cd.readUInt32BE(44) === 0 &&
    cd.readUInt32BE(48) === 0 && cd.readBigUInt64BE(56) === 0n, "Unsupported hash layout");
  requireFormat(id === 88 && id < hashes && hashes + 32 * pages === cd.length &&
    cd.subarray(id, hashes).includes(0) && pages === Math.ceil(blob / pageSize), "Invalid code hash table");
  for (let i = 0; i < pages; i++) {
    const bytes = data.subarray(i * pageSize, Math.min((i + 1) * pageSize, blob));
    const expected = cd.toString("hex", hashes + 32 * i, hashes + 32 * (i + 1));
    requireFormat(sha256(bytes) === expected, "Page hash mismatch in " + arch + " page " + i);
  }
  return { arch, pages, pageSize, coveredBytes: blob, codeDirectorySha256: sha256(cd) };
}

export function verifyAdHoc(bytes: Buffer) {
  requireFormat(bytes.length >= 8, "Truncated header");
  const universal = bytes.readUInt32BE(0) === 0xcafebabe;
  if (!universal) return [verifySlice(bytes)];
  const count = bytes.readUInt32BE(4);
  const headerEnd = 8 + count * 20;
  requireFormat(count === 2 && bytes.length >= headerEnd, "Expected two slices");
  const slices: ReturnType<typeof verifySlice>[] = [];
  let previousEnd = headerEnd;
  for (let i = 0; i < count; i++) {
    const entry = 8 + i * 20;
    const arch = cpu(bytes.readUInt32BE(entry));
    const offset = bytes.readUInt32BE(entry + 8);
    const size = bytes.readUInt32BE(entry + 12);
    const alignment = bytes.readUInt32BE(entry + 16);
    requireFormat(alignment <= 30 && offset % (2 ** alignment) === 0 && offset >= previousEnd &&
      offset + size <= bytes.length && !bytes.subarray(previousEnd, offset).some(byte => byte !== 0),
    "Invalid universal slice layout");
    const slice = verifySlice(bytes.subarray(offset, offset + size));
    requireFormat(arch === slice.arch && !slices.some(s => s.arch === arch) &&
      bytes.readUInt32BE(entry + 4) === bytes.readUInt32LE(offset + 8), "CPU mismatch in universal header");
    slices.push(slice);
    previousEnd = offset + size;
  }
  requireFormat(previousEnd === bytes.length, "Unexpected trailing bytes");
  return slices;
}

export function verifyFile(file: string) {
  const data = readFileSync(file);
  return { signature: "ad hoc (LLD)", sha256: sha256(data), slices: verifyAdHoc(data) };
}
