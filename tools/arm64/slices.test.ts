import { expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { runtimeSlice, stageRuntimeSlices } from "./slices";
import { temporary } from "../core/process";

function universal() {
  const data = Buffer.alloc(8192);
  const types = [0x01000007, 0x0100000c];
  data.writeUInt32BE(0xcafebabe);
  data.writeUInt32BE(2, 4);
  for (const [index, cpu] of types.entries()) {
    const entry = 8 + index * 20;
    const start = (index + 1) * 2048;
    data.writeUInt32BE(cpu, entry);
    data.writeUInt32BE(start, entry + 8);
    data.writeUInt32BE(2048, entry + 12);
    data.writeUInt32BE(11, entry + 16);
    data.writeUInt32LE(0xfeedfacf, start);
    data.writeUInt32LE(cpu, start + 4);
    data.fill(17 + index, start + 32, start + 2048);
  }
  return data;
}

test("only an unambiguous matching ARM64 Mach-O slice is staged", () => {
  const data = universal();
  expect(runtimeSlice(data)).toEqual(data.subarray(4096, 6144));
  expect(runtimeSlice(data.subarray(4096, 6144))).toBeUndefined();
  expect(runtimeSlice(data.subarray(0, 6000))).toBeUndefined();
  for (const [index, word] of [[0, 0], [4, 1], [4, 40], [16, 0], [20, 4096], [28, 0x01000007],
    [32, 2], [36, 4097], [40, 0], [44, 32], [4096, 0], [4100, 0], [4104, 2]]) {
    const bad = Buffer.from(data);
    bad.writeUInt32BE(word, index);
    expect(runtimeSlice(bad)).toBeUndefined();
  }
});

test("staging leaves source files, links, other data and executable modes intact", () => {
  temporary(dir => {
    const input = join(dir, "source");
    const stage = join(dir, "stage");
    mkdirSync(join(input, "arm64"), { recursive: true });
    const file = join(input, "arm64", "library");
    const data = universal();
    writeFileSync(file, data, { mode: 0o755 });
    writeFileSync(join(input, "arm64", "other"), "unmodified");
    symlinkSync("library", join(input, "arm64", "link"));
    const list = ["arm64", "arm64/library", "arm64/other", "arm64/link", ""].join("\0");
    const split = stageRuntimeSlices(input, stage, Buffer.from(list));
    expect(split.originals.toString()).toBe(list.replace("arm64/library\0", ""));
    expect(split.copies.toString()).toBe("arm64/library\0");
    expect(readFileSync(file)).toEqual(data);
    const output = join(stage, "arm64", "library");
    expect(statSync(output).mode).toBe(statSync(file).mode);
    expect(readFileSync(output)).toEqual(data.subarray(4096, 6144));
    expect(existsSync(join(stage, "arm64", "link"))).toBe(false);
    expect(() => stageRuntimeSlices(input, stage, Buffer.from("arm64/../file\0"))).toThrow("path");
    expect(() => stageRuntimeSlices(input, stage, Buffer.from("arm64"))).toThrow("UTF-8");
  });
});
