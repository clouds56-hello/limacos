import { expect, test } from "bun:test";
import { checkArchitectures, requestedArch, targetArchitectures } from "./architecture";
import { resolveTarget } from "./target";

test("project checks choose a runnable target and preserve explicit CPU requests", () => {
  expect(checkArchitectures("x86_64", false, {})).toEqual(["x86_64"]);
  expect(checkArchitectures("x86_64", true, {})).toEqual(["arm64"]);
  expect(checkArchitectures("x86_64", true, { arch: "auto" })).toEqual(["arm64"]);
  expect(checkArchitectures("x86_64", false, { vm: true })).toEqual(["arm64"]);
  expect(checkArchitectures("x86_64", false, { arch: "both" })).toEqual(["arm64", "x86_64"]);
  expect(checkArchitectures("arm64", false, {})).toEqual(["arm64"]);
  expect(checkArchitectures("arm64", true, {})).toEqual(["arm64"]);
  expect(() => checkArchitectures("arm64", false, { arch: "both" })).toThrow("translator");
  expect(() => checkArchitectures("x86_64", true, { arch: "native" })).toThrow("ARM64 device");
  expect(() => checkArchitectures("x86_64", false, { arch: "x86_64", vm: true })).toThrow("--vm");
});

test("prepared builds narrow probe defaults while explicit CPU requests survive", async () => {
  const target = await resolveTarget("aapt2");
  const intel = { host: "x86_64", mode: "test" } as const;
  const armOnly = { ...intel, builds: { arm64: { runner: "arm" } } };
  expect(targetArchitectures(target, intel)).toEqual(["arm64", "x86_64"]);
  expect(targetArchitectures(target, { ...intel, recipe: true })).toEqual(["x86_64"]);
  expect(targetArchitectures(target, armOnly)).toEqual(["arm64"]);
  expect(targetArchitectures(target, { ...armOnly, requested: "both" })).toEqual(["arm64", "x86_64"]);
  expect(targetArchitectures(target, { ...armOnly, requested: "x86_64" })).toEqual(["x86_64"]);
  expect(targetArchitectures(target, { ...armOnly, runtime: "darling" })).toEqual(["x86_64"]);
  expect(targetArchitectures(target, { ...armOnly, mode: "deps" })).toEqual(["x86_64"]);
  expect(targetArchitectures({ ...target, file: "custom" }, armOnly)).toEqual(["x86_64"]);
});

test("the Intel-only suite is skipped only in group runs", async () => {
  const target = await resolveTarget("hello");
  const arm = { host: "arm64", mode: "test", requested: "arm64" } as const;
  expect(targetArchitectures(target, arm)).toEqual(["arm64"]);
  expect(targetArchitectures(target, { ...arm, group: true })).toEqual([]);
  expect(targetArchitectures(target, { ...arm, group: true, requested: "both" })).toEqual(["x86_64"]);
});

test("an explicit VM needs an Intel host, Darling and an ARM64 target", () => {
  expect(requestedArch("x86_64", "darling", undefined, true)).toBe("arm64");
  expect(requestedArch("x86_64", "darling", "both", true)).toBe("both");
  expect(requestedArch("arm64", "darling")).toBeUndefined();
  expect(() => requestedArch("arm64", "darling", undefined, true)).toThrow("--vm");
  expect(() => requestedArch("x86_64", "probe", "both", true)).toThrow("--vm");
  expect(() => requestedArch("x86_64", "darling", "native", true)).toThrow("--vm");
});
