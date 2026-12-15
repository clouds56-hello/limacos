import { expect, test } from "bun:test";
import { verifyAdHoc } from "./signature";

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
