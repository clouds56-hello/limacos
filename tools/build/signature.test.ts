import { expect, test } from "bun:test";
import { verifyAdHoc, verifyStandalone } from "./signature";

// Two pages including a short final page and a single LLD CodeDirectory.
function executable(cpu = 0x0100000c) {
  const code = 4112;
  const directory = 96 + 64;
  const size = 24 + directory;
  const bytes = Buffer.alloc(code + size);
  for (const [index, number] of [0xfeedfacf, cpu, 0, 2, 1, 16, 0, 0, 0x1d, 16, code, size].entries()) {
    bytes.writeUInt32LE(number, index * 4);
  }
  for (const [index, number] of [0xfade0cc0, size, 1, 0, 24, 0].entries()) {
    bytes.writeUInt32BE(number, code + index * 4);
  }
  const blob = bytes.subarray(code + 24);
  for (const [index, number] of [0xfade0c02, directory, 0x20400, 0x20002, 96, 88, 0, 2, code].entries()) {
    blob.writeUInt32BE(number, index * 4);
  }
  blob.set([32, 2, 0, 12], 36);
  blob.write("demo", 88);
  for (const [i, page] of [bytes.subarray(0, 4096), bytes.subarray(4096, code)].entries()) {
    blob.set(new Bun.CryptoHasher("sha256").update(page).digest(), 96 + i * 32);
  }
  return bytes;
}

// A thin macOS image with one complete and one partial page. The standalone
// rcodesign form has no Info.plist, an empty requirements set and no CMS.
function standalone(linker = false, dylib = false, legacy = false) {
  const code = 4112, start = linker ? 20 : 36;
  const name = Buffer.from("tool\0");
  const hashes = 88 + name.length + (linker ? 0 : 64);
  const directory = hashes + 64;
  const requirements = start + directory;
  const size = requirements + (linker ? 0 : 20);
  const bytes = Buffer.alloc(code + size + 8);
  const commands = [
    ...(legacy ? [0x24, 16, 0xa0f00, 0xb0000] : [0x32, 24, 1, 0xb0000, 0xb0000, 0]),
    ...(dylib ? [] : [0x80000028, 24, 128, 0, 0, 0]),
    0x1d, 16, code, size + 8,
  ];
  const header = [0xfeedfacf, 0x0100000c, 0, dylib ? 6 : 2, dylib ? 2 : 3, commands.length * 4, 0, 0];
  [...header, ...commands].forEach((n, i) => bytes.writeUInt32LE(n, i * 4));
  const sig = bytes.subarray(code);
  const table = [0xfade0cc0, size, linker ? 1 : 3, 0, start];
  if (!linker) table.push(2, requirements, 0x10000, requirements + 12);
  table.forEach((n, i) => sig.writeUInt32BE(n, i * 4));
  const cd = sig.subarray(start, requirements);
  [0xfade0c02, directory, 0x20400, linker ? 0x20002 : 2, hashes, 88, linker ? 0 : 2, 2, code]
    .forEach((n, i) => cd.writeUInt32BE(n, i * 4));
  cd.set([32, 2, 0, 12], 36);
  cd.writeBigUInt64BE(dylib ? 0n : 1n, 80);
  cd.set(name, 88);
  const digest = (data: Buffer) => new Bun.CryptoHasher("sha256").update(data).digest();
  if (!linker) {
    const set = Buffer.from("fade0c010000000c00000000", "hex");
    sig.set(set, requirements);
    sig.set(Buffer.from("fade0b0100000008", "hex"), requirements + 12);
    cd.set(digest(set), hashes - 64);
  }
  cd.set(digest(bytes.subarray(0, 4096)), hashes);
  cd.set(digest(bytes.subarray(4096, code)), hashes + 32);
  return { bytes, cd: code + start, hashes: code + start + hashes, requirements: code + requirements };
}

