import {
  chmodSync, copyFileSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import type { Arch } from "../core/platform";
import { sha256 } from "../core/runtime";
import { verifyAdHoc, type IOSPlatform } from "./signature";
import { signStagedBundle } from "../setup/signing";

export type AppInfo = { identifier: string; name: string; executable: string; version: string };

const header = '<?xml version="1.0" encoding="UTF-8"?>\n' +
  '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n' +
  '<plist version="1.0">\n<dict>\n';

// The builder emits a small, deterministic development bundle. Limit the
// verifier to this exact format. It is not a general plist or codesign parser.
export function metadata({ identifier, name, executable, version }: AppInfo, layout?: "flutter" | "framework" | IOSPlatform) {
  if (identifier.length > 255 || !/^[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/.test(identifier)) {
    throw new Error("Expected a dot-separated --bundle-id with letters, digits and hyphens");
  }
  if (!/^[A-Za-z0-9_][A-Za-z0-9_. -]*$/.test(name) || !/^[A-Za-z0-9_][A-Za-z0-9_-]*$/.test(executable) ||
      !/^\d+\.\d+\.\d+$/.test(version)) throw new Error("Unsupported app name, executable or version");
  const mobile = layout === "ios" || layout === "ios-simulator";
  if (mobile && ["assets", "_codesignature", "contents"].includes(executable.toLowerCase())) {
    throw new Error("Reserved iOS executable name");
  }
  const values = {
    CFBundleName: name,
    CFBundleExecutable: executable,
    CFBundleIdentifier: identifier,
    CFBundlePackageType: layout === "framework" ? "FMWK" : "APPL",
    CFBundleVersion: "1",
    CFBundleShortVersionString: version,
    [mobile ? "MinimumOSVersion" : "LSMinimumSystemVersion"]: mobile ? "14.0" : layout ? "12.0" : "11.0",
  };
  const pairs = Object.entries(values).map(([k, v]) => "\t<key>" + k + "</key>\n\t<string>" + v + "</string>\n");
  const device = layout === "ios" ? "iPhoneOS" : "iPhoneSimulator";
  const extra = mobile
    ? "\t<key>CFBundleSupportedPlatforms</key>\n\t<array>\n\t\t<string>" + device + "</string>\n\t</array>\n" +
      "\t<key>UIDeviceFamily</key>\n\t<array>\n\t\t<integer>1</integer>\n\t</array>\n\t<key>LSRequiresIPhoneOS</key>\n"
    : "\t<key>NSHighResolutionCapable</key>\n";
  return Buffer.from(header + pairs.join("") + extra + "\t<true/>\n</dict>\n</plist>\n");
}

function parseMetadata(data: Buffer, layout?: "flutter" | IOSPlatform): AppInfo {
  const xml = data.toString();
  function value(key: string) {
    const match = new RegExp("<key>" + key + "</key>\\s*<string>([^<]+)</string>").exec(xml);
    if (!match) throw new Error("Missing " + key);
    return match[1];
  }
  const result = { name: value("CFBundleName"), identifier: value("CFBundleIdentifier"),
    executable: value("CFBundleExecutable"), version: value("CFBundleShortVersionString") };
  if (!metadata(result, layout).equals(data)) throw new Error("Expected a runner-generated Info.plist");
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

export function resourceName(name: string) {
  return /^[A-Za-z0-9_][A-Za-z0-9_. -]*$/.test(name) && !/\.(?:app|framework|bundle|dSYM|lproj|dylib)$/i.test(name);
}

// Keep nested code, resource symlinks, optional localized files and other
// special rules out of ordinary resources. Check names before copying.
export function resourceFiles(root: string, subdir = ""): string[] {
  const result: string[] = [];
  const names = directory(join(root, subdir));
  if (subdir && names.length === 0) throw new Error("Empty nested resource directory");
  if (new Set(names.map(f => f.toLowerCase())).size !== names.length) throw new Error("Conflicting resource names");
  for (const name of names) {
    if (!resourceName(name)) {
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
export function checkResources(root: string, seal: Buffer, frameworks: FrameworkProof[] = [], mobileInfo?: Buffer) {
  const legacy: string[] = [];
  const modern: string[] = [];
  // The parent seal records the first slice's cdhash as data and a designated
  // requirement binding every slice. These precede the ordinary resources.
  for (const { name, slices } of frameworks) {
    const hashes = slices.map(slice => slice.codeDirectorySha256.slice(0, 40));
    const requirement = hashes.length === 1 ? 'cdhash H"' + hashes[0] + '"'
      : hashes.map(hash => '(cdhash H"' + hash + '")').join(" or ");
    modern.push("\t\t<key>Frameworks/" + name + ".framework</key>\n\t\t<dict>\n" +
      "\t\t\t<key>cdhash</key>\n\t\t\t<data>\n\t\t\t" + Buffer.from(hashes[0], "hex").toString("base64") +
      "\n\t\t\t</data>\n\t\t\t<key>requirement</key>\n\t\t\t<string>" + requirement + "</string>\n\t\t</dict>\n");
  }
  const files = resourceFiles(root);
  for (const file of files) {
    const data = readFileSync(join(root, file));
    const key = "\t\t<key>" + (mobileInfo ? "Assets/" : "Resources/") + file + "</key>\n";
    const sha1 = new Bun.CryptoHasher("sha1").update(data).digest("base64");
    const strong = new Bun.CryptoHasher("sha256").update(data).digest("base64");
    legacy.push(key + "\t\t<data>\n\t\t" + sha1 + "\n\t\t</data>\n");
    modern.push(key + "\t\t<dict>\n\t\t\t<key>hash2</key>\n\t\t\t<data>\n\t\t\t" + strong +
      "\n\t\t\t</data>\n\t\t</dict>\n");
  }
  // A flat iOS bundle also lists Info.plist in its legacy file table.
  // The full SHA-256 digest is covered by the first special code slot.
  if (mobileInfo) {
    const hash = new Bun.CryptoHasher("sha1").update(mobileInfo).digest("base64");
    legacy.push("\t\t<key>Info.plist</key>\n\t\t<data>\n\t\t" + hash + "\n\t\t</data>\n");
  }
  function table(name: string, entries: string[]) {
    return "\t<key>" + name + "</key>\n" + (entries.length ? "\t<dict>\n" + entries.join("") + "\t</dict>\n" : "\t<dict/>\n");
  }
  const prefix = Buffer.from(header + table("files", legacy) + table("files2", modern));
  const rules = mobileInfo ? "764e860473c1a91542ebfc65860d00e2512795fd6616e652f68545760d9c698a"
    : "b14584e98dd1435d656ebf06896258eb3414575e407fddf3364404e70922905d";
  if (!seal.subarray(0, prefix.length).equals(prefix) || sha256(seal.subarray(prefix.length)) !== rules) {
    throw new Error("Bundle resource hashes or rules do not match");
  }
  return files.length;
}

function codeResources(contents: string) {
  directory(join(contents, "_CodeSignature"), ["CodeResources"]);
  const seal = join(contents, "_CodeSignature", "CodeResources");
  regular(seal);
  return readFileSync(seal);
}

function link(file: string, target: string) {
  if (!lstatSync(file).isSymbolicLink() || readlinkSync(file) !== target) throw new Error("Unexpected framework link");
}

export const appFramework = {
  name: "App", executable: "App", identifier: "io.flutter.flutter.app", version: "1.0.0",
};

// Only the two versioned frameworks generated by the Flutter builder are
// accepted. Check links as text, then read exclusively through real directories.
function frameworkProof(parent: string, name: "App" | "FlutterMacOS") {
  const root = join(parent, name + ".framework");
  directory(root, [name, "Resources", "Versions"]);
  directory(join(root, "Versions"), ["A", "Current"]);
  link(join(root, "Versions/Current"), "A");
  for (const item of [name, "Resources"]) link(join(root, item), "Versions/Current/" + item);
  const version = join(root, "Versions/A");
  directory(version, [name, "Resources", "_CodeSignature"]);
  const dir = join(version, "Resources");
  directory(dir, name === "App" ? ["Info.plist", "flutter_assets"] : ["Info.plist", "PrivacyInfo.xcprivacy", "icudtl.dat"]);
  const plist = join(dir, "Info.plist");
  regular(plist);
  const info = readFileSync(plist);
  const file = join(version, name);
  if (!(regular(file).mode & 0o111)) throw new Error("Expected executable framework code");
  const data = readFileSync(file);
  const digest = sha256(data);
  if (name === "App") {
    if (!info.equals(metadata(appFramework, "framework"))) throw new Error("Unexpected App framework metadata");
    const assets = directory(join(dir, "flutter_assets"));
    if (!["AssetManifest.bin", "FontManifest.json", "NOTICES.Z"].every(name => assets.includes(name))) {
      throw new Error("Incomplete Flutter assets");
    }
  } else if (digest !== "b09554d4417b5fdc47ea962d791216276bcd5687bbd764f629031a29de7cf313") {
    throw new Error("Expected the pinned ad hoc Flutter engine");
  }
  const identifier = name === "App" ? appFramework.identifier : "io.flutter.flutter-macos";
  const resources = codeResources(version);
  const slices = verifyAdHoc(data, { identifier, info, resources, framework: name });
  return { name, identifier, sha256: digest, resourceCount: checkResources(dir, resources), slices };
}
type FrameworkProof = ReturnType<typeof frameworkProof>;

export function verifyBundle(app: string) {
  const flat = directory(app).includes("Info.plist");
  if (!flat) directory(app, ["Contents"]);
  const contents = flat ? app : join(app, "Contents");
  const flutter = !flat && directory(contents).includes("Frameworks");
  const infoFile = join(contents, "Info.plist");
  regular(infoFile);
  const info = readFileSync(infoFile);
  const simulator = info.includes("<key>CFBundleSupportedPlatforms</key>\n\t<array>\n\t\t<string>iPhoneSimulator</string>");
  const mobile = flat ? simulator ? "ios-simulator" : "ios" : undefined;
  const { identifier, executable, version } = parseMetadata(info, flutter ? "flutter" : mobile);
  if (flat) directory(app, ["Assets", "Info.plist", "_CodeSignature", executable].sort());
  else {
    directory(contents, [...(flutter ? ["Frameworks"] : []), "Info.plist", "MacOS", "Resources", "_CodeSignature"]);
    directory(join(contents, "MacOS"), [executable]);
  }
  const file = join(contents, flat ? "" : "MacOS", executable);
  if (!(regular(file).mode & 0o111)) throw new Error("Bundle executable lost its executable permission");
  const data = readFileSync(file);
  const resources = codeResources(contents);
  const slices = verifyAdHoc(data, { identifier, info, resources, mobile });
  let frameworks: FrameworkProof[] | undefined;
  if (flutter) {
    const parent = join(contents, "Frameworks");
    directory(parent, ["App.framework", "FlutterMacOS.framework"]);
    frameworks = [frameworkProof(parent, "App"), frameworkProof(parent, "FlutterMacOS")];
    if (slices.length !== frameworks[0].slices.length || frameworks.some(framework =>
      slices.some(slice => !framework.slices.some(nested => nested.arch === slice.arch)))) {
      throw new Error("Framework CPUs do not match the application");
    }
  }
  const resourceCount = checkResources(join(contents, flat ? "Assets" : "Resources"), resources, frameworks, flat ? info : undefined);
  return { signature: "ad hoc (rcodesign)" as const, identifier, executable, version, resourceCount, mobile,
    sha256: sha256(data), infoSha256: sha256(info), resourcesSha256: sha256(resources), slices, frameworks };
}

export function createBundle(host: Arch, app: string, executable: string, info: AppInfo, resources?: string, mobile?: IOSPlatform) {
  const files = resources ? resourceFiles(resources) : [];
  const contents = mobile ? app : join(app, "Contents");
  const assets = join(contents, mobile ? "Assets" : "Resources");
  const plist = metadata(info, mobile);
  mkdirSync(app);
  if (!mobile) mkdirSync(join(contents, "MacOS"), { recursive: true });
  mkdirSync(assets);
  writeFileSync(join(contents, "Info.plist"), plist);
  const program = join(contents, mobile ? "" : "MacOS", info.executable);
  copyFileSync(executable, program);
  chmodSync(program, 0o755);
  for (const file of files) {
    const target = join(assets, file);
    mkdirSync(dirname(target), { recursive: true });
    copyFileSync(join(resources!, file), target);
    chmodSync(target, 0o644);
  }
  signStagedBundle(host, app);
  const result = verifyBundle(app);
  if (result.mobile !== mobile || result.identifier !== info.identifier || result.executable !== info.executable ||
      result.resourceCount !== files.length || result.version !== info.version) throw new Error("Signed app metadata changed");
  return result;
}
