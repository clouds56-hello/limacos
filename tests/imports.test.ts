import { test } from "bun:test";
import { readFileSync } from "node:fs";
import { dirname, relative } from "node:path";
import { root } from "../tools/core/runtime";

// Follow executable imports only. Shared types can refer to their consumers
// without loading packaging, graphics or the guest builder at startup.
test("runner tooling has no circular runtime imports", () => {
  const ts = new Bun.Transpiler({ loader: "ts" });
  const js = new Bun.Transpiler({ loader: "js" });
  const visited = new Set<string>();
  const stack: string[] = [];

  function visit(file: string) {
    if (visited.has(file)) return;
    const cycle = stack.indexOf(file);
    if (cycle !== -1) {
      const chain = [...stack.slice(cycle), file].map(path => relative(root, path));
      throw new Error("Circular import in " + chain.join(" -> "));
    }
    stack.push(file);
    const code = ts.transformSync(readFileSync(file, "utf8"));
    for (const entry of js.scanImports(code)) {
      if (entry.path.startsWith(".")) visit(Bun.resolveSync(entry.path, dirname(file)));
    }
    stack.pop();
    visited.add(file);
  }

  for (const file of new Bun.Glob("tools/**/*.ts").scanSync({ cwd: root, absolute: true })) {
    if (!file.endsWith(".test.ts")) visit(file);
  }
});
