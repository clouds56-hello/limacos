import { expect, test } from "bun:test";
import { decodeGuest, sessionArgs } from "./guest";

const sample = [
  "boot messages",
  "MR1 MACHINE 0 6 61726d36340a",
  "MR1 CASE 0 1 0",
  "MR1 STDOUT 0 0 ",
  "MR1 STDERR 0 4 74657374",
  "MR1 FILE 0 5 ff000a0d00",
  "MR1 END 0",
  "power down",
].join("\r\n");

test("ARM64 console frames preserve status, empty streams and arbitrary resource bytes", () => {
  const result = decodeGuest(sample, 1, 1);
  expect(result.cases).toEqual([{ status: 1, count: 0, stdout: Buffer.alloc(0), stderr: Buffer.from("test") }]);
  expect(result.files).toEqual([Buffer.from([255, 0, 10, 13, 0])]);
});

test("only a failed individual guest command can omit its explicitly requested files", () => {
  const skipped = sample.replace("MR1 FILE 0 5 ff000a0d00", "MR1 SKIP FILES");
  const result = decodeGuest(skipped, 1, 2);
  expect(result.cases[0].status).toBe(1);
  expect(result.cases[0].stderr.toString()).toBe("test");
  expect(result.files).toEqual([]);
  expect(() => decodeGuest(skipped.replace("CASE 0 1", "CASE 0 0"), 1, 1)).toThrow();
  expect(() => decodeGuest(skipped, 1, 0)).toThrow();
  expect(() => decodeGuest(skipped.replace("SKIP FILES", "OUTPUT ERROR"), 1, 1)).toThrow("64 KiB");
});

test("incomplete or repeated guest results and wrong architectures fail closed", () => {
  for (const invalid of [
    sample.replace("END 0", "END 1"), sample.replace("END 0", "shutdown"),
    sample.replace("61726d36340a", "7838365f3634"), sample.replace("ff000a0d00", "ff000a"),
    sample.replace("FILE 0", "FILE 1"), sample.replace("FILE 0 5", "FILE 0 0"),
    sample.replace("STDERR", "STDOUT"), sample.replace("CASE 0 1", "CASE 0 256"),
    sample.replace("74657374", "7465737z"), sample + "\n" + sample,
  ]) expect(() => decodeGuest(invalid, 1, 1)).toThrow();
  expect(() => decodeGuest(sample, 2, 1)).toThrow();
  expect(() => decodeGuest(sample, 1, 2)).toThrow();
  expect(() => decodeGuest(sample, 0, 0)).toThrow();
  expect(() => decodeGuest("MR1 TIMEOUT\n" + sample, 1, 1)).toThrow("timed out");
  expect(() => decodeGuest("MR1 ERROR 0 4 74657374\nMR1 END 1", 1, 1)).toThrow("test");
  expect(() => decodeGuest("MR1 DESKTOP 1 4 74657374\nMR1 END 1", 2, 14)).toThrow("desktop worker failed. test");
});

test("only the interactive Chromium guest requests extra time for shutdown", () => {
  expect(sessionArgs("New Tab", "chromium")).toEqual(["live", "New Tab", "--chromium"]);
  expect(sessionArgs("New Tab", "window")).toEqual(["live", "New Tab"]);
  expect(sessionArgs("Visual Studio Code", "vscode")).toEqual(["live", "Visual Studio Code"]);
});
