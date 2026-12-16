import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { hostArch, type Arch } from "../../core/platform";
import { runnerHome, sha256 } from "../../core/runtime";
import { cliBottles, cliLibraryPins, cliTools, type CliName, type CliTool } from "./bottles";
import {
  bottleImports, copyBottleLicenses, relocateBottle, unpackBottle, writeBottleLicenses,
} from "../../setup/homebrew";
import { installVerified, readRegular } from "../../setup/installation";
import { signStaged } from "../../setup/signing";
import { verifyCliTool } from "./checks";
import type { CommandProfile, Setup } from "../types";

export function cliTool(name: string) {
  return cliTools.find(tool => tool.name === name);
}

export function cliRelease(name: CliName) {
  const { formula } = cliTool(name)!;
  return cliBottles.find(b => b.formula === formula)!.version;
}

function cliPath(name: CliName, arch: Arch) {
  return join(runnerHome(), "apps", "cli-tools", name, cliRelease(name), arch, name);
}

// An executable may use fewer libraries than its formula provides. For
// example, lz4 is self-contained while zstd needs the lz4 shared library.
export function toolBottles(tool: CliTool) {
  const wanted = new Set<string>(tool.libraries);
  const selected = cliBottles.flatMap(bottle => {
    const libraries = bottle.libraries.filter(([name]) => wanted.has(name));
    return libraries.length || bottle.formula === tool.formula ? [{ ...bottle, libraries }] : [];
  });
  if (selected.flatMap(b => b.libraries).length !== wanted.size) {
    throw new Error("Incomplete library list for " + tool.name);
  }
  return selected;
}

export function cliLibraries(executable: string, name: CliName, arch: Arch) {
  const { libraries } = cliTool(name)!;
  if (!libraries.length) return;
  const dir = join(dirname(executable), "lib");
  return Object.fromEntries(libraries.map(file => {
    const bytes = readRegular(dir, file);
    if (sha256(bytes) !== cliLibraryPins[file]?.[arch]) throw new Error("SHA-256 mismatch for " + file);
    return [file, bytes];
  }));
}

function buildTool(tool: CliTool, arch: Arch, scratch: string, from?: string) {
  const dest = join(scratch, "installed");
  mkdirSync(dest);
  if (tool.libraries.length) mkdirSync(join(dest, "lib"));
  const bottles = toolBottles(tool);
  const links = bottleImports(bottles);
  const changed: string[] = [];
  for (const bottle of bottles) {
    const binaries = bottle.formula === tool.formula ? [tool.name] : [];
    const read = unpackBottle(bottle, arch, scratch, binaries, from);
    const write = (name: string, member: string, binary: boolean) => {
      const bytes = read(member);
      const original = sha256(bytes);
      relocateBottle(bytes, arch, name, links, bottle);
      const file = join(dest, binary ? "" : "lib", name);
      writeFileSync(file, bytes, { mode: binary ? 0o755 : 0o644, flag: "wx" });
      if (sha256(bytes) !== original) changed.push(file);
    };
    for (const bin of binaries) write(bin, "bin/" + bin, true);
    for (const [name, member] of bottle.libraries) write(name, "lib/" + (member ?? name), false);
    writeBottleLicenses(dest, bottle, read);
  }
  if (changed.length) signStaged(hostArch(), ...changed);
  return dest;
}

function setupCliTools(tools: readonly CliTool[], archs: Arch[], from?: string) {
  return tools.flatMap(tool => archs.map(arch => {
    const { name } = tool;
    const dest = dirname(cliPath(name, arch));
    const reused = installVerified(dest, ["tar"], scratch => buildTool(tool, arch, scratch, from), dir => {
      if (sha256(readRegular(dir, name)) !== tool[arch]) throw new Error("SHA-256 mismatch for " + name);
      cliLibraries(join(dir, name), name, arch);
      for (const bottle of toolBottles(tool)) {
        for (const license of bottle.licenses) readRegular(join(dir, "licenses", bottle.formula), license);
      }
    });
    return { name, release: cliRelease(name), system: "macos", arch, reused, sha256: tool[arch] };
  }));
}

function setup(name: string, tools: readonly CliTool[]): Setup {
  return {
    name,
    signer: tools.some(tool => tool.libraries.length > 0),
    install: (archs, from) => setupCliTools(tools, archs, from),
  };
}

export const cliGroup = setup("cli-tools", cliTools);

export const homebrewProfiles = cliTools.map<CommandProfile>(tool => ({
  kind: "homebrew",
  name: tool.name,
  setup: setup(tool.name, [tool]),
  path: arch => cliPath(tool.name, arch),
  matches: (target, arch) => target.sha256 === tool[arch],
  resources: {
    note: "Homebrew " + tool.name + " " + cliRelease(tool.name),
    libraries: (file, arch) => cliLibraries(file, tool.name, arch),
    copyLicenses: (file, dest) => copyBottleLicenses(file, dest, toolBottles(tool)),
  },
  verify: (_platform, run, report, artifacts) => verifyCliTool(tool.name, run, report, artifacts),
}));
