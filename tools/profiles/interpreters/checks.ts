import { strict as assert } from "node:assert";
import { copyFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Arch } from "../../core/platform";
import { temporary, type Evidence } from "../../core/process";
import { root, sha256 } from "../../core/runtime";
import type { Run } from "../types";
import { pythonExtensions, releases, type Interpreter } from "./releases";

export const totals = JSON.stringify([["café", 4], ["pear", 10], ["茶", 8]]);
const input = "orders 茶.json";
const output = "daily totals.z";

export function readTotals(name: Interpreter, file: string) {
  return name === "python" ? ["-I", "-c",
    "import sys,zlib,pathlib; print(zlib.decompress(pathlib.Path(sys.argv[1]).read_bytes()).decode())", file]
    : ["-e", "console.log(require('node:zlib').inflateSync(require('node:fs').readFileSync(process.argv[1])).toString())", file];
}

export function verifyInterpreter(name: Interpreter, arch: Arch, run: Run, report: Evidence, artifacts?: string) {
  const python = name === "python";
  const version = (python ? "Python " : "v") + releases[name].version;
  const cpu = !python && arch === "x86_64" ? "x64" : arch;
  const script = python ? "totals.py" : "totals.mjs";
  const identity = python ? ["-I", "-c", [
    "import importlib,os,ssl,sys",
    "for module in " + JSON.stringify(pythonExtensions) + ":",
    "  importlib.import_module(module)",
    "print(sys.platform, os.uname().machine)",
  ].join("\n")] : ["-p", "process.platform + ' ' + process.arch"];
  const fail = python ? ["-c", 'import sys; print("stopped", file=sys.stderr); sys.exit(23)']
    : ["-e", 'console.error("stopped"); process.exitCode = 23'];

  temporary(dir => {
    const examples = join(root, "examples/interpreters");
    copyFileSync(join(examples, "orders.json"), join(dir, input));
    copyFileSync(join(examples, script), join(dir, script));
    if (!python) copyFileSync(join(examples, "aggregate.cjs"), join(dir, "aggregate.cjs"));
    const cases = [
      ["--version"], identity,
      [...(python ? [] : ["--no-warnings"]), script, input, output],
      readTotals(name, output), fail,
    ];
    if (python) cases.push(["-m", "pip", "--version"]);
    const results = run(dir, cases);
    assert.equal(results.length, cases.length, "Missing interpreter test results");
    for (const [i, result] of results.entries()) {
      assert.equal(result.status, i === 4 ? 23 : 0, name + " case " + (i + 1) + " failed. " + result.stderr.toString().slice(-512));
      assert.equal(result.stderr.toString(), i === 4 ? "stopped\n" : "");
    }
    assert.equal(results[0].stdout.toString(), version + "\n");
    assert.equal(results[1].stdout.toString(), "darwin " + cpu + "\n");
    assert.equal(results[2].stdout.toString(), sha256(totals) + "\n");
    const bytes = results[3].stdout;
    assert.ok(bytes.equals(Buffer.from(totals + "\n")), "Wrong decompressed UTF-8 report");
    assert.equal(results[4].stdout.length, 0);
    if (python) assert.ok(/^pip [\d.]+ from .+ \(python 3\.14\)\n$/.test(results[5].stdout.toString()), "Missing bundled pip");
    report.checks.push(
      version + " on Darwin " + cpu,
      python ? "Imported all " + pythonExtensions.length + " packaged extensions, SSL and pip"
        : "Ran an ES module and a CommonJS worker",
      "Aggregated UTF-8 orders with SQLite, compressed the report and verified its SHA-256",
      "Read the file in a second process and preserved stderr and exit status 23",
    );
    report.outputs["totals.json"] = sha256(bytes);
    if (artifacts) writeFileSync(join(artifacts, "totals.json"), bytes);
  });
}
