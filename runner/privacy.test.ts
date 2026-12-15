import { expect, test } from "bun:test";
import { hostname, tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { diagnostic, forDisplay } from "./privacy";

test("diagnostics redact local identities and paths with spaces", () => {
  const file = join(tmpdir(), "private folder", "demo");
  expect(diagnostic('Cannot open "' + file + '" on ' + hostname())).toBe('Cannot open "[path]" on [local]');
  expect(diagnostic("input=file://" + file + "\nexit 2")).toBe("input=[path]\nexit 2");
  const account = process.env.USER || process.env.LOGNAME || userInfo().username;
  expect(diagnostic(account + "@" + hostname())).toBe("[local]@[local]");
});

test("reports keep useful names and leave the execution plan intact", () => {
  const file = join(tmpdir(), "private folder", "Example.app");
  const plan = { file, tools: [join(tmpdir(), "sample-tool")], error: "missing " + file };
  expect(forDisplay(plan)).toEqual({ file: "Example.app", tools: ["sample-tool"], error: "missing [path]" });
  expect(plan.file === file && plan.error === "missing " + file).toBe(true);
});

test("diagnostics preserve relative paths, Mach-O tokens, URLs and digests", () => {
  const message = "./files/name @loader_path/a @rpath/b https://example.org/doc " + "f".repeat(64);
  expect(diagnostic(message)).toBe(message);
});
