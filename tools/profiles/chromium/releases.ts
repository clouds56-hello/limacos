import type { Arch } from "../../core/platform";
import type { Asset } from "../../setup/download";

export const chromiumApps = ["vscode", "chromium"] as const;
export type ChromiumApp = typeof chromiumApps[number];

export function isChromiumApp(value: unknown): value is ChromiumApp {
  return value === "vscode" || value === "chromium";
}

export const codeRevision = "b0a88f1ae0e77a6c2f8c67a67ff4f514ab307a97";
const snapshot = "1774533";

// Pin the full extracted tree as well as the two images used to select the
// adapter. This includes JavaScript, helper apps and dynamic modules.
export const releases = {
  vscode: {
    title: "Visual Studio Code",
    bundleId: "com.microsoft.VSCode",
    version: "1.151.0",
    main: "Contents/MacOS/Code",
    framework: "Contents/Frameworks/Electron Framework.framework/Versions/A/Electron Framework",
    x86_64: {
      archive: "26ef6851ce3059962830f876eb754a768a588c423e4c33ef89e20e842d25e027",
      executable: "c5cca8b169fed3c5ec55775ffe57b45877643760fb2420f17c674421874276af",
      engine: "9c65b0fcc0de86b8696607f988ec49d486bff9af2ce0771edb3543fab5d19d54",
      tree: "ef8025af29af39e2dc645f511dc240c2cfc932eb6f7a3207ea0fa3f60894fa8b",
    },
    arm64: {
      archive: "8c989517a3b48e8e76e27265c82bfe37b4817919aa67d6303aa5a0e7531a6624",
      executable: "81244953f2f66b4baabf8701231bb1b4cc11ddabf8566053648c78663a563f83",
      engine: "038615f4e3021512b41f2f52c636f6b3f654863b379c19a2f787d5a950894871",
      tree: "693a565d5e9ce5a5c850e9f50acc08d27e274e1efd82d4bc198f05aa116622fd",
    },
  },
  chromium: {
    title: "Chromium",
    bundleId: "org.chromium.Chromium",
    version: "162.0.8221.0",
    main: "Contents/MacOS/Chromium",
    framework: "Contents/Frameworks/Chromium Framework.framework/Versions/162.0.8221.0/Chromium Framework",
    x86_64: {
      archive: "5a90938994e7f026858e3e14f6d49a9aff5ecb914f68d6d837f1558b1bc9573e",
      executable: "0f8bf65315e873dcf6c087eba1a5fc1ee7be79bfa5cb43941b598d1c32354a11",
      engine: "8c770b08977eb3642fae74eefcb746145bd1413c0f586d59c2e355525ad61794",
      tree: "27fc887c9dcffb4b9905e55a3bfa58e3d2e35c417fdef6fdd952a76a7d8d8822",
    },
    arm64: {
      archive: "1cf633fc841dfae4aadea3090d4e311e83115fc67a3890d572001b253b7bf9f6",
      executable: "6ad547199a6de93a85c11b15c008c047ad15a1f1984a451313137e5bd491ffc7",
      engine: "b02e689a20bfe38e4af7c6210375032b8c3b5efe185638dbc2e35ac4e08e7409",
      tree: "79e228e0c8cbbc4cd90181dce05f02d6d3be902aac41f733cb39e0bc04a256ef",
    },
  },
};

export function appArchive(app: ChromiumApp, arch: Arch): Asset {
  const sha256 = releases[app][arch].archive;
  if (app === "vscode") {
    const name = arch === "arm64" ? "VSCode-darwin-arm64.zip" : "VSCode-darwin.zip";
    const base = "https://vscode.download.prss.microsoft.com/dbazure/download/stable/";
    return { name, sha256, url: base + codeRevision + "/" + name };
  }
  const platform = arch === "arm64" ? "Mac_Arm" : "Mac";
  const base = "https://storage.googleapis.com/chromium-browser-snapshots/";
  // The bucket uses chrome-mac.zip for both CPUs. Give the cache distinct names.
  return {
    name: "chromium-" + platform + "-" + snapshot + ".zip", sha256,
    url: base + platform + "/" + snapshot + "/chrome-mac.zip",
  };
}
