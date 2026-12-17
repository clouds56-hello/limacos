# Prepared Linux runner

This developer toolkit includes prebuilt Linux executables, the Bun CLI and test recipes. Check `runtime.lock.json` for the host CPU and included guests. Move the directory as a unit to a compatible glibc Linux machine with the same host CPU. The launcher, guest supervisor and probes in a full package are already compiled.

```sh
bun mac.ts doctor
bun mac.ts test --artifacts ./results
bun mac.ts run aapt2 --arch arm64 -- version
```

## Stage once and launch with Rust

Use `stage` to snapshot one application in a new directory. Run these commands from the toolkit with the prerequisites for the requested CPUs installed.

```sh
bun mac.ts stage aapt2 --arch both --output dist/aapt
./dist/aapt/mac --verify
./dist/aapt/mac --arch arm64 -- version
```

For a macOS release on x86_64 Linux, use the Darling and VM prerequisites below.

```sh
bun mac.ts setup ripgrep --arch both --vm
bun mac.ts stage ripgrep --arch both --vm --output dist/rg
./dist/rg/mac -- --version
./dist/rg/mac run --vm --input recipes -- --sort path -n bundleId .
```

Each staged directory contains `mac`, `launch.json` and the selected CPU directories. Move the entire directory. Launching it requires no Bun, host Node.js, host Python, Cargo, compilation, recipe parser or download. `bun mac.ts run` remains available for one-off launches and makes a temporary package. Stage again to pick up new code, assets, compatibility libraries or runtime versions.

| Option | Behavior |
| --- | --- |
| `--verify` | Checks the launcher and all staged CPUs without booting or starting the application. Combine with `--arch` to check one CPU |
| `--arch auto` | Uses the native build when present, otherwise the only staged CPU. Select a specific build with `native`, `arm64` or `x86_64` |
| `--vm` | Selects an ARM64 Darling VM staged on an Intel host |
| `--prefix directory` | Overrides native Darling state for this launch. A VM always boots with new state |
| `--input directory` | Copies regular files and directories, including hidden files, into a CLI VM |
| `--collect file --artifacts directory` | Copies a named guest file out on success. Repeat `--collect` to retrieve several files |
| `--` | Forwards the remaining arguments literally to the app |

The launcher resolves package files relative to itself. File arguments and relative prefix paths resolve from the caller's working directory. Native Darling needs an installed runtime. Set `MAC_RUNNER_HOME` to the directory containing `darling` and `prefixes` when running elsewhere. Without an override, `mac` checks for `.mac-runner` in the launch directory and its ancestors. An external Darling package uses `DARLING_BIN` or `darling` on PATH. Standalone files are copied by themselves unless a built-in profile supplies verified libraries. Use a complete `.app` to include its resources and bundled libraries.

The VM image includes a Linux kernel, Darling, the application and any required adapters. Stage graphics on a headless system with the relevant development libraries installed. Launch live windows with a Linux display and Qt 6 Widgets. Install `qemu-system-aarch64` or set `QEMU_SYSTEM_AARCH64`.

The launcher appends arguments and files to a private working copy of the image and leaves the staged image untouched. Temporary workloads use the runner installation by default. A standalone VM without an installation uses the user's cache when available. Set `MAC_RUNNER_WORKDIR` to choose a writable directory on disk. The launcher rejects tmpfs and ramfs for VM work. Keep the installation, persistent prefixes and staged outputs on disk too. A short `TMPDIR` still helps with Unix sockets.

Use only trusted applications, packages and runtime directories. SHA-256 checks detect changes relative to the manifest. A person who can replace both the manifest and the executable can also replace those checks. A native Darling prefix can access host files. The staged directory may contain the application and third-party runtime files. Review their licenses before sharing.

## Inspect imports without launching

```sh
bun mac.ts deps butterfly --arch both
bun mac.ts deps ./Example.app --arch arm64 --json
bun mac.ts inspect ./Example.app --deps --arch both
./libexec/mac deps ./Example.app/Contents/MacOS/Example --root ./Example.app --arch arm64
```

The Bun commands use the existing LLVM inventory and `plistutil` for bundles. The last command reads one executable directly with the packaged Rust launcher and writes JSON. It needs Linux `openat2` and procfs. The same command works with a staged `mac`. Supply the bundle as `--root` to allow sibling frameworks. Without it, native inspection stays inside the input file's directory.

