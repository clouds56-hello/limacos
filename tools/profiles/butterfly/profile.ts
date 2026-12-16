import { existsSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { inspect } from "../../core/inspect";
import { obtain, runnerHome, verifyHash, type Asset } from "../../setup/download";
import { capture } from "../../core/process";
import type { Arch } from "../../core/platform";
import type { DesktopProfile } from "../types";

const release = "2.6.4";
const bundleId = "dev.linwood.butterfly";
export const butterflyArchive: Asset = {
  name: "linwood-butterfly-macos.zip",
  url: "https://github.com/LinwoodDev/Butterfly/releases/download/v2.6.4/linwood-butterfly-macos.zip",
  sha256: "8dfa4da6ae16038675f90aea3dd3bf96daf4aa168bfb2a8b8b4c4bf959e2e2c4",
};
const executable = "e627e683273d665ae9319b9d43f6937d9724e5d75ebc800594603fb0f91d5173";
// These are hashes of universal binaries. The Dart lookup and rendering
// adapters depend on the contents of both the app and its embedded code.
const frameworks = {
  App: "4ec34f68b07093942c867d992682dbc9ff38bb9af5257fa30e10e2e904e618a9",
  FlutterMacOS: "46fab586346a0b574baff78682244d0ec4a0226a27e5fb45a4a6b24dd75c8f78",
  PDFium: "bb421a01e2dcdb9253f06cd2621c700cadd11619fd178d09fc254d215282a2df",
  lw_sysapi: "f88b4949c73bb195901fea009d87c1ad314aeafb76957c16f801899076de57e6",
  objective_c: "cc06db4b2596ba004bbe0e4fef31745ea6f901cc4138e267be28579685c86743",
  pdfium_dart: "3576c36e5df24ea538be1eda2df8f6cbf7c5fb96483175933bf6de19c9e0fcdd",
  pdfrx_pdfium_gate: "3b6e4107394221866908a0528ecf5313dc65c56fcd2a17bfff4fc8fb32f9f3af",
  rust_lib_onenote_parser: "160b2360008053725ea730c6c47030a3023e2caf7e5fdaeecc6af4a405b12c78",
};
const embedded = Object.entries(frameworks).map(([name, sha256]) => ({
  name, sha256, path: "Contents/Frameworks/" + name + ".framework/Versions/A/" + name,
}));

function butterflyPath() {
  return join(runnerHome(), "apps", "butterfly", release, "butterfly.app");
}

export function isButterfly(info: Awaited<ReturnType<typeof inspect>> | undefined, arch: Arch) {
  if (!info || !("bundleId" in info) || info.bundleId !== bundleId || info.version !== release ||
      info.main.name !== "Contents/MacOS/butterfly" || info.main.sha256 !== executable ||
      info.embedded.length !== embedded.length) return false;
  const matches = (file: typeof info.main) => file.slices.some(s => s.arch === arch && s.platform === "macOS");
  return matches(info.main) && embedded.every(({ path, sha256 }) =>
    info.embedded.some(f => f.name === path && f.sha256 === sha256 && matches(f)));
}

export function verifyButterfly(file: string) {
  verifyHash(file, executable);
  const app = dirname(dirname(dirname(file)));
  for (const { name, sha256, path } of embedded) {
    const publicName = join(app, "Contents/Frameworks", name + ".framework", name);
    if (realpathSync(publicName) !== join(app, path)) throw new Error("Unexpected Butterfly framework link " + name);
    verifyHash(publicName, sha256);
  }
}

async function setupButterfly(archs: Arch[], from?: string) {
  const destination = butterflyPath();
  const directory = dirname(destination);
  const reused = existsSync(destination);
  async function check(path: string) {
    const info = await inspect(path);
    if (!archs.every(arch => isButterfly(info, arch))) throw new Error("Unexpected Butterfly bundle");
    verifyButterfly(join(realpathSync(path), info.main.name));
  }
  if (!reused) {
    const archive = obtain(butterflyArchive, from);
    mkdirSync(directory, { mode: 0o700, recursive: true });
    const stage = mkdtempSync(join(directory, ".unpack-"));
    try {
      const r = capture(["bsdtar", "--no-same-owner", "--no-same-permissions", "-xf", archive],
        stage, { PATH: process.env.PATH }, undefined, 90_000);
      if (r.status !== 0) throw new Error("Cannot extract Butterfly. " + r.stderr.toString().slice(-512));
      const app = join(stage, "butterfly.app");
      await check(app);
      renameSync(app, destination);
    } finally {
      rmSync(stage, { recursive: true, force: true });
    }
  } else await check(destination);
  return archs.map(arch => ({ name: "Butterfly", system: "macos", arch, reused, release, bundleId, sha256: executable }));
}

export const butterflyProfile: DesktopProfile = {
  kind: "desktop",
  name: "butterfly",
  title: "Linwood Butterfly",
  setup: { name: "butterfly", graphics: true, install: setupButterfly },
  path: butterflyPath,
  matches: (target, arch) => isButterfly(target.inventory, arch),
  mismatch: "Butterfly compatibility requires the pinned " + release + " executable and frameworks",
  note: "Butterfly compatibility uses Skia on software Vulkan. MPS image scaling is unavailable",
  warning: "Butterfly uses Skia on software Vulkan. MPS image scaling is unavailable.",
};
