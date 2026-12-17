import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { Frame } from "../../testing/frame";
import type { ChromiumApp } from "./releases";

export const titles = {
  vscode: "Runner Code",
  chromium: "Runner Chromium",
  extension: "[Extension Development Host] Visual Studio Code",
};
// Keep the development project separate from logs and the editor profile.
export const extensionProject = "extensions/runner.sample-1.2.3";
export const extensionDocument = join(extensionProject, "result.txt");
export const typedText = "hello from macos 42";

const page = `<!doctype html>
<meta charset=utf-8><title>Runner Chromium</title>
<style>
  body { margin: 0; background: #152749; color: white; font: 28px Helvetica, sans-serif }
  main { padding: 56px }
  button { font: inherit; color: #073142; background: #5ce7ce; border: none; padding: 18px 48px; border-radius: 9px }
  h1 { font-size: 56px }
</style>
<main>
  <p>LOCAL BROWSER TEST</p>
  <h1>Chromium on macOS</h1>
  <button>Run JavaScript</button>
</main>
<script>
  document.querySelector('button').onclick = function () {
    this.textContent = 6 * 7;
    document.body.style.background = '#0e735d';
    document.title = 'Runner Result ' + this.textContent;
  };
</script>`;

const modifiedBorder = "ff8954";
const tabStripe = Buffer.from(modifiedBorder.repeat(8), "hex");

// Keep optional services and welcome prompts out of offline tests.
const offlineEditor = {
  "update.mode": "none",
  "extensions.autoCheckUpdates": false,
  "extensions.autoUpdate": false,
  "workbench.startupEditor": "none",
  "telemetry.telemetryLevel": "off",
  "chat.disableAIFeatures": true,
  "workbench.welcomePage.walkthroughs.openOnInstall": false,
  "workbench.tips.enabled": false,
  "window.restoreWindows": "none",
  "window.confirmBeforeClose": "never",
};

// A fixed title and hidden breadcrumbs keep local paths out of captures.
const editor = {
  ...offlineEditor,
  "workbench.startupEditor": "newUntitledFile",
  "window.title": "Runner Code",
  "editor.fontSize": 23,
  "editor.cursorBlinking": "solid",
  "editor.cursorWidth": 3,
  "files.autoSave": "off",
  "editor.minimap.enabled": false,
  "workbench.editor.restoreViewState": false,
  "workbench.editor.enablePreview": false,
  "workbench.editor.highlightModifiedTabs": true,
  "breadcrumbs.enabled": false,
  "editor.renderLineHighlight": "all",
  "workbench.colorCustomizations": {
    "editor.background": "#15243B",
    "editor.foreground": "#D6F5FF",
    "editorCursor.foreground": "#FFC764",
    "editor.lineHighlightBackground": "#23456A",
    "editorLineNumber.activeForeground": "#7EF0D8",
    "editorGutter.background": "#15243B",
    "tab.activeModifiedBorder": "#" + modifiedBorder,
    "tab.unfocusedActiveModifiedBorder": "#" + modifiedBorder,
    "statusBar.background": "#126562",
    "statusBar.noFolderBackground": "#126562",
    "titleBar.activeBackground": "#162339"
  }
};

export function fixture(app: ChromiumApp | "extension", directory: string, data = "./data") {
  const flags = ["--disable-extensions"];
  if (app === "chromium") {
    return flags.concat("--user-data-dir=./data", "--disable-sync", "--window-size=800,540",
      "--window-position=40,64", "--disable-breakpad", "--host-resolver-rules=MAP * ~NOTFOUND",
      "--app=data:text/html," + encodeURIComponent(page));
  }
  const settings = join(directory, "data/User");
  mkdirSync(settings, { recursive: true });
  writeFileSync(join(settings, "settings.json"), JSON.stringify(app === "extension" ? offlineEditor : editor));
  const project = join("/Volumes/SystemRoot", directory);
  if (app === "extension") {
    const source = join(project, extensionProject);
    return flags.concat("--extensionDevelopmentPath=" + source, "--extensionTestsPath=" + join(source, "suite.js"),
      "--user-data-dir=" + data);
  }
  writeFileSync(join(directory, "demo.txt"), "");
  const url = pathToFileURL(join(project, "demo.txt"));
  return flags.concat("--user-data-dir=" + data, "--file-uri=" + url.href);
}

