// Validate only the two ad hoc SHA-256 forms used by our build.
// The CodeDirectory covers the pages before LC_CODE_SIGNATURE's data. This
// checks their integrity against the embedded hashes, not publisher identity.
// Layouts follow XNU cs_blobs.h and LLD's MachO/CodeSignatureSection.
import { readFileSync } from "node:fs";
import { sha256 } from "../core/runtime";
import type { Arch } from "../core/platform";

function requireFormat(condition: unknown, detail: string): asserts condition {
  if (!condition) throw new Error("Invalid or unsupported Mach-O signature. " + detail);
}

function cpu(type: number): Arch {
  if (type === 0x01000007) return "x86_64";
  if (type === 0x0100000c) return "arm64";
  throw new Error("Expected a 64-bit Intel or ARM Mach-O executable");
}

export type IOSPlatform = "ios" | "ios-simulator";

export type BundleSeal = {
  identifier: string;
  info: Buffer;
  resources: Buffer;
  framework?: "App" | "FlutterMacOS";
  mobile?: IOSPlatform;
};

// The release engine retains its hardened runtime flag, SDK version and
// 0x20500 CodeDirectory when ad hoc signed. Never relax the app's format.
function headerSize(bundle?: BundleSeal) {
  return bundle?.framework === "FlutterMacOS" ? 96 : 88;
}

// Our rcodesign builds have exactly three blobs. The requirements set is
// empty, and an ad hoc signature has no CMS certificate chain. All three
// negative slots preceding the page hashes must match the actual bytes.
function directory(signature: Buffer, bundle?: BundleSeal) {
  const size = signature.readUInt32BE(4);
  const start = signature.readUInt32BE(16);
  requireFormat(signature.readUInt32BE(0) === 0xfade0cc0 && signature.readUInt32BE(12) === 0 &&
    size <= signature.length && start + 88 <= size && !signature.subarray(size).some(Boolean),
  "Malformed embedded signature");
  if (!bundle) {
    requireFormat(signature.readUInt32BE(8) === 1 && size === signature.length && start === 24 &&
      signature.readUInt32BE(20) === 0, "Expected one linker CodeDirectory");
    return signature.subarray(start);
  }
  const requirements = signature.readUInt32BE(24);
  const cms = signature.readUInt32BE(32);
  requireFormat(signature.readUInt32BE(8) === 3 && start === 36 && signature.readUInt32BE(20) === 2 &&
    signature.readUInt32BE(28) === 0x10000 && requirements >= start + 88 && cms === requirements + 12 &&
    cms + 8 === size && signature.toString("hex", requirements, cms) === "fade0c010000000c00000000" &&
    signature.toString("hex", cms, size) === "fade0b0100000008", "Unexpected ad hoc bundle signature");
  const cd = signature.subarray(start, requirements);
  const hashes = cd.readUInt32BE(16);
  const name = Buffer.from(bundle.identifier + "\0");
  const header = headerSize(bundle);
  requireFormat(hashes === header + name.length + 3 * 32 && hashes <= cd.length &&
    cd.subarray(header, hashes - 3 * 32).equals(name), "Bundle identifier mismatch");
  const slots = [bundle.info, signature.subarray(requirements, cms), bundle.resources];
  for (const [i, bytes] of slots.entries()) {
    const end = hashes - i * 32;
    requireFormat(cd.toString("hex", end - 32, end) === sha256(bytes), "Bundle slot " + (i + 1) + " hash mismatch");
  }
  return cd;
}

