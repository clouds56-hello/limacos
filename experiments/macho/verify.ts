// Preserve the original native-only entry point for existing experiment users.
// The repository CLI defaults to a two-architecture test matrix.
import { main } from "../../mac";

const mode = process.argv[2] ?? "all";
if (process.argv.length > 3 || !["all", "hello", "aapt2", "cli", "window"].includes(mode)) {
  console.error("Expected all, cli, hello, aapt2 or window");
  process.exitCode = 2;
} else {
  process.exitCode = await main(["test", mode === "window" ? "counter" : mode, "--arch", "native"]);
}
