import { expect, test } from "bun:test";
import { orderedMatches } from "./checks";
import { matchCommand } from "../registry";

test("macOS ripgrep routing is tied to both the known executable and the CPU", () => {
  const arm64 = "de3a7aa933fb5f2ddfcbf6043b4276fe59d0df08bc91d9003e64050e834e4b24";
  const intel = "dabb6baa856f1c84690d87485618f536d13412fab097057390cce46988832cb4";
  expect(matchCommand(arm64, "arm64")?.name).toBe("ripgrep");
  expect(matchCommand(intel, "x86_64")?.name).toBe("ripgrep");
  expect(matchCommand(arm64, "x86_64")).toBeUndefined();
  expect(matchCommand(intel, "arm64")).toBeUndefined();
  expect(matchCommand(undefined, "arm64")).toBeUndefined();
});

test("the search comparison ignores only line order", () => {
  const first = "a file:2:第二 needle\n";
  const second = "b:1:needle\n";
  const matches = orderedMatches(Buffer.from(second + first + second));
  expect(matches).toEqual(Buffer.from(first + second + second));
  expect(matches).not.toEqual(orderedMatches(Buffer.from(first + second)));
  expect(orderedMatches(Buffer.alloc(0))).toEqual(Buffer.alloc(0));
  expect(() => orderedMatches(Buffer.from("partial"))).toThrow("complete");
  expect(() => orderedMatches(Buffer.from([255, 10]))).toThrow("UTF-8");
});