test("read-only inspection accepts signed standalone images without broadening the builder's checks", () => {
  for (const { bytes } of [standalone(), standalone(false, true), standalone(false, false, true)]) {
    const report = verifyStandalone(bytes);
    expect(report.signature).toBe("ad hoc (standalone rcodesign)");
    expect(report.slices[0]).toMatchObject({ arch: "arm64", pages: 2, coveredBytes: 4112 });
    expect(() => verifyAdHoc(bytes)).toThrow();
  }
  const linker = standalone(true);
  expect(verifyStandalone(linker.bytes).signature).toBe("ad hoc (linker)");
  expect(() => verifyAdHoc(linker.bytes)).toThrow();
  expect(verifyStandalone(executable()).signature).toBe("ad hoc (LLD)");
  expect(verifyStandalone(universal()).slices).toHaveLength(2);
  expect(() => verifyStandalone(standalone(true, true).bytes)).toThrow("library");
  const unsigned = executable().subarray(0, 32);
  unsigned.fill(0, 16, 24);
  expect(() => verifyStandalone(unsigned)).toThrow("Unsigned Mach-O");
});

test("standalone checks reject corrupt slots, changed pages, invalid flags and nonzero padding", () => {
  const { bytes, cd, hashes, requirements } = standalone();
  for (const at of [512, 4096, 4111, hashes, hashes + 63]) {
    const changed = Buffer.from(bytes);
    changed[at] ^= 1;
    expect(() => verifyStandalone(changed)).toThrow("Page hash mismatch");
  }
  for (const at of [40, 4112 + 20, cd + 15, cd + 27, cd + 87, cd + 92, hashes - 64, hashes - 1,
    requirements + 11, requirements + 19, bytes.length - 1]) {
    const changed = Buffer.from(bytes);
    changed[at] ^= 1;
    expect(() => verifyStandalone(changed)).toThrow();
  }
  const linker = standalone(true);
  linker.bytes[linker.hashes - 1] = 1;
  expect(() => verifyStandalone(linker.bytes)).toThrow("linker identifier");
});

function universal() {
  const intel = executable(0x01000007);
  const arm = executable();
  const bytes = Buffer.alloc(16384 + arm.length);
  const header = [0xcafebabe, 2, 0x01000007, 0, 4096, intel.length, 12, 0x0100000c, 0, 16384, arm.length, 14];
  header.forEach((number, index) => bytes.writeUInt32BE(number, index * 4));
  bytes.set(intel, 4096);
  bytes.set(arm, 16384);
  return bytes;
}

test("ad hoc validation checks both complete and partial pages for both CPUs", () => {
  const thin = verifyAdHoc(executable());
  expect(thin[0]).toMatchObject({ arch: "arm64", pages: 2, coveredBytes: 4112 });
  expect(verifyAdHoc(universal()).map(slice => slice.arch)).toEqual(["x86_64", "arm64"]);
  for (const position of [512, 4096, 4111, executable().length - 1]) {
    const changed = executable();
    changed[position] ^= 1;
    expect(() => verifyAdHoc(changed)).toThrow("Page hash mismatch");
  }
  for (const offset of [4096, 16384]) {
    const changed = universal();
    changed[offset + 400] ^= 1;
    expect(() => verifyAdHoc(changed)).toThrow("Page hash mismatch");
  }
});

test("truncated, overlapping, wrong-CPU and unsupported signatures are rejected", () => {
  for (const position of [0, 12, 16, 20, 32, 36, 40, 44, 4112, 4112 + 8, 4112 + 16,
    4112 + 24, 4112 + 24 + 12, 4112 + 24 + 16, 4112 + 24 + 28, 4112 + 24 + 37]) {
    const changed = executable();
    changed[position] ^= 1;
    expect(() => verifyAdHoc(changed)).toThrow();
  }
  for (const [offset, value] of [[4, 0], [36, 4096], [40, 12], [28, 0x01000007], [44, 40]]) {
    const changed = universal();
    changed.writeUInt32BE(value, offset);
    expect(() => verifyAdHoc(changed)).toThrow();
  }
  for (const length of [0, 31, 32, 48, 4112, 4112 + 88, executable().length - 1]) {
    expect(() => verifyAdHoc(executable().subarray(0, length))).toThrow();
  }
});
