import { expect, test } from "bun:test";
import { isRipgrep, orderedMatches } from "./ripgrep";

test("macOS ripgrep routing is tied to both the known executable and the CPU", () => {
  const arm64 = "de3a7aa933fb5f2ddfcbf6043b4276fe59d0df08bc91d9003e64050e834e4b24";
  const intel = "dabb6baa856f1c84690d87485618f536d13412fab097057390cce46988832cb4";
  expect(isRipgrep(arm64, "arm64")).toBe(true);
  expect(isRipgrep(intel, "x86_64")).toBe(true);
  expect(isRipgrep(arm64, "x86_64")).toBe(false);
  expect(isRipgrep(intel, "arm64")).toBe(false);
  expect(isRipgrep(undefined, "arm64")).toBe(false);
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
