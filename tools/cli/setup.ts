import { architectures, chooseArch, hostArch } from "../core/platform";
import { forDisplay } from "../core/privacy";
import { setupArmGraphics } from "../arm64/graphics";
import { setupArmGuest } from "../arm64/guest";
import { setupDarling } from "../setup/darling";
import { setupGraphics } from "../setup/graphics";
import { setupSigning } from "../setup/signing";
import { setupFlutter } from "../setup/flutter-sdk";
import { setupDeepHud } from "../profiles/deephud";
import { setupRipgrep } from "../profiles/ripgrep";
import { cliTools } from "../setup/cli-bottles";
import { cliTool, setupCliTools } from "../profiles/cli-tools";
import { setupFFmpeg } from "../profiles/ffmpeg";
import { setupButterfly } from "../profiles/butterfly";
import type { Options } from "./arguments";
import { print } from "./output";

export async function setup(input: string, values: Options) {
  const tool = cliTool(input);
  const selected = input === "cli-tools" ? cliTools : tool ? [tool] : [];
  const other = ["darling", "desktop", "metal", "deephud", "butterfly", "ripgrep", "ffmpeg", "signing", "flutter"];
  if ((!selected.length && !other.includes(input)) ||
      values.recipe || values.prefix || values.runtime || values["cli-only"]) {
    throw new Error("Expected setup darling, desktop, metal, ripgrep, ffmpeg, cli-tools, a CLI name, deephud, butterfly, flutter or signing");
  }
  if (input === "signing") {
    if (values.arch !== undefined || values.vm) throw new Error("Signing uses only the Linux host CPU");
    const result = setupSigning(hostArch(), values.from);
    if (values.json) print(result);
    else console.log((result.reused ? "Verified" : "Installed") + " rcodesign " + result.version + "  " + result.host);
    return 0;
  }
  const archs = chooseArch(values.arch ?? (values.vm ? "both" : "native"), [...architectures]);
  if (values.vm && !archs.includes("arm64")) throw new Error("--vm needs an ARM64 Darling installation");
  const desktop = input === "deephud" || input === "butterfly" || input === "flutter"
    ? input : input === "desktop" ? "window" : undefined;
  const graphics = input === "metal" || input === "butterfly" || input === "flutter";
  const runtimes = input === "flutter" && !archs.includes(hostArch()) ? [...archs, hostArch()] : archs;
  const result = forDisplay({
    ...setupDarling(runtimes, values.from), boot: values.vm ? setupArmGuest(values.from) : undefined,
    flutter: input === "flutter" ? await setupFlutter(hostArch(), values.from) : undefined,
    signer: input === "flutter" || input === "ffmpeg" || selected.some(tool => tool.libraries.length)
      ? setupSigning(hostArch(), values.from) : undefined,
    graphics: graphics ? archs.map(arch => setupGraphics(arch, values.from))
      : values.vm && desktop ? [setupGraphics("arm64", values.from)] : undefined,
    guestGraphics: values.vm && (graphics || desktop) ? setupArmGraphics(values.from, desktop) : undefined,
    apps: input === "deephud" ? await setupDeepHud(archs, values.from)
      : input === "butterfly" ? await setupButterfly(archs, values.from)
      : input === "ffmpeg" ? setupFFmpeg(archs, values.from)
      : selected.length ? setupCliTools(selected, archs, values.from)
      : input === "ripgrep" ? setupRipgrep(hostArch(), archs, values.from) : undefined,
  });
  if (values.json) print(result);
  else for (const entry of result.builds) {
    console.log((entry.reused ? "Verified" : "Installed") + " Darling " + result.build + "  " + entry.arch);
  }
  if (!values.json && result.boot) console.log("Verified ARM64 Linux boot files");
  if (!values.json && result.flutter) console.log("Verified Flutter " + result.flutter.flutter + " and rcodesign " + result.signer!.version);
  if (!values.json && result.guestGraphics) console.log("Verified " + result.guestGraphics.length + " ARM64 graphics packages");
  if (!values.json) for (const build of result.graphics ?? []) console.log("Verified " + build.version + "  " + build.arch);
  if (!values.json) for (const app of result.apps ?? []) {
    console.log((app.reused ? "Verified " : "Installed ") + app.name + " " + app.release + "  " + app.system + " " + app.arch);
  }
  return 0;
}
