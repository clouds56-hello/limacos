import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { obtain, runnerHome, verifyHash } from "../../setup/download";
import { capture } from "../../core/process";
import { sha256, verifyElf } from "../../core/runtime";
import { hostArch, type Arch } from "../../core/platform";
import type { CommandProfile } from "../types";
import { verifyRipgrep } from "./checks";
import { builds, release, ripgrepPath, type System } from "./release";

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

export const ripgrepProfile: CommandProfile = {
  kind: "ripgrep",
  name: "ripgrep",
  setup: {
    name: "ripgrep",
    install: (archs, from) => [install("linux", hostArch(), from), ...archs.map(arch => install("macos", arch, from))],
  },
  path: arch => ripgrepPath("macos", arch),
  matches: (target, arch) => target.sha256 === builds.macos[arch].executable,
  testRequirements: host => existsSync(ripgrepPath("linux", host)) ? [] : ["Missing Linux reference. Run bun mac.ts setup ripgrep"],
  verify: ({ host }, run, report, artifacts) => verifyRipgrep(host, run, report, artifacts),
};