`deps` follows each loader's run paths back through its importers, checks the requested CPU and lists embedded files outside the static graph separately. Use `--system <guest-directory>` to check absolute imports against a guest tree containing `System` and `usr`. Bun selects the matching managed Darling tree when available. With no tree those imports stay unchecked. Use `--framework-path <directory>` for real replacement frameworks. The Bun commands can model the wrappers planned for VS Code, Chromium, Butterfly, Flutter and UIKit. For example, run `bun mac.ts deps vscode --arch both` after setting up both CPU builds.

Exit 1 means required imports or the selected entry failed inspection. Exit 2 means a usage or analysis error. Missing weak and lazy imports stay optional. A successful report can include unchecked imports. The report covers static dependencies, with system libraries as leaves. Runtime loads, prefix contents, VM pruning, symbol binding and signing still require separate checks.

## Developer prerequisites

- `test` defaults to the CPUs and GUI support declared by this package. Pass `--arch both` to require both CPUs. Missing executables and checksum mismatches fail the requested tests.
- For AAPT2 use `unzip` and an Apktool 3.0.2 JAR containing the exact builds listed in `crates/macho-probe/fixtures.sha256`. Set `APKTOOL_JAR` to its path. Alternatively, provide a pinned macOS executable directly with `bun mac.ts test ./aapt2 --arch arm64` and install `llvm-otool` and `llvm-lipo`.
- Intel hello samples require Go with its Mach-O test files. Use `bun mac.ts test aapt2` to run only the resource compiler.
- Translated ARM64 executions need `qemu-aarch64` and an ARM64 glibc sysroot. Set `AARCH64_SYSROOT` for a custom sysroot location. The reverse direction uses `qemu-x86_64` and `X86_64_SYSROOT` and remains unverified on ARM64 hardware.
- The counter needs Qt 6 Widgets, Qt Test and the offscreen platform plugin on the host. Use `bun mac.ts run counter` for an interactive Linux desktop window when included.
- For a trusted external bundle, install `plistutil` and the LLVM tools. Use `bun mac.ts plan ./Example.app` before launch. Install managed Darling with `bun mac.ts setup darling` (curl, GNU tar, xz) and use `bun mac.ts test aapt2 --runtime darling --arch native` to verify it. Managed execution needs an ordinary user and working Unix credential sockets. `MAC_RUNNER_HOME` overrides storage under `.mac-runner`. An explicit `DARLING_BIN` selects an unmanaged external launcher.
- To test AAPT2 on both Darling CPUs from Intel Linux, use `bun mac.ts setup darling --arch both --vm`, then `bun mac.ts test aapt2 --runtime darling --arch both`. The ARM64 guest needs `qemu-system-aarch64`, GNU cpio and find, `aarch64-linux-gnu-gcc`, ARM64 static libc, libgcc and libstdc++. It uses 5 GiB guest RAM, about 470 MiB for the image cache and another 1 GiB temporary disk.
- For a Rust CLI test, `bun mac.ts setup ripgrep --arch both --vm` installs the two macOS releases and a matching Linux reference. Use `bun mac.ts test ripgrep --arch both` to compare parallel traversal, ignored files, error handling and PCRE2.
- To search a copy of the recipes with the translated ARM64 binary, use `bun mac.ts run ripgrep --vm --input recipes -- --sort path -n bundleId .`. Only copy trusted data. Hidden files are included. Use regular files and directories, up to 4,096 entries, 32 levels and 64 MiB.
- To retrieve a guest file, use `bun mac.ts run aapt2 --vm --input crates/macho-probe/inputs --collect res.zip --artifacts ./results -- compile --dir res -o res.zip`. Each successful transfer creates a new output directory. Repeat `--collect` for up to 32 regular files totaling 64 MiB. Use relative filenames. Each console stream is limited to 64 KiB. The VM has no stdin or shared host directory.
- To compile a trusted Rust CLI, install Rust nightly with rust-src, cache its Cargo dependencies, install LLVM `ld64.lld` and `llvm-lipo`, and run `bun mac.ts setup darling`. Use `bun mac.ts build ./project --arch both --output ./tool`, then `bun mac.ts verify-signature ./tool`. This checks LLD's ad hoc page hashes only. A standalone CLI can opt into the ARM64 guest with `test ./tool --arch both --vm --recipe ./checks.json` after VM setup.
- The included sample is `examples/rust-cli` with checks in `recipes/count-lines.json`. It reads a UTF-8 input file on a Rust worker thread.
- To build the Rust AppKit sample on Intel Linux, use the Rust, desktop and ARM64 prerequisites here. Install Clang and GNU tar. Run `bun mac.ts setup desktop --arch both --vm` and `bun mac.ts setup signing`, then `bun mac.ts build examples/rust-app --arch both --bundle-id org.example.color-notes --resources examples/rust-app/resources --output ./ColorNotes.app`. Use a new destination.
- Run `bun mac.ts verify-signature ./ColorNotes.app` to check the code pages, identifier, metadata and resources of this development bundle. Test the window with `bun mac.ts test ./ColorNotes.app --arch both --vm --recipe recipes/color-notes.json --artifacts ./results`. The runner uses a private display. Each step checks RGB samples at window-relative coordinates. The local ad hoc signer uses no credentials or timestamp service. These checks establish no publisher trust or macOS launch approval.
- To build the Tauri sample after desktop and signer setup, install `llvm-ar`, fetch packages with `cargo +nightly fetch --locked --manifest-path examples/tauri-app/Cargo.toml`, and run `bun mac.ts build examples/tauri-app --tauri --arch both --output ./SignalDesk.app`. Run `bun mac.ts test ./SignalDesk.app --arch both --vm --recipe recipes/signal-desk.json --artifacts ./results`. The shared AppKit compatibility library requires this recipe for interactive `run` too. Exclusive fullscreen is unsupported.
- On Intel Linux, `bun mac.ts setup deephud` installs the matching macOS Tauri release and Darling. The compatibility library is compiled locally with Clang and `ld64.lld`. Audio is unavailable. `bun mac.ts test deephud --artifacts ./results` exercises the timer, tray and recovery across two launches using a temporary prefix. Install the inspection tools above plus Xvfb, `xvfb-run`, xauth, xdotool, xwd, dbus-run-session and busctl. `bun mac.ts run deephud` uses your desktop and a persistent profile.
- Use `bun mac.ts setup metal` followed by `bun mac.ts test metal` to verify a 4 KiB Metal buffer copy and clean shutdown on Mesa software Vulkan. On Intel Linux with the VM prerequisites use `bun mac.ts setup metal --arch both --vm`, then `bun mac.ts test metal --arch both`. Install Clang, `ld64.lld` and `bsdtar`. Native launches need a recent glibc with compatible libstdc++, libxml2.so.16, libbsd, libtinfo, libdrm, libdisplay-info.so.3, XCB and Wayland clients. The VM stages its own Linux graphics libraries. No physical GPU or display is needed.
- On Intel Linux, `bun mac.ts setup butterfly` installs Butterfly 2.6.4 with the same software graphics runtime. Install the inspection tools and the DeepHUD desktop test dependencies above. Use `bun mac.ts test butterfly --artifacts ./results` for a private drawing and Undo test. Use `bun mac.ts run butterfly` for your own desktop. The compatibility library selects Skia. MPS image scaling is unavailable.
- For the Flutter widget sample use Bun 1.4.4, the desktop and graphics prerequisites, `llvm-nm` and the ARM64 guest tools. Run `bun mac.ts setup flutter --arch both --vm`, then `bun mac.ts build examples/flutter-app --flutter --arch both --bundle-id org.example.orbit-atlas --output "./Orbit Atlas.app"`. Run `bun mac.ts verify-signature "./Orbit Atlas.app"` and `bun mac.ts test "./Orbit Atlas.app" --arch both --vm --recipe recipes/orbit-atlas.json --artifacts ./results`. The output name sets the window title. This build uses Flutter 3.50.3, a fixed AppKit host and plain assets without plugins. Keep the recipe for interactive launches.
- To check both desktop CPUs from Intel Linux, run `bun mac.ts setup deephud --arch both --vm` and `bun mac.ts test deephud --arch both --artifacts ./results`. Repeat with `butterfly`. For ARM64 only, use `--arch arm64 --vm` in setup and `--vm` in test. The VM needs the ARM64 prerequisites above, Clang, `ld64.lld`, LLVM tools and `bsdtar`. Allow 8 GiB guest RAM, about 1.1 GiB for both cached images and 2 GiB temporary disk per job. The guest uses an isolated X display and a private session bus.
- Use `bun mac.ts run butterfly --vm` on an Intel desktop for a live ARM64 window. Runner-built apps need their window recipe, for example `bun mac.ts run "./Trail Kit.app" --vm --recipe recipes/trail-kit.json`. Install `c++`, `pkg-config` and development files for Qt 6 Widgets, X11 and Xtst. This streams the main window only. The host sends mouse and keyboard events. The guest has no access to your display, clipboard, system tray or files. Quit in the app for its exit status. Closing the viewer discards the temporary session and returns 130.
- Setup accepts `--from ./archives` for offline installation. Retain the pinned downloads directory including the guest Linux packages and ARM64 Bun zip. The VM uses its own copies of the runtime libraries. The ARM64 DeepHUD profile adapts WebKit thread storage and the ARM64 Butterfly profile allows longer Vulkan fence waits during software shader compilation.