// The highlighted line can appear before the editor accepts keyboard
// input. Look for the solid insertion cursor on that line without skipping
// pixels the way the larger color regions do.
function hasCursor(frame: Frame, y: number) {
  const stride = 3 * frame.width;
  const match = (offset: number) => frame.pixels.readUIntBE(offset, 3) === 0xffc764;
  for (let i = y * stride; i < (y + 1) * stride; i += 3) {
    if (match(i) && match(i - 5 * stride) && match(i + 5 * stride)) return true;
  }
  return false;
}

// Locate the actual control or active line. The menu bar, infobar and
// sidebars can shift the content on either CPU.
function bounds(frame: Frame, rgb: number) {
  const { width, height, pixels } = frame;
  let left = width, top = height, right = -1, bottom = -1, count = 0;
  for (let y = 0; y < height; y += 3) {
    for (let x = 0; x < width; x += 3) {
      if (pixels.readUIntBE(3 * (width * y + x), 3) !== rgb) continue;
      ++count;
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
    }
  }
  return { x: Math.floor((left + right) / 2), y: Math.floor((top + bottom) / 2),
    width: right - left, height: bottom - top, count };
}

export function control(frame: Frame, app: ChromiumApp, after: boolean) {
  if (frame.width !== 1280 || frame.height !== 800 || frame.pixels.length !== 3 * 1280 * 800) return;
  if (app === "chromium") {
    const button = bounds(frame, 0x5ce7ce);
    if (button.height < 48 || button.count < 500 || (after ? button.width > 180 : button.width < 200)) return;
    if (bounds(frame, after ? 0x0e735d : 0x152749).count > 18_000) return button;
    return;
  }
  const line = bounds(frame, 0x23456a);
  if (line.width < 360 || line.height < 13 || line.height > 48 || line.count < 550) return;
  if (bounds(frame, 0x15243b).count < 15_000) return;
  const text = bounds(frame, 0xd6f5ff);
  if (after ? text.count >= 20 && text.width > 100 : text.count < 20 && hasCursor(frame, line.y)) return line;
}

export function checkEditor() {
  return readFileSync("demo.txt", "utf8") === typedText;
}

// Under emulation Chromium's helpers can keep running for several minutes
// after the window closes. Keep the usual 90-second limit for a visible
// window and spend at most eight minutes in total waiting for the process.
export async function chromiumExit(
  wait: (milliseconds: number) => Promise<number | null>, visible: () => boolean,
) {
  const close = 90_000;
  const started = performance.now();
  const status = await wait(close);
  if (status !== null) return status;
  if (visible()) throw new Error("Chromium window still visible 90 seconds after Command-Q");
  // Charge the X11 query against the same deadline.
  const elapsed = Math.max(close, Math.ceil(performance.now() - started));
  const final = await wait(Math.max(0, 480_000 - elapsed));
  if (final === null) throw new Error("Chromium closed its window but did not exit within eight minutes of Command-Q");
  return final;
}

// On the translated display the title can change several seconds before
// the editor repaints. Track the tab's horizontal modified indicator too.
export function modifiedTab(frame: Frame) {
  return frame.pixels.includes(tabStripe);
}

// The translated editor can put up a sheet while its renderer is quitting.
// Compare both "The window is not responding" and "Keep Waiting" from
// tests/evidence/vscode/waiting.png, excluding the animated focus ring.
const warningTip = Buffer.from("ececec848200848200848200ececec", "hex");
const waitingText = "37797662ad1f7d393227ca2324e314d719efb9b48e6f7f8dcae3d427ea2ea332";

export function keepWaiting({ width, height, pixels }: Frame) {
  if (width !== 1280 || height !== 800 || pixels.length !== width * height * 3) return;
  for (let i = pixels.indexOf(warningTip); i >= 0; i = pixels.indexOf(warningTip, i + 1)) {
    if (i % 3) continue;
    const tip = i + 3;
    const x = (tip / 3) % width;
    const y = Math.floor(tip / 3 / width);
    if (x + 278 > width || y < 17 || y + 82 > height) continue;
    const hash = new Bun.CryptoHasher("sha256");
    for (const [left, top, w, h] of [[50, -17, 228, 18], [68, 67, 92, 15]]) {
      for (let row = 0; row < h; row++) {
        const start = tip + 3 * (left + (top + row) * width);
        hash.update(pixels.subarray(start, start + 3 * w));
      }
    }
    if (hash.digest("hex") === waitingText) return { x: x + 112, y: y + 74 };
  }
}
