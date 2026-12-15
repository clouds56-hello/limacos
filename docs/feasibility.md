# Compatibility study

15 December 2026 · [Developer commands](../README.md) · [Reproduce the experiment](../experiments/macho/README.md)

## Who owns each part

The developer runner owns app discovery, architecture selection, per-app setup, test recipes, prepared runtimes and reports. An operating-system runtime supplies Darwin services and frameworks. CPU translation is a separate capability of each runtime. A translator can execute instructions but cannot supply the missing frameworks.

| Layer | Implemented locally | Next evidence needed |
| --- | --- | --- |
| Developer workflow | Bun CLI, JSON recipes, pinned Darling setup, persistent app prefixes, prepared Linux runners, exit codes and saved test evidence | Reproduce a desktop interaction in a fresh prefix |
| macOS API compatibility | Rust probe for reviewed inputs and a controlled GUI. Unmodified AAPT2 produced identical resources under the probe and Darling | Verify a third-party bundle, visible UI and working callbacks |
| CPU | Native x86_64, [QEMU Linux user mode](https://www.qemu.org/docs/master/user/main.html) for the ARM64 probe, and full ARM64 Linux under QEMU for Darling | Native ARM64 Linux, then the reverse direction on that machine |
| Application distribution | No dependency on Xcode for these tests | App linking, signing, notarization and target-device checks remain distinct |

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

For the ARM64 test we append the runtime, test inputs and a [small init program](../experiments/darling/init.c) to a [Debian netboot initramfs](https://deb.debian.org/debian/dists/trixie/main/installer-arm64/20250803+deb13u8/images/). Linux supports [concatenated archives](https://www.kernel.org/doc/html/latest/driver-api/early-userspace/buffer-format.html). Pruning unrelated frameworks keeps the boot image under 1 GiB. Init drops to a guest UID before invoking Darling. The runner checks the reported machine type, receives binary output through a serial protocol and verifies frame order, lengths, command statuses and the shutdown marker. It uses local reference names when writing files. Each output stream or file is limited to 64 KiB. The VM has a ten-minute time limit.

Both routes passed the [six cases](../experiments/macho/aapt2-reference.json), including failure diagnostics, and produced byte-identical files. The resulting ZIP was 2,744 bytes with SHA-256 `0680cee61b3d5cde69ca7d4cc8c1f386abe21b5d592c57d2ae7b87bf0dc6ba6b`. These results concern resource compilation on one Intel Linux machine. They say nothing about graphics in the VM or native ARM64 hardware.

## What to build next

1. **Check physical ARM64 Linux.** Run `bun mac.ts test aapt2 --runtime darling --arch native` on hardware and compare with the recorded output hashes.
2. **Test an unmodified GUI bundle.** Use macOS VLC as an upstream control if needed, then [DeepHUD](https://github.com/hktjayaranga/deephud) as the first Tauri target. The project publishes ARM64 and Intel Mac builds plus a Linux reference with checksums. A timer exposes state changes we can measure. Keep the application files unchanged.
3. **Use each failure to choose the next fix.** Record the first missing library, symbol, selector or service. Reduce it to a small regression test. Prefer a fix in the shared runtime where practical. Evaluate [Cider](https://github.com/overby-me/cider) if its Rust kernel emulation and Wayland backend are a better fit. Its maintainers describe GUI support as early. Review GPL and per-component licenses before incorporating either codebase.

### Acceptance test for DeepHUD

Both macOS archives matched the [v1.0.0 release checksums](https://github.com/hktjayaranga/deephud/releases/expanded_assets/v1.0.0). Static inspection found `com.deepworkhud.desktop` in both release plists. The [recipe](../recipes/deephud.json) uses this identifier because the [base Tauri configuration](https://github.com/hktjayaranga/deephud/blob/v1.0.0/src-tauri/tauri.conf.json) names a different bundle. Each archive contains one Mach-O executable with an `LC_MAIN` entry point and direct dependencies on AppKit and WebKit. GUI execution remains unverified.

| Release archive | CPU | Mach-O minimum macOS | Main executable SHA-256 |
| --- | --- | --- | --- |
| `DeepHUD_aarch64.app.tar.gz` | arm64 | 11.0 | `a0ce867d34187e7804e1e495306049e98bae8d3f1e193c504c97a5b4936bd323` |
| `DeepHUD_x64.app.tar.gz` | x86_64 | 10.13 | `e5cbaa7d9e52c5a3bde8d129119a7957b4dd2246c21053f59e6151b17d73aa59` |

DeepHUD v1.0.0 has several launch dependencies. Its [configuration](https://github.com/hktjayaranga/deephud/blob/v1.0.0/src-tauri/tauri.conf.json) requests a transparent, always-on-top, borderless window and preloads SQLite. Its [Rust setup](https://raw.githubusercontent.com/hktjayaranga/deephud/v1.0.0/src-tauri/src/lib.rs) propagates errors from tray creation and then starts a scheduler. A tray failure can therefore stop startup before we see the timer. The tray's Start / Pause item also gives us a way to test a Rust event reaching the web UI.

- Pin [v1.0.0](https://github.com/hktjayaranga/deephud/releases/tag/v1.0.0), verify the package checksums, and extract the matching ARM64 or Intel `.app`. Its [release workflow](https://raw.githubusercontent.com/hktjayaranga/deephud/v1.0.0/.github/workflows/release.yml) targets ARM64 and Intel macOS, plus x86_64 Linux. Keep the original bundle for comparison.
- Run `bun mac.ts inspect ./DeepHUD.app`. Check the main executable and embedded code for a matching macOS slice, minimum OS, library paths and fixup format. Record the bundle version, binary hashes, Linux host details and Darling revision.
- Use a disposable unprivileged Linux account with a fresh [Darling prefix](https://docs.darlinghq.org/darling-prefix.html). Its [shell can see host files](https://docs.darlinghq.org/darling-shell.html). Keep secrets and signing keys away from the runtime.
- Start the bundle executable with `bun mac.ts run ./DeepHUD.app --recipe recipes/deephud.json`. Capture the first rendered timer, start it, observe two ticks, pause from the tray, confirm that the time stops, resume, save a setting, quit and relaunch. Compare state transitions and saved settings to the Linux release. A window with blank content fails.
- Preserve logs and screenshots at the first failure. Track tray actions and shortcuts separately so those failures are distinguishable from WebKit startup and Rust message handling.

### Why these workloads differ

| Workload | Main dependencies to test | Evidence of success |
| --- | --- | --- |
| Rust CLI, e.g. [ripgrep](https://github.com/BurntSushi/ripgrep/releases) | Darwin file and thread APIs, TLS, unwinding, default parallel traversal | Compare matches and exit codes for the same directory, first single-threaded, then parallel. AAPT2 exercises C++ code. |
| Tauri | AppKit event loop, Objective-C, [WKWebView](https://v2.tauri.app/reference/webview-versions/), [Wry](https://github.com/tauri-apps/wry/blob/dev/src/wkwebview/mod.rs) custom URL schemes and JavaScript messages | Local assets render and a user action gets a response from the Rust backend. Tauri's Linux WebKitGTK build is only a behavioral reference. |
| Flutter | [Bundled app, engine and plugin frameworks](https://docs.flutter.dev/add-to-app/macos/project-setup), Dart assets, platform channels and the macOS [Metal renderer](https://api.flutter.dev/macos-embedder/interface_flutter_renderer.html) | An existing release renders its first frame, handles a click and completes a plugin request. Treat GPU support as a separate risk. |

## Later stages

Keep execution, building, signing and distribution as distinct tests. The first GUI result should guide any broader build work.

| Stage | Feasibility and next decision |
| --- | --- |
| Rust cross-compilation | A separate local check built a small `std`-using Rust static library with nightly `-Z build-std=std,panic_abort` for Intel and arm64 macOS, both iOS simulator architectures and arm64 iOS devices. LLVM found the expected architectures and exported symbol in all five archives. Final app linking, packaging and target execution remain open. See Rust's [macOS](https://doc.rust-lang.org/rustc/platform-support/apple-darwin.html) and [iOS](https://doc.rust-lang.org/rustc/platform-support/apple-ios.html) target guides. |
| SDK and build tools | Keep the base runtime independent of proprietary SDKs and simulator images. Apple's [Xcode and Apple SDKs Agreement](https://www.apple.com/legal/sla/docs/xcode.pdf) restricts hardware and separate SDK use under its standard terms. Review the applicable terms and component licenses before distributing tools or relying on SDK extraction. [xtool](https://github.com/xtool-org/xtool) is relevant to iOS build research, but its [Linux setup](https://github.com/xtool-org/xtool/blob/main/Documentation/xtool.docc/Installation-Linux.md) has SDK dependencies. |
| macOS release signing | Evaluate Rust's [rcodesign](https://github.com/indygreg/apple-platform-rs/tree/main/apple-codesign) against a test bundle. Treat signature creation, Developer ID identity, [Apple notarization](https://developer.apple.com/documentation/security/notarizing-macos-software-before-distribution) and macOS launch policy as separate checks. No credentials or signing services were used here. |
| iOS | A simulator image and a device executable can both be arm64 while targeting different runtimes. A physical development test needs an appropriate [App ID, certificate, registered device and provisioning profile](https://developer.apple.com/help/account/provisioning-profiles/create-a-development-provisioning-profile/). [App Store Connect requirements](https://developer.apple.com/support/upcoming-requirements/requirement-20260428a) are an additional constraint. The Linux desktop tests establish no iOS compatibility. |

Revisit general cross-building after an unmodified GUI app completes a meaningful interaction.