## VS Code and Chromium

Install the desktop test tools above, Clang, `ld64.lld`, `llvm-lipo` and `bsdtar`. Setup verifies the downloaded archive and the full extracted app. Use the verified native macOS builds with a private Darling prefix.

```sh
bun mac.ts setup vscode
bun mac.ts setup chromium
bun mac.ts run vscode -- --version
bun mac.ts run chromium -- --version
bun mac.ts test vscode --artifacts ./results
bun mac.ts test chromium --artifacts ./results
```

For an interactive native window use `bun mac.ts run vscode` or `bun mac.ts run chromium`. Both accept one local filename after `--`. The editor also accepts a directory. Staged launchers support the same arguments without Bun. VS Code skips the first-run sign-in walkthrough. The browser test uses local JavaScript. The editor test verifies an actual saved file. Use trusted files only. For VS Code extension development, pass existing paths through `--extensionDevelopmentPath` and `--extensionTestsPath` after `--`. The native launcher accepts both relative and absolute inputs. Authentication, camera, microphone, AI services and marketplace extensions are outside these checks.

To try both native apps on the same file, copy `examples/desktop/preview.html` into a fresh working directory. From there, pass the copy to VS Code, change `const factor = 1;` to `const factor = 6;` and save. Open that file in Chromium. Select **Show result** to see **6 × 7 = 42** on a green background. This page works offline.

