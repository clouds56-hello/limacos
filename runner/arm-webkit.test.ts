import { expect, test } from "bun:test";
import { translateThreadReads, webLibraries } from "./arm-webkit";

function words(...values: number[]) {
  const data = Buffer.alloc(values.length * 4);
  values.forEach((value, i) => data.writeUInt32LE(value, i * 4));
  return data;
}

test("the private WebKit translation preserves the ARM64 destination register and surrounding code", () => {
  // The first sequence is the instruction pair in WTF::Thread::mayBeGCThread.
  const input = words(0x910043fd, 0xd53bd073, 0x927df273, 0xf9417260, 0xd53bd060, 0x927df000);
  translateThreadReads(input, 2);
  expect(input).toEqual(words(0x910043fd, 0xd53bd053, 0xf940c673, 0xf9417260, 0xd53bd040, 0xf940c400));
  for (const lib of webLibraries) {
    expect(lib.source).toMatch(/^[a-f0-9]{64}$/);
    expect(lib.result).toMatch(/^[a-f0-9]{64}$/);
    expect(lib.reads).toBeGreaterThan(0);
    expect(lib.path.startsWith("arm64/libexec/darling/System/Library/Frameworks/")).toBe(true);
  }
});

test("unexpected thread instruction pairs or counts fail the pinned profile", () => {
  expect(() => translateThreadReads(words(0xd53bd073), 1)).toThrow("thread read");
  expect(() => translateThreadReads(words(0xd53bd073, 0x927df263), 1)).toThrow("thread read");
  expect(() => translateThreadReads(words(0xd53bd07f, 0x927df3ff), 1)).toThrow("thread read");
  expect(() => translateThreadReads(words(0xd53bd073, 0x927df273), 2)).toThrow("number");
  expect(() => translateThreadReads(words(0xd53bd053, 0xf940c673), 1)).toThrow("number");
});
