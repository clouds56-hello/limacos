import { strict as assert } from "node:assert";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Arch } from "../../core/platform";
import { capture, temporary, type Evidence } from "../../core/process";
import { sha256 } from "../../core/runtime";
import { verifyHash } from "../../setup/download";
import type { Run } from "../types";
import { builds, release, ripgrepPath } from "./release";

function fixture(directory: string) {
  const corpus = join(directory, "corpus");
  for (const name of ["first", "second"]) mkdirSync(join(corpus, name), { recursive: true });
  for (const [file, text] of Object.entries({
    ".ignore": "skip.txt\n", "skip.txt": "skip needle\n", ".hidden.txt": "hidden needle\n",
    "first/text.txt": "word\nneedle in a haystack\n",
    "second/notes file.txt": "第二 needle\nneedle\n", "pass.txt": "no match\n",
  })) writeFileSync(join(corpus, file), text);
}

const steps = [
  { name: "version", args: ["--version"], exit: 0, hits: 0 },
  { name: "single", args: ["--threads", "1", "-n", "needle", "corpus"], exit: 0, hits: 3 },
  { name: "parallel", args: ["--threads", "4", "-n", "needle", "corpus"], exit: 0, hits: 3 },
  { name: "hidden", args: ["--threads", "4", "-n", "--hidden", "--no-ignore", "needle", "corpus"], exit: 0, hits: 5 },
  { name: "no-match", args: ["--threads", "4", "-n", "absent", "corpus"], exit: 1, hits: 0 },
  { name: "missing", args: ["--threads", "2", "-n", "needle", "missing.txt"], exit: 2, hits: 0 },
  { name: "pcre2", args: ["--pcre2", "-n", "needle(?= in)", "corpus"], exit: 0, hits: 1 },
];

// Parallel traversal may visit directories in different orders. Compare all
// complete match lines, including duplicate lines, with no other normalization.
export function orderedMatches(output: Buffer) {
  if (!output.length) return output;
  assert.equal(output.at(-1), 10, "Expected a complete match line");
  const lines = output.toString("utf8").slice(0, -1).split("\n");
  assert.ok(Buffer.from(lines.join("\n") + "\n").equals(output), "Invalid UTF-8 output");
  return Buffer.from(lines.sort().join("\n") + "\n");
}

export function verifyRipgrep(host: Arch, run: Run, report: Evidence, artifacts?: string) {
  const reference = ripgrepPath("linux", host);
  verifyHash(reference, builds.linux[host].executable);
  report.reference = "Linux " + host + " ripgrep " + release;
  temporary(dir => {
    const linux = join(dir, "linux");
    const mac = join(dir, "mac");
    fixture(linux);
    fixture(mac);
    const actual = run(mac, steps.map(s => s.args));
    assert.equal(actual.length, steps.length);
    for (const [index, step] of steps.entries()) {
      const result = actual[index];
      const expected = capture([reference, ...step.args], linux, { HOME: dir, PATH: process.env.PATH, LC_ALL: "C" });
      assert.equal(expected.status, step.exit, "Unexpected Linux ripgrep status");
      assert.equal(result.status, step.exit, "Unexpected macOS ripgrep status. " + result.stderr.toString().slice(-512));
      assert.deepEqual(result.stderr, expected.stderr, "Different stderr for " + step.name);
      if (step.name === "version") {
        const version = result.stdout.toString();
        assert.equal(version.split("\n")[0], expected.stdout.toString().split("\n")[0]);
        assert.match(version, /^features:\+pcre2$/m);
        report.trace = version.trim();
        report.checks.push(version.split("\n")[0] + " with PCRE2");
        continue;
      }
      const output = orderedMatches(result.stdout);
      assert.deepEqual(output, orderedMatches(expected.stdout), "Different matches for " + step.name);
      assert.equal(output.toString().split("\n").length - 1, step.hits);
      // Only verified, deterministic match lines enter the cross-CPU digest.
      if (output.length) {
        const name = step.name + ".txt";
        report.outputs[name] = sha256(output);
        if (artifacts) writeFileSync(join(artifacts, name), output);
      }
      report.checks.push("rg " + step.args.join(" ") + " (exit " + step.exit + ", " + step.hits + " matches)");
    }
    assert.equal(report.outputs["single.txt"], report.outputs["parallel.txt"]);
  });
}
