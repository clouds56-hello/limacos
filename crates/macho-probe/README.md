# Mach-O execution experiment

[Developer runner](../../README.md) · [Compatibility study](../../docs/feasibility.md)

The probe handles selected macOS executables on x86_64 or ARM64 Linux with glibc. Always use trusted applications and data in a disposable working directory. Guest code runs with your process's permissions. Hash checks restrict the accepted images. They do not provide isolation, Apple signature verification or protection from malicious data files.

## Reproduce

Run from the repository root. Tested on x86_64 Arch Linux with glibc 2.44, Rust 1.100.1, Bun 1.4.4, Go 1.27.4, LLVM 23.1.5, Qt 6.12.0, QEMU user 11.1.3 and `android-apktool 3.0.2-1`. The Rust code requires 1.88 or newer. Use `bun mac.ts doctor` for host-specific checks.

| Test or task | Prerequisites |
| --- | --- |
| Build from source | Bun, Rust, Cargo, a native C linker and the locked crates cached locally |
| AAPT2 | `unzip` and the system Apktool 3.0.2 JAR, or set `APKTOOL_JAR` to a JAR containing the pinned AAPT2 builds. A pinned standalone Mach-O file can also be passed by path. |
| Counter | Clang with Objective-C support, `clang++`, `ld64.lld`, `pkg-config`, native Qt 6 Widgets and Qt Test development files, plus the Qt offscreen plugin |
| Intel hello samples | Go installation with `src/debug/macho/testdata/*.base64` |
| Inspect a file or bundle | `llvm-lipo` and `llvm-otool`. Bundles also need `plistutil` from libplist. |
| ARM64 guest on Intel | `qemu-aarch64`, `aarch64-linux-gnu-gcc`, an AArch64 glibc sysroot and Rust target `aarch64-unknown-linux-gnu` |
| Intel guest on ARM64 | `qemu-x86_64`, `x86_64-linux-gnu-gcc`, an x86_64 glibc sysroot and Rust target `x86_64-unknown-linux-gnu`. Hardware verification pending. |

The standard cross-build path uses an installed Linux Rust target. As an offline fallback, a preinstalled nightly toolchain with `rust-src` and its vendored dependencies can build `std`. The latter worked here with nightly `064405c5f`. It caches dependencies under `crates/macho-probe/.cache/` so Cargo retains ownership of its build directory. It never edits the user's toolchain or global Cargo configuration.

```sh
# Once, on a connected build machine if dependencies are missing.
cargo fetch --locked --manifest-path crates/launcher/Cargo.toml
cargo fetch --locked --manifest-path crates/macho-probe/Cargo.toml
rustup target add aarch64-unknown-linux-gnu

# All of the following work offline with their prerequisites in place.
bun mac.ts doctor
bun mac.ts test --arch both --artifacts ./results
bun mac.ts test cli --arch arm64
bun mac.ts run counter --arch arm64
bun test
cargo test --locked --offline --all-features --manifest-path crates/macho-probe/Cargo.toml
cargo clippy --locked --offline --all-features --all-targets --manifest-path crates/macho-probe/Cargo.toml -- -D warnings
cargo fmt --check --manifest-path crates/macho-probe/Cargo.toml
```

Only the interactive `run counter` command requires a desktop. The `test` command uses the offscreen plugin. `bun tests/verify-probe.ts` preserves the original native-only entry point. It accepts `all`, `cli`, `aapt2`, `hello` or `window`. Use `DEBUG_PROBE=1` for a debug build or `CARGO_TARGET_DIR` for a separate cache.

For a different cross sysroot, set `AARCH64_SYSROOT` or `X86_64_SYSROOT`. The build uses the matching Cargo target linker override when set. The runner passes the sysroot to QEMU with `-L`.

### Verify a prepared runtime

```sh
bun mac.ts prepare ./runtime --arch both
bun ./runtime/mac.ts test --json
bun mac.ts prepare ./runtime-arm --arch arm64 --cli-only
bun ./runtime-arm/mac.ts test aapt2 --arch arm64
```

The directory includes the Bun runner, local input data, test recipes and Linux executables with a checksum manifest. Use it on a compatible host with Bun, glibc, any required Qt runtime libraries, the relevant guest fixtures and translation tools. A CLI-only runtime omits Qt. The source compiler and Rust target libraries are build-time dependencies. Keep the destination separate from source files. The command refuses to overwrite an existing directory.

A local test moved the complete runtime, temporarily moved the Cargo build tree out of reach and ran all checks with compiler tools absent from `PATH`. Output hashes matched the source run. Changing a runner binary blocked that architecture. Removing QEMU also blocked ARM64 while allowing the Intel checks to finish.

## Inspect a new application

[inspect.ts](../../tools/core/inspect.ts) only reads files. Its inputs are a Mach-O file or an unpacked macOS bundle. Install `llvm-lipo` and `llvm-otool`. For bundles, also install `plistutil` from libplist. The bundle test uses the same Go fixtures as the CLI check.

```sh
bun test tools/core/inspect.test.ts
bun tools/core/inspect.ts "./Example.app"
```

