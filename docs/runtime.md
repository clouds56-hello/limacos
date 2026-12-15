# Prepared Linux runner

This directory carries a tested selection of Linux runners for macOS binaries. Check `runtime.lock.json` for the host CPU and included guests. A prepared directory can move to a compatible glibc Linux machine with the same host CPU. Bun runs the CLI. No Cargo build is needed.

```sh
bun mac.ts doctor
bun mac.ts test --artifacts ./results
bun mac.ts run aapt2 --arch arm64 -- version
```

- `test` defaults to the CPUs and GUI support declared by this package. Pass `--arch both` to require both CPUs. Missing executables and checksum mismatches fail the requested tests.
- For AAPT2 use `unzip` and an Apktool 3.0.2 JAR containing the exact builds listed in `experiments/macho/fixtures.sha256`. Set `APKTOOL_JAR` to its path. Alternatively, provide a pinned macOS executable directly with `bun mac.ts test ./aapt2 --arch arm64` and install `llvm-otool` and `llvm-lipo`.
- Intel hello samples require Go with its Mach-O test files. Use `bun mac.ts test aapt2` to run only the resource compiler.
- Translated ARM64 executions need `qemu-aarch64` and an ARM64 glibc sysroot. Set `AARCH64_SYSROOT` for a custom sysroot location. The reverse direction uses `qemu-x86_64` and `X86_64_SYSROOT` and remains unverified on ARM64 hardware.
- The counter needs Qt 6 Widgets, Qt Test and the offscreen platform plugin on the host. Use `bun mac.ts run counter` for an interactive Linux desktop window when included.
- For a trusted external bundle, install `plistutil` and the LLVM tools. Use `bun mac.ts plan ./Example.app` before launch. Install managed Darling with `bun mac.ts setup darling` (curl, GNU tar, xz) and use `bun mac.ts test aapt2 --runtime darling --arch native` to verify it. Managed execution needs an ordinary user, `flock` and working Unix credential sockets. `MAC_RUNNER_HOME` overrides storage under `.mac-runner`. An explicit `DARLING_BIN` selects an unmanaged external launcher instead.
- To test AAPT2 on both Darling CPUs from Intel Linux, use `bun mac.ts setup darling --arch both --vm`, then `bun mac.ts test aapt2 --runtime darling --arch both`. The ARM64 guest needs `qemu-system-aarch64`, GNU cpio and find, `aarch64-linux-gnu-gcc`, ARM64 static libc, libgcc and libstdc++. It uses 5 GiB guest RAM, about 1 GiB for the image cache and another 1 GiB temporary disk.
- For a Rust CLI test, `bun mac.ts setup ripgrep --arch both --vm` installs the two macOS releases and a matching Linux reference. Use `bun mac.ts test ripgrep --arch both` to compare parallel traversal, ignored files, error handling and PCRE2.
- To compile a trusted Rust CLI, install Rust nightly with rust-src, cache its Cargo dependencies, install LLVM `ld64.lld` and `llvm-lipo`, and run `bun mac.ts setup darling`. Use `bun mac.ts build ./project --arch both --output ./tool`, then `bun mac.ts verify-signature ./tool`. This checks LLD's ad hoc page hashes only. A standalone CLI can opt into the ARM64 guest with `test ./tool --arch both --vm --recipe ./checks.json` after VM setup.
- The included sample is `experiments/rust-cli` with checks in `recipes/count-lines.json`. It reads a UTF-8 input file on a Rust worker thread.
- On Intel Linux, `bun mac.ts setup deephud` installs the matching macOS Tauri release and Darling. The compatibility library is compiled locally with Clang and `ld64.lld`. Audio is unavailable. `bun mac.ts test deephud --artifacts ./results` exercises the timer, tray and recovery across two launches using a temporary prefix. Install the inspection tools above plus Xvfb, `xvfb-run`, xauth, xdotool, xwd, ImageMagick 7, dbus-run-session and busctl. `bun mac.ts run deephud` uses your desktop and a persistent profile.

- Use `bun mac.ts setup metal` followed by `bun mac.ts test metal` to verify a 4 KiB Metal buffer copy and clean shutdown on Mesa software Vulkan. On Intel Linux with the VM prerequisites use `bun mac.ts setup metal --arch both --vm`, then `bun mac.ts test metal --arch both`. Install Clang, `ld64.lld` and `bsdtar`. Native launches need a recent glibc with compatible libstdc++, libxml2.so.16, libbsd, libtinfo, libdrm, libdisplay-info.so.3, XCB and Wayland clients. The VM stages its own Linux graphics libraries. No physical GPU or display is needed.
- On Intel Linux, `bun mac.ts setup butterfly` installs Butterfly 2.6.4 with the same software graphics runtime. Install the inspection tools and the DeepHUD desktop test dependencies above. Use `bun mac.ts test butterfly --artifacts ./results` for a private drawing and Undo test. Use `bun mac.ts run butterfly` for your own desktop. The compatibility library selects Skia. MPS image scaling is unavailable.

Supply the third-party guest apps and system dependencies separately. Use trusted inputs on a disposable account. Binary checksums detect changes to local executables. The package provides no sandbox or publisher verification.
