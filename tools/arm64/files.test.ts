import { expect, test } from "bun:test";
import { main } from "../../mac";
import { checkCollectedNames } from "./files";
import { validateRun } from "../packaging/stage";
import type { Plan } from "../profiles/plan";

test("the guest output manifest has unambiguous bounded relative names", () => {
  checkCollectedNames(["out/一 行", "results.zip", "a".repeat(254)]);
  for (const name of ["", "/", "/absolute", "x/", ".", "..", "x/..", "a//b", "./x", "D:/x", "x\\y",
    "a\nb", "x\r", "x\0", "a\t", "a".repeat(255), "界".repeat(85)]) {
    expect(() => checkCollectedNames([name])).toThrow("relative");
  }
  for (const names of [["a", "a"], ["a", "a/b"], ["a/b", "a"]]) {
    expect(() => checkCollectedNames(names)).toThrow("Conflicting");
  }
  expect(() => checkCollectedNames(Array.from({ length: 33 }, (_, i) => "out" + i))).toThrow("32");
});

test("file transfer flags never start a native, desktop or Metal job", async () => {
  for (const plan of [{}, { vm: "linux-arm64", viewer: "App" }, { vm: "linux-arm64", metal: true }]) {
    expect(() => validateRun(plan as Plan, [], { input: "files" })).toThrow("ARM64 CLI");
  }
  const vm = { vm: "linux-arm64" } as Plan;
  for (const files of [{ collect: ["a"] }, { artifacts: "out" }, { artifacts: "", collect: ["a"] }]) {
    expect(() => validateRun(vm, [], files)).toThrow("--artifacts");
  }
  expect(() => validateRun(vm, [], { collect: ["../a"], artifacts: "out" })).toThrow("relative");
  await expect(main(["test", "--input", "dir"])).rejects.toThrow("for run");
  await expect(main(["plan", "--collect", "file"])).rejects.toThrow("for run");
});
