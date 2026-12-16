import { expect, test } from "bun:test";
import {
  mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inspect } from "./inspect";

function goFixture(name: string) {
  const root = Bun.spawnSync(["go", "env", "GOROOT"]).stdout.toString().trim();
  return Buffer.from(readFileSync(join(root, "src/debug/macho/testdata", name + ".base64"), "utf8"), "base64");
}

test("inspect a synthetic bundle without running either of its two executables", async () => {
  const dir = mkdtempSync(join(tmpdir(), "macho-inspect-"));
  try {
    const app = join(dir, "Demo.app");
    const info = join(app, "Contents/Info.plist");
    const macos = join(app, "Contents/MacOS");
    const helper = join(app, "Contents/Helpers");
    mkdirSync(macos, { recursive: true });
    mkdirSync(helper);
    writeFileSync(join(macos, "Test App"), goFixture("clang-amd64-darwin-exec-with-rpath"));
    writeFileSync(join(helper, "Demo Helper (GPU)"), goFixture("fat-gcc-386-amd64-darwin-exec"));
    writeFileSync(join(helper, "data.txt"), "not an image");
    symlinkSync("Demo Helper (GPU)", join(helper, "Link"));
    const xml = '<plist version="1.0"><dict><key>CFBundleExecutable</key><string>Test App</string></dict></plist>';
    writeFileSync(info, xml);
    const result = await inspect(app);
    expect(result.main.name).toBe("Contents/MacOS/Test App");
    expect(result.main.slices).toMatchObject([
      { arch: "x86_64", entry: "LC_MAIN", platform: "macOS", minOS: "10.12", rpaths: [expect.stringMatching(/\/rpath$/)] },
    ]);
    expect(result.embedded).toHaveLength(1);
    expect(result.embedded[0].name).toBe("Contents/Helpers/Demo Helper (GPU)");
    expect(result.embedded[0].slices.map(s => s.arch).sort()).toEqual(["i386", "x86_64"]);
    expect(result.embedded[0].slices[1].entry).toBe("LC_UNIXTHREAD");

    const binary = Bun.spawnSync(["plistutil", "-f", "bin", "-i", info]);
    expect(binary.exitCode).toBe(0);
    writeFileSync(info, binary.stdout);
    expect(await inspect(app)).toEqual(result);

    writeFileSync(info, xml.replace("Test App", "../other"));
    await expect(inspect(app)).rejects.toThrow("Invalid CFBundleExecutable");
    writeFileSync(info, xml.replace("Test App", "Outside"));
    const outside = join(dir, "other");
    writeFileSync(outside, "outside");
    symlinkSync(outside, join(macos, "Outside"));
    await expect(inspect(app)).rejects.toThrow("within the bundle");
    await expect(inspect(outside)).rejects.toThrow("Expected a Mach-O file");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