function verifySlice(data: Buffer, bundle?: BundleSeal) {
  requireFormat(data.length >= 32 && data.readUInt32LE(0) === 0xfeedfacf &&
    data.readUInt32LE(12) === (bundle?.framework ? 6 : 2), "Unexpected Mach-O file type");
  const arch = cpu(data.readUInt32LE(4));
  const count = data.readUInt32LE(16);
  const end = 32 + data.readUInt32LE(20);
  requireFormat(end <= data.length, "Load commands out of bounds");
  let offset = 32;
  let blob = 0;
  let length = 0;
  let platform = 0;
  let minOS = 0;
  let main = false;
  for (let i = 0; i < count; i++) {
    requireFormat(offset + 8 <= end, "Truncated command");
    const command = data.readUInt32LE(offset);
    const size = data.readUInt32LE(offset + 4);
    requireFormat(size >= 8 && size % 8 === 0 && offset + size <= end, "Bad command size");
    if (command === 0x32) { // LC_BUILD_VERSION
      requireFormat(!platform && size >= 24 && data.readUInt32LE(offset + 8) !== 0 &&
        size === 24 + 8 * data.readUInt32LE(offset + 20), "Invalid build version");
      platform = data.readUInt32LE(offset + 8);
      minOS = data.readUInt32LE(offset + 12);
    } else if (command === 0x80000028) { // LC_MAIN
      requireFormat(!main && size === 24, "Invalid entry point command");
      main = true;
    } else if (command === 0x1d) { // LC_CODE_SIGNATURE
      requireFormat(!blob && size === 16, "Multiple or malformed signature commands");
      blob = data.readUInt32LE(offset + 8);
      length = data.readUInt32LE(offset + 12);
      requireFormat(blob >= end && length >= 20 + 88 && blob + length === data.length, "Invalid signature extent");
    }
    offset += size;
  }
  requireFormat(offset === end && blob, "No embedded signature");
  if (bundle?.mobile) {
    requireFormat(main && minOS === 0x000e0000 &&
      (bundle.mobile === "ios" ? platform === 2 && arch === "arm64" : platform === 7),
      "iOS bundle and executable target differ");
  } else if (bundle) requireFormat(platform === 1, "Expected a macOS bundle");
  const cd = directory(data.subarray(blob), bundle);
  const engine = bundle?.framework === "FlutterMacOS";
  requireFormat(cd.readUInt32BE(0) === 0xfade0c02 && cd.readUInt32BE(4) === cd.length &&
    cd.readUInt32BE(8) === (engine ? 0x20500 : 0x20400) && cd.readUInt32BE(12) === (engine ? 0x10002 : bundle ? 2 : 0x20002) &&
    (!engine || cd.readBigUInt64BE(88) === 0x001a020000000000n), "Expected an ad hoc CodeDirectory");
  const hashes = cd.readUInt32BE(16);
  const id = cd.readUInt32BE(20);
  const pages = cd.readUInt32BE(28);
  const pageSize = 4096;
  requireFormat(cd.readUInt32BE(24) === (bundle ? 3 : 0) && cd.readUInt32BE(32) === blob &&
    cd[36] === 32 && cd[37] === 2 && cd[39] === 12 && cd.readUInt32BE(44) === 0 &&
    cd.readUInt32BE(48) === 0 && cd.readBigUInt64BE(56) === 0n, "Unsupported hash layout");
  requireFormat(id === headerSize(bundle) && id < hashes && hashes + 32 * pages === cd.length &&
    cd.subarray(id, hashes).includes(0) && pages === Math.ceil(blob / pageSize), "Invalid code hash table");
  for (let i = 0; i < pages; i++) {
    const bytes = data.subarray(i * pageSize, Math.min((i + 1) * pageSize, blob));
    const expected = cd.toString("hex", hashes + 32 * i, hashes + 32 * (i + 1));
    requireFormat(sha256(bytes) === expected, "Page hash mismatch in " + arch + " page " + i);
  }
  return { arch, pages, pageSize, coveredBytes: blob, codeDirectorySha256: sha256(cd) };
}

export function verifyAdHoc(bytes: Buffer, bundle?: BundleSeal) {
  requireFormat(bytes.length >= 8, "Truncated header");
  const universal = bytes.readUInt32BE(0) === 0xcafebabe;
  if (!universal) return [verifySlice(bytes, bundle)];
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
    const slice = verifySlice(bytes.subarray(offset, offset + size), bundle);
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
  return { signature: "ad hoc (LLD)" as const, sha256: sha256(data), slices: verifyAdHoc(data) };
}