For both CPUs on Intel Linux add `--arch both --vm` to each setup command and `--arch both` to each test. Allow 8 GiB of guest RAM and at least 4 GiB of temporary disk per job. Use `bun mac.ts run vscode --vm` or `bun mac.ts run chromium --vm` to open a fresh ARM64 session. The viewer accepts no app arguments or file transfers.

To verify just VS Code and Chromium on both CPUs, choose a new results directory. The first command runs all four GUI interactions. The second checks the saved files and screenshots offline. Keep `--chromium-apps` on both commands. The default full suite requires all 92 jobs.

```sh
bun tests/verify.ts --chromium-apps ./results/editor-browser
bun tests/verify.ts --chromium-apps --recheck ./results/editor-browser
```

Allow several minutes for these ARM64 windows to draw. **Waiting for app content** means the guest window has appeared but the controls have yet to draw. The viewer shows progress for up to five minutes after the first blank frame. In one test the editor stayed blank and ignored keyboard input. If that persists for several minutes after progress disappears, close the disposable viewer and start a new session. If the translated editor reports that the window is unresponsive during startup or shutdown, try **Keep Waiting**. Use Super+Q in the app to quit. Chromium may require holding the keys for several seconds. Once the app window disappears the viewer shows a shutdown timer. Allow up to eight minutes for the emulated browser to exit and three minutes for the editor. Closing the viewer itself discards the session and returns 130.

## Python and Node.js

