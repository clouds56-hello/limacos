import type { Arch } from "../core/platform";
import { butterflyProfile } from "./butterfly/profile";
import { deephudProfile } from "./deephud/profile";
import { ffmpegProfiles } from "./ffmpeg/profile";
import { cliGroup, homebrewProfiles } from "./homebrew/profile";
import { ripgrepProfile } from "./ripgrep/profile";

const commands = [...homebrewProfiles, ...ffmpegProfiles, ripgrepProfile];
const desktops = [deephudProfile, butterflyProfile];

export const cliNames = homebrewProfiles.map(profile => profile.name);

export function desktopProfile(name?: string) {
  return desktops.find(profile => profile.name === name);
}

// A name selects an installation to inspect. Only the pinned executable for
// the requested CPU can select its libraries, guest support and tests.
export function installedProfile(name: string) {
  return commands.find(profile => profile.name === name) ?? desktopProfile(name);
}

export function matchCommand(sha256: string | undefined, arch: Arch) {
  if (sha256) return commands.find(profile => profile.matches({ sha256 }, arch));
}

export function setupFor(name: string) {
  const profile = installedProfile(name);
  const setup = name === cliGroup.name ? cliGroup : profile?.setup;
  if (setup?.name !== name) return;
  return { ...setup, desktop: profile?.kind === "desktop" ? profile.name : undefined };
}
