import { expect, test } from "bun:test";
import { appendFileSync, chmodSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createBundle, metadata, resourceFiles, verifyBundle } from "./app";
import { hostArch } from "../core/platform";
import { temporary } from "../core/process";
import { setupSigning, signingAsset, verifiedSigner } from "../setup/signing";

const info = { identifier: "org.example.test", name: "Test Notes", executable: "notes", version: "0.1.0" };

test("development bundle metadata rejects paths, XML substitutions and invalid identifiers", () => {
  expect(metadata(info).includes("<string>org.example.test</string>")).toBe(true);
  for (const input of [
    { name: "../Test" }, { executable: "a/b" }, { executable: "." }, { name: "<key>" }, { version: "1" },
    { identifier: "app" }, { identifier: ".org.test" }, { identifier: "org..test" }, { identifier: "org.test\0" },
  ]) expect(() => metadata({ ...info, ...input })).toThrow();
});

test("only ordinary resources with unique portable names can enter the bundle", () => {
  temporary(dir => {
    mkdirSync(join(dir, "art"));
    expect(() => resourceFiles(dir)).toThrow("Empty");
    const file = join(dir, "art", "sample.txt");
    writeFileSync(file, "UTF-8 sample", { mode: 0o644 });
    writeFileSync(join(dir, "read me.txt"), "hello");
    expect(resourceFiles(dir)).toEqual(["art/sample.txt", "read me.txt"]);
    chmodSync(file, 0o755);
    expect(() => resourceFiles(dir)).toThrow("non-executable");
    chmodSync(file, 0o644);
    symlinkSync("sample.txt", join(dir, "art", "other"));
    expect(() => resourceFiles(dir)).toThrow("regular");
  });
  for (const name of ["a.app", "A.framework", "en.lproj", "test&other", ".hidden"]) {
    temporary(dir => {
      writeFileSync(join(dir, name), "");
      expect(() => resourceFiles(dir)).toThrow("resource names");
    });
  }
  temporary(dir => {
    writeFileSync(join(dir, "readme"), "");
    writeFileSync(join(dir, "README"), "");
    expect(() => resourceFiles(dir)).toThrow("Conflicting");
  });
});

test("offline signing setup checks the requested Linux CPU and rejects altered input", () => {
  temporary(dir => {
    const old = process.env.MAC_RUNNER_HOME;
    process.env.MAC_RUNNER_HOME = dir;
    try {
      for (const arch of ["arm64", "x86_64"] as const) {
        const asset = signingAsset(arch);
        expect(asset.url.endsWith(asset.name)).toBe(true);
        expect(asset.sha256).toMatch(/^[a-f0-9]{64}$/);
        expect(() => verifiedSigner(arch)).toThrow("setup signing");
        writeFileSync(join(dir, asset.name), "damaged");
        expect(() => setupSigning(arch, dir)).toThrow("SHA-256");
        expect(() => verifiedSigner(arch, join(dir, asset.name))).toThrow("SHA-256");
      }
    } finally {
      if (old === undefined) delete process.env.MAC_RUNNER_HOME;
      else process.env.MAC_RUNNER_HOME = old;
    }
  });
});

function installed() {
  try { return Boolean(verifiedSigner(hostArch())); }
  catch { return false; }
}

test.skipIf(!installed() || !Bun.which("clang") || !Bun.which("ld64.lld") || !Bun.which("llvm-lipo"))(
  "sign and independently check a universal fixture including resources, both CPUs and negative slots", () => {
    temporary(dir => {
      const run = (...args: string[]) => {
        const result = Bun.spawnSync(args, { cwd: dir });
        expect(result.exitCode).toBe(0);
      };
      writeFileSync(join(dir, "demo.c"), "int main(void) { return 0; }");
      for (const arch of ["x86_64", "arm64"]) {
        run("clang", "-target", arch + "-apple-macos11.0", "-c", "demo.c", "-o", "demo.o");
        run("ld64.lld", "-arch", arch, "-platform_version", "macos", "11.0", "11.0",
          "-adhoc_codesign", "-e", "_main", "demo.o", "-o", arch);
      }
      run("llvm-lipo", "-create", "x86_64", "arm64", "-output", "program");
      const program = join(dir, "program");
      const source = join(dir, "source");
      mkdirSync(join(source, "icons"), { recursive: true });
      writeFileSync(join(source, "icons", "red.txt"), "red");
      writeFileSync(join(source, "read me.txt"), "hello");
      const app = join(dir, "Test Notes.app");
      const check = () => verifyBundle(app);
      const signed = createBundle(hostArch(), app, program, info, source);
      expect(check()).toEqual(signed);
      expect(signed.resourceCount).toBe(2);
      expect(signed.slices.map(s => s.arch)).toEqual(["x86_64", "arm64"]);
      const contents = join(app, "Contents");
      for (const path of ["Info.plist", "_CodeSignature/CodeResources", "Resources/icons/red.txt"]) {
        const file = join(contents, path);
        const original = readFileSync(file);
        appendFileSync(file, "x");
        expect(check).toThrow();
        writeFileSync(file, original);
      }
      const main = join(contents, "MacOS/notes");
      const original = readFileSync(main);
      for (const [index, slice] of signed.slices.entries()) {
        const start = original.readUInt32BE(16 + index * 20);
        const signature = start + slice.coveredBytes;
        const cd = signature + original.readUInt32BE(signature + 16);
        const hashes = cd + original.readUInt32BE(cd + 16);
        for (const pos of [start + 1000, signature + 20, cd + 88, hashes - 32, hashes - 64, hashes - 96,
          hashes, start + original.readUInt32BE(20 + index * 20) - 1]) {
          const changed = Buffer.from(original);
          changed[pos] ^= 1;
          writeFileSync(main, changed);
          expect(check).toThrow();
        }
      }
      writeFileSync(main, original);
      expect(check()).toEqual(signed);
      const zero = createBundle(hostArch(), join(dir, "Empty.app"), join(dir, "arm64"), info);
      expect(zero.slices.length).toBe(1);
      expect(zero.resourceCount).toBe(0);
      writeFileSync(join(contents, "Resources", "extra"), "unsealed");
      expect(check).toThrow("resource hashes");
    });
  });
