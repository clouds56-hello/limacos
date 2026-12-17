# macOS and iOS application runner for Linux

Run the same development checks against ARM64 and Intel macOS binaries. The runner inspects applications, selects a CPU and runtime, prepares per-app state and records test results. Both architectures are part of the default test matrix. No Mac, Apple SDK or remote build service was used in the experiments here.

**Verified on x86_64 Linux.** Both macOS CPUs ran the original AAPT2 and ripgrep releases, [Python and Node.js](#run-python-and-nodejs), [28 Homebrew command-line tools](#run-homebrew-command-line-tools), [FFmpeg and FFprobe](#run-homebrew-ffmpeg-and-ffprobe), an Objective-C counter and a locally cross-built Rust CLI. [VS Code and Chromium](#run-vs-code-and-chromium), [DeepHUD](#test-a-released-tauri-application) and [Butterfly](#test-a-released-flutter-application) passed desktop tests with app-specific compatibility libraries on Intel and [translated ARM64](#test-both-desktop-architectures). We also built, ad hoc signed and tested three universal macOS apps on Linux using [Rust with AppKit](#build-sign-and-test-a-rust-application), [Tauri](#build-a-windowed-tauri-application) and [Flutter](#build-a-flutter-widget-application). Physical ARM64 hardware remains untested.

**Experimental iOS support.** [Trail Kit](#build-and-test-an-arm64-ios-application) runs its signed ARM64 device executable with a small UIKit adapter in the Linux guest. Both iOS Simulator CPU targets build and pass local signature checks. Simulator execution and device installation are separate, untested steps.

[Runtime design and next milestones](docs/feasibility.md) · [Reproduction and prerequisites](crates/macho-probe/README.md) · [Test recipes](recipes)

## Try it

Use Bun on Linux for setup, builds, staging and tests. The [Rust launcher](crates/launcher) runs a staged application without Bun, host Node.js, host Python, Cargo or a compiler. `doctor` shows local dependencies and CPU paths. From source, [prepare the toolchain](crates/macho-probe/README.md#reproduce) once. Local builds use locked Cargo dependencies offline.

```sh
bun mac.ts doctor
bun mac.ts plan aapt2 --arch both
bun mac.ts run aapt2 --arch arm64 -- version
bun mac.ts test --artifacts ./results
```

`aapt2` selects the macOS executable inside a local Apktool 3.0.2 JAR. `counter` selects a locally built GUI test. Each `test` invocation with `--artifacts` creates a new subdirectory containing `report.json` and output files by architecture. Test an individual workload or open the counter on a Linux desktop with the following commands.

```sh
bun mac.ts test aapt2 --arch both --json
bun mac.ts test aapt2 --arch arm64 --recipe recipes/aapt2.json
bun mac.ts test counter --arch arm64
bun mac.ts run counter --arch arm64
```

| On launch | After two clicks |
| --- | --- |
| ![Counter at 00](crates/macho-probe/evidence/start.png) | ![Counter at 02](crates/macho-probe/evidence/two.png) |

The guest owns the count, button callbacks and layout. A native Qt helper renders widgets. The headless test clicks the buttons, checks `00 → 01 → 02 → 01 → 00` and waits for a guest-initiated quit. This covers a small Objective-C interface.

## Launch without Bun

Stage one trusted application in a new directory. The directory contains a Linux executable named `mac`, a relative `launch.json` manifest and one payload directory per CPU. The launcher selects the native CPU when available. Pass application arguments after `--`.

```sh
bun mac.ts stage aapt2 --arch both --output dist/aapt
./dist/aapt/mac --verify
./dist/aapt/mac --arch arm64 -- version
./dist/aapt/mac --arch x86_64 -- version
```

For a real macOS command on x86_64 Linux, install the [ARM64 VM prerequisites](#run-arm64-darling-on-intel-linux) and [ripgrep](#test-a-released-rust-cli) first.

```sh
bun mac.ts setup ripgrep --arch both --vm
bun mac.ts stage ripgrep --arch both --vm --output dist/rg
./dist/rg/mac -- --version
./dist/rg/mac --vm --input recipes -- --sort path -n bundleId .
```

For a window, stage the built bundle with its recipe. This example uses the [Trail Kit iOS sample](#build-and-test-an-arm64-ios-application).

```sh
bun mac.ts stage "./dist/Trail Kit.app" --recipe recipes/trail-kit.json --vm --output dist/trail
./dist/trail/mac
```

The existing `bun mac.ts run` command prepares a temporary launch and calls the same Rust executable. A one-off native run normally uses the original executable and its neighboring resources. Homebrew and interpreter profiles snapshot the executable and its verified private libraries. A permanent `stage` takes a snapshot. Stage into a new directory after changing the application.

| Selected path | What remains necessary at launch |
| --- | --- |
| Native probe | Compatible Linux libraries. The counter also needs Qt |
| Translated probe | QEMU user mode and the selected Linux sysroot |
| Native Darling | The configured external launcher or the pinned managed installation. Desktop apps need a display |
| ARM64 Darling VM | `qemu-system-aarch64` and enough memory and temporary disk. Live windows also need a Linux desktop and Qt 6 Widgets |

The staged host executable targets the Linux CPU used for staging. `--arch` selects the guest. To reuse a managed installation after moving the directory, set `MAC_RUNNER_HOME` to the installation root containing `darling`. By default `mac` looks for `.mac-runner` alongside itself and then in its parent directories. The VM package carries its own guest runtime. Keep these packages local unless you have reviewed the redistribution terms for everything inside.

`--verify` checks all staged CPUs. A launch checks the selected CPU. Checksums detect changes relative to the trusted manifest. Only stage and run trusted code. See the [package guide](docs/runtime.md) for file transfers, prefix selection and troubleshooting.

## Check a project after each edit

Once the relevant [Rust](#build-and-test-a-rust-cli), [AppKit](#build-sign-and-test-a-rust-application), [Tauri](#build-a-windowed-tauri-application), [Flutter](#build-a-flutter-widget-application) or [iOS](#build-and-test-an-arm64-ios-application) prerequisites are installed, use one command per project. Use trusted source code. Local builds may execute project scripts and procedural macros.

```sh
bun mac.ts check examples/rust-cli --recipe recipes/count-lines.json
bun mac.ts check examples/rust-app --recipe recipes/color-notes.json
bun mac.ts check examples/tauri-app --recipe recipes/signal-desk.json
bun mac.ts check examples/flutter-app --recipe recipes/orbit-atlas.json
bun mac.ts check examples/ios-app --recipe recipes/trail-kit.json --artifacts ./results
```

`check` builds in a fresh temporary directory, verifies the ad hoc signature, checks the executable's identity and runs the recipe. It removes the temporary product even on failure and reuses compiler caches. Add `--json` for machine-readable results. The saved report includes the signature checks and test hashes. Use `build` to keep an executable or app for interactive use.

macOS checks default to the Linux host CPU. On Intel Linux, add `--arch both` to build a universal product and check both slices, or `--vm` to check ARM64 alone. The UIKit recipe always targets ARM64. These translated checks need the [ARM64 guest](#run-arm64-darling-on-intel-linux).

For your own [recipe](recipes), add a `build` object with a `name` without a directory or `.app` suffix. Use `resources` for a real subdirectory of the project and `bin` to select a Rust binary target when needed. The `compatibility` field selects the Tauri, Flutter or UIKit builder. A plain window recipe uses Rust with AppKit. A CLI recipe uses a Cargo binary. The separate `test` and `run` commands never build a project from a recipe.

### Verify a full installation

Use the [integration suite](tests/verify.ts) on x86_64 Linux after installing the dependencies for both CPUs, the five sample builds and the released apps below. The suite also works from a full prepared runner with the same prerequisites. Choose a new results directory.

```sh
bun tests/verify.ts ./results/full-run
```

The suite runs 92 jobs sequentially, including [four interpreter jobs](#run-python-and-nodejs), [56 Homebrew CLI jobs](#run-homebrew-command-line-tools), each released app, the Metal test, both probe CPUs and fresh builds of the sample projects. It checks that every requested CPU ran, matches the tested binaries to their signature reports and recomputes saved output hashes. Allow an hour or more for the full run under emulation. The suite writes `summary.json` as each workload finishes, keeps individual reports even if a later test fails and returns a nonzero exit code on any failure. It needs no signing credentials or network access once setup and dependency caching are complete.

To check saved results, run `bun tests/verify.ts --recheck ./results/full-run`. This reads the summary, validates each workload against the current profiles and rehashes the saved outputs. It leaves the directory untouched and needs no running guest. Use a fresh run to test a changed program or runtime.

Run `bun tests/verify-launch.ts` with a full two-CPU toolkit to check the probe, Qt counter and relocated packages. It limits executable lookup to QEMU and checks that verification and launch both reject an altered payload. The following options add checks. The `--vm` option requires x86_64 Linux.

| Options | Additional checks |
| --- | --- |
| `--chromium-apps` | Check both native versions, Chromium's DOM output and VS Code's CLI. Save a file with an editor extension and verify that Chromium renders the same text. Reject a modified editor script. Requires Xvfb and `dbus-run-session`. |
| `--vm` | Compare native and ARM64 ripgrep results and verify an archive collected from ARM64 AAPT2. |
| `--cli-tools` | Round-trip a SQLite database, compress and query its JSON export with Zstandard and jq, run compiled Lua bytecode and reject a modified dependency. Add `--vm` to exchange files between CPUs. |
| `--interpreters` | Check Python and Node.js after relocation and reject a changed Python library ZIP. Add `--vm` to read each CPU's compressed Python report with the other CPU's Node.js. |
| `--ffmpeg` | Check FLAC, PCM, H.264 and AAC with both media commands and reject a changed library. Add `--vm` for a 96,000-byte audio transfer. |

For an experimental ARM64 extension test, run `bun tests/vscode-extension.ts` on x86_64 Linux after `bun mac.ts setup vscode --arch both --vm`. It runs in a disposable guest and checks the document returned by the editor. Allow up to 25 minutes. The extension host can exit during startup even when the editor reports success, so this check is separate from the main suite.

## Source layout

| Directory | Responsibility |
| --- | --- |
| [crates/launcher](crates/launcher) | Rust host CLI, payload verification, Darling sessions, QEMU and file transfer |
| [crates/guest-session](crates/guest-session) | Rust supervisor for a live ARM64 guest window |
| [crates/macho-probe](crates/macho-probe) | Rust Mach-O loader for known inputs |
| [native](native) | Linux guest initialization, X11 display client and Qt viewer |
| [compat](compat) | macOS and iOS compatibility code for VS Code, Chromium, Flutter, Tauri, UIKit, WebKit and Metal |
| [tools](tools) | Bun modules grouped by CLI, core utilities, setup, build, packaging, ARM64 image preparation and testing |
| [tools/profiles](tools/profiles) | Per-app setup, executable and bundle checks, private libraries and test workflows |
| [tools/planning](tools/planning) | CPU and runtime selection, prerequisites, prefix policy and dependency checks |
| [recipes](recipes) | Application identity, build options and test cases |
| [examples](examples) | Offline HTML preview, Python and Node.js scripts, Rust, Tauri, Flutter and iOS projects |
| [tests](tests) | End-to-end verification and reference screenshots |

The [profile registry](tools/profiles/registry.ts) connects setup, planning, packaging and tests. A name locates an installed app. The runner checks the CPU and executable digest before applying command-specific behavior. Released desktop profiles also check the bundle and version.

For each [requested CPU](tools/planning/architecture.ts), the [planner](tools/planning/plan.ts) selects a [runtime](tools/planning/runtime.ts), checks [requirements](tools/planning/requirements.ts) and chooses a [prefix](tools/planning/prefix.ts). When the Rust launcher is available, the [dependency check](tools/planning/dependencies.ts) also inspects imports such as `@rpath`. Planning leaves the prefix untouched and never boots a VM.

Unit tests live beside the modules they exercise. The old `experiments/` paths are relative links for existing commands. Generated packages, downloads and VM files stay outside the source directories.

## Runtime selection

The project plays the developer-facing role. The [Winetricks](https://github.com/Winetricks/winetricks) idea is repeatable per-app setup. The [Proton](https://github.com/ValveSoftware/Proton) idea is a tested combination of runtime components with a single launch command. [Darling](https://github.com/darlinghq/darling) is the candidate for general macOS APIs. The local Rust probe is a small reference implementation for known test inputs.

| Linux host | macOS CPU | Probe path | Local result |
| --- | --- | --- | --- |
| x86_64 | arm64 | `qemu-aarch64` runs the ARM64 Linux loader and its Mach-O guest | AAPT2 and counter passed |
| x86_64 | x86_64 | Native Intel Linux loader | AAPT2, counter and three legacy inputs passed |
| arm64 | arm64 | Native ARM64 Linux loader | [AAPT2 passed in a full ARM64 Linux VM](docs/feasibility.md#launch-boundary). Hardware untested |
| arm64 | x86_64 | `qemu-x86_64` with an Intel Linux loader and sysroot | Planned by the CLI, hardware untested |

[QEMU user mode](https://www.qemu.org/docs/master/user/main.html) handles CPU translation for the Linux executable. The [Rust loader](crates/macho-probe/src/loader.rs) selects the corresponding Mach-O slice and adapts the Darwin ABI. The probe accepts only [pinned executables](crates/macho-probe/fixtures.sha256) or the embedded counter. This result does not establish arbitrary ARM64 app support under Darling.

- `--arch auto` prefers the host CPU when available. `native` requires the host CPU. An explicit `arm64` or `x86_64` request cannot fall back to another slice.
- `--arch both` requires both routes in `plan` or `test`. The default built-in suite tests AAPT2 and the counter twice, plus the Intel-only startup samples on x86_64. A blocked job makes the test command fail.
- `--runtime probe` or `--runtime darling` overrides automatic selection. Unknown apps default to Darling. A direct Darling launch needs matching host and guest CPUs. On Intel Linux, selected ARM64 tests boot a separate Linux guest.
- `test --json` records per-job status, elapsed time, CPU, runtime, translator, checks and output hashes. Exit code 0 means all requested checks passed. A failed or blocked test returns 1. Blocked plans and invalid requests return 2. `run` forwards the guest's exit code.

Runner diagnostics, JSON reports and saved recipe logs redact local account names, hostnames and absolute paths. The `run` command forwards the application's own output unchanged. Review application output and generated files before sharing them.

**Use trusted inputs.** The loader executes native code and Darling can access [host files](https://docs.darlinghq.org/darling-shell.html). A separate prefix organizes app state. It provides no security isolation. Keep signing keys and credentials away from these tests.

## Reuse a runtime

`prepare` creates a reusable developer toolkit in a **new** directory. It includes the Bun commands, precompiled Rust tools, sample projects and test recipes. Move it to a compatible Linux machine of the same host architecture. The CLI verifies executable CPU types and SHA-256 hashes against `runtime.lock.json`. Use `stage` in either the checkout or this toolkit to produce [a Bun-free launch directory](#launch-without-bun).

```sh
bun mac.ts prepare ./runtime --arch both
bun ./runtime/mac.ts doctor
bun ./runtime/mac.ts test --artifacts ./results
```

The prebuilt probes work without Cargo or a C++ compiler. Supply Bun for the developer commands, compatible Linux libraries, Qt for the counter and the selected translation tools. Building applications, compiling compatibility libraries and preparing VM images still require their respective toolchains. The toolkit excludes third-party Mac apps, Darling, QEMU, sysroots and SDKs. For a smaller command-line setup use `bun mac.ts prepare ./runtime-arm --arch arm64 --cli-only` and `bun ./runtime-arm/mac.ts test aapt2 --arch arm64`.

## Install the pinned Darling runtime

Use [Darling](https://github.com/darlinghq/darling) when you need its loader, services and frameworks. The installer uses the [14 December nightly](https://downloads.darlinghq.org/#/nightly/) `20261214-f201526a82`. This step needs GNU tar, xz and curl. Use an ordinary Linux account with working Unix credential sockets. Rust locks the prefix directly.

```sh
bun mac.ts setup darling
bun mac.ts doctor
bun mac.ts test aapt2 --runtime darling --arch native --artifacts ./results
bun mac.ts test aapt2 --runtime darling --recipe recipes/aapt2.json
```

The first test runs six cases including invalid resources, then checks the six compiled files and ZIP against the same reference as the Rust probe. Both commands passed on Intel Linux. The `run` and `test` commands never install a runtime. `setup` verifies [pinned archive digests](tools/setup/darling.ts), strips privileged file modes, and stages each Linux build before publishing it. Later launches recheck the launcher, server, loader and dyld. These checks cover selected files. Keep the entire runtime directory trusted.

Default storage is `.mac-runner` beside `mac.ts`. Set `MAC_RUNNER_HOME` to share an installation between checkouts. Budget roughly 300 MB of downloads and 1.6 GB each for the unpacked runtime and each initialized prefix. Save the files in `downloads` for offline installs, since upstream may rotate nightly builds. Use `setup darling --arch both --from ./archives` with the pinned `darling-20261214-f201526a82-{macho,host-x86_64,host-arm64}.tar.xz` files. The default setup only needs the shared archive and the native Linux archive.

Managed launches use Darling's non-root mode, a dedicated home and an exclusive lock on the prefix. The runner stops that prefix's server after the command. It keeps the files for the next run. Use a new `--prefix` for a clean experiment and keep other Darling processes off it.

### Keep temporary work on disk

Temporary stages, guest images and automated workloads use private directories inside the runner installation. Set `MAC_RUNNER_WORKDIR` to use another disk. The runner checks for RAM-backed work directories before launching the VM. It removes its private files after a run, including when a command fails. Leave `TMPDIR` short for small files and Unix socket aliases.

This setting leaves the download cache, persistent prefixes and requested outputs in their normal locations. Put `MAC_RUNNER_HOME` and the stage destination on disk as well. Older staged launchers need to be staged again to pick up the new storage behavior.

## Run ARM64 Darling on Intel Linux

The optional [QEMU system emulator](https://www.qemu.org/docs/master/system/arm/virt.html) runs ARM64 Linux, Darling and the macOS application in a disposable guest. Its virtual hardware has four CPUs, a serial console, no network adapter and no host filesystem mount. Command-line jobs use 5 GiB of RAM. Desktop tests use 8 GiB. This path runs the same AAPT2, ripgrep and Homebrew CLI checks as native Intel Darling.

```sh
bun mac.ts setup darling --arch both --vm
bun mac.ts plan aapt2 --runtime darling --arch both
bun mac.ts test aapt2 --runtime darling --arch both --artifacts ./results
bun mac.ts run aapt2 --runtime darling --arch arm64 -- version
```

Install `qemu-system-aarch64`, GNU cpio, GNU find, `aarch64-linux-gnu-gcc` with static libc, and an ARM64 sysroot with libgcc and libstdc++. Use `QEMU_SYSTEM_AARCH64` and `AARCH64_SYSROOT` for custom locations. The [guest image builder](tools/arm64/slices.ts) copies just the ARM64 slices of eligible Darling libraries. The checksummed CLI image uses about 470 MiB under `images`. Allow another 1 GiB temporary space per run. For offline setup add [the pinned Debian kernel and initramfs](tools/arm64/guest.ts) as `debian-linux` and `debian-initrd.gz` to the directory passed to `--from`. Only the boot files are used. No operating system is installed on disk.

The guest checks `uname -m` inside Darling before running any cases. A fresh prefix lasts for one test job. All cases in a job share a working directory. The VM accepts no persistent `--prefix`. Leave `DARLING_BIN` unset for the managed VM.

### Run an ARM64 command with local files

The CLI guest starts with an empty working directory. Use `--input` to copy a small directory into it. Pass the app relative filenames after `--`. For example, compile the included Android resources with the original macOS AAPT2.

```sh
bun mac.ts run aapt2 --vm --input crates/macho-probe/inputs \
  --collect res.zip --artifacts ./results -- compile --dir res -o res.zip
```

After a successful exit, the runner saves `res.zip` in a new `run-*` directory under `./results`. Repeat `--collect` for several files. Only the requested files come back. Changes inside the guest never update the source directory. The app's stdout and stderr are forwarded as received, with a save confirmation on stderr. A missing or oversized result fails the transfer.

Use a trusted input directory. **Hidden files are included.** The copy accepts regular files and directories with UTF-8 names, up to 4,096 entries, 32 levels and 64 MiB total. Symlinks and special files are rejected. There is no stdin or host mount.

Each console stream is limited to 64 KiB. For larger results use `--collect` with up to 32 regular files totaling **64 MiB** per run. Use relative names of at most 254 UTF-8 bytes without control characters, backslashes or parent traversal. File transfer applies only to CLI runs in the ARM64 VM.

### Test both desktop architectures

On Intel Linux, install the prerequisites above plus Clang, `ld64.lld`, `llvm-lipo`, `bsdtar` and the inspection and native desktop dependencies below. Use the following commands to compare the same GUI interactions on both macOS CPUs.

```sh
bun mac.ts setup deephud --arch both --vm
bun mac.ts setup butterfly --arch both --vm
bun mac.ts setup vscode --arch both --vm
bun mac.ts setup chromium --arch both --vm
bun mac.ts test vscode --arch both --artifacts ./results
bun mac.ts test chromium --arch both --artifacts ./results
bun mac.ts test deephud --arch both --artifacts ./results
bun mac.ts test butterfly --arch both --artifacts ./results
```

For the translated test alone use `--arch arm64 --vm` at setup and `--vm` at test. Each guest starts a private Xvfb display and session bus. The worker sends compressed images of the app window over the serial console. Plan for several minutes per ARM64 desktop test, up to 25 minutes per guest, about 1.1 GiB for both cached boot images and temporary disk space per job. Allow at least 4 GiB of working space for VS Code or Chromium. The four VS Code and Chromium archives take about 1.1 GiB in the download cache and the extracted apps use about 2.7 GiB.

### Open a live ARM64 window

The [Rust session supervisor](crates/guest-session) starts the app, finds its window and runs the guest display client. Interactive guests carry no JavaScript worker or Bun executable. Only automated desktop tests add those tools. From source, build the supervisor with the same ARM64 Linux Rust target or nightly fallback as the probe. A full `prepare --arch both` package includes the compiled supervisor.

On an Intel Linux desktop you can interact with the translated app. Complete its normal `--vm` setup first. For this mode also install a C++17 compiler (`c++`), `pkg-config`, Qt 6 Widgets development files and X11 and Xtst development headers. These additional dependencies apply only to interactive runs.

```sh
bun mac.ts run vscode --vm
bun mac.ts run chromium --vm
bun mac.ts run butterfly --vm
bun mac.ts run deephud --vm
bun mac.ts run "./dist/Trail Kit.app" --vm --recipe recipes/trail-kit.json
bun mac.ts run "./dist/Orbit Atlas.app" --vm --recipe recipes/orbit-atlas.json
```

The viewer shows one window at guest resolution. The recipe identifies the app and window. You control clicks, drags, scrolling and keyboard input. Only `test` performs the recipe's scripted actions. The viewer starts after local preparation and shows boot progress. Allow several minutes for the first window. Use one 8 GiB guest at a time on memory-constrained hosts.

| Starting a Flutter app | Typing in DeepHUD |
| --- | --- |
| ![Orbit Atlas opening on ARM64](tests/evidence/arm64/viewer/loading.png) | ![Text typed into the guest's Save for later field](tests/evidence/arm64/viewer/typing.png) |

Use the app's own Quit or Close button for a clean exit. **Closing the viewer discards the VM** and returns 130. Every session starts with a fresh prefix. The [display channel](native/display) carries pixels and input events over private pipes. There is no shared clipboard, system tray, host filesystem, host display socket or network connection in the VM. Separate windows and popups outside the main window are unavailable. Keep using native `run` for a persistent session.

For offline desktop setup, keep the [ARM64 package archives](tools/arm64/packages.ts), [graphics dependencies](tools/setup/graphics.ts) and [ARM64 Bun zip](tools/arm64/graphics.ts) alongside the app, Debian and Darling downloads. Reuse the entire `downloads` directory with `--from`. The runner verifies the archives and extracts selected files into private storage without running package scripts.

## Run VS Code and Chromium

These profiles launch the macOS builds of [Visual Studio Code](https://code.visualstudio.com/docs/setup/mac) 1.151.0 and [Chromium](https://www.chromium.org/getting-involved/download-chromium/) 162.0.8221.0 (snapshot 1774533). Use trusted local content. Native Darling can reach host files, and these checks do not establish browser isolation.

Use X11 or XWayland for a live native window. Setup and launch need the [managed Darling prerequisites](#install-the-pinned-darling-runtime), `bsdtar`, Clang, `ld64.lld`, `llvm-lipo` and the [inspection tools](#trace-mach-o-dependencies). The tests supply their own display using Xvfb, Xauth, `xvfb-run`, `dbus-run-session`, `xdotool` and `xwd`.

```sh
bun mac.ts setup vscode
bun mac.ts setup chromium
bun mac.ts run vscode -- ./README.md
bun mac.ts run chromium
bun mac.ts test vscode --artifacts ./results
bun mac.ts test chromium --artifacts ./results
```

Pass a single local file after `--` to open it from the caller's directory. The native launcher encodes spaces and URL punctuation. You can also pass one directory to VS Code. Use the Super key for macOS Command shortcuts. **Super+S** saves a file and **Super+Q** quits. Chromium can require holding Super+Q for a few seconds in a regular browser window.

For a [staged launch](#launch-without-bun), run the Rust executable directly. VS Code answers CLI queries using its own Electron executable and bundled JavaScript.

```sh
bun mac.ts stage vscode --output ./dist/code
./dist/code/mac -- --version
./dist/code/mac -- --list-extensions --show-versions
./dist/code/mac -- ./README.md
bun mac.ts stage chromium --output ./dist/browser
./dist/browser/mac -- --version
```

| VS Code after typing | Chromium after a click |
| --- | --- |
| ![VS Code showing the saved text](tests/evidence/vscode/typed.png) | ![Chromium displaying the JavaScript result 42](tests/evidence/chromium/clicked.png) |

The editor test opens an empty file, waits for the insertion cursor, types `hello from macos 42`, presses Command+S and checks the saved bytes after shutdown. The browser test loads an offline HTML document in an app window, clicks a button and checks that JavaScript put the button's result, `42`, in the window title. It also checks that the button shrank and the page changed color. Each test requires two captured frames and a clean exit.

After [setting up both CPUs](#test-both-desktop-architectures) on Intel Linux, run the four GUI tests together. Choose a new results directory. The second command checks both reports, the eight screenshots and the two saved files without starting another guest.

```sh
bun tests/verify.ts --chromium-apps ./results/editor-browser
bun tests/verify.ts --chromium-apps --recheck ./results/editor-browser
```

Include `--chromium-apps` on both commands. The default [full suite](#verify-a-full-installation) requires all 92 jobs.

Try both staged apps on a copy of the [offline example](examples/desktop/preview.html).

```sh
mkdir ./dist/sample
cp examples/desktop/preview.html ./dist/sample/
./dist/code/mac -- ./dist/sample/preview.html
```

In the editor, change `const factor = 1;` to `const factor = 6;`, then save and quit. Open the saved file in the browser.

```sh
./dist/browser/mac -- ./dist/sample/preview.html
```

Choose **Show result**. [The page turns green and shows **6 × 7 = 42**](tests/evidence/chromium/preview.png). **Reset** hides the answer. On Intel we also verified [external file changes in Explorer](tests/evidence/vscode/renamed.png).

The keyboard test disables installed extensions. A separate [launch test](tests/verify-launch.ts) loads a [local extension](tests/fixtures/vscode) and runs its command to edit and save a document. For [extension tests](https://code.visualstudio.com/api/working-with-extensions/testing-extension) in the native editor, use `--extensionDevelopmentPath` and `--extensionTestsPath` after `--`. Existing paths resolve from your working directory.

We saw one early exit in native Chromium. Eight fresh launches passed afterwards. One ARM64 editor session stayed blank until we restarted the guest. Under emulation, the extension host sometimes fails to start and the editor can take several minutes to quit. We saw a failure to load an optional Copilot module. Accounts, marketplace extensions, capture devices and external sites remain unverified. See the [compatibility notes](docs/feasibility.md#vs-code-and-chromium).

For a local, noninteractive browser check, run the staged Intel browser on a virtual display. Even in headless mode the macOS build initializes AppKit. The output includes `<p>42</p>`.

```sh
xvfb-run -a dbus-run-session -- ./dist/browser/mac -- --headless --dump-dom \
  'data:text/html,<p>pending</p><script>document.querySelector("p").textContent=6*7</script>'
```

For [both CPUs](#test-both-desktop-architectures), add `--arch both --vm` to setup and `--arch both` to stage. Use `--vm` on the resulting launcher for a fresh, interactive ARM64 session with no app arguments or host file transfers. Expect slow redraws. We saw the editor test take between 6 and 19 minutes in QEMU. In one session Chromium needed over six minutes to exit after its window closed. The viewer shows a timer while the process finishes. See [text typed into VS Code](tests/evidence/vscode/arm64.png) and [the Chromium address bar](tests/evidence/chromium/arm64.png) in the ARM64 viewer.

Keep the pinned apps local. For offline setup, place the four [verified archives](tools/profiles/chromium/releases.ts) alongside the runtime downloads and pass `--from`. Chromium uses a distinct cache filename for each CPU.

## Run Python and Node.js

Run the unmodified macOS executables with [managed Darling](#install-the-pinned-darling-runtime). Install one by name or use `interpreters` for both. Setup defaults to the host CPU.

| Target | macOS build | Additional setup tools |
| --- | --- | --- |
| `python` or `python3` | [CPython 3.14.11 from Astral](https://github.com/astral-sh/python-build-standalone/releases/tag/20261215) | tar, gzip and Info-ZIP `zip` |
| `node` or `nodejs` | [Node.js 24.24.0](https://nodejs.org/dist/v24.24.0/) | tar with xz support |

```sh
bun mac.ts setup interpreters
bun mac.ts run python -- -c 'import sys, platform; print(sys.platform, platform.machine())'
bun mac.ts run node -- -p 'process.platform + " " + process.arch'
bun mac.ts test interpreters
```

On Intel Linux, install the [ARM64 guest prerequisites](#run-arm64-darling-on-intel-linux) to run both CPUs. The group works with `setup`, `deps`, `plan` and `test`. Select one interpreter for `run`, `stage` or a recipe.

```sh
bun mac.ts setup interpreters --arch both --vm
bun mac.ts plan interpreters --arch both
bun mac.ts test interpreters --arch both --artifacts ./results
bun mac.ts test python --arch both --recipe recipes/python-wheel.json
bun mac.ts test node --arch both --recipe recipes/node-package.json
```

The [sample scripts](examples/interpreters) read UTF-8 orders, total the quantities in SQLite and write compressed JSON. The test checks the SHA-256 printed by each script, then decodes the file in a second process. The optional recipes test [a local wheel](recipes/python-wheel.json) with pip and `unittest` and [conditional package exports](recipes/node-package.json) with `node:test`. Both work offline.

Stage once to run successive script edits with [the Rust launcher](#launch-without-bun). Native scripts use the caller's directory. For the VM, pass a directory with `--input`, use paths relative to that directory and collect any files you want to keep.

```sh
bun mac.ts stage python --arch both --vm --output dist/python
bun mac.ts stage node --arch both --vm --output dist/node
./dist/python/mac -- examples/interpreters/totals.py examples/interpreters/orders.json dist/python.z
./dist/node/mac --vm --input examples/interpreters --collect node.z --artifacts ./results -- totals.mjs orders.json node.z
```

Both scripts print the SHA-256 of the uncompressed JSON. The VM has no network access.

- **Python** includes pip, a standard library ZIP and 61 compiled modules. Use the wheel recipe's `--target` directory for dependencies. A virtual environment can lack activation scripts. Tk and native extension builds are outside this CLI profile.
- **Node.js** includes its built-in modules. Supply project dependencies as regular files alongside the script. You can [run npm as a separate JavaScript input](docs/feasibility.md#python-and-nodejs) from the Node archive.

For offline installation, keep the [pinned archives](tools/profiles/interpreters/releases.ts) and [Darling files](#install-the-pinned-darling-runtime) together. Include the two [boot files](tools/arm64/guest.ts) for `--vm`. Pass `--from ./archives` to setup. Use the literal `+` in Python archive filenames.

## Run Homebrew command-line tools

Start with one command. Setup downloads the matching [macOS bottles](https://docs.brew.sh/Bottles) and the [managed Darling runtime](#install-the-pinned-darling-runtime). You need GNU tar with gzip support. You can leave Homebrew uninstalled.

```sh
bun mac.ts setup jq
bun mac.ts run jq -- -n '[2,3,4] | add'
bun mac.ts test jq
```

On Intel Linux with the [ARM64 guest prerequisites](#run-arm64-darling-on-intel-linux), use `cli-tools` to install and test the whole group on both CPUs. Use an individual name for `run`, `stage` or a custom recipe. The existing `test cli` and `test all` probe suites stay separate.

```sh
bun mac.ts setup cli-tools --arch both --vm
bun mac.ts plan cli-tools --arch both
bun mac.ts deps zstd --arch both
bun mac.ts test cli-tools --arch both --artifacts ./results
bun mac.ts test sqlite3 --arch both --recipe recipes/sqlite-search.json --artifacts ./results
bun mac.ts stage jq --arch both --vm --output ./staged-jq
./staged-jq/mac --verify
bun mac.ts verify-signature ./staged-jq/x86_64/app/jq
./staged-jq/mac --vm -- -n '[2,3,4] | add'
```

| Workload | Commands | What the tests check |
| --- | --- | --- |
| Structured data | `jq`, `yq`, `sqlite3`, `xsv` | JSON regular expressions, YAML mapping, transaction rollback after reopening a database, quoted CSV fields |
| Files and text | `bat`, `fd`, `gfind`, `gsed`, `sd`, `tree`, `dust` | UTF-8 lines, hidden files, name matching, substitutions, traversal and byte counts |
| Comparison and inspection | `cmp`, `diff`, `hexyl`, `xxhsum` | Equal and different files, unified diffs, hexadecimal bytes and a known XXH64 digest |
| Development | `just`, `lua`, `luac`, `ninja`, `ruff`, `shfmt`, `tokei` | Shell recipes, Lua execution and bytecode, incremental builds, lint diagnostics, formatting and line counts |
| Compression | `brotli`, `bzip2`, `lz4`, `lzip`, `xz`, `zstd` | File round trips with exact UTF-8 bytes and rejection of invalid archives |

The [workflows](tools/profiles/homebrew/checks.ts) run 69 invocations per CPU, including expected failures. The group prints progress as each job starts unless you use `--json`. Each command writes a `results.json` transcript when you request artifacts. The runner compares the transcript hashes across CPUs. ARM64 tests boot one VM per tool and run the steps together. Native tests share a disposable prefix for one run, including tests that use a custom recipe. Native `run` and staged launches keep separate persistent state by default. Use the same `--prefix` for trusted sequential commands if disk space is tight.

For a custom workflow, start with the [SQLite search recipe](recipes/sqlite-search.json). It imports JSON into an FTS5 index, queries accented text and checks that closing an uncommitted transaction after a duplicate row error preserves the original rows. All four invocations share one database per CPU.

The [pins](tools/profiles/homebrew/bottles.ts) cover 31 formulas and about 98 MiB of bottles across both CPUs, in addition to Darling, the ad hoc signer and boot files. For an offline reinstall, retain the downloads directory and use `setup cli-tools --arch both --vm --from ./archives`. Setup reports the formula version. For example, the `sd` 1.1.0 bottle prints 1.0.0. Use `./name` to select a local file whose name matches a built-in command.

Eight commands need [private libraries](docs/feasibility.md#homebrew-cli-workflows). Setup relocates and ad hoc signs the changed copies, then verifies their code pages. The other 20 executables are byte-for-byte copies from the bottles. These upstream Intel executables are unsigned. Their ARM64 counterparts have linker signatures. `verify-signature` reports unsigned images and checks supported embedded hashes. `mac --verify` checks the entire staged package against its manifest, including unsigned files. Neither check establishes publisher identity.

## Run Homebrew FFmpeg and FFprobe

Use the [macOS Sonoma bottles](https://github.com/Homebrew/homebrew-core/blob/50392d0688b8cf32cf8fb1c528f37ab65dbe1172/Formula/f/ffmpeg.rb) for FFmpeg 9.0.1 revision 1. This release has matching Intel and ARM64 builds. Setup installs both commands, Darling and the ad hoc signer. It needs the [Darling prerequisites](#install-the-pinned-darling-runtime), Clang, `ld64.lld` and tar with gzip support. You can leave Homebrew and Linux FFmpeg uninstalled.

On Intel Linux with the [ARM64 guest prerequisites](#run-arm64-darling-on-intel-linux), check both builds and create a one-second audio file.

```sh
bun mac.ts setup ffmpeg --arch both --vm
bun mac.ts deps ffmpeg --arch both
bun mac.ts test ffmpeg --arch both --artifacts ./results
bun mac.ts test ffprobe --arch both --artifacts ./results
bun mac.ts run ffmpeg -- -nostdin -v error -f lavfi -i sine=frequency=440:duration=1 tone.flac
bun mac.ts run ffprobe -- -v error -show_streams tone.flac
```

For native use, omit `--arch both` and `--vm`. Setup checks the [bottle digests](tools/profiles/ffmpeg/bottles.ts), relocates 19 libraries beside the executables and links one private CoreMedia adapter. Keep the downloaded bottles, signer and runtime archives for `setup ffmpeg --from ./archives`.

The optional [codec recipe](recipes/ffmpeg-codecs.json) encodes and decodes short VP9, HEVC, AV1, ProRes, MPEG-4, PNG, JPEG, MP3, Opus and Apple Lossless samples. It saves decoded stream hashes in the test artifacts. Lossy codecs and color conversions can differ slightly between CPUs.

```sh
bun mac.ts test ffmpeg --arch both --recipe recipes/ffmpeg-codecs.json --artifacts ./results
```

To launch without Bun, stage each command in a new directory. This example uses ARM64 to create a WAV file and native FFprobe to inspect it.

```sh
bun mac.ts stage ffmpeg --arch both --vm --output dist/ffmpeg
bun mac.ts stage ffprobe --arch both --vm --output dist/ffprobe
./dist/ffmpeg/mac --vm --collect tone.wav --artifacts ./results -- -nostdin -v error -f lavfi -i sine=frequency=440:duration=1 tone.wav
```

Replace `run-ID` in `./dist/ffprobe/mac -- -v error -show_streams ./results/run-ID/tone.wav` with the directory name printed by the launcher. The VM accepts [input directories and named output files](#run-an-arm64-command-with-local-files) up to 64 MiB each way. The [media tests](docs/feasibility.md#homebrew-media-experiment) cover software codecs and local files. Hardware acceleration, capture devices, network streams and `ffplay` are outside this profile.

## Test a released Rust CLI

```sh
bun mac.ts setup ripgrep --arch both --vm
bun mac.ts test ripgrep --arch both --artifacts ./results
bun mac.ts run ripgrep --arch arm64 -- --version
bun mac.ts run ripgrep --vm --input ./recipes -- --sort path -n bundleId .
bun mac.ts run ripgrep --arch native -- --threads 4 -n Darling README.md
```

The first two commands target an Intel Linux host with the ARM64 VM prerequisites above. For native use, omit `--arch both --vm` from setup and `--arch both` from test. The [pinned release](tools/profiles/ripgrep/release.ts) uses the [ripgrep 16.0.0 archives](https://github.com/BurntSushi/ripgrep/releases/tag/16.0.0) for the selected macOS CPUs and the Linux host. For offline use add the matching `apple-darwin` and `unknown-linux-musl` archives to the setup directory.

Each test checks the release version and compares single-threaded and parallel searches, hidden and ignored files, missing input, no matches and PCRE2 against Linux. The fixture includes UTF-8 text and a filename with spaces. Matching lines are sorted to account for thread scheduling. Duplicates, line numbers, diagnostic bytes and exit codes must match.

## Build and test a Rust CLI

This path worked on Intel Linux using Rust nightly, `rust-src`, Cargo's local dependency cache, LLVM `ld64.lld`, `llvm-lipo`, the inspection tools and the managed Darling runtime. The [sample](examples/rust-cli) starts a worker thread and counts lines in a UTF-8 file. For both CPUs on an Intel host, first install the ARM64 VM prerequisites described above.

```sh
bun mac.ts setup darling --arch both --vm
bun mac.ts build examples/rust-cli --arch both --output ./dist/count-lines-macos
bun mac.ts verify-signature ./dist/count-lines-macos
bun mac.ts test ./dist/count-lines-macos --arch both --vm --recipe recipes/count-lines.json --artifacts ./results
```

The runner builds a single Cargo binary. Use `--bin` to choose one in a multi-binary project. The default build produces both CPU slices in `dist/<binary>-macos`. For native-only testing, use `setup darling`, pass `--arch native` to build and test, and omit `--vm`. Building uses Cargo offline. Trusted project build scripts and procedural macros still execute on the host. Cache dependencies in advance. Projects requiring Apple headers, Xcode tools, native dependencies or unavailable frameworks may fail.

The [builder](tools/build/rust.ts) compiles the standard library for macOS 11 using [Cargo build-std](https://doc.rust-lang.org/nightly/cargo/reference/unstable.html#build-std). It uses the universal libraries in Darling as the linker's system root. LLVM emits ad hoc signatures. The [local verifier](tools/build/signature.ts) checks the SHA-256 page hashes in each LLD CodeDirectory and the universal slice layout. An ad hoc signature carries no trusted publisher identity. No Developer ID certificate, provisioning service or notarization is involved. Passing a Darling test does not establish that macOS will accept or run the executable. See [what local signing verifies](docs/feasibility.md#what-local-signing-verifies) for the independent checks and the CMS warnings from `rcodesign`.

For a trusted standalone macOS CLI, `--vm` explicitly enables an experimental ARM64 Linux guest on Intel hosts. With `--arch both`, Intel runs directly and ARM64 runs in the guest. The pinned AAPT2, ripgrep and Homebrew commands can select this route automatically. The CLI guest has no desktop, stdin or host directory mount. A recipe's `inputs` map provides relative UTF-8 files in a fresh working directory. The [count-lines recipe](recipes/count-lines.json) checks exact output, error streams and exit codes. Each stream is limited to 64 KiB in the VM.

## Build, sign and test a Rust application

[Color Notes](examples/rust-app) reads three palettes from its signed resources. Rust manages the selected page and draws the swatches through a small Objective-C bridge to AppKit. On Intel Linux with the Rust and desktop prerequisites above, add Clang and the host signing tool. The build below needs a new output directory.

```sh
bun mac.ts setup desktop --arch both --vm
bun mac.ts setup signing
bun mac.ts build examples/rust-app --arch both --bundle-id org.example.color-notes \
  --resources examples/rust-app/resources --output "./dist/Color Notes.app"
bun mac.ts verify-signature "./dist/Color Notes.app"
bun mac.ts test "./dist/Color Notes.app" --arch both --vm \
  --recipe recipes/color-notes.json --artifacts ./results
```

| ARM64 on launch | Intel after two Next clicks |
| --- | --- |
| ![Santa Fe at dawn on ARM64](examples/rust-app/evidence/arm64/dawn.png) | ![Night market on Intel](examples/rust-app/evidence/x86_64/night.png) |

The [window recipe](recipes/color-notes.json) checks the CPU in the window title, the exact size and five swatch colors. It clicks Next twice and Back once, checks the five colors after each click, then clicks Quit and requires exit status 0. The original app runs without an injected library. For native-only testing use `setup desktop`, `--arch native` and omit `--vm`. Use `bun mac.ts run "./dist/Color Notes.app"` on your own X display.

`--bundle-id` packages a single Cargo executable and optional plain resources in a new `.app`. Use simple ASCII names. The resource tree can contain subdirectories, with no symlinks, executable files, localized bundles or nested code. Without `--output`, the destination is `dist/<binary>.app`. The runner signs its own temporary build with [rcodesign 0.29.0](https://github.com/indygreg/apple-platform-rs/releases/tag/apple-codesign%2F0.29.0), checks the result and only then publishes the directory. Offline setup uses `setup signing --from ./archives` with the [pinned host archive](tools/setup/signing.ts).

**This is ad hoc development signing.** The [local checks](tools/build/app.ts) cover the binary pages, bundle identifier, Info.plist, requirements, resource manifest and every resource file for this exact layout. The reported SHA-256 identifies the executable. Anyone who can replace the app can regenerate those hashes. No signing key, trusted publisher, timestamp, notarization or Apple launch-policy check is involved.

## Build a windowed Tauri application

[Signal Desk](examples/tauri-app) is a Tauri 2 app with a local webview and Rust command handlers. Every cue change crosses the JavaScript-to-Rust bridge. After the Rust and desktop prerequisites above, install `llvm-ar` and fetch the locked crates once. Compilation and tests then work offline.

```sh
bun mac.ts setup desktop --arch both --vm
bun mac.ts setup signing
cargo +nightly fetch --locked --manifest-path examples/tauri-app/Cargo.toml
bun mac.ts build examples/tauri-app --tauri --arch both --output "./dist/Signal Desk.app"
bun mac.ts verify-signature "./dist/Signal Desk.app"
bun mac.ts test "./dist/Signal Desk.app" --arch both --vm \
  --recipe recipes/signal-desk.json --artifacts ./results
bun mac.ts run "./dist/Signal Desk.app" --recipe recipes/signal-desk.json
```

| ARM64 after Go live | Intel after Hold |
| --- | --- |
| ![The ARM64 webview shows On air](examples/tauri-app/evidence/arm64/live.png) | ![The Intel webview shows On hold](examples/tauri-app/evidence/x86_64/hold.png) |

Point `--tauri` at the Rust package containing `Cargo.toml` and `tauri.conf.json`. Prepare the local `build.frontendDist` directory with an `index.html` first. The builder reads the identifier, enables Tauri's custom protocol and uses the same ad hoc bundle checks as Color Notes. The first build needs room for the dependency sources and both CPU builds. The local cache for this sample used about 1.4 GiB.

Keep `--recipe` on both `test` and `run`. The [recipe](recipes/signal-desk.json) selects a [shared Tauri adapter](compat/tauri/tauri.h) for the verified executable. Without it the test window stayed black. No JavaScript or CSS is injected by this profile. **Exclusive fullscreen is unsupported.** The linker defers one missing display-restoration import used by Tao on exit from exclusive fullscreen. This path covers windowed apps with local content. Plugins, sidecars, nested frameworks, a frontend build pipeline and the Tauri distribution bundler are outside this example.

## Build a Flutter widget application

[Orbit Atlas](examples/flutter-app) loads its three imaginary worlds from a bundled JSON file and draws them with Flutter's `CustomPainter`. The [recipe](recipes/orbit-atlas.json) selects the Flutter profile and checks the CPU in the window title, the Skia renderer, six navigation states and a clean exit. It tests ten pixels per state, including the painted surface and shadow.

```sh
bun mac.ts setup flutter --arch both --vm
bun mac.ts build examples/flutter-app --flutter --arch both --bundle-id org.example.orbit-atlas \
  --output "./dist/Orbit Atlas.app"
bun mac.ts verify-signature "./dist/Orbit Atlas.app"
bun mac.ts test "./dist/Orbit Atlas.app" --arch both --vm \
  --recipe recipes/orbit-atlas.json --artifacts ./results
bun mac.ts run "./dist/Orbit Atlas.app" --recipe recipes/orbit-atlas.json
```

| ARM64 after Next | Intel after two Next clicks |
| --- | --- |
| ![The ringed world Halo on ARM64](examples/flutter-app/evidence/arm64/halo.png) | ![The ice world Drift on Intel](examples/flutter-app/evidence/x86_64/drift.png) |

Start with Bun 1.4.4, the [desktop VM prerequisites](#test-both-desktop-architectures), the [Butterfly graphics and test tools](#test-a-released-flutter-application) and `llvm-nm`. For native-only tests, use `setup flutter`, omit `--vm` and select `--arch native`. Interactive `run` needs a local X display. Keep the recipe on both `test` and `run`.

Setup adds [pinned Flutter 3.50.3 files](tools/setup/flutter-sdk.ts), including the Linux Dart compiler, macOS generators, macOS engine and framework sources, plus the ad hoc signer. The Flutter files add about 290 MiB of downloads. Save the downloads for offline setup with `--from`. Building uses managed Darling on the host for the macOS generators even when targeting just ARM64. It works offline without the Flutter CLI, Cargo or Xcode.

This [builder](tools/build/flutter.ts) accepts a small release subset. Use a Dart 3 `pubspec.yaml` with the Flutter SDK as the only runtime dependency, `lib/main.dart`, local Dart sources under `lib` and optional individual asset filenames. Use a new output directory. The [AppKit host](compat/flutter/host.m) creates a 520 × 340 window titled with the output name and CPU. The [verifier](tools/build/app.ts) additionally checks the two versioned frameworks, their links, resource hashes, code pages and references from the enclosing signature. Plugins, fonts supplied by the app, Material icons, resolution variants, custom native hosts, Impeller and hot reload are outside this subset.

## Build and test an ARM64 iOS application

[Trail Kit](examples/ios-app) is a packing checklist. Its Objective-C delegate locates the signed route file. A Rust worker reads it using `std::fs`. Rust also handles selections and progress. The [test](recipes/trail-kit.json) clicks items out of order, completes the list, removes a jacket, resets the list and clicks Close. It checks 14 RGB samples in each of seven states and requires exit code 0.

| Empty | Two items | All packed |
| --- | --- | --- |
| ![Trail Kit after launch](examples/ios-app/evidence/arm64/empty.png) | ![Map and rain jacket selected](examples/ios-app/evidence/arm64/jacket.png) | ![Trail Kit ready to go](examples/ios-app/evidence/arm64/ready.png) |

On Intel Linux, install [the ARM64 guest prerequisites](#run-arm64-darling-on-intel-linux), Rust nightly with `rust-src`, Clang, `ld64.lld`, `llvm-lipo`, `llvm-otool`, `plistutil` and `bsdtar`. Only the test needs the guest and Darling. Use new output directories.

```sh
bun mac.ts setup signing
bun mac.ts build examples/ios-app --platform ios --bundle-id org.example.trail-kit \
  --resources examples/ios-app/assets --output "./dist/Trail Kit.app"
bun mac.ts inspect "./dist/Trail Kit.app"
bun mac.ts verify-signature "./dist/Trail Kit.app"
bun mac.ts setup desktop --arch arm64 --vm
bun mac.ts test "./dist/Trail Kit.app" --vm --recipe recipes/trail-kit.json --artifacts ./results
```

The [builder](tools/build/ios.ts) expects a single Rust `staticlib` and an Objective-C entry point at `src/main.m`. It builds Rust's standard library from source, targets iOS 14 and links only the declared subset of libSystem, libobjc, Foundation and UIKit. Other standard library features can require additional native symbols. The test launches the original device binary with a temporary [UIKit adapter](compat/uikit/UIKit.m) backed by Darling's AppKit. The adapter supports one fixed window, a controller, views, labels and basic buttons. The window title uses the signed app name and CPU. Keep the output name and the recipe title in sync.

To build and verify both iOS Simulator architectures, change the platform and destination.

```sh
bun mac.ts build examples/ios-app --platform ios-simulator --bundle-id org.example.trail-kit \
  --resources examples/ios-app/assets --output "./dist/Trail Kit Simulator.app"
bun mac.ts verify-signature "./dist/Trail Kit Simulator.app"
```

The runner blocks simulator launch. The ad hoc signatures check local integrity only. No Apple simulator runtime, provisioning profile, device, Apple SDK or distribution credentials were used. See the [experiment and its limits](docs/feasibility.md#ios-device-and-simulator-targets).

## Test a released Tauri application

```sh
bun mac.ts setup deephud
bun mac.ts plan deephud
bun mac.ts test deephud --artifacts ./results
bun mac.ts run deephud
```

`setup deephud` installs managed Darling and [DeepHUD v1.0.0](https://github.com/hktjayaranga/deephud/releases/tag/v1.0.0) for the native CPU. Use `--arch both` to inspect both releases. For offline setup add `DeepHUD_x64.app.tar.gz` or `DeepHUD_aarch64.app.tar.gz` to your Darling archive directory and specify `--from`. The runner checks the archive, release version, bundle ID, CPU and executable SHA-256. It leaves the application bundle unchanged.

Install `plistutil`, `llvm-otool`, `llvm-lipo`, Clang with macOS targets, and `ld64.lld`. The GUI needs Darling's Linux desktop dependencies including X11 and D-Bus. The native automated test uses `xvfb-run`, Xvfb, xauth, xdotool, xwd, dbus-run-session and busctl. Allow an additional 1.6 GB for a temporary prefix. Interactive use needs a running X display and a session bus. Tray accessibility depends on your desktop.

| On launch | After starting | Paused from the tray |
| --- | --- | --- |
| ![DeepHUD is ready](tests/evidence/ready.png) | ![Two seconds elapsed](tests/evidence/running.png) | ![Timer paused at two seconds](tests/evidence/paused.png) |

| Compact mode | After closing and reopening | Session recovered |
| --- | --- | --- |
| ![Compact timer at three seconds](tests/evidence/compact.png) | ![DeepHUD offers to resume at three seconds](tests/evidence/recovery.png) | ![Recovered timer at five seconds](tests/evidence/recovered.png) |

The test uses a fresh prefix, private display and private session bus. It clicks Start, observes two changes in the timer digits, triggers the tray's pause and resume actions, checks a pause for 2.1 seconds, switches to compact mode and quits. It then restarts Darling, resumes the saved session and verifies both the visible UI and the persisted timer. Seven app-window screenshots and a JSON report are available with `--artifacts`. Screenshots capture live timing, so hashes can vary between runs.

The [ARM64 screenshots](tests/evidence/arm64/deephud) show a saved session at 21 seconds and the recovered timer at 25 seconds. The translated profile adapts thread-local storage reads in private copies of four Darling libraries. It checks the actual thread layout in the guest before launching WebKit.

The [DeepHUD profile](recipes/deephud.json) enables a [compatibility library](compat/tauri/deephud.m) built against the pinned Darling runtime. It adjusts window drawing, implements missing Objective-C methods and supplies WebKit fallbacks. **Sound is unavailable.** The recovery dialog uses a CSS checkbox and omits a decorative glyph. This result covers the tested timer workflow. Global shortcuts, GPU acceleration, scheduling and notifications remain unverified. See the [experiment notes](docs/feasibility.md#acceptance-test-for-deephud) for details.

## Check Metal with software Vulkan

```sh
bun mac.ts setup metal
bun mac.ts test metal
```

This builds a [macOS Objective-C program](compat/metal/metal.m) with Clang and `ld64.lld`. The Intel and ARM64 builds each created a Metal queue, copied 4,096 bytes between two buffers, compared the result byte for byte and quit cleanly on Intel Linux. A device count alone cannot detect a broken queue or a crash at shutdown.

For both architectures on Intel Linux, use the [ARM64 VM prerequisites](#run-arm64-darling-on-intel-linux) and run

```sh
bun mac.ts setup metal --arch both --vm
bun mac.ts test metal --arch both
```

The VM adds [pinned Linux libraries](tools/arm64/packages.ts) to its temporary RAM filesystem. Offline setup needs the matching `.deb` filenames in the directory passed to `--from`. The runner verifies each package again before starting QEMU. `bun mac.ts test metal --vm` runs only the translated ARM64 check.

The pinned [Darling Metal](https://github.com/darlinghq/darling-metal) build uses [Indium](https://github.com/darlinghq/indium) and expects the LLVM 21 shared library. The runner selects Mesa's CPU Vulkan driver explicitly. This test needs no display or physical GPU. The hardware driver here completed the copy and then exited with status 138. Hardware acceleration remains unverified.

Setup needs `bsdtar` and extracts a [pinned set of libraries](tools/setup/graphics.ts) from Ubuntu 26.04 packages into private storage. It runs no package scripts. Native execution needs a recent glibc Linux desktop with compatible libstdc++, libxml2.so.16, libffi, libbsd, libtinfo, libdrm, libdisplay-info.so.3, XCB and Wayland client libraries. When available, `ldd` checks for missing dependencies at launch. Allow roughly 50 MB in downloads and 160 MB unpacked per CPU, in addition to Darling.

## Test a released Flutter application

```sh
bun mac.ts setup butterfly
bun mac.ts plan butterfly
bun mac.ts test butterfly --artifacts ./results
bun mac.ts run butterfly
```

Setup installs the [Butterfly 2.6.4 macOS release](https://github.com/LinwoodDev/Butterfly/releases/tag/v2.6.4), Darling and the private software Vulkan libraries. It checks the universal bundle's executable and eight embedded frameworks. For offline setup supply `linwood-butterfly-macos.zip`, the [graphics packages](tools/setup/graphics.ts) and the Darling archives using `--from`. Use the Metal prerequisites above, the inspection tools and the same desktop test tools as DeepHUD, except `busctl`.

| Templates | Pen selected | Mouse stroke | Undo |
| --- | --- | --- | --- |
| ![Quickstart screen](tests/evidence/butterfly/templates.png) | ![Plain canvas](tests/evidence/butterfly/canvas.png) | ![A check mark on the canvas](tests/evidence/butterfly/stroke.png) | ![Canvas after Undo](tests/evidence/butterfly/undo.png) |

The test starts with an empty profile and a private display. It checks the rendered template choices, clicks Plain, selects the pen, draws with mouse events, locates ink along both arms of the check mark and verifies that Undo clears it. It closes the test document, discards any pending changes in this disposable profile and requires exit status 0. Interactive `run` uses a persistent prefix and leaves document handling to the user.

The [compatibility library](compat/flutter) selects Flutter's Skia Metal renderer, adapts generated shaders and supplies release-specific fixes for Dart and AppKit. The original application and shared Darling files remain unchanged. The [ARM64 guest captures](tests/evidence/arm64/butterfly) show the same sequence as Intel. Impeller, MPS image scaling, hardware acceleration, file interoperability and general plugin compatibility remain outside this result. See the [experiment notes](docs/feasibility.md#flutter-desktop-experiment).

## Trace Mach-O dependencies

```sh
bun mac.ts deps vscode --arch both
bun mac.ts deps chromium --arch both
bun mac.ts deps butterfly --arch both
bun mac.ts deps "./dist/Orbit Atlas.app" --recipe recipes/orbit-atlas.json --arch both --json
bun mac.ts inspect ./Example.app --deps --arch arm64
```

The [Rust resolver](crates/launcher/src/deps) follows static imports without starting the app, booting a VM or creating a prefix. It checks one CPU slice at a time. The Bun commands use the existing LLVM tools and `plistutil` for bundle inventory. From source they build the launcher offline. With a [prepared toolkit](docs/runtime.md#inspect-imports-without-launching), `libexec/mac deps` can also read a Mach-O file directly without Bun.

For example, Orbit Atlas imports `@rpath/FlutterMacOS.framework/Versions/A/FlutterMacOS`. Its first run path is `@executable_path/../Frameworks`, so the lookup starts in the bundle's `Contents/Frameworks`. The executable directory stays fixed. Each `@loader_path` is relative to the image that declared it. For `@rpath`, the resolver tries that loader's entries in order, then its importers' entries. See Apple's [run-path guide](https://developer.apple.com/library/archive/documentation/DeveloperTools/Conceptual/DynamicLibraries/100-Articles/RunpathDependentLibraries.html) and [dyld manual](https://github.com/apple-oss-distributions/dyld/blob/main/doc/man/man1/dyld.1).

| In the report | Meaning |
| --- | --- |
| `app/…` | Linked executable or library inside the bundle. Framework links resolve to their versioned file |
| `system/…` | Guest library checked against the selected Darling installation. Use `--system <directory>` to supply another guest root |
| `override/…` | A wrapper planned by the selected recipe or a file checked under an explicit `--framework-path <directory>` |
| `embeddedOnly` | Other Mach-O files in the bundle. For example, Orbit Atlas contains a Dart snapshot in `App.framework` outside this graph |

`deps --json` reports the declaring image, ordered attempts and selected target for each import. A reused install name can resolve without a new search. The `required` flag accounts for weak and lazy imports throughout the graph. A library reachable only through an optional plugin can be missing without blocking the app. Missing system roots, paths outside the app and lookups that need a working directory remain unchecked.

Exit codes are 0 for no required failures, 1 for a failed entry or required import and 2 for a command or analysis error. Plain `inspect` keeps its original JSON format. Use `--arch both` to require both CPU slices. The native launcher checks one CPU per invocation.

The scan checks system files as leaves. A planned wrapper indicates what staging would build. It does not establish that the recipe matches the bundle or that every symbol is available. Runtime `dlopen` calls, injected libraries, prefix state and VM-specific changes can affect actual execution. Darling's `dyld` still performs loading. The scan leaves signed files unchanged.

## Bring an application

`inspect` reads a file, a macOS bundle or a flat iOS app directory without executing it. `plan` checks the selected slice, runtime prerequisites, recipe identity and embedded architecture mismatches. Darling plans include a dependency summary when the launcher is available. A missing, malformed or wrong-CPU required import blocks a managed bundle when its entire search stays inside the app. Other locations may depend on runtime state and produce diagnostics. Neither command creates a Darling prefix. Compatibility still requires execution.

```sh
bun mac.ts inspect ./DeepHUD.app
bun mac.ts plan ./DeepHUD.app --recipe recipes/deephud.json
bun mac.ts run ./DeepHUD.app --recipe recipes/deephud.json
bun mac.ts test ./DeepHUD.app --recipe recipes/deephud.json
```

Use a trusted bundle matching the Linux CPU. Omit `--recipe` on a local file to try a direct launch without compatibility changes. The adapter invokes [`darling exec`](https://github.com/darlinghq/darling/blob/master/src/startup/darling.c) on the main executable. This is a foreground launch, without Launch Services. [`DPREFIX`](https://docs.darlinghq.org/darling-prefix.html) is separate per recipe or executable, build and CPU. Use `--prefix ./app-state` for an explicit interactive location. Lookup order is an explicit `DARLING_BIN`, the managed installation, then `darling` on PATH. External launchers inherit the calling environment and manage their own server, with prefixes under `$XDG_STATE_HOME/mac-runner/prefixes` by default.

[The AAPT2 recipe](recipes/aapt2.json) demonstrates automated checks. Each has an argument array, expected exit status, optional `stdoutContains` or `stderrContains`, and optional `timeoutMs`. Checks default to 15 seconds. Native managed Darling adds 120 seconds for startup and 20 seconds for shutdown to that default. An explicit `timeoutMs` sets the whole invocation's limit. Use `stdoutEquals` or `stderrEquals` to check exact UTF-8 bytes, including trailing newlines. Checks share a fresh working directory. The DeepHUD recipe selects a built-in workflow by name. Recipes cannot specify custom host commands or libraries. Manual checklists never count as automated passes.

To test a GUI, give the recipe a `bundleId` and a [window section](recipes/color-notes.json). Titles are literal with an optional `{arch}` placeholder for `x86_64` or `arm64`. Coordinates start at the top left of the app window. The first step checks the initial pixels. Each later step clicks once and waits for every `[x, y, "#RRGGBB"]` sample to match. Use up to 16 steps with 64 samples per step on the private 1280 × 800 display. Each step produces an app-only screenshot. The last `quit` click must close the app cleanly. Native window recipes support trusted macOS bundles. The translated `--vm` route for custom windows currently accepts verified runner-built apps.
