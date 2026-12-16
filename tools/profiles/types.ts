import type { inspect } from "../core/inspect";
import type { Arch } from "../core/platform";
import type { capture, Evidence } from "../core/process";
import type { FFmpegCommand } from "./ffmpeg/bottles";
import type { CliName } from "./homebrew/bottles";

type InstalledApp = {
  name: string;
  release: string;
  system: string;
  arch: Arch;
  reused: boolean;
  sha256: string;
};

export type Setup = {
  name: string;
  signer?: boolean;
  graphics?: boolean;
  install: (archs: Arch[], from?: string) => InstalledApp[] | Promise<InstalledApp[]>;
};

type Identity = { sha256?: string; inventory?: Awaited<ReturnType<typeof inspect>> };

type InstalledProfile = {
  setup: Setup;
  path: (arch: Arch) => string;
  matches: (target: Identity, arch: Arch) => boolean;
};

export type Run = (cwd: string, cases: string[][]) => ReturnType<typeof capture>[];

type BottleProfile = {
  note: string;
  libraries: (file: string, arch: Arch) => Record<string, Buffer> | undefined;
  copyLicenses: (file: string, destination: string) => void;
};

export type CommandProfile = InstalledProfile & {
  verify: (host: Arch, run: Run, report: Evidence, artifacts?: string) => void;
  testRequirements?: (host: Arch) => string[];
} & (
  | { kind: "homebrew"; name: CliName; bottle: BottleProfile }
  | { kind: "ffmpeg"; name: FFmpegCommand; bottle: BottleProfile }
  | { kind: "ripgrep"; name: "ripgrep"; bottle?: never }
);

export type DesktopProfile = InstalledProfile & {
  kind: "desktop";
  name: "deephud" | "butterfly";
  title: string;
  mismatch: string;
  note: string;
  warning: string;
  guestTools?: string[];
};
