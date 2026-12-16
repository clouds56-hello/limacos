import { strict as assert } from "node:assert";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { temporary, type capture, type Evidence } from "../core/process";
import { sha256 } from "../core/runtime";
import type { CliName } from "../setup/cli-bottles";

type Run = (cwd: string, cases: string[][]) => ReturnType<typeof capture>[];
type Output = string | ((stdout: string) => string);

function step(args: string[], stdout: Output = "", status = 0, diagnostic?: string) {
  return { args, stdout, status, diagnostic };
}

function failure(args: string[], diagnostic: string, status = 1) {
  return step(args, "", status, diagnostic);
}

function workflow(description: string, files: Record<string, string>, ...steps: ReturnType<typeof step>[]) {
  return { description, files, steps };
}

const missing = "missing.file";
const noFile = "No such file or directory";
const src = {
  "src/main.rs": '// Example\nfn main() {\n    println!("ok");\n}\n',
  "src/ignored.txt": "more\n",
  "src/.skip.rs": "// hidden\n",
};
const lua = { "sum.lua": "local n = 0\nfor x = 1, 8 do n = n + x end\nprint(n)\n", "bad.lua": "local answer =\n" };
const pair = { "a.txt": "first\nold\n", "b.txt": "first\nnew\n" };
const bat = ["--style=plain", "--color=never", "--paging=never"];
const lint = ["check", "--isolated", "--no-cache", "--select", "F401", "--output-format", "concise"];

function roundTrip(archive: string, encode: string[], error: string, status = 1, decode = "-dc") {
  const text = "aé ─ cli data\n".repeat(80);
  return workflow("Compressed a UTF-8 file and recovered every byte", { "sample.txt": text },
    step(encode), step([decode, archive], text), failure([decode, "sample.txt"], error, status));
}