The script reads [CFBundleExecutable](https://developer.apple.com/documentation/bundleresources/information-property-list/cfbundleexecutable) from `Contents/Info.plist` and inventories the main binary and embedded Mach-O files. Output is JSON. Each file has a SHA-256 and an array of CPU slices. Each slice includes the declared platform and OS versions when available, the entry command, dependency names and search paths, plus indicators for chained fixups and Objective-C or Swift sections.

The inventory handles conventional macOS bundles and flat iOS apps. It skips symlinks when enumerating embedded files. Plain `inspect` reports declared dependencies. Use `bun mac.ts inspect ./Example.app --deps --arch both` to add the [Rust dependency graph](../../README.md#trace-mach-o-dependencies), including `@rpath` resolution and versioned framework links. A code signature command only establishes the presence of metadata. Static inspection leaves dynamic loads, signature verification and execution to separate checks.

## Inputs and results

The three [Go fixtures](https://github.com/golang/go/tree/master/src/debug/macho/testdata) are base64-decoded into memory. The [pin file](fixtures.sha256) covers the hello inputs and both AAPT2 slices. The host accepts the reviewed universal file or a matching thin executable on stdin. In the universal case it checks the selected slice again before execution. The [Bun verifier](../../tools/testing/probe.ts) checks the Linux binary before using it for comparison.

| File or stream | SHA-256 observed locally |
| --- | --- |
| Installed Apktool JAR | `85a2dac43de1910e3aa2b3a6320197df553b38828812bce25483607a35c0383e` |
| `prebuilt/macosx/aapt2` | `5a06b9d0561bcdc88fb20acd676b740ab9159aae41c872685934b6cbd1b1cd28` |
| Mach-O ARM64 slice | `d5271cb771cc05c5182b9e4388eaef623a6548bdae9bdc6b94e0495871ef097f` |
| Mach-O x86_64 slice | `39d6d04302d544450bf246b868c852caebe8ad79d44a9a928fb90fa721c1dd3e` |
| `prebuilt/linux/aapt2` | `df312db814c018019b2b79a993b041b738d7b76f4a8f28da25bc874a026368cc` |
| `res.zip` produced by each build | `0680cee61b3d5cde69ca7d4cc8c1f386abe21b5d592c57d2ae7b87bf0dc6ba6b` |

The exact JAR hash is recorded for provenance. Packaging can vary. If the extracted executable digests differ, the tests stop. Review any new binary's ABI and load commands before considering support for it.

[The inputs](inputs) cover XML values, a translated string with non-ASCII text, a drawable, a layout and raw data. Each [AAPT2 compile](https://developer.android.com/tools/aapt2) comparison checks stdout, stderr, exit status, output names and bytes. Both version queries returned 0. Help, malformed XML and a missing file returned 1 in both builds. Compiling six inputs returned 0 and produced six matching `.flat` files. Compiling the directory returned 0 and wrote identical 2,744-byte archives. The command subset excludes `link` and daemon mode.

The verifier compares each case to the [recorded Linux reference](aapt2-reference.json). On x86_64 with the JAR available, it also executes Linux AAPT2 separately and compares every byte. ARM64 Linux hosts can use the recorded hashes without an Intel emulator. The report identifies which comparison ran.

## Implementation notes

- [loader.rs](src/loader.rs) reads [Mach-O structures](https://github.com/llvm/llvm-project/blob/main/llvm/include/llvm/BinaryFormat/MachO.h) with the Rust `object` crate. It uses `MAP_FIXED_NOREPLACE` at the preferred address, eagerly resolves indirect imports and verifies the mapped `__TEXT` bytes before switching them from writable to executable. `__DATA` remains writable. ARM64 also has a `__DATA_CONST` segment, made read-only after binding. The 218 bound slots include repeated symbols. Legacy Intel startup uses a small initial stack. Reservations last until process exit.
- [arm64.rs](src/arm64.rs) adapts the guest's stack-based variadic arguments to Linux. [Apple ARM64](https://developer.apple.com/documentation/xcode/writing-arm64-code-for-apple-platforms) uses a pointer for `va_list`. The [AAPCS64 ABI](https://github.com/ARM-software/abi-aa/blob/main/aapcs64/aapcs64.rst) uses register and stack state. This adapter covers the tested scalar and pointer arguments. It has no support for `arm64e` pointer authentication.
- [libsystem.rs](src/libsystem.rs) resolves selected compatible glibc functions and adapts differences such as the [C locale tables](https://github.com/apple-oss-distributions/Libc/blob/main/include/runetype.h). [files.rs](src/files.rs) translates file flags and [Darwin structure layouts](https://github.com/rust-lang/libc/blob/main/src/unix/bsd/apple/mod.rs). Some values are approximate, including clocks, thread identifiers and file creation times. Unsupported function bindings terminate the process with code 126 when called. Other unsupported behavior could crash or produce incorrect results.
- [build.rs](build.rs) compiles [counter.m](window/counter.m) with its own minimal declarations. Its unresolved imports, classic fixups and data layout are chosen for this host. It is a controlled test image. [window.rs](src/window.rs) preserves the argument registers used by its [Objective-C messages](https://developer.apple.com/documentation/objectivec/objc_msgsend), maps the 18 known selectors and sends widget updates to the native [Qt helper](window/bridge.cpp) over pipes. [QTest](https://doc.qt.io/qt-6/qtest.html) sends mouse events at window coordinates. The host returns button IDs and guest code changes the count and requests quit. The harness checks the event sequence and that two rendered 400 × 276 images differ.
- The CLI guest runs single-threaded. Thread-local descriptors refer to one data area. The mutex and condition-variable behavior cannot support multithreaded guests. The test does not emulate arbitrary Darwin system calls, load system frameworks, run Apple GPU code or provide a macOS environment.
