import { existsSync } from "node:fs";
import { armGuest } from "../arm64/guest";
import { discoverDarling } from "../setup/darling";
import { architectures, hostArch, jar, probePlatform, toolOutput } from "./platform";
import { checkLauncher, packaged, root } from "./runtime";

function guiRequirements() {
  const missing = ["clang", "clang++", "ld64.lld", "pkg-config"].filter(name => !Bun.which(name));
  if (!toolOutput("pkg-config", "--modversion", "Qt6Widgets", "Qt6Test")) missing.push("Qt6Widgets and Qt6Test");
  return missing;
}

export function doctor() {
  const host = hostArch();
  const archs = architectures.map(probePlatform);
  const { launcher, managed, error: darlingError } = discoverDarling(host);
  const missingLauncher = packaged ? [] : ["cargo", "rustc", "cc"].filter(tool => !Bun.which(tool));
  if (packaged) {
    try {
      checkLauncher(root, host);
    } catch (error) {
      missingLauncher.push(error instanceof Error ? error.message : String(error));
    }
  }
  return {
    host,
    managed, darlingError,
    armGuest: host === "x86_64" && !process.env.DARLING_BIN ? armGuest() : undefined,
    platforms: archs,
    tools: {
      rust: packaged ? "prepared runtime" : toolOutput("rustc", "--version"), bun: Bun.version,
      darling: launcher,
      qemu: archs.filter(p => p.translator).map(p => toolOutput(p.translator!, "--version").split("\n")[0]),
    },
    missing: {
      launcher: missingLauncher,
      darling: [] as string[],
      aapt2: [...(existsSync(jar) ? [] : ["Apktool JAR at " + jar]), ...(!Bun.which("unzip") ? ["unzip"] : [])],
      counter: packaged ? [] : guiRequirements(),
      inspect: ["llvm-otool", "llvm-lipo", "plistutil"].filter(name => !Bun.which(name)),
      hello: Bun.which("go") ? [] : ["go"],
    },
  };
}

type Doctor = ReturnType<typeof doctor>;
type Optional = "managed" | "darlingError" | "armGuest";
export type Health = Omit<Doctor, Optional> & Partial<Pick<Doctor, Optional>>;