// One working directory and one guest boot per tool. Later invocations can
// consume files produced by earlier ones without involving a Linux reference.
const workflows: Record<CliName, ReturnType<typeof workflow>> = {
  jq: workflow("Filtered JSON with a case-insensitive regular expression and summed the matches", {
    "rows.json": '[{"name":"Blue","n":7},{"name":"brown","n":2},{"name":"Amber","n":10}]\n',
    "bad.json": '{"n":\n',
  }, step(["-c", '[.[] | select(.name | test("^b"; "i")) | .n] | add', "rows.json"], "9\n"),
    failure([".", "bad.json"], "parse error", 5)),
  yq: workflow("Mapped a YAML sequence into JSON", {
    "values.yaml": "ports:\n  - 8000\n  - 9090\nname: demo\n", "bad.yaml": "ports: [\n",
  }, step(["-o=json", "-I=0", ".ports | map(. + 1)", "values.yaml"], "[8001,9091]\n"),
    failure([".", "bad.yaml"], "go-yaml load error")),
  sqlite3: workflow("Rolled back a delete, reopened the database and verified the count and sum", {},
    step(["-batch", "-bail", "demo.db",
      "CREATE TABLE item(n INTEGER); INSERT INTO item VALUES(5),(8); BEGIN; DELETE FROM item; ROLLBACK;"]),
    step(["-batch", "demo.db", "SELECT count(*),sum(n) FROM item;"], "2|13\n"),
    failure(["-batch", "demo.db", "SELECT * FROM missing;"], "no such table: missing")),
  xsv: workflow("Reordered CSV columns while preserving a quoted comma", { "rows.csv": 'name,n\n"one, two",2\nmore,3\n' },
    step(["select", "n,name", "rows.csv"], 'n,name\n2,"one, two"\n3,more\n'),
    failure(["select", "unknown", "rows.csv"], "does not exist as a named header")),
  sd: workflow("Swapped regular expression capture groups", { "example.txt": "a:23 b:42\n" },
    step(["-p", "(\\w+):(\\d+)", "$2=$1", "example.txt"], "23=a 42=b\n"),
    failure(["-p", "x", "y", missing], missing)),
  fd: workflow("Found the visible Rust file by extension", src,
    step(["--color", "never", "-j", "1", "-e", "rs", ".", "src"], "src/main.rs\n"),
    failure(["--color", "never", "["], "regex parse error")),
  tree: workflow("Listed visible files with relative paths", src,
    step(["-i", "-f", "--noreport", "src"], "src\nsrc/ignored.txt\nsrc/main.rs\n"),
    failure(["--definitely-unknown"], "Invalid argument")),
  hexyl: workflow("Rendered the expected four hexadecimal bytes", { bytes: "ABC!" },
    step(["--color", "never", "--border", "none", "--no-position", "--no-characters", "--panels", "1", "bytes"],
      "  41 42 43 21              \n"), failure([missing], noFile)),
  bat: workflow("Selected a UTF-8 line range without a pager", { "rows.txt": "first\n第二行\nthird\nfourth\n" },
    step([...bat, "--line-range=2:3", "rows.txt"], "第二行\nthird\n"), failure([...bat, missing], noFile)),
  lua: workflow("Executed a Lua loop and checked its sum", lua,
    step(["sum.lua"], "36\n"), failure(["bad.lua"], "unexpected symbol")),
  luac: workflow("Compiled Lua source and parsed the resulting bytecode", lua,
    step(["-o", "output.luac", "sum.lua"]), step(["-p", "output.luac"]), failure(["-p", "bad.lua"], "unexpected symbol")),
  shfmt: workflow("Formatted a shell conditional", { "script.sh": "if true;then echo ok;fi\n", "bad.sh": "if then\n" },
    step(["-i", "2", "script.sh"], "if true; then echo ok; fi\n"), failure(["bad.sh"], "bad.sh:1:1")),
  ninja: workflow("Built a file from a Ninja rule and verified the next build was up to date", {
    "build.ninja": "rule emit\n  command = printf hello > $out\nbuild hello.txt: emit\nbuild all: phony hello.txt\n",
  }, step(["-t", "commands", "all"], "printf hello > hello.txt\n"), step(["--quiet", "-j1", "all"]),
    step(["-n", "all"], "ninja: no work to do.\n"), failure(["-t", "commands", "absent"], "unknown target")),
  just: workflow("Evaluated a variable and ran a shell recipe", { justfile: "name := 'cli'\nhello:\n    echo {{name}}\n" },
    step(["--evaluate", "name"], "cli"),
    step(["--shell", "/bin/sh", "--shell-arg", "-c", "hello"], "cli\n", 0, "echo cli"),
    failure(["--show", "absent"], "does not contain recipe")),
  tokei: workflow("Counted Rust source and comment lines", { "src/main.rs": src["src/main.rs"] },
    step(["--output", "json", "src"], raw => {
      const { Rust, Total } = JSON.parse(raw);
      const counts = [Rust.code, Rust.comments, Total.code, Total.comments, Rust.reports[0].name];
      assert.deepEqual(counts, [3, 1, 3, 1, "src/main.rs"]);
      return JSON.stringify(counts);
    }), failure(["--unknown"], "unexpected argument", 2)),
  xxhsum: workflow("Matched the XXH64 digest of abc", { abc: "abc" },
    step(["-H1", "abc"], "44bc2cf5ad770999  abc\n"), failure([missing], noFile)),
  bzip2: roundTrip("sample.txt.bz2", ["-k", "sample.txt"], "not a bzip2 file", 2),
  xz: roundTrip("sample.txt.xz", ["-k", "-T1", "sample.txt"], "File format not recognized"),
  lzip: roundTrip("sample.txt.lz", ["-k", "sample.txt"], "Bad magic number", 2),
  lz4: roundTrip("sample.lz4", ["-q", "sample.txt", "sample.lz4"], "Unrecognized header", 44, "-qdc"),
  zstd: roundTrip("sample.zst", ["-q", "-T1", "sample.txt", "-o", "sample.zst"], "unsupported format", 1, "-qdc"),
  brotli: roundTrip("sample.br", ["-q", "1", "-o", "sample.br", "sample.txt"], "corrupt input"),
  gsed: workflow("Filtered lines and substituted numeric captures", { "rows.txt": "ID=31\nignore\nID=17\n" },
    step(["-nE", "s/^ID=([0-9]+)/#\\1/p", "rows.txt"], "#31\n#17\n"), failure(["-n", "p", missing], noFile, 2)),
  diff: workflow("Distinguished identical files, a unified diff and an input error", pair,
    step(["-q", "a.txt", "a.txt"]),
    step(["-u", "--label", "before", "--label", "after", "a.txt", "b.txt"],
      "--- before\n+++ after\n@@ -1,2 +1,2 @@\n first\n-old\n+new\n", 1), failure(["a.txt", missing], noFile, 2)),
  cmp: workflow("Distinguished equal files, differing bytes and a missing file", pair,
    step(["-s", "a.txt", "a.txt"]), step(["-s", "a.txt", "b.txt"], "", 1), failure(["a.txt", missing], noFile, 2)),
  ruff: workflow("Linted clean Python and located an unused import", { "good.py": "name = 2\n", "bad.py": "import sys\nprint(2)\n" },
    step([...lint, "good.py"], "All checks passed!\n"),
    step([...lint, "bad.py"], "bad.py:1:8: F401 [*] `sys` imported but unused\nFound 1 error.\n" +
      "[*] 1 fixable with the `--fix` option.\n", 1)),
  dust: workflow("Read the apparent size of a file from the disk usage tree", { "src/file.txt": "0123456789\n" },
    step(["--output-json", "--apparent-size", "--no-progress", "src"], raw => {
      // Directory sizes vary across filesystems. Check the leaf in bytes.
      const { name, children } = JSON.parse(raw);
      assert.equal(name, "src");
      assert.deepEqual(children, [{ size: "11B", name: "src/file.txt", children: [] }]);
      return JSON.stringify([children[0].name, children[0].size]);
    }), failure(["--definitely-unknown"], "unexpected argument", 2)),
  gfind: workflow("Matched a filename glob and printed its size", src,
    step(["src", "-name", "*.txt", "-printf", "%f %s\\n"], "ignored.txt 5\n"), failure([missing], noFile)),
};

