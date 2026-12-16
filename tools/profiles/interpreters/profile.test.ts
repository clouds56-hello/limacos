import { expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { architectures } from "../../core/platform";
import { evidence, temporary } from "../../core/process";
import { sha256 } from "../../core/runtime";
import { writeCli } from "../../packaging/cli";
import { installedProfile, matchCommand, setupFor, targetGroup } from "../registry";
import { totals, verifyInterpreter } from "./checks";
import { installInterpreter, interpreterPath } from "./install";
import { pythonLibraries } from "./python";
import { interpreterAsset, interpreters, pythonExtensions, releases } from "./releases";

test("interpreter names, releases and archive pins agree on both CPUs", () => {
  expect(targetGroup("interpreters")).toEqual(["python", "node"]);
  expect(installedProfile("interpreters")).toBeUndefined();
  expect(setupFor("interpreters")?.name).toBe("interpreters");
  const hashes = new Set<string>();
  for (const name of interpreters) {
    const alias = name === "python" ? "python3" : "nodejs";
    expect(installedProfile(alias)).toBe(installedProfile(name)!);
    expect(setupFor(alias)?.name).toBe(name);
    expect(targetGroup(alias)).toBeUndefined();
    for (const arch of architectures) {
      const asset = interpreterAsset(name, arch);
      const cpu = name === "python" ? { arm64: "aarch64", x86_64: "x86_64" } : { arm64: "arm64", x86_64: "x64" };
      expect(asset.name).toContain(cpu[arch]);
      expect(asset.name).toContain(releases[name].version);
      expect(decodeURIComponent(asset.url.split("/").at(-1)!)).toBe(asset.name);
      expect(new URL(asset.url).protocol).toBe("https:");
      const { executable } = releases[name][arch];
      expect(installedProfile(name)).toBe(matchCommand(executable, arch)!);
      expect(matchCommand(executable, arch === "arm64" ? "x86_64" : "arm64")).toBeUndefined();
      expect(matchCommand(executable, arch, "own-copy/" + name)).toBeUndefined();
      hashes.add(asset.sha256).add(executable);
    }
  }
  expect(hashes.size).toBe(8);
  for (const hash of hashes) expect(hash).toMatch(/^[a-f0-9]{64}$/);
});

test("offline interpreter setup rejects bad input before publishing and checks existing executables", () => {
  temporary(dir => {
    const prior = process.env.MAC_RUNNER_HOME;
    process.env.MAC_RUNNER_HOME = join(dir, "runner");
    try {
      for (const name of interpreters) {
        const path = interpreterPath(name, "arm64");
        const install = () => installInterpreter(name, "arm64", dir);
        expect(install).toThrow("Missing");
        writeFileSync(join(dir, interpreterAsset(name, "arm64").name), "bad archive");
        expect(install).toThrow("SHA-256");
        expect(existsSync(dirname(path))).toBe(false);
        mkdirSync(dirname(path));
        writeFileSync(path, "changed");
        expect(install).toThrow("SHA-256");
        expect(readFileSync(path, "utf8")).toBe("changed");
      }
    } finally {
      if (prior === undefined) delete process.env.MAC_RUNNER_HOME;
      else process.env.MAC_RUNNER_HOME = prior;
    }
  });
});

test("Python snapshots reject missing, linked and changed libraries", () => {
  temporary(dir => {
    const check = () => pythonLibraries(dir, "arm64");
    expect(check).toThrow("Missing");
    const lib = join(dir, "lib");
    const extensions = join(lib, "python3.14/lib-dynload");
    mkdirSync(extensions, { recursive: true });
    writeFileSync(join(lib, "python314.zip"), "wrong");
    expect(check).toThrow("Missing");
    for (const module of pythonExtensions) {
      writeFileSync(join(extensions, module + ".cpython-314-darwin.so"), "wrong");
    }
    expect(check).toThrow("SHA-256");
  });
  temporary(dir => {
    mkdirSync(join(dir, "lib"));
    writeFileSync(join(dir, "lib/python314.zip"), "zip");
    symlinkSync(".", join(dir, "lib/python3.14"));
    expect(() => pythonLibraries(dir, "x86_64")).toThrow("directory");
  });
});

test("native and guest snapshots limit Python resources to the expected library layout", () => {
  const zip = "python314.zip";
  const module = "python3.14/lib-dynload/math.cpython-314-darwin.so";
  const executable = Buffer.from("binary");
  const bytes = Buffer.from([0, 1, 255]);
  temporary(dir => {
    writeCli(dir, "program", { executable, libraries: { [zip]: bytes, [module]: bytes } });
    expect(readFileSync(join(dir, "lib", zip))).toEqual(bytes);
    expect(readFileSync(join(dir, "lib", module))).toEqual(bytes);
  });
  for (const file of ["../" + zip, "python3.14/lib-dynload/../evil.so", "other.zip", "sitecustomize.py", "lib/other.so"]) {
    temporary(dir => {
      expect(() => writeCli(dir, "program", { executable, libraries: { [file]: bytes } })).toThrow("library name");
      expect(readdirSync(dir)).toEqual([]);
    });
  }
});

test("checks require the Darwin CPU, exact report bytes, exit status and stderr", () => {
  const output = (stdout: string, status = 0, stderr = "") =>
    ({ status, stdout: Buffer.from(stdout), stderr: Buffer.from(stderr) });
  const good = [
    output("v" + releases.node.version + "\n"), output("darwin x64\n"),
    output(sha256(totals) + "\n"), output(totals + "\n"), output("", 23, "stopped\n"),
  ];
  const verify = (results: typeof good) => {
    const report = evidence();
    verifyInterpreter("node", "x86_64", () => results, report);
    return report.outputs;
  };
  expect(verify(good)).toEqual({ "totals.json": sha256(totals + "\n") });
  expect(() => verify(good.slice(0, 4))).toThrow("Missing");
  for (const [index, wrong] of [
    [1, output("darwin arm64\n")], [1, output("linux x64\n")], [2, output("wrong\n")],
    [3, output(totals)], [4, output("", 0, "stopped\n")], [4, output("", 23)],
  ] as const) {
    expect(() => verify(good.with(index, wrong))).toThrow();
  }
});
