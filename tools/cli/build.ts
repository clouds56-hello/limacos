import { lstatSync, readFileSync } from "node:fs";
import { verifyBundle } from "../build/app";
import { verifyStandalone } from "../build/signature";
import { buildRust } from "../build/rust";
import { buildFlutter } from "../build/flutter";
import { buildIOS } from "../build/ios";
import { architectures } from "../core/platform";
import { chooseArch } from "../planning/architecture";
import { forDisplay } from "../core/privacy";
import type { Options } from "./arguments";
import { print, showSignature } from "./output";

export async function build(mode: "build" | "verify-signature", input: string, values: Options) {
  if (!input || values.from !== undefined || values.vm || values.prefix || values.recipe || values.runtime ||
    values["cli-only"] || (mode === "verify-signature" && values.arch)) {
    throw new Error("Expected " + mode + (mode === "build" ? " <project> [--arch both]" : " <file>"));
  }
  const identifier = values["bundle-id"];
  const platform = values.platform ?? "macos";
  if (platform !== "macos" && platform !== "ios" && platform !== "ios-simulator") {
    throw new Error("Expected --platform macos, ios or ios-simulator");
  }
  if (platform !== "macos" && (!identifier || values.tauri || values.flutter || values.bin !== undefined)) {
    throw new Error("iOS needs --bundle-id and a Rust staticlib with src/main.m. Omit --bin, --tauri and --flutter");
  }
  if (values.flutter && (!identifier || values.tauri || values.bin !== undefined || values.resources !== undefined)) {
    throw new Error("Use --flutter with --bundle-id and specify assets in pubspec.yaml. Rust options are unavailable");
  }
  if (values.resources !== undefined && ((!identifier && !values.tauri) || !values.resources)) {
    throw new Error("--resources needs a directory and --bundle-id or --tauri");
  }
  const archs = chooseArch(values.arch ?? (platform === "ios" ? "arm64" : "both"),
    platform === "ios" ? ["arm64"] : architectures);
  const report = forDisplay(mode === "verify-signature"
    ? (lstatSync(input).isDirectory() ? verifyBundle(input) : verifyStandalone(readFileSync(input)))
    : platform !== "macos" ? buildIOS(input, archs, platform, identifier!, values.output, values.resources)
    : values.flutter ? await buildFlutter(input, archs, identifier!, values.output)
    : buildRust(input, archs, values.bin, values.output, identifier !== undefined || values.tauri
      ? { identifier, resources: values.resources, tauri: values.tauri } : undefined));
  if (values.json) print(report);
  else {
    if ("output" in report) console.log("Built " + report.output);
    showSignature(report);
  }
  return 0;
}