export function verifyCliTool(name: CliName, run: Run, report: Evidence, artifacts?: string) {
  const { description, files, steps } = workflows[name];
  temporary(cwd => {
    for (const [file, data] of Object.entries(files)) {
      const path = join(cwd, file);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, data);
    }
    const results = run(cwd, steps.map(s => s.args));
    assert.equal(results.length, steps.length, "Missing " + name + " results");
    const transcript = results.map(({ status, stdout, stderr }, index) => {
      const expected = steps[index];
      const label = name + " invocation " + (index + 1);
      assert.equal(status, expected.status, label + " exited with " + status + ", expected " + expected.status);
      if (expected.diagnostic) {
        assert.ok(stderr.includes(expected.diagnostic), label + " did not report " + expected.diagnostic);
      } else assert.equal(stderr.length, 0, label + " wrote unexpected diagnostics");
      const output = expected.stdout;
      if (typeof output === "string") assert.ok(stdout.equals(Buffer.from(output)), label + " output differs");
      // Some errors include the executable's temporary path. Record only
      // the matched diagnostic, never host-specific text from the process.
      return { status, stdout: typeof output === "string" ? stdout.toString() : output(stdout.toString()),
        diagnostic: expected.diagnostic };
    });
    report.checks.push(description, "Checked output and exit status for " + steps.length + " invocations, including invalid input");
    const data = JSON.stringify(transcript, null, 2) + "\n";
    report.outputs["results.json"] = sha256(data);
    if (artifacts) writeFileSync(join(artifacts, "results.json"), data);
  });
}
