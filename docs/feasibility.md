# Compatibility study

16 December 2026 · [Developer commands](../README.md) · [Reproduce the experiment](../crates/macho-probe/README.md)

## Who owns each part

The Bun tools inspect projects, select targets, install dependencies, compile compatibility libraries and run automated checks. The Rust launcher owns execution of a staged application. Darling supplies Darwin services and frameworks. CPU translation handles the instruction set separately.

| Layer | Implemented locally | Next evidence needed |
| --- | --- | --- |
| Developer workflow | Bun CLI, JSON recipes, pinned setup, reusable developer tools and per-app launch directories | Repeat the two-launch DeepHUD test on another Linux system |
| Launch | Rust host CLI with verified payloads, native Darling prefixes, probe selection, QEMU and guest file transfer | Verify on a physical ARM64 Linux host |
| macOS API compatibility | Rust probe for reviewed inputs and a controlled GUI. Unmodified AAPT2 produced identical resources under the probe and Darling | Both DeepHUD builds with their compatibility libraries passed mouse, tray and session recovery checks. Test further Tauri bundles separately |
| CPU | Native x86_64, [QEMU Linux user mode](https://www.qemu.org/docs/master/user/main.html) for the ARM64 probe, and full ARM64 Linux under QEMU for Darling | Native ARM64 Linux, then the reverse direction on that machine |
| Application builds | Linked, packaged and ad hoc signed universal Rust, Tauri and Flutter applications without Xcode | Publisher identity, notarization and target-device checks remain distinct |

### Launch boundary

The [static dependency check](../crates/launcher/src/deps) runs before Darling launch preparation. It reads bounded Mach-O load commands, selects a CPU slice and follows the loader chain for [run-path imports](https://developer.apple.com/library/archive/documentation/DeveloperTools/Conceptual/DynamicLibraries/100-Articles/RunpathDependentLibraries.html). Linux directory descriptors confine lookups to the app, a private override directory or the guest system. The check records recipe wrappers as planned until concrete files are supplied. A staged Flutter wrapper can re-export a relocated private copy if its library ID exactly matches the requested guest name.

For Butterfly, both CPU graphs reach `lw_sysapi`, PDFium and FlutterMacOS. The plugin's second reference to FlutterMacOS reuses the linked image. The remaining five embedded frameworks are outside this static graph. The ARM64 graph also found five weak Swift libraries with Intel-only slices in the managed system. These diagnostics explain why checking every embedded file or requiring all weak imports would overstate launch requirements. The [command guide](../README.md#trace-mach-o-dependencies) covers the distinction between static checks and live loading.

The x86_64 Linux launcher and an ARM64 Linux build under QEMU user mode produced identical JSON for 17 application and CPU combinations. All 374 static import names and command types matched LLVM's inventory. Removing FlutterMacOS from a temporary copy of Orbit Atlas produced a missing `@rpath` diagnostic on both CPUs. Managed staging and launch stopped before creating a package or prefix. The [integration fixture](../tools/planning/dependencies.test.ts) also covers relocation, versioned links, an explicit override and a library with only one of the requested slices.

The [staging command](../tools/packaging/stage.ts) writes a Linux executable and a versioned manifest beside the selected CPU payloads. A native build carries the app, its required adapters and the expected Darling build and hashes. A VM build carries a kernel, an initramfs and, for a live window, a Qt viewer. A probe build carries its Linux loader and either the reviewed guest or the counter renderer. Staging runs `mac --verify` before publishing the directory.

The [host launcher](../crates/launcher/src/main.rs) reads the manifest beside its own executable. It checks the selected tree, hashes, relative links and ELF CPUs. Native Darling sessions use a private home and an exclusive directory lock. The [VM launcher](../crates/launcher/src/vm) appends a fresh archive of input files and arguments to a temporary copy for CLI runs. The guest can return bytes only for host-selected output names. Application output and exit codes pass back to the caller.

The developer command `run` prepares the same format temporarily. It normally keeps the native file in place for relative resource lookups. Homebrew and interpreter profiles always snapshot their private dependencies alongside the executable. Interactive images use a [Rust supervisor](../crates/guest-session/src/main.rs) and a [native display client](../native/display/client.c). The [automated desktop worker](../tools/testing/desktop-worker.ts) is included only in test images.

The [launch test](../tests/verify-launch.ts) moves the staged directories and restricts executable lookup to QEMU. On Intel Linux, both probe builds ran the resource compiler and counter. Native and translated ripgrep returned identical matches. AAPT2 returned the expected ZIP. A changed payload failed both verification and normal launch. We also exercised all four sample apps through their staged ARM64 viewers and the three macOS samples through native Darling.

We separately cross-compiled the Linux launcher for `aarch64-unknown-linux-gnu`. Under QEMU user mode it verified a staged ARM64 payload, but the nested process exited 127. In a full ARM64 Linux VM we ran the same launcher as an ordinary guest user with two ARM64-only manifests. It verified and ran the AAPT2 probe, then verified managed Darling and ran macOS ripgrep 16.0.0 with NEON. Both commands returned zero. This covered virtual ARM64 Linux. Physical hardware and Intel translation on an ARM64 host still need testing.

### What actually ran

A Linux process with the target CPU ABI maps each Mach-O image at its preferred address, resolves imports, verifies the mapped text, protects pages, runs initializers and enters the original program. QEMU translates the ARM64 Linux process, including the instructions in its mapped Mach-O image. QEMU never has to parse the Mac executable.

| Observed on x86_64 Linux | macOS arm64 | macOS x86_64 |
| --- | --- | --- |
| AAPT2 minimum macOS version | 11.0 | 10.14 |
| Intact `__TEXT` bytes | 4,358,144 | 4,665,344 |
| `LC_MAIN` offset | `0x127c` | `0x1380` |
| Undefined symbols / import slots / initializers | 214 / 218 / 20 | 214 / 218 / 20 |
| Version, help, malformed XML, missing file and two compile workflows | Passed | Passed |
| Compiled directory | 2,744 bytes, identical to Linux | 2,744 bytes, identical to Linux |
| Counter | Five clicks, two captures | Same results and PNG bytes |

[AAPT2](https://developer.android.com/tools/aapt2) is a favorable first target. Its only direct dynamic library is `libSystem.B.dylib`. The ABI differences still matter for file metadata, directories, character classification, thread-local data and mutexes. A one-off development measurement disabled selected Intel function bindings one at a time. At least 56 were reached across the test workload, including 30 for the version query. That is a lower bound for the tested code paths.

The counter tests calls in both directions across the guest ABI. Only widget descriptions, button identifiers and synchronization messages cross a pipe to native Qt. No Qt libraries for the translated CPU are required. Qt handles actual offscreen pointer events. The guest supplies the Objective-C action handlers. A general GUI needs a real dynamic loader, Objective-C runtime, AppKit and other services.

**The two ARM64 routes have different requirements.** The [Darling December report](https://blog.darlinghq.org/2026/12/03/steam-webkit-and-the-road-to-mac-os-9/) describes experimental Intel-on-ARM64 execution with [FEX](https://github.com/FEX-Emu/FEX). Our ARM64-on-Intel route runs all of Linux under [QEMU system emulation](https://www.qemu.org/docs/master/system/arm/virt.html). Darling's loader, server, IPC and child processes all see the same ARM64 kernel.

### Darling resource experiment

We pinned the [nightly build](https://downloads.darlinghq.org/#/nightly/) `20261214-f201526a82` including a shared universal Mach-O archive and separate Intel and ARM64 Linux executables. Both include AppKit and WebKit. Native tests run in non-root mode with an exclusive prefix lock. A short-lived link for long prefix names keeps the server socket inside Linux's pathname limit.

For the ARM64 test we append the runtime, test inputs and a [small init program](../native/guest/init.c) to a [Debian netboot initramfs](https://deb.debian.org/debian/dists/trixie/main/installer-arm64/20250803+deb13u8/images/). Linux supports [concatenated archives](https://www.kernel.org/doc/html/latest/driver-api/early-userspace/buffer-format.html). The [image builder](../tools/arm64/slices.ts) prunes unused frameworks and extracts the generic ARM64 slices of eligible universal files in the pinned Darling tree. It leaves guest applications and the installed runtime untouched. The standard cached image shrank from 838.6 to 468.2 MiB and the WebKit image from 1,004.4 to 633.8 MiB. All 1,227 distinct extracted files matched the output of `llvm-lipo -thin arm64`.

Init drops to a guest UID before invoking Darling. The runner checks the reported machine type, frame order, lengths, command statuses and the shutdown marker. Each console stream and each automated test file has a 64 KiB limit. Command-line and Metal tests have a ten-minute VM limit. Desktop tests get 25 minutes.

A [CLI run with file inputs](../README.md#run-an-arm64-command-with-local-files) copies an explicit directory into the guest. For `--collect`, the Rust launcher attaches a separate write-only virtio serial port backed by a private temporary file. Guest init opens the port before dropping privileges and closes it on exec. After Darling shuts down, init sends up to 64 MiB of regular files over the port and reports their ordered lengths on the console. The host chooses every file name and rejects missing, truncated or extra data before retaining the results directory.

Both routes passed the [six cases](../crates/macho-probe/aapt2-reference.json), including failure diagnostics, and produced byte-identical files. The resulting ZIP was 2,744 bytes with SHA-256 `0680cee61b3d5cde69ca7d4cc8c1f386abe21b5d592c57d2ae7b87bf0dc6ba6b`. These results concern resource compilation on one Intel Linux machine. The separate desktop trials below exercise graphics in the VM.

### Rust executable experiment

The [ripgrep 16.0.0 release archives](https://github.com/BurntSushi/ripgrep/releases/expanded_assets/16.0.0) contain separate ARM64 and Intel macOS binaries. We verified both archives and executables before use. Both binaries depend on libSystem and libiconv. The [comparison](../tools/profiles/ripgrep/checks.ts) uses the same upstream Linux release and a fresh directory for each implementation.

Native Intel Darling and the ARM64 guest each returned three matches for the same recursive query with one and four threads. Including hidden and ignored files raised that count to five. A PCRE2 lookahead found one line. No matches returned 1 and a missing file returned 2 with matching diagnostics. Each build identified the same release revision. The version output also reported CPU-specific SIMD features, which we record separately from the deterministic match files.

### Python and Node.js

[CPython 3.14.11](https://github.com/astral-sh/python-build-standalone/releases/tag/20261215) and [Node.js 24.24.0](https://nodejs.org/dist/v24.24.0/) ran as macOS Mach-O executables on Intel Darling and ARM64 Darling in QEMU. The [profiles](../tools/profiles/interpreters/profile.ts) use the original executables and the existing Rust launch paths. Neither required a framework adapter, binary rewrite or alternate JavaScript engine. Python's entry point imports two system libraries and Node's imports four. The dependency graph covers linked imports. The Python test also imports the 61 native modules loaded dynamically.

The [Python installer](../tools/profiles/interpreters/python.ts) puts the standard library and bundled pip in a stored ZIP beside the native extensions. CPython locates these relative to its executable. This keeps bytecode caches out of the verified package even after repeated launches. Entries have sorted paths, normalized modes and fixed timestamps. Rebuilding on disk with a different time zone and umask produced the same pinned digests. A changed ZIP, a linked extension and a changed Node binary each failed validation. The managed layout applies only to the pinned files in the installation. Running an external copy by path retains its own layout.

The [Python script](../examples/interpreters/totals.py) uses an asyncio worker thread. The [Node ES module](../examples/interpreters/totals.mjs) delegates to a [CommonJS worker](../examples/interpreters/aggregate.cjs). Each reads the same UTF-8 orders, runs an in-memory SQLite query, compresses the result with zlib and prints its SHA-256. A second process decodes it. All four `totals.json` files, including their final newline, had SHA-256 `4ab53b5230f08e9ae81bb88da98a5b70e8a59fbd2046ebd014d3a3833f2e8891`. The [checks](../tools/profiles/interpreters/checks.ts) also require the correct Darwin CPU, version, stderr and exit status 23. The [moved packages](../tests/verify-launch.ts) read Python reports with Node on the opposite CPU in both directions with only QEMU on the launcher's search path.

We separately tested the Linux Rust launcher compiled for each CPU. Each ran six Python and five Node invocations with an empty executable search path and verified its compact packages before and after execution. The ARM64 Linux launcher ran as an ordinary user in a full-system QEMU guest. The first image made three owner-only CUPS backends inaccessible, adding Darling warnings to stderr. Rebuilding the image with the runtime owned by the installing user, as in normal setup, passed the unchanged checks. Physical ARM64 hardware remains untested.

We checked all 70 system imports across the 61 Python extensions for each CPU. Both Node executables carried embedded CMS signatures. The ARM64 Python executable and its modules carried ad hoc signatures. Their Intel counterparts were unsigned. The SHA-256 page hashes matched for all 65,642 covered pages across the signed images. This checks byte integrity only. It makes no statement about certificate trust, notarization or Apple platform acceptance.

Both CPUs passed the [offline wheel](../recipes/python-wheel.json) and [Node package](../recipes/node-package.json) recipes. We also ran npm 11.21.3 from the upstream Node archive as ordinary input. Each CPU installed and loaded a local dependency with registry access and lifecycle scripts disabled. To check npm in a staged ARM64 guest, use the verified archive from online setup or substitute the one from your offline source directory.

```sh
mkdir -p dist/npm-input
tar -xf .mac-runner/downloads/node-v24.24.0-darwin-arm64.tar.xz -C dist/npm-input --strip-components=3 node-v24.24.0-darwin-arm64/lib/node_modules/npm
./dist/node/mac --vm --input dist/npm-input -- npm/bin/npm-cli.js --offline --ignore-scripts --version
```

The ZIP layout is for CLI scripts. Code that needs real files inside the standard library can behave differently. On Intel, `venv --copies` created a working interpreter with `python -m pip` but omitted shell activation scripts. Prefer the wheel recipe's explicit `--target` directory. The profiles exclude Tcl/Tk and npm's files from the default runtime. Building third-party native extensions, installing packages from registries and running on physical ARM64 hardware remain untested.

### Homebrew CLI workflows

The [CLI profiles](../tools/profiles/homebrew/profile.ts) run 28 more prebuilt macOS commands on Intel and ARM64. The [archive and installed file digests](../tools/profiles/homebrew/bottles.ts) pin both Sonoma architectures. Setup reads the executable, its known library files and upstream notices from [Homebrew bottles](https://docs.brew.sh/Bottles). The version shown by setup is the formula version. For example, the `sd` 1.1.0 bottle prints 1.0.0 in its own version output.

Twenty commands use their original executable bytes. The other eight (`bat`, `brotli`, `jq`, `lua`, `luac`, `sqlite3`, `xz` and `zstd`) need a total of 14 distinct private libraries per CPU. The [relocator](../tools/setup/homebrew.ts) rewrites matching Homebrew references for a flat private `lib` directory. Zstandard and Brotli retain their `@rpath` imports. Recognized `LC_RPATH` entries become `@loader_path/lib` for an executable or `@loader_path` for its sibling libraries. The loader uses those entries without a global search path override. Setup ad hoc signs changed copies and checks the resulting digests. A command can only stage its declared files.

We compared the staged packages with LLVM and both Linux builds of the Rust dependency reader. The 56 graphs contained 90 images counting repeated libraries, 210 imports and 14 run paths. The inventories matched, including all 12 `@rpath` imports. Managed Darling resolved every required edge.

The [signature verifier](../tools/build/signature.ts) checked 25,018 signed pages across 70 packaged executables and libraries, counting repeated dependencies. The other 20 Intel executables were unsigned. Standalone rcodesign output has two special slots. The first contains zeroes and the second hashes the empty requirements set. The [XNU code signing structures](https://github.com/apple-oss-distributions/xnu/blob/main/osfmk/kern/cs_blobs.h) define the slot numbers and CodeDirectory layout. Read-only inspection accepts these images while the Rust build command still requires its original LLD layout before replacing a product.

The [test set](../tools/profiles/homebrew/checks.ts) ran 138 invocations across the two CPUs and compared output bytes and exit codes against fixtures, including failures. Each ARM64 guest runs one tool's steps together so SQLite can reopen a database and decompressors can read their own output. The test hashes a transcript of status, output and matched diagnostics. It uses the file size inside a directory for `dust` because the size of the directory itself is filesystem-dependent. The [SQLite search recipe](../recipes/sqlite-search.json) also imported JSON into an FTS5 index with write-ahead logging, highlighted a match on accented text and verified that a failed transaction closed without committing the partial edit. All 16 captured stream hashes matched across CPUs.

We also staged 28 compact packages per Linux CPU. The cross-compiled ARM64 Linux launcher ran as an ordinary user inside a full-system QEMU guest with managed Darling. Both Linux launchers ran the 69 calls with an empty executable search path and produced the same verified transcripts. The ARM64 trial image gave the guest account the same access to Darling files as a user-owned installation. With a root-owned copy, three owner-only printer helpers triggered extra warnings on every invocation. We corrected ownership inside the test VM and waited for the serial console to finish writing before shutdown. The production guest still runs one command profile per boot.

The [launch test](../tests/verify-launch.ts) moves SQLite databases and Zstandard archives across CPUs, queries the result with both builds of jq and changes a staged transitive library to verify rejection. It also compiles the same Lua program on each CPU, compares the stripped bytecode and runs each file on the other CPU. The 159-byte files matched byte for byte. Each interpreter wrote the same 64-bit integer and double as 16 binary bytes. These checks cover local files and small build rules. They leave interactive terminals, network access and complete build toolchains untested.

### Homebrew media experiment

The [FFmpeg 9.0.1 revision 1 formula](https://github.com/Homebrew/homebrew-core/blob/50392d0688b8cf32cf8fb1c528f37ab65dbe1172/Formula/f/ffmpeg.rb) publishes Sonoma bottles for both CPUs. Each [pinned set](../tools/profiles/ffmpeg/bottles.ts) includes 12 bottles. Setup extracts the two macOS programs, their 19 required libraries and license files. The [relocation step](../tools/setup/homebrew.ts) maps known Homebrew paths to `@loader_path/lib` in executables and `@loader_path` in libraries. Unrecognized Homebrew references fail setup. The original archives and the shared Darling installation stay unchanged.

The first launch failed while binding libavcodec. Darling's CoreMedia lacked [kCMFormatDescriptionExtension_VerbatimSampleDescription](https://developer.apple.com/documentation/coremedia/kcmformatdescriptionextension_verbatimsampledescription), even on the software codec path. Only libavcodec's CoreMedia import now points to a [private library](../compat/ffmpeg/CoreMedia.c) that defines the string key and re-exports Darling's framework. We ad hoc signed the staged copies, verified the signed pages and compared all 42 upstream `__text` sections byte for byte across the two CPUs. For each command on each CPU, the dependency check resolved all 199 imports across 21 local images. The Linux x86_64 and ARM64 launchers produced identical graphs.

The [tests](../tools/profiles/ffmpeg/checks.ts) compare decoded bytes with generated input. Both CPUs recovered all 4,000 PCM samples from FLAC and five 64×48 YUV frames from lossless H.264 in Matroska. The reversed audio matched sample for sample. FFprobe read the expected WAVE metadata. Missing inputs produced diagnostic text and the expected nonzero exit codes. The [launch check](../tests/verify-launch.ts) collects FLAC, 96,000 bytes of raw audio and an MP4 in a single run. Native FFmpeg decodes both MP4 tracks with errors treated as fatal. Both builds of FFprobe report the same FLAC metadata, 24 H.264 frames and 47 AAC frames. Changing one staged codec library blocks both verification and launch.

The [optional codec recipe](../recipes/ffmpeg-codecs.json) encodes ten more formats, decodes every stream and records its hash. The checks reject empty streams. Hashes can vary across CPUs. To isolate decoding and color conversion, we gave each CPU the same ten files. We compared the first frame of each video or still as YUV420P and 12,000 signed 16-bit samples per audio file. The largest difference was one unit in PNG, ProRes, MP3 and Opus. The other six matched exactly. With `-cpuflags 0 -bitexact` and `-sws_flags accurate_rnd+bitexact` for video, only two Opus samples differed, each by one unit. The launcher leaves FFmpeg's defaults intact.

In a separate run, ARM64 FFmpeg produced a two-second MP4 with 320×180 H.264 video and 48 kHz AAC audio. We then ran the ARM64 Linux build of the Rust launcher inside a full ARM64 Linux VM. FFprobe counted 48 video frames and 94 audio frames. The SHA-256 of the decoded video matched Intel macOS FFmpeg and an independent Linux decoder. The CLI guest returned a 64 MiB file intact and rejected a larger result. These runs used software codecs, local files and virtual ARM64 hardware. They leave device capture, network streaming and hardware acceleration untested.

## What to build next

1. **Check physical ARM64 Linux.** Run `bun mac.ts test aapt2 --runtime darling --arch native` on hardware and compare with the recorded output hashes.
2. **Check native ARM64 desktops.** The translated tests use a controlled thread layout and software rendering. Compare native WebKit thread access and the Metal buffer copy before trying the GUI profiles on hardware.
3. **Use each failure to choose the next fix.** Record the first missing library, symbol, selector or service. Reduce it to a small regression test. Prefer a fix in the shared runtime where practical. Evaluate [Cider](https://github.com/overby-me/cider) if its Rust kernel emulation and Wayland backend are a better fit. Its maintainers describe GUI support as early. Review GPL and per-component licenses before incorporating either codebase.

### Desktop tests under ARM64 translation

The [guest](../tools/arm64/guest.ts) stages the app, its compatibility libraries, the test worker and a private desktop. The [Ubuntu packages](../tools/arm64/packages.ts) supply Xvfb, X11 utilities, D-Bus and their dependencies. [Bun for ARM64](https://github.com/oven-sh/bun/releases/tag/bun-v1.4.4) runs the same TypeScript worker as Intel. The guest starts its own display, generates a D-Bus machine ID from its boot UUID and uses a new session bus for each launch. No host desktop socket is shared.

The [frame reader](../tools/testing/frame.ts) accepts 24-bit Xvfb TrueColor captures, strips the window title and converts the pixel bytes to RGB. Each translated capture is compressed and split into two bounded serial messages. The host uses the expected dimensions to limit decompression and writes PNGs without timestamps or X11 metadata. Only this disposable desktop uses the 8 GiB VM configuration.

### Live ARM64 windows

Interactive `run --vm` adds one [QEMU character device](https://www.qemu.org/docs/master/system/invocation.html) connected to a virtio serial port. A [Qt viewer](../native/display/viewer.cpp) owns the emulator through [QProcess](https://doc.qt.io/qt-6/qprocess.html). Only the viewer connects to the Linux desktop. An unprivileged [guest client](../native/display/client.c) reads the visible rectangle of the selected window from Xvfb. It uses [XTEST](https://www.x.org/releases/X11R7.7/doc/libXtst/xtestlib.html) for pointer, button and keyboard events. The independent serial console still reports the Darling CPU and exit status.

The [display protocol](../native/display/protocol.h) carries fixed-size input records and bounded raw pixels. The viewer requests one frame at a time, limits dimensions to 1280 × 800 and rejects malformed or unsolicited images. A blank startup frame can precede the first drawing. If the app moves or resizes its window past an edge of the private display, the client moves it back into view before capturing the next frame. The [display test](../tests/verify-display.c) checks the capture size and clicks the last pixel after both operations.

The host releases any held buttons and keys on focus loss. The guest uses its own XKB keymap. System tray integration, multiple windows, clipboard sharing, input methods and persistent guest data are outside this experiment.

We ran the viewer itself on a second private X display on Intel Linux. All seven host images from the iOS checklist matched the corresponding in-guest screenshots byte for byte. Signal Desk passed its four Tauri states and Orbit Atlas passed six Flutter states through the viewer. With the released Butterfly build we selected Plain and the pen, dragged a [check mark](../tests/evidence/arm64/viewer/stroke.png), checked both strokes, pressed Undo and closed the app. The guest reported exit code 0. Software rendering and CPU translation can take several minutes to start a window.

In DeepHUD the host started the timer, observed a tick, paused, typed [a note](../tests/evidence/arm64/viewer/typing.png) and switched to [compact mode](../tests/evidence/arm64/viewer/compact.png). The native viewer resized with the guest window. Closing it returned 130 as expected for a discarded session. Reading the visible rectangle from the Xvfb root keeps overlapping tooltips visible within the window bounds.

### Acceptance test for DeepHUD

Both macOS archives matched the [v1.0.0 release checksums](https://github.com/hktjayaranga/deephud/releases/expanded_assets/v1.0.0). Static inspection found `com.deepworkhud.desktop` in both release plists. The [recipe](../recipes/deephud.json) uses this identifier because the [base Tauri configuration](https://github.com/hktjayaranga/deephud/blob/v1.0.0/src-tauri/tauri.conf.json) names a different bundle. Each archive contains one Mach-O executable with an `LC_MAIN` entry point and direct dependencies on AppKit and WebKit. The Intel and ARM64 releases passed the desktop test on x86_64 Linux.

| Release archive | CPU | Mach-O minimum macOS | Main executable SHA-256 |
| --- | --- | --- | --- |
| `DeepHUD_aarch64.app.tar.gz` | arm64 | 11.0 | `a0ce867d34187e7804e1e495306049e98bae8d3f1e193c504c97a5b4936bd323` |
| `DeepHUD_x64.app.tar.gz` | x86_64 | 10.13 | `e5cbaa7d9e52c5a3bde8d129119a7957b4dd2246c21053f59e6151b17d73aa59` |

DeepHUD v1.0.0 has several launch dependencies. Its [configuration](https://github.com/hktjayaranga/deephud/blob/v1.0.0/src-tauri/tauri.conf.json) requests a transparent, always-on-top, borderless window and preloads SQLite. Its [Rust setup](https://raw.githubusercontent.com/hktjayaranga/deephud/v1.0.0/src-tauri/src/lib.rs) propagates errors from tray creation and then starts a scheduler. A tray failure can therefore stop startup before we see the timer. The tray's Start / Pause item also gives us a way to test a Rust event reaching the web UI.

### What changed for this release

The Intel executable reached its menu bar under stock Darling. It did not paint the timer. A small WebKit test could render HTML independently. A stack trace from the app showed synchronous drawing through `NSWindow` during window ordering. That path re-entered tao's drawing callback while the event handler was locked.

The [compatibility library](../compat/tauri/deephud.m) defers that redraw by one run-loop turn. It supplies missing menu, cursor, inspector and resize behavior and stores input locale and animation hints. The animation properties follow [WebKit's declarations](https://github.com/WebKit/WebKit/blob/main/Source/WebCore/PAL/pal/spi/cocoa/QuartzCoreSPI.h). Darling still controls actual frame timing, and the library does not enforce input locale restrictions.

The WebKit build lacks the audio constructor that the app uses on startup. A document-start script supplies a constructor when absent, and unsupported playback rejects with `NotSupportedError`. Reopening a saved session also exposed crashes while rendering a decorative arrow and a native checkbox. The script hides the decorative glyph and styles the existing input with CSS. The app still owns its HTML, JavaScript, timer logic, tray callbacks and storage.

The runner checks the exact release and executable hash, builds the library into a private prefix, then sets `DYLD_INSERT_LIBRARIES` for that launch only. The library checks the process name. No release files are edited. This is an opt-in workaround for this app and Darling build. A custom recipe cannot select a dylib path.

On ARM64 the first JavaScriptCore thread lookup failed. Four frameworks in this Darling build read a thread pointer from `TPIDRRO_EL0`. In the guest, Darling's pthread implementation instead reads a pointer 392 bytes from `TPIDR_EL0`. The [WebKit adapter](../tools/arm64/webkit.ts) checks the SHA-256 of each original, selects its ARM64 slice and replaces exactly 4,196 matching instruction pairs in the text sections of JavaScriptCore, WebKit, WebCore and WebKitLegacy. It requires the expected digest for every result. These copies are specific to the guest image. The managed installation and original app stay intact. A [preflight executable](../compat/webkit/thread-check.c) compares the offset and the actual thread-specific data pointers on two threads before launching DeepHUD.

During repeated cold starts of the ARM64 DeepHUD viewer, the app sometimes exited with status 134. In a diagnostic guest we captured `task_threads` returning `0x1000440c`. The [Mach message definitions](https://github.com/apple-oss-distributions/xnu/blob/main/osfmk/mach/message.h) identify a receive-body error with the kernel VM resource flag. The [Objective-C cache collector](https://github.com/apple-oss-distributions/objc4/blob/objc4-818.2/runtime/objc-cache.mm#L1012-L1020) treats a failed thread query as fatal.

In a second diagnostic run the same query succeeded after a one-millisecond wait and the timer appeared. The [ARM64 DeepHUD adapter](../compat/tauri/deephud-threads.h) retries that exact result once, only for the process's own task. It returns the actual thread list or the final error. The [regression test](../tools/packaging/tauri.test.ts) covers other processes, other tasks, unrelated errors and a failed retry. The cause of the underlying Darling resource error remains open.

### What the desktop test verifies

1. On a private Xvfb display and session bus, the [worker](../tools/testing/desktop-worker.ts) finds the real DeepHUD window and looks up the tray's enabled actions by their labels. It sends a mouse click to Start and requires two changes in the shapes of the timer digits.
2. It uses the D-Bus menu to pause and requires at least three matching digit images over 2.1 seconds. It resumes, checks that the digits advance and pauses again. A notification can cover the compact button, so the test waits for the button to change color and the icon to move on hover before clicking. The [XWD reader](../tools/testing/frame.ts) handles the packed pixel layout that can appear during a hover and verifies its color ramps.
3. The worker waits for the paused timer and compact setting to reach WebKit's local storage before choosing Quit. This matters because the resize can finish before the setting is written. The [runner](../tools/testing/desktop.ts) checks the store read-only after Darling shuts down.
4. It reopens the same prefix on a fresh bus, clicks Resume in the [recovery dialog](../tests/evidence/recovery.png), observes the [compact timer](../tests/evidence/recovered.png) advancing and pauses it. After the second clean exit, the saved elapsed time must be greater than the first one.

When WebKit retains tiles from the previous size, the worker briefly resizes the test window and requires the backdrop, dialog and both ends of the Resume button to appear. The [ARM64 sequence](../tests/evidence/arm64/deephud) shows 21 seconds saved and 25 seconds after resuming. Only the app window and redacted report are retained. This test uses fixed release dimensions and the default light theme in a disposable user profile. It exercises the tray through its menu service, without testing how a particular Linux desktop draws tray icons. Interactive Darling launches can [access host files](https://docs.darlinghq.org/darling-shell.html). Keep credentials outside this environment.

### Flutter desktop experiment

The unmodified universal [Butterfly 2.6.4 release](https://github.com/LinwoodDev/Butterfly/releases/tag/v2.6.4) contains a Swift executable, FlutterMacOS, the Dart snapshot, a Rust library, PDFium and other plugins. On x86_64 Linux we opened a new Plain canvas, selected the pen, drew a check mark, verified its shape, undid the stroke and closed the window successfully. The [Intel captures](../tests/evidence/butterfly) and [ARM64 captures](../tests/evidence/arm64/butterfly) come from the app window on Xvfb. The test also checks that Flutter selected Skia and reported no shader compilation failures.

The stock runtime stopped at a missing Metal import. The [Butterfly profile](../tools/profiles/butterfly/profile.ts) limits the following changes to one reviewed bundle and the pinned Darling release.

1. Small frameworks re-export private copies of Darling's Metal, MetalPerformanceShaders and Network libraries. They supply the absent error key and the desktop network property. Flutter links the image scaling class even when unused. Constructing it reports an unsupported operation and fails the test. Using a flat namespace instead caused Darling to resolve FreeType symbols from the app's PDF library.
2. A standalone test reproduced a Dart lookup failure. Both symbols are in the exports trie, but Darling resolved only the data export. The [adapter](../compat/flutter/adapter.m) recovers the code section after checking that the data and code sections match the expected layout.
3. Darling's [Metal implementation](https://github.com/darlinghq/darling-metal) uses [Indium](https://github.com/darlinghq/indium). Its Iridium shader translator needs a matching LLVM major version before Vulkan device discovery. LLVM 21 and Mesa software Vulkan passed the buffer copy and the GUI test. The Impeller library still failed to translate. Flutter's bundled [Skia path](https://github.com/flutter/flutter/blob/3.50.3/engine/src/flutter/shell/platform/darwin/macos/framework/Source/FlutterEngine.mm) works with a narrow [shader adaptation](../compat/flutter/skia.h) for [mslc](https://github.com/darlinghq/mslc). All 22 distinct shaders from startup compiled and passed SPIR-V validation after removing unsupported resource wrappers and one empty stage input.
4. The window plugin expects the hidden title-bar controls to have parent views. The adapter supplies a view hierarchy for unattached controls. It also makes the vertical coordinate from FlutterView agree with the [macOS engine's pointer conversion](https://github.com/flutter/flutter/blob/3.50.3/engine/src/flutter/shell/platform/darwin/macos/framework/Source/FlutterViewController.mm).

The ARM64 VM also exposed a one-second [Indium fence wait](https://github.com/darlinghq/indium/blob/master/src/indium/texture.cpp) during shader compilation. Both Flutter profiles reduce Mesa compilation work with `GALLIVM_PERF=nopt` and use two rendering threads. The private [Vulkan adapter](../compat/metal/guest-vulkan.c) retries that wait once for up to 60 seconds only if Vulkan returned a timeout. It returns the driver's actual status. Slow pointer events avoid coalescing the corner of the stroke under translation. The same shape checks apply on both CPUs.

The Intel launch also aborted intermittently. Two concurrent Orbit Atlas tests restricted to the same CPU both recorded `VK_TIMEOUT` at 1,000–1,001 ms immediately before exit 134. Retrying the wait returned success, but the first frame still missed the test deadline under contention. With the Mesa settings as well, both concurrent tests passed all six states and exited normally in about 31 seconds. This adjustment applies only to the private Flutter software graphics path.

The runner builds these libraries locally without an Apple SDK and removes them after launch. All eight embedded binaries and the executable are hash checked. The trial did not exercise PDF import, connectivity changes, MPS scaling or equivalence with rendering on Apple hardware.

### Why these workloads differ

| Workload | Main dependencies to test | Evidence of success |
| --- | --- | --- |
| Rust CLI, e.g. [ripgrep](https://github.com/BurntSushi/ripgrep/releases) | Darwin file and thread APIs, TLS, unwinding, default parallel traversal | Compare matches and exit codes for the same directory, first single-threaded, then parallel. AAPT2 exercises C++ code. |
| Python and Node.js | Dynamic modules, V8, worker threads, SQLite, zlib and Unicode file handling | Verify the Darwin CPU and compare the same JSON report across languages and CPUs. |
| Tauri | AppKit event loop, Objective-C, [WKWebView](https://v2.tauri.app/reference/webview-versions/), [Wry](https://github.com/tauri-apps/wry/blob/dev/src/wkwebview/mod.rs) custom URL schemes and JavaScript messages | Local assets render and a user action gets a response from the Rust backend. Tauri's Linux WebKitGTK build is only a behavioral reference. |
| Flutter | [Bundled app, engine and plugin frameworks](https://docs.flutter.dev/add-to-app/macos/project-setup), Dart assets, platform channels and the macOS [Metal renderer](https://api.flutter.dev/macos-embedder/interface_flutter_renderer.html) | An existing release renders its first frame, handles a click and completes a plugin request. Treat GPU support as a separate risk. |

## Rust cross-build and signing experiment

We used the [Rust macOS targets](https://doc.rust-lang.org/rustc/platform-support/apple-darwin.html) with nightly `rust-src` and [Cargo build-std](https://doc.rust-lang.org/nightly/cargo/reference/unstable.html#build-std). The linker ran directly against Darling's universal libraries. This is an experimental link environment for compatible binaries. It does not provide Apple's headers or development tools.

The [sample](../examples/rust-cli/src/main.rs) compiled for `aarch64-apple-darwin` and `x86_64-apple-darwin`. LLD produced both thin executables with ad hoc signatures, and llvm-lipo combined them. The [verifier](../tools/build/signature.ts) reads the [XNU signature structures](https://github.com/apple-oss-distributions/xnu/blob/main/osfmk/kern/cs_blobs.h) produced by [LLD](https://github.com/llvm/llvm-project/blob/main/lld/MachO/SyntheticSections.cpp). It checks the slice bounds, CPU identity, CodeDirectory layout, code limit, number of slots and every full and partial page hash. It also checks that the combined CodeDirectories match those of the thin builds. It rejects other signature formats. The embedded hashes are replaceable by anyone who can rewrite the file. A separate trusted digest is needed for provenance.

Both macOS CPUs ran the same universal executable in [five tests](../recipes/count-lines.json). The executable reported the selected CPU, spawned a Rust thread and read files with spaces and non-ASCII content. Empty input, missing input and missing arguments returned the expected results. An additional Intel build with an offline Cargo dependency passed a launch check. A separate negative test flipped one byte in each slice and confirmed that the verifier identified the damaged page.

### What local signing verifies

The six sample products contain eight Mach-O images including the two Flutter frameworks. On this build, `rcodesign print-signature-info` identified all 15 CPU slices as ad hoc and reported no CMS payload. Its experimental `verify` command reported an absent cryptographic signature for the CLI and an empty CMS signature for the bundled code. No certificate or private key was used.

For an independent comparison, we extracted the individual slices with `llvm-lipo`, found each signature using `llvm-otool` and compared `rcodesign compute-code-hashes` with the recorded CodeDirectory pages. All 11,336 page hashes matched. The metadata and requirements checks matched 39 special slots, and `sha256sum` matched 11 resource entries. On copies of the products, the runner rejected nine one-byte changes to code and resources. These results cover the exact local builds. Publisher identity, Apple launch policy and iOS installation need separate verification.

### Universal AppKit bundle

The [Color Notes sample](../examples/rust-app) uses Rust for resource parsing, drawing and page changes. A small [Objective-C bridge](../examples/rust-app/src/view.m) implements a custom [NSView](https://developer.apple.com/documentation/appkit/nsview), loads the palette through NSBundle and forwards button events. The linked dependencies are AppKit, Foundation, libobjc and libSystem. The app needed no injected code. Rebuilding into another directory with the same name produced the same four files byte for byte.

The [packager](../tools/build/app.ts) creates a fresh [application bundle](https://developer.apple.com/documentation/bundleresources/placing-content-in-a-bundle). It signs the executable and resource manifest using [rcodesign 0.29.0](https://github.com/indygreg/apple-platform-rs/releases/tag/apple-codesign%2F0.29.0) in ad hoc mode, with an empty config and no timestamp server. Our verifier expects an empty CMS wrapper, the empty requirements set and the SHA-256 CodeDirectory used in this exact format. It checks the application identifier and hashes of Info.plist, requirements and CodeResources in slots 1–3 in each slice. It recomputes the SHA-1 and SHA-256 resource tables from the files and requires the pinned resource rules. Negative tests change individual slots, resource files, code bytes in either CPU, padding and the bundle contents.

The same signed bundle rendered the initial palette, two further palettes and the previous palette after a Back click in both [translated ARM64](../examples/rust-app/evidence/arm64) and [native Intel](../examples/rust-app/evidence/x86_64) tests. The [recipe](../recipes/color-notes.json) checks five RGB samples per page, a CPU-specific window title, and a clean exit from a mouse click. Screenshots differ in label and font metrics. This result covers one simple application layout. It does not verify macOS distribution policy, nested frameworks or physical device behavior.

### Windowed Tauri build

The [Signal Desk sample](../examples/tauri-app) uses Tauri 2.12.2, Wry and Tao. The build takes a prepared local `frontendDist` from [Tauri's configuration](https://v2.tauri.app/reference/config/) and enables the custom protocol. Cargo runs offline after an initial fetch. The builder combines the project's and standard library's dependencies under the cache using both lockfile hashes. It selects Clang and LLVM's archiver for macOS objects while leaving Linux build scripts on the native compiler. This fixed the Objective-C exception helper build. The two builds in different output directories produced identical files.

Tao's exclusive fullscreen code references [CGRestorePermanentDisplayConfiguration](https://developer.apple.com/documentation/coregraphics/cgrestorepermanentdisplayconfiguration%28%29?language=objc). The pinned CoreGraphics lacks that export and the corresponding SkyLight function is a stub. Only `--tauri` permits deferred resolution for this one import. Invoking it could terminate the app. No display-mode change is part of the test.

The first window stayed black. Applying the [shared Tauri methods](../compat/tauri/tauri.h) restored drawing without DeepHUD's document script. The [recipe](../recipes/signal-desk.json) opts into this behavior for a matching bundle ID and version. The runner checks the ad hoc bundle, AppKit and WebKit imports and CPU, then builds a library restricted to the executable name. The ARM64 guest also uses the private WebKit copies described above.

The app issues an initial [Rust command](https://v2.tauri.app/develop/calling-rust/) and renders a color only after the response. Clicks change Rust state from Standby to On air, then On hold, then back to Standby. On both [Intel](../examples/tauri-app/evidence/x86_64) and [ARM64](../examples/tauri-app/evidence/arm64), the test checked the title, dimensions, five RGB samples per state and exit status after Quit. The HTML and JavaScript are embedded in the signed executable. This sample has no external web content, plugins or additional resources.

### Flutter release build

The [Flutter archives](https://docs.flutter.dev/install/archive) identify release 3.50.3. We used its [pinned engine](https://github.com/flutter/flutter/blob/3.50.3/bin/internal/engine.version), the Dart 3.14.3 Linux frontend, the [framework package](https://github.com/flutter/flutter/blob/3.50.3/packages/flutter/pubspec.yaml) and its six Dart dependencies. The [setup code](../tools/setup/flutter-sdk.ts) pins archive SHA-256 values. Gitiles changes tar timestamps on every request, so the framework package is verified by hashing sorted names, a zero byte after each name and each file's 32-byte SHA-256 digest. Only the 733 verified files enter the build. No unverified tar paths are written.

The [builder](../tools/build/flutter.ts) supplies virtual source URIs and compiles a kernel with the Flutter product platform. A separate check on a small widget app produced byte-identical kernels from the Intel Linux frontend and the ARM64 Linux frontend under QEMU user mode. The [macOS snapshot generators](https://github.com/flutter/flutter/blob/3.50.3/packages/flutter_tools/lib/src/base/build.dart) run under managed Darling on the host. They produce real ARM64 and Intel Mach-O `App` libraries. The [AppKit embedder](../compat/flutter/host.m) uses the precompiled Dart bundle and a Flutter view controller. We linked it against the release engine and Darling's universal system libraries.

The signer seals both versioned frameworks and the parent bundle. Verification checks the engine against a fixed digest after ad hoc signing. It verifies every code page and special slot, the exact links, both resource tables, the parent's first code-directory hash and the requirement containing all slice hashes. The framework engine retains its original runtime flags. A single-CPU build limits the launcher and app code to the selected CPU and retains the universal engine. For new Dart snapshots, the compatibility profile confirms the two exports at the start of the expected sections before enabling the lookup fallback. Butterfly's plugin-specific window change stays limited to that release.

[Orbit Atlas](../examples/flutter-app) reads the binary asset manifest and a JSON file before drawing the first world. The [test](../recipes/orbit-atlas.json) checks six states with ten RGB samples each on [ARM64](../examples/flutter-app/evidence/arm64) and [Intel](../examples/flutter-app/evidence/x86_64). It checks Next, Previous, wrapping to the last item, and Quit. Rebuilding from a fresh offline installation produced identical files. The sample exercises a release widget app with local data. It has no plugin registration, custom fonts, asset variants or project-specific native code.

### iOS device and simulator targets

We built [Trail Kit](../examples/ios-app) for three Rust targets on Linux. The [Rust iOS guide](https://doc.rust-lang.org/rustc/platform-support/apple-ios.html) describes the normal SDK-based toolchain. Our initial static library used only `core`. The current build compiles `std` and `panic_abort` from Rust sources. Clang compiles a manually declared Objective-C interface. The [builder](../tools/build/ios.ts) creates temporary [LLVM text stubs](https://llvm.org/doxygen/TextStub_8cpp_source.html) for a limited list of symbols. LLD records the iOS system library and framework names. The stubs contain no implementations and stay out of the app.

The delegate resolves a signed asset with NSBundle. A [Rust worker](../examples/ios-app/src/lib.rs) owns its path, reads UTF-8 text and returns the trimmed title across the C interface. The delegate copies the title, returns the allocation to Rust and only then creates the window. The ARM64 executable imports `open`, `read`, `pthread_create` and `pthread_join` from libSystem. A separate iOS executable read mixed English and Chinese text on a worker thread. All seven checklist captures matched those from the earlier Foundation file reader. Only the exercised standard library paths have runtime evidence.

| Target | Mach-O platform | Local result |
| --- | --- | --- |
| `aarch64-apple-ios` | iOS (2) | Signed, verified and executed in the translated ARM64 Linux guest |
| `aarch64-apple-ios-sim` | iOS Simulator (7) | Linked and verified as one slice of the simulator app |
| `x86_64-apple-ios` | iOS Simulator (7) | Linked and verified as the other simulator slice |

The flat bundles contain a main executable, `Info.plist`, `Assets` and `_CodeSignature/CodeResources`. The [verifier](../tools/build/signature.ts) checks the CPU, entry command, iOS 14 deployment target and platform of every signed slice against the [bundle metadata](../tools/build/app.ts). Tests rejected cross-labelled device and simulator binaries, extra files and changes to the executable, metadata, resource seal or route file. Rebuilding each target under the same app name produced byte-identical files.

The [UIKit adapter](../compat/uikit/UIKit.m) supplies a small [UIApplicationMain](https://developer.apple.com/documentation/uikit/uiapplicationmain%28_%3A_%3A_%3A_%3A%29-1yub7) entry point and calls the app's own [delegate](https://developer.apple.com/documentation/uikit/uiapplicationdelegate). Darling provides Foundation, an AppKit event loop, drawing and mouse input. The guest loads the temporary framework for this launch only. The signed executable stays unchanged. The app loads its route through NSBundle, creates one view hierarchy and registers target-action callbacks. The [recipe](../recipes/trail-kit.json) observed seven [window states](../examples/ios-app/evidence/arm64) with 98 pixel checks. The fixture closes through an explicit development-only exit action.

This demonstrates the subset above on Linux. The adapter lacks scenes, Auto Layout, gestures, platform services and a full UIKit lifecycle. A simulator probe stopped in dyld because a simulator root was missing. The runner now rejects simulator execution even on a CPU that matches the file. It requires a verified device app and an explicit UIKit window recipe for the experimental path. No iOS image was used.

## Later stages

Keep execution, building, signing and distribution as distinct tests.

| Stage | Feasibility and next decision |
| --- | --- |
| Rust cross-compilation | The universal macOS CLI and GUI apps built and ran. The iOS experiment supports a Rust core and a small Objective-C host. Additional APIs and Rust dependencies need individual tests. |
| SDK and build tools | Keep the base runtime independent of proprietary SDKs and simulator images. Apple's [Xcode and Apple SDKs Agreement](https://www.apple.com/legal/sla/docs/xcode.pdf) restricts hardware and separate SDK use under its standard terms. Review the applicable terms and component licenses before distributing tools or relying on SDK extraction. [xtool](https://github.com/xtool-org/xtool) is relevant to iOS build research, but its [Linux setup](https://github.com/xtool-org/xtool/blob/main/Documentation/xtool.docc/Installation-Linux.md) has SDK dependencies. |
| macOS release signing | [rcodesign](https://github.com/indygreg/apple-platform-rs/tree/main/apple-codesign) produced local ad hoc signatures. Developer ID identity, [Apple notarization](https://developer.apple.com/documentation/security/notarizing-macos-software-before-distribution) and macOS launch policy remain separate checks. No credentials or signing services were used here. |
| iOS | A physical development test needs an appropriate [App ID, certificate, registered device and provisioning profile](https://developer.apple.com/help/account/provisioning-profiles/create-a-development-provisioning-profile/). [App Store Connect requirements](https://developer.apple.com/support/upcoming-requirements/requirement-20260428a) are an additional constraint. Device acceptance and Apple simulator execution remain untested. |

The next application-level questions are testing plugin behavior and identifying which iOS application services can be exercised on Linux.
