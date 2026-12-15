import { parseArgs } from "node:util";

export function parse(argv: string[]) {
  const separator = argv.indexOf("--");
  const trailing = separator < 0 ? [] : argv.slice(separator + 1);
  const { positionals, values } = parseArgs({
    args: separator < 0 ? argv : argv.slice(0, separator), allowPositionals: true,
    options: {
      help: { type: "boolean", short: "h" }, json: { type: "boolean" },
      deps: { type: "boolean" }, system: { type: "string" }, "framework-path": { type: "string" },
      arch: { type: "string" }, runtime: { type: "string" }, recipe: { type: "string" },
      prefix: { type: "string" }, artifacts: { type: "string" },
      input: { type: "string" }, collect: { type: "string", multiple: true },
      from: { type: "string" }, vm: { type: "boolean" },
      bin: { type: "string" }, output: { type: "string" }, platform: { type: "string" },
      "bundle-id": { type: "string" }, resources: { type: "string" }, tauri: { type: "boolean" },
      "cli-only": { type: "boolean" }, flutter: { type: "boolean" },
    },
  });
  return { positionals, values, trailing, separator };
}

export type Options = ReturnType<typeof parse>["values"];
