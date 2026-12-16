import { join } from "node:path";
import type { inspect } from "../../core/inspect";
import type { Arch } from "../../core/platform";
import { capture } from "../../core/process";
import { runnerHome } from "../../core/runtime";
import { treeHash } from "../../packaging/inventory";
import { obtain } from "../../setup/download";
import { installVerified } from "../../setup/installation";
import type { DesktopProfile } from "../types";
import { appArchive, chromiumApps, releases, type ChromiumApp } from "./releases";

type Inventory = Awaited<ReturnType<typeof inspect>>;

export function matchesChromiumApp(app: ChromiumApp, info: Inventory | undefined, arch: Arch) {
  const release = releases[app];
  if (!info || !("bundleId" in info) || info.bundleId !== release.bundleId || info.version !== release.version ||
      info.main.name !== release.main || info.main.sha256 !== release[arch].executable) return false;
  const engine = info.embedded.find(f => f.name === release.framework);
  const matches = (file: Inventory["main"]) => file.slices.some(s => s.arch === arch && s.platform === "macOS");
  return engine?.sha256 === release[arch].engine && matches(info.main) && matches(engine);
}

export function verifyChromiumApp(app: ChromiumApp, arch: Arch, directory: string) {
  const release = releases[app];
  if (treeHash(directory) !== release[arch].tree) {
    throw new Error(release.title + " bundle SHA-256 mismatch for " + arch);
  }
}

function appPath(app: ChromiumApp, arch: Arch) {
  const release = releases[app];
  return join(runnerHome(), "apps", app, release.version, arch, release.title + ".app");
}

function install(app: ChromiumApp, arch: Arch, from?: string) {
  const destination = appPath(app, arch);
  const release = releases[app];
  const reused = installVerified(destination, ["bsdtar"], scratch => {
    const file = obtain(appArchive(app, arch), from);
    const result = capture(["bsdtar", "--no-same-owner", "--no-same-permissions", "-xf", file],
      scratch, { PATH: process.env.PATH, TMPDIR: scratch }, undefined, 180_000);
    if (result.status !== 0) throw new Error("Cannot extract " + release.title + ". " + result.stderr.toString().slice(-400));
    return join(scratch, app === "chromium" ? "chrome-mac" : "", release.title + ".app");
  }, dir => verifyChromiumApp(app, arch, dir));
  return {
    name: release.title, system: "macos", arch, release: release.version,
    bundleId: release.bundleId, sha256: release[arch].executable, reused,
  };
}

export const chromiumProfiles = chromiumApps.map<DesktopProfile>(name => {
  const { title, version } = releases[name];
  return {
    kind: "desktop", name, title,
    initialWindow: name === "chromium" ? "New Tab" : undefined,
    path: arch => appPath(name, arch),
    setup: { name, install: (archs, from) => archs.map(arch => install(name, arch, from)) },
    matches: (target, arch) => matchesChromiumApp(name, target.inventory, arch),
    mismatch: title + " requires the pinned " + version + " app and framework for this CPU",
    note: title + " uses private framework adapters and software rendering",
    warning: title + " compatibility is experimental. Use trusted local files.",
  };
});
