import { strict as assert } from "node:assert";
import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { obtain, runnerHome, verifyHash } from "../setup/download";
import { capture, temporary, type Evidence } from "../core/process";
import { sha256, verifyElf } from "../core/runtime";
import type { Arch } from "../core/platform";

const release = "16.0.0";
type System = "linux" | "macos";
const builds = {
  macos: {
    arm64: {
      archive: "5a145656d5067144001bfce6648767fd3254599aa736f1ffdb7fb907760b8ca1",
      executable: "de3a7aa933fb5f2ddfcbf6043b4276fe59d0df08bc91d9003e64050e834e4b24",
    },
    x86_64: {
      archive: "aa9183b0e0bfac03c5818895ad18b75001c402d230063898abfe5a58cd413caa",
      executable: "dabb6baa856f1c84690d87485618f536d13412fab097057390cce46988832cb4",
    },
  },
  linux: {
    arm64: {
      archive: "374f1886be881e8e8683d7107278f7af1b6017fda75eb97de71f5783f42b0110",
      executable: "f2d163ba909715818890c754b4faef6cff0d67025b503577a4700f8177b8dc12",
    },
    x86_64: {
      archive: "54268ab4643c00a290a29b0086066d64b3f56236dd805ec64629a86f9bd29fd0",
      executable: "a60f4ad2206cb0234c077d9789231fd8a0f9895ff2e2dbbb3d2c944dc14b2613",
    },
  },
};

export function ripgrepPath(system: System, arch: Arch) {
  return join(runnerHome(), "apps", "ripgrep", release, system, arch, "rg");
}

export function isRipgrep(hash: string | undefined, arch: Arch) {
  return hash === builds.macos[arch].executable;
}

function install(system: System, arch: Arch, from?: string) {
  const pin = builds[system][arch];
  const path = ripgrepPath(system, arch);
  const reused = existsSync(path);
  if (!reused) {
    const cpu = arch === "arm64" ? "aarch64" : arch;
    const target = cpu + (system === "macos" ? "-apple-darwin" : "-unknown-linux-musl");
    const directory = "ripgrep-" + release + "-" + target;
    const name = directory + ".tar.gz";
    const archive = obtain({ name, sha256: pin.archive,
      url: "https://github.com/BurntSushi/ripgrep/releases/download/" + release + "/" + name }, from);
    const extracted = capture(["tar", "-xOzf", archive, directory + "/rg"], runnerHome(), { PATH: process.env.PATH });
    if (extracted.status !== 0 || sha256(extracted.stdout) !== pin.executable) {
      throw new Error("Unexpected ripgrep executable for " + target);
    }
    const parent = dirname(path);
    mkdirSync(parent, { recursive: true, mode: 0o700 });
    const scratch = mkdtempSync(join(parent, ".extract-"));
    try {
      const staging = join(scratch, "rg");
      writeFileSync(staging, extracted.stdout, { mode: 0o700 });
      renameSync(staging, path);
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  }
  verifyHash(path, pin.executable);
  if (system === "linux") verifyElf(path, arch);
  return { name: "ripgrep", release, system, arch, reused, sha256: pin.executable };
}

export function setupRipgrep(host: Arch, archs: Arch[], from?: string) {
  return [install("linux", host, from), ...archs.map(arch => install("macos", arch, from))];
}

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

type Run = (cwd: string, cases: string[][]) => ReturnType<typeof capture>[];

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
