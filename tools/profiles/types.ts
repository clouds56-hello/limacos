import type { inspect } from "../core/inspect";
import type { Arch } from "../core/platform";
import type { capture, Evidence } from "../core/process";
import type { ChromiumApp } from "./chromium/releases";
import type { FFmpegCommand } from "./ffmpeg/bottles";
import type { CliName } from "./homebrew/bottles";
import type { Interpreter } from "./interpreters/releases";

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

type Identity = { sha256?: string; file?: string; inventory?: Awaited<ReturnType<typeof inspect>> };

type InstalledProfile = {
  setup: Setup;
  path: (arch: Arch) => string;
  matches: (target: Identity, arch: Arch) => boolean;
};

export type Run = (cwd: string, cases: string[][]) => ReturnType<typeof capture>[];

type CommandResources = {
  note: string;
  libraries: (file: string, arch: Arch) => Record<string, Buffer> | undefined;
  copyLicenses: (file: string, destination: string) => void;
};

export type CommandProfile = InstalledProfile & {
  verify: (platform: { host: Arch; arch: Arch }, run: Run, report: Evidence, artifacts?: string) => void;
  testRequirements?: (host: Arch) => string[];
} & (
  | { kind: "homebrew"; name: CliName; resources: CommandResources }
  | { kind: "interpreter"; name: Interpreter; resources: CommandResources }
  | { kind: "ffmpeg"; name: FFmpegCommand; resources: CommandResources }
  | { kind: "ripgrep"; name: "ripgrep"; resources?: never }
);

export type DesktopProfile = InstalledProfile & {
  kind: "desktop";
  name: "deephud" | "butterfly" | ChromiumApp;
  title: string;
  initialWindow?: string;
  mismatch: string;
  note: string;
  warning: string;
  guestTools?: string[];
};
