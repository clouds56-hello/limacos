import { expect, test } from "bun:test";
import { basename } from "node:path";
import { architectures } from "../core/platform";
import { cliTools } from "./homebrew/bottles";
import { cliNames, desktopProfile, installedProfile, matchCommand, setupFor } from "./registry";

test("named Homebrew profiles agree with setup and hash identification on both CPUs", () => {
  expect(cliNames).toEqual(cliTools.map(tool => tool.name));
  expect(installedProfile("cli-tools")).toBeUndefined();
  expect(setupFor("cli-tools")?.signer).toBe(true);
  for (const tool of cliTools) {
    const profile = installedProfile(tool.name)!;
    const setup = setupFor(tool.name)!;
    expect(profile.kind).toBe("homebrew");
    expect(setup.install).toBe(profile.setup.install);
    expect(setup.signer).toBe(tool.libraries.length > 0);
    for (const arch of architectures) {
      expect(basename(profile.path(arch))).toBe(tool.name);
      expect(profile).toBe(matchCommand(tool[arch], arch)!);
      expect(profile.matches({}, arch)).toBe(false);
    }
  }
});

test("the media commands share a single installer and retain distinct identity checks", () => {
  const ffmpeg = installedProfile("ffmpeg")!;
  const ffprobe = installedProfile("ffprobe")!;
  expect(ffmpeg.setup).toBe(ffprobe.setup);
  expect(setupFor("ffmpeg")).toMatchObject({ name: "ffmpeg", signer: true });
  expect(setupFor("ffprobe")).toBeUndefined();
  for (const arch of architectures) {
    expect(basename(ffmpeg.path(arch))).toBe("ffmpeg");
    expect(basename(ffprobe.path(arch))).toBe("ffprobe");
  }
  const sha256 = "05ae2139d06ec89c0526bc35b58ee5dee7db03c1589db6ac30615efc3f05e17d";
  expect(ffmpeg).toBe(matchCommand(sha256, "arm64")!);
  expect(ffprobe.matches({ sha256 }, "arm64")).toBe(false);
});

test("only released desktop profiles select a default recipe and desktop setup", () => {
  for (const name of ["deephud", "butterfly", "vscode", "chromium"] as const) {
    const desktop = desktopProfile(name)!;
    expect(installedProfile(name)).toBe(desktop);
    expect(desktop.matches({}, "arm64")).toBe(false);
    expect(setupFor(name)?.desktop).toBe(name);
    expect(Boolean(setupFor(name)?.graphics)).toBe(name === "butterfly");
  }
  for (const name of ["ripgrep", "jq", "tauri", "flutter", "uikit", "window", "./deephud", "constructor"]) {
    expect(desktopProfile(name)).toBeUndefined();
    expect(setupFor(name)?.desktop).toBeUndefined();
  }
  expect(installedProfile("./jq")).toBeUndefined();
  expect(installedProfile("rg")).toBeUndefined();
  expect(basename(installedProfile("ripgrep")!.path("arm64"))).toBe("rg");
});
