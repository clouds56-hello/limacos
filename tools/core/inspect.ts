// Static inventory only. Never load or execute the inspected code.
import { closeSync, existsSync, openSync, readSync, readdirSync, realpathSync, statSync } from "node:fs";
import { basename, join, relative } from "node:path";
import { diagnostic, forDisplay } from "./privacy";

function readTool(cmd: string[]) {
  const r = Bun.spawnSync({
    cmd, stdin: "ignore", timeout: 15_000, maxBuffer: 8 * 1024 * 1024,
    stdout: "pipe", stderr: "pipe", env: { PATH: process.env.PATH, LC_ALL: "C" },
  });
  if (r.exitCode !== 0 || r.exitedDueToTimeout || r.signalCode) {
    throw new Error(cmd[0] + " failed for " + cmd.at(-1) + " " + r.stderr.toString().trim());
  }
  return r.stdout.toString().trim();
}

const platforms: Record<string, string> = {
  "1": "macOS", "2": "iOS", "3": "tvOS", "4": "watchOS", "6": "Mac Catalyst",
  "7": "iOS Simulator", "8": "tvOS Simulator", "9": "watchOS Simulator",
  "11": "visionOS", "12": "visionOS Simulator",
};
const legacy: Record<string, string> = {
  LC_VERSION_MIN_MACOSX: "macOS", LC_VERSION_MIN_IPHONEOS: "iOS family",
  LC_VERSION_MIN_TVOS: "tvOS family", LC_VERSION_MIN_WATCHOS: "watchOS family",
};

function slice(path: string, arch: string) {
  // Electron and Chromium use helper names like "Helper (GPU)". Read
  // the literal path even when it looks like an archive member.
  const dump = readTool(["llvm-otool", "-m", "-arch", arch, "-l", path]);
  const blocks = dump.split(/^Load command \d+\s*$/m).slice(1);
  if (!blocks.length) throw new Error("No load commands found in " + path);
  const command = (b: string) => b.match(/^\s*cmd (LC_\w+)/m)?.[1] ?? "";
  const commands = blocks.map(command);
  const version = blocks.find(b => command(b) === "LC_BUILD_VERSION" || command(b) in legacy);
  const platform = version?.match(/^\s*platform (.+)$/m)?.[1];
  const dylibs = [];
  const rpaths = [];
  for (const block of blocks) {
    const cmd = command(block);
    const name = block.match(/^\s*(?:name|path) (.+) \(offset \d+\)$/m)?.[1];
    if (!name) continue;
    if (cmd === "LC_RPATH") rpaths.push(name);
    if (cmd.endsWith("_DYLIB") && cmd !== "LC_ID_DYLIB") dylibs.push({ cmd, name });
  }
  return {
    arch,
    platform: platform ? platforms[platform] ?? platform : legacy[command(version ?? "")] ?? null,
    minOS: version?.match(/^\s*(?:minos|version) (\S+)/m)?.[1] ?? null,
    sdk: version?.match(/^\s*sdk (\S+)/m)?.[1] ?? null,
    entry: commands.find(c => c === "LC_MAIN" || c === "LC_UNIXTHREAD") ?? null,
    chainedFixups: commands.includes("LC_DYLD_CHAINED_FIXUPS"),
    signatureCommand: commands.includes("LC_CODE_SIGNATURE"),
    objcSections: /^\s*sectname __objc_/m.test(dump),
    swiftSections: /^\s*sectname __swift5_/m.test(dump),
    undefinedSymbols: Number(dump.match(/^\s*nundefsym (\d+)/m)?.[1] ?? 0),
    dylibs, rpaths,
  };
}

function isMachO(path: string) {
  const fd = openSync(path, "r");
  try {
    const header = Buffer.alloc(8);
    if (readSync(fd, header, 0, 8, 0) !== 8) return false;
    const magic = header.readUInt32BE();
    // Standard big-endian fat headers can share a magic number with Java classes.
    if (magic === 0xcafebabe || magic === 0xcafebabf) return header.readUInt32BE(4) < 64;
    return [0xcffaedfe, 0xcefaedfe, 0xfeedface, 0xfeedfacf].includes(magic);
  } finally {
    closeSync(fd);
  }
}

async function describe(path: string, name: string) {
  const hasher = new Bun.CryptoHasher("sha256");
  for await (const bytes of Bun.file(path).stream()) hasher.update(bytes);
  const archs = readTool(["llvm-lipo", "-archs", path]).split(/\s+/);
  return { name, sha256: hasher.digest("hex"), slices: archs.map(arch => slice(path, arch)) };
}

function* nested(directory: string): Generator<string> {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    // Standard framework symlinks lead back to real files under Versions/.
    const path = join(directory, entry.name);
    if (entry.isDirectory()) yield* nested(path);
    if (entry.isFile() && isMachO(path)) yield path;
  }
}

export async function inspect(input: string) {
  const root = realpathSync(input);
  if (statSync(root).isFile()) {
    if (!isMachO(root)) throw new Error("Expected a Mach-O file");
    return { main: await describe(root, basename(root)), embedded: [] };
  }
  function bundleFile(...path: string[]) {
    const file = realpathSync(join(root, ...path));
    if (!file.startsWith(root + "/") || !statSync(file).isFile()) {
      throw new Error("Expected a regular file within the bundle");
    }
    return file;
  }
  const flat = existsSync(join(root, "Info.plist"));
  if (flat && existsSync(join(root, "Contents/Info.plist"))) throw new Error("Ambiguous bundle layout");
  const info = flat ? bundleFile("Info.plist") : bundleFile("Contents", "Info.plist");
  const plist = JSON.parse(readTool(["plistutil", "-f", "json", "-i", info]));
  const name = plist.CFBundleExecutable;
  if (typeof name !== "string" || !name || name.includes("/") || name === "." || name === "..") {
    throw new Error("Invalid CFBundleExecutable");
  }
  const path = flat ? bundleFile(name) : bundleFile("Contents", "MacOS", name);
  if (!isMachO(path)) throw new Error("Expected a Mach-O main executable");
  const main = await describe(path, relative(root, path));
  const embedded = [];
  for (const file of [...nested(root)].sort()) {
    if (file !== path) embedded.push(await describe(file, relative(root, file)));
  }
  return { bundleId: plist.CFBundleIdentifier, version: plist.CFBundleShortVersionString, main, embedded,
    ...(flat ? { flat: true } : {}) };
}

if (import.meta.main) {
  try {
    if (process.argv.length !== 3) throw new Error("Usage: bun inspect.ts <file or .app directory>");
    console.log(JSON.stringify(forDisplay(await inspect(process.argv[2])), null, 2));
  } catch (error) {
    console.error(diagnostic(error instanceof Error ? error.message : String(error)));
    process.exitCode = 1;
  }
}
