import {
  chmodSync, copyFileSync, lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import type { Arch } from "./platform";
import { sha256 } from "./runtime";
import { verifyAdHoc } from "./signature";
import { signStagedBundle } from "./signing";

export type AppInfo = { identifier: string; name: string; executable: string; version: string };

const header = '<?xml version="1.0" encoding="UTF-8"?>\n' +
  '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n' +
  '<plist version="1.0">\n<dict>\n';

// The builder emits a small, deterministic development bundle. Limit the
// verifier to this exact format. It is not a general plist or codesign parser.
export function metadata({ identifier, name, executable, version }: AppInfo) {
  if (identifier.length > 255 || !/^[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/.test(identifier)) {
    throw new Error("Expected a dot-separated --bundle-id with letters, digits and hyphens");
  }
  if (!/^[A-Za-z0-9_][A-Za-z0-9_. -]*$/.test(name) || !/^[A-Za-z0-9_][A-Za-z0-9_-]*$/.test(executable) ||
      !/^\d+\.\d+\.\d+$/.test(version)) throw new Error("Unsupported app name, executable or version");
  const values = {
    CFBundleName: name,
    CFBundleExecutable: executable,
    CFBundleIdentifier: identifier,
    CFBundlePackageType: "APPL",
    CFBundleVersion: "1",
    CFBundleShortVersionString: version,
    LSMinimumSystemVersion: "11.0",
  };
  const pairs = Object.entries(values).map(([k, v]) => "\t<key>" + k + "</key>\n\t<string>" + v + "</string>\n");
  return Buffer.from(header + pairs.join("") + "\t<key>NSHighResolutionCapable</key>\n\t<true/>\n</dict>\n</plist>\n");
}

function parseMetadata(data: Buffer): AppInfo {
  const xml = data.toString();
  function value(key: string) {
    const match = new RegExp("<key>" + key + "</key>\\s*<string>([^<]+)</string>").exec(xml);
    if (!match) throw new Error("Missing " + key);
    return match[1];
  }
  const result = { name: value("CFBundleName"), identifier: value("CFBundleIdentifier"),
    executable: value("CFBundleExecutable"), version: value("CFBundleShortVersionString") };
  if (!metadata(result).equals(data)) throw new Error("Expected a runner-generated Info.plist");
  return result;
}

function directory(path: string, expected?: string[]) {
  if (!lstatSync(path).isDirectory()) throw new Error("Expected a real bundle directory");
  const names = readdirSync(path).sort();
  if (expected && (names.length !== expected.length || names.some((n, i) => n !== expected[i]))) {
    throw new Error("Unexpected or missing bundle entry");
  }
  return names;
}

function regular(path: string) {
  const stat = lstatSync(path);
  if (!stat.isFile()) throw new Error("Expected a regular bundle file");
  return stat;
}

// Keep nested code, resource symlinks, optional localized files and other
// special rules out of the development bundle. Check names before copying.
export function resourceFiles(root: string, subdir = ""): string[] {
  const result: string[] = [];
  const names = directory(join(root, subdir));
  if (subdir && names.length === 0) throw new Error("Empty nested resource directory");
  if (new Set(names.map(f => f.toLowerCase())).size !== names.length) throw new Error("Conflicting resource names");
  for (const name of names) {
    if (!/^[A-Za-z0-9_][A-Za-z0-9_. -]*$/.test(name) || /\.(?:app|framework|bundle|dSYM|lproj|dylib)$/i.test(name)) {
      throw new Error("Expected simple resource names and plain data files");
    }
    const file = join(subdir, name);
    const stat = lstatSync(join(root, file));
    if (stat.isDirectory()) result.push(...resourceFiles(root, file));
    else if (stat.isFile() && !(stat.mode & 0o111)) result.push(file);
    else throw new Error("Resources must be regular, non-executable files or directories");
  }
  return result.sort();
}

// rcodesign 0.29.0 always emits the same rules for this layout. Reconstruct
// both resource tables from disk, including exact filenames, in byte order.
// The SHA-1 entries are legacy compatibility data. Every asset needs SHA-256.
export function checkResources(root: string, seal: Buffer) {
  const legacy: string[] = [];
  const modern: string[] = [];
  const files = resourceFiles(root);
  for (const file of files) {
    const data = readFileSync(join(root, file));
    const key = "\t\t<key>Resources/" + file + "</key>\n";
    const sha1 = new Bun.CryptoHasher("sha1").update(data).digest("base64");
    const strong = new Bun.CryptoHasher("sha256").update(data).digest("base64");
    legacy.push(key + "\t\t<data>\n\t\t" + sha1 + "\n\t\t</data>\n");
    modern.push(key + "\t\t<dict>\n\t\t\t<key>hash2</key>\n\t\t\t<data>\n\t\t\t" + strong +
      "\n\t\t\t</data>\n\t\t</dict>\n");
  }
  function table(name: string, entries: string[]) {
    return "\t<key>" + name + "</key>\n" + (entries.length ? "\t<dict>\n" + entries.join("") + "\t</dict>\n" : "\t<dict/>\n");
  }
  const prefix = Buffer.from(header + table("files", legacy) + table("files2", modern));
  const rules = "b14584e98dd1435d656ebf06896258eb3414575e407fddf3364404e70922905d";
  if (!seal.subarray(0, prefix.length).equals(prefix) || sha256(seal.subarray(prefix.length)) !== rules) {
    throw new Error("Bundle resource hashes or rules do not match");
  }
  return files.length;
}

export function verifyBundle(app: string) {
  directory(app, ["Contents"]);
  const contents = join(app, "Contents");
  directory(contents, ["Info.plist", "MacOS", "Resources", "_CodeSignature"]);
  const infoFile = join(contents, "Info.plist");
  regular(infoFile);
  const info = readFileSync(infoFile);
  const { identifier, executable, version } = parseMetadata(info);
  directory(join(contents, "MacOS"), [executable]);
  const file = join(contents, "MacOS", executable);
  if (!(regular(file).mode & 0o111)) throw new Error("Bundle executable lost its executable permission");
  const data = readFileSync(file);
  directory(join(contents, "_CodeSignature"), ["CodeResources"]);
  const seal = join(contents, "_CodeSignature", "CodeResources");
  regular(seal);
  const resources = readFileSync(seal);
  const slices = verifyAdHoc(data, { identifier, info, resources });
  const resourceCount = checkResources(join(contents, "Resources"), resources);
  return { signature: "ad hoc (rcodesign)", identifier, executable, version, resourceCount,
    sha256: sha256(data), infoSha256: sha256(info), resourcesSha256: sha256(resources), slices };
}

export function createBundle(host: Arch, app: string, executable: string, info: AppInfo, resources?: string) {
  const files = resources ? resourceFiles(resources) : [];
  const contents = join(app, "Contents");
  mkdirSync(app);
  mkdirSync(join(contents, "MacOS"), { recursive: true });
  mkdirSync(join(contents, "Resources"));
  writeFileSync(join(contents, "Info.plist"), metadata(info));
  const program = join(contents, "MacOS", info.executable);
  copyFileSync(executable, program);
  chmodSync(program, 0o755);
  for (const file of files) {
    const target = join(contents, "Resources", file);
    mkdirSync(dirname(target), { recursive: true });
    copyFileSync(join(resources!, file), target);
    chmodSync(target, 0o644);
  }
  signStagedBundle(host, app);
  const result = verifyBundle(app);
  if (result.identifier !== info.identifier || result.executable !== info.executable ||
      result.resourceCount !== files.length || result.version !== info.version) throw new Error("Signed app metadata changed");
  return result;
}
