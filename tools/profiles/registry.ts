import type { Arch } from "../core/platform";
import { butterflyProfile } from "./butterfly/profile";
import { chromiumProfiles } from "./chromium/profile";
import { deephudProfile } from "./deephud/profile";
import { ffmpegProfiles } from "./ffmpeg/profile";
import { cliGroup, homebrewProfiles } from "./homebrew/profile";
import { interpreterGroup, interpreterProfiles } from "./interpreters/profile";
import { interpreters } from "./interpreters/releases";
import { ripgrepProfile } from "./ripgrep/profile";

const commands = [...homebrewProfiles, ...ffmpegProfiles, ...interpreterProfiles, ripgrepProfile];
const desktops = [deephudProfile, butterflyProfile, ...chromiumProfiles];

export const cliNames = homebrewProfiles.map(profile => profile.name);
const groups = [
  { setup: cliGroup, members: cliNames },
  { setup: interpreterGroup, members: interpreters },
];

export function targetGroup(name: string) {
  return groups.find(group => group.setup.name === name)?.members;
}

function canonical(name: string) {
  return name === "python3" ? "python" : name === "nodejs" ? "node" : name;
}

export function desktopProfile(name?: string) {
  return desktops.find(profile => profile.name === name);
}

// A name selects an installation to inspect. Only the pinned executable for
// the requested CPU can select its libraries, guest support and tests.
export function installedProfile(name: string) {
  const command = canonical(name);
  return commands.find(profile => profile.name === command) ?? desktopProfile(name);
}

export function matchCommand(sha256: string | undefined, arch: Arch, file?: string) {
  if (sha256) return commands.find(profile => profile.matches({ sha256, file }, arch));
}

export function setupFor(name: string) {
  const profile = installedProfile(name);
  const setup = groups.find(group => group.setup.name === name)?.setup ?? profile?.setup;
  if (!setup || setup.name !== canonical(name)) return;
  return { ...setup, desktop: profile?.kind === "desktop" ? profile.name : undefined };
}