Install `python` (`python3`), `node` (`nodejs`) or both with `interpreters`. The pinned binaries are [CPython 3.14.11](https://github.com/astral-sh/python-build-standalone/releases/tag/20261215) and [Node.js 24.24.0](https://nodejs.org/dist/v24.24.0/) for macOS. Setup uses tar, gzip and Info-ZIP `zip` for Python, and tar with xz for Node.js. Setup checks the archives, executables, licenses and Python libraries against the digests in `tools/profiles/interpreters/releases.ts`.

```sh
bun mac.ts setup interpreters --arch both --vm
bun mac.ts plan interpreters --arch both
bun mac.ts test interpreters --arch both --artifacts ./results
bun mac.ts test python --recipe recipes/python-wheel.json --arch both
bun mac.ts test node --recipe recipes/node-package.json --arch both
bun mac.ts stage python --arch both --vm --output dist/python
bun mac.ts stage node --arch both --vm --output dist/node
./dist/python/mac -- -c 'import sys; print(sys.platform)'
./dist/node/mac --vm --input examples/interpreters --collect totals.z --artifacts ./results -- totals.mjs orders.json totals.z
```

For native use, omit `--arch both` and `--vm` and skip the last command. Run a script from the current directory with `./dist/node/mac -- app.mjs` or `./dist/python/mac -- app.py`. The examples use SQLite, SHA-256 and zlib. The VM starts fresh on each launch. Use regular files for inputs and collect outputs before exit.

- Python includes a standard library ZIP, pip and 61 native modules. Tk is omitted. Use pip with a local `--target` directory as in the wheel recipe. The ZIP layout can leave virtual environments without activation scripts.
- Node.js includes its built-ins. Provide other JavaScript dependencies, including npm if needed, as script inputs. The optional recipes test a local wheel and a local Node package without registry access.

For offline setup with `--from ./archives`, put the selected files below alongside the Darling archives and any required VM boot files. Keep the `+` in the Python filenames.

```text
cpython-3.14.11+20261215-aarch64-apple-darwin-install_only_stripped.tar.gz
cpython-3.14.11+20261215-x86_64-apple-darwin-install_only_stripped.tar.gz
node-v24.24.0-darwin-arm64.tar.xz
node-v24.24.0-darwin-x64.tar.xz
```

## Homebrew command-line tools

For a single native tool use `bun mac.ts setup jq` and `bun mac.ts run jq -- -n '[2,3,4] | add'`. The expected answer is `9`. On Intel Linux with the ARM64 prerequisites, test the complete set with the following commands.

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

Use a tool's name instead of `cli-tools` to select just that tool. The group works with `setup`, `plan`, `deps` and `test`. The original `test cli` runs the small probe suite. A group run shares one disposable native prefix and boots one ARM64 guest per command. The included [SQLite recipe](recipes/sqlite-search.json) tests JSON import, full-text search and recovery after an uncommitted edit. Native CLI tests with a recipe also discard their prefix unless you specify `--prefix`. Use `--input` for file-based VM runs. Native launches can share a persistent `--prefix` when used one at a time.

Setup checks the archive and installed file digests in `tools/profiles/homebrew/bottles.ts`. It extracts the required files with tar, relocates private library paths and ad hoc signs changed files. The displayed version comes from the formula. The `sd` 1.1.0 bottle prints 1.0.0. Keep the bottles, signer, boot files and Darling archives together for `--from`. Use `./name` to select a local binary with a built-in name.

Use `mac --verify` to check package hashes and `verify-signature` to check supported Mach-O code pages. The runner preserves 20 upstream executables per CPU unchanged. The Intel copies of those tools are unsigned and the ARM64 copies have linker signatures. The remaining eight programs and their private libraries have standalone ad hoc signatures. These checks do not establish publisher identity.

## Homebrew FFmpeg and FFprobe

Setup needs the Darling and inspection prerequisites, Clang, `ld64.lld` and gzip-capable tar. It installs the pinned Linux ad hoc signer and the [macOS Homebrew bottles](https://github.com/Homebrew/homebrew-core/blob/50392d0688b8cf32cf8fb1c528f37ab65dbe1172/Formula/f/ffmpeg.rb) for FFmpeg 9.0.1 revision 1. No local Homebrew or Linux FFmpeg is required. On Intel Linux with the ARM64 guest prerequisites, run these commands.

```sh
bun mac.ts setup ffmpeg --arch both --vm
bun mac.ts test ffmpeg --arch both
bun mac.ts test ffprobe --arch both
bun mac.ts test ffmpeg --arch both --recipe recipes/ffmpeg-codecs.json --artifacts ./results
bun mac.ts stage ffmpeg --arch both --vm --output dist/ffmpeg
bun mac.ts stage ffprobe --arch both --vm --output dist/ffprobe
./dist/ffmpeg/mac -- -nostdin -v error -f lavfi -i sine=frequency=440:duration=1 tone.flac
./dist/ffprobe/mac -- -v error -show_streams tone.flac
./dist/ffmpeg/mac --vm --collect tone.wav --artifacts ./results -- -nostdin -v error -f lavfi -i sine=frequency=440:duration=1 tone.wav
```

For native use, omit `--arch both` and `--vm` and skip the last command. The two commands share a verified install with 19 Homebrew libraries and one private CoreMedia library. Each staged command carries its own copy. Keep the downloaded bottles with the signer and Darling archives for `setup ffmpeg --from ./archives`. The optional `ffmpeg-codecs` recipe exercises ten additional software codecs and saves decoded stream hashes. Hardware acceleration, capture devices, network streams and `ffplay` are outside this profile.

## Repeated project checks

After the corresponding setup above, use `bun mac.ts check examples/rust-app --recipe recipes/color-notes.json --artifacts ./results` for a temporary build, signature verification and window test. Add `--arch both` on Intel Linux to test the same universal product on Intel and translated ARM64. The report retains the verification details and test results. Use `build` for a product you want to keep. The sample recipes also cover the Rust CLI, Tauri, Flutter and iOS projects. Only build source code you trust.

To verify a full installation on Intel Linux, run `bun tests/verify.ts ./results/full-run`. Choose a new directory. This requires both CPU builds, all of the dependencies above and the iOS prerequisites below. It checks 92 jobs, verifies saved hashes, and records individual reports and a combined `summary.json`. Allow an hour or more for the full run under emulation. Use `bun tests/verify.ts --recheck ./results/full-run` to validate those saved reports and hashes with the same toolkit. This reads existing evidence without booting a VM or running the applications.

Run `bun tests/verify-launch.ts` with a full two-CPU toolkit to check the probe, Qt counter and relocated packages. It limits executable lookup to QEMU and checks that verification and launch both reject an altered payload. The following options add checks. The `--vm` option requires x86_64 Linux.

| Options | Additional checks |
| --- | --- |
| `--chromium-apps` | Check both native versions, Chromium's DOM output and VS Code's CLI. Save a file with an editor extension and verify that Chromium renders the same text. Reject a modified editor script. Requires Xvfb and `dbus-run-session`. |
| `--vm` | Compare native and ARM64 ripgrep results and verify an archive collected from ARM64 AAPT2. |
| `--cli-tools` | Round-trip a SQLite database, compress and query its JSON export with Zstandard and jq, run compiled Lua bytecode and reject a modified dependency. Add `--vm` to exchange files between CPUs. |
| `--interpreters` | Check Python and Node.js after relocation and reject a changed Python library ZIP. Add `--vm` to read each CPU's compressed Python report with the other CPU's Node.js. |
| `--ffmpeg` | Check FLAC, PCM, H.264 and AAC with both media commands and reject a changed library. Add `--vm` for a 96,000-byte audio transfer. |

For an experimental ARM64 extension test, run `bun tests/vscode-extension.ts` on x86_64 Linux after `bun mac.ts setup vscode --arch both --vm`. It runs in a disposable guest and checks the document returned by the editor. Allow up to 25 minutes. The extension host can exit during startup even when the editor reports success, so this check is separate from the main suite.

Full ARM64 window packages include a native Linux guest session supervisor. The Bun worker in the guest is used only for automated desktop tests. Interactive runs use the compiled supervisor and the private display client.

## ARM64 iOS development test

On Intel Linux, use the Rust, Clang, LLVM, inspection and ARM64 VM prerequisites above. The included Trail Kit sample uses a Rust static library, an Objective-C delegate and one signed text asset. Its output name sets the window title.

```sh
bun mac.ts setup signing
bun mac.ts build examples/ios-app --platform ios --bundle-id org.example.trail-kit \
  --resources examples/ios-app/assets --output "./Trail Kit.app"
bun mac.ts verify-signature "./Trail Kit.app"
bun mac.ts setup desktop --arch arm64 --vm
bun mac.ts test "./Trail Kit.app" --vm --recipe recipes/trail-kit.json --artifacts ./results
```

For the next edit, run `bun mac.ts check examples/ios-app --recipe recipes/trail-kit.json`. On Intel Linux this selects the ARM64 VM automatically.

The device executable uses a small UIKit adapter on Darling. It supports one window, a view controller, views, labels and simple buttons. Use `--platform ios-simulator` with a new output directory to build and verify both simulator CPUs. Simulator execution is unsupported. These ad hoc signatures provide no device provisioning or Apple approval.

Supply the third-party guest apps and system dependencies separately. Use trusted inputs on a disposable account. Binary checksums detect changes to local executables. The package provides no sandbox or publisher verification.
