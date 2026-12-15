# Mac application runner for Linux

Run the same development checks against ARM64 and Intel macOS binaries. The runner inspects applications, selects a CPU and runtime, prepares per-app state and records test results. Both architectures are part of the default test matrix. No Mac, Apple SDK or remote build service was used in the experiments here.

**Verified on x86_64 Linux.** The original arm64 and x86_64 builds of [AAPT2](https://android.googlesource.com/platform/frameworks/base/+/refs/heads/main/tools/aapt2/) produced six resource files and one ZIP identical to the Linux reference. A controlled Objective-C counter also passed on both CPUs with byte-identical screenshots. A third-party GUI app and physical ARM64 hardware remain untested.

[Runtime design and next milestones](docs/feasibility.md) · [Reproduction and prerequisites](experiments/macho/README.md) · [Test recipes](recipes)

## Try it

Use Bun on Linux. `doctor` shows local dependencies and available CPU paths. The source runner uses Cargo offline with locked dependencies. [Prepare the toolchain](experiments/macho/README.md#reproduce) if a build dependency is missing.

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
| ![Counter at 00](experiments/macho/evidence/start.png) | ![Counter at 02](experiments/macho/evidence/two.png) |

The guest owns the count, button callbacks and layout. A native Qt helper renders widgets. The headless test clicks the buttons, checks `00 → 01 → 02 → 01 → 00` and waits for a guest-initiated quit. This covers a small Objective-C interface.

## Runtime selection

The project plays the developer-facing role. The [Winetricks](https://github.com/Winetricks/winetricks) idea is repeatable per-app setup. The [Proton](https://github.com/ValveSoftware/Proton) idea is a tested combination of runtime components with a single launch command. [Darling](https://github.com/darlinghq/darling) is the candidate for general macOS APIs. The local Rust probe is a small reference implementation for known test inputs.

| Linux host | macOS CPU | Probe path | Local result |
| --- | --- | --- | --- |
| x86_64 | arm64 | `qemu-aarch64` runs the ARM64 Linux loader and its Mach-O guest | AAPT2 and counter passed |
| x86_64 | x86_64 | Native Intel Linux loader | AAPT2, counter and three legacy inputs passed |
| arm64 | arm64 | Native ARM64 Linux loader | Planned by the CLI, hardware untested |
| arm64 | x86_64 | `qemu-x86_64` with an Intel Linux loader and sysroot | Planned by the CLI, hardware untested |

[QEMU user mode](https://www.qemu.org/docs/master/user/main.html) handles CPU translation for the Linux executable. The [Rust loader](experiments/macho/src/loader.rs) selects the corresponding Mach-O slice and adapts the Darwin ABI. The probe accepts only [pinned executables](experiments/macho/fixtures.sha256) or the embedded counter. This result does not establish arbitrary ARM64 app support under Darling.

- `--arch auto` prefers the host CPU when available. `native` requires the host CPU. An explicit `arm64` or `x86_64` request cannot fall back to another slice.
- `--arch both` requires both routes in `plan` or `test`. The default built-in suite tests AAPT2 and the counter twice, plus the Intel-only startup samples on x86_64. A blocked job makes the test command fail.
- `--runtime probe` or `--runtime darling` overrides automatic selection. Unknown apps default to Darling. A direct Darling launch needs matching host and guest CPUs. The runtime controls slice selection in universal files. On Intel Linux, the ARM64 AAPT2 path boots a separate Linux guest.
- `test --json` records per-job status, elapsed time, CPU, runtime, translator, checks and output hashes. Exit code 0 means all requested checks passed. A failed or blocked test returns 1. Blocked plans and invalid requests return 2. `run` forwards the guest's exit code.

Runner diagnostics, JSON reports and saved recipe logs redact local account names, hostnames and absolute paths. The `run` command forwards the application's own output unchanged. Review application output and generated files before sharing them.

**Use trusted inputs.** The loader executes native code and Darling can access [host files](https://docs.darlinghq.org/darling-shell.html). A separate prefix organizes app state. It provides no security isolation. Keep signing keys and credentials away from these tests.

## Reuse a runtime

`prepare` writes to a **new** directory. Move it to a compatible Linux machine of the same host architecture. The copied Bun scripts find the local Linux executables and verify their CPU types and SHA-256 hashes against `runtime.lock.json`. Checksums detect accidental changes. Only use a runtime from a trusted source.

```sh
bun mac.ts prepare ./runtime --arch both
bun ./runtime/mac.ts doctor
bun ./runtime/mac.ts test --artifacts ./results
```

The prepared directory needs no Cargo, Rust compiler or C++ compiler. Bun, compatible Linux libraries, Qt for the counter, and the selected translation tools must be available on the destination. Supply the app separately. The directory contains no third-party Mac app, Darling, QEMU, sysroot or SDK. For a smaller command-line setup use `prepare ./runtime-arm --arch arm64 --cli-only` and `bun ./runtime-arm/mac.ts test aapt2 --arch arm64`.

## Install the pinned Darling runtime

Use [Darling](https://github.com/darlinghq/darling) when you need its loader, services and frameworks. The installer uses the [14 December nightly](https://downloads.darlinghq.org/#/nightly/) `20261214-f201526a82`. This step needs GNU tar, xz and curl. Use an ordinary Linux account with `flock` from util-linux and working Unix credential sockets.

```sh
bun mac.ts setup darling
bun mac.ts doctor
bun mac.ts test aapt2 --runtime darling --arch native --artifacts ./results
bun mac.ts test aapt2 --runtime darling --recipe recipes/aapt2.json
```

The first test runs six cases including invalid resources, then checks the six compiled files and ZIP against the same reference as the Rust probe. Both commands passed on Intel Linux. The `run` and `test` commands never install a runtime. `setup` verifies [pinned archive digests](runner/darling.ts), strips privileged file modes, and stages each Linux build before publishing it. Later launches recheck the launcher, server, loader and dyld. These checks cover selected files. Keep the entire runtime directory trusted.

Default storage is `.mac-runner` beside `mac.ts`. Set `MAC_RUNNER_HOME` to share an installation between checkouts. Budget roughly 300 MB of downloads and 1.6 GB each for the unpacked runtime and each initialized prefix. Save the files in `downloads` for offline installs, since upstream may rotate nightly builds. Use `setup darling --arch both --from ./archives` with the pinned `darling-20261214-f201526a82-{macho,host-x86_64,host-arm64}.tar.xz` files. The default setup only needs the shared archive and the native Linux archive.

Managed launches use Darling's non-root mode, a dedicated home and an exclusive lock on the prefix. The runner stops that prefix's server after the command. It keeps the files for the next run. Use a new `--prefix` for a clean experiment and keep other Darling processes off it.

## Run ARM64 Darling on Intel Linux

The optional [QEMU system emulator](https://www.qemu.org/docs/master/system/arm/virt.html) runs ARM64 Linux, Darling and the original macOS AAPT2 in a disposable guest. Its virtual hardware has four CPUs, 5 GiB RAM, a serial console, no network adapter and no host filesystem mount. This path passed the same resource comparison as native Intel Darling. The current workload is limited to pinned AAPT2 inputs. General applications and GUI bundles still require a matching Linux CPU.

```sh
bun mac.ts setup darling --arch both --vm
bun mac.ts plan aapt2 --runtime darling --arch both
bun mac.ts test aapt2 --runtime darling --arch both --artifacts ./results
bun mac.ts run aapt2 --runtime darling --arch arm64 -- version
```

Install `qemu-system-aarch64`, GNU cpio, GNU find, `aarch64-linux-gnu-gcc` with static libc, and an ARM64 sysroot with libgcc and libstdc++. Use `QEMU_SYSTEM_AARCH64` and `AARCH64_SYSROOT` for custom locations. Allow about 1 GiB for a locally checksummed boot image under `images` and another 1 GiB temporary space per run. For offline setup add [the pinned Debian kernel and initramfs](runner/arm-guest.ts) as `debian-linux` and `debian-initrd.gz` to the directory passed to `--from`. Only the boot files are used. No operating system is installed on disk.

The guest checks `uname -m` inside Darling before running any cases. A fresh prefix lasts for one test job. Both built-in checks and `--recipe recipes/aapt2.json` share that job's working directory. The VM accepts no persistent `--prefix` and no files from the host user's current directory. `run` supports `version` and `--help` in this mode. Use `test` for resource compilation. Leave `DARLING_BIN` unset for the managed VM.

## Bring an application

`inspect` reads a file or unpacked macOS bundle without executing it. `plan` checks the selected slice, runtime prerequisites, recipe identity and embedded architecture mismatches. Neither command creates a Darling prefix. A successful plan means prerequisites were found. Compatibility still requires execution.

```sh
bun mac.ts inspect ./DeepHUD.app
bun mac.ts plan ./DeepHUD.app --arch arm64 --recipe recipes/deephud.json
bun mac.ts run ./DeepHUD.app --arch arm64 --recipe recipes/deephud.json
```

The last command is for an ARM64 Linux host with a matching app and Darling installation. Use `--arch x86_64` on an Intel host with the Intel release. The adapter invokes [`darling exec`](https://github.com/darlinghq/darling/blob/master/src/startup/darling.c) on the main executable. This is a foreground launch, without Launch Services. [`DPREFIX`](https://docs.darlinghq.org/darling-prefix.html) is separate per recipe or executable, build and CPU. Use `--prefix ./app-state` for an explicit location. Lookup order is an explicit `DARLING_BIN`, the managed installation, then `darling` on PATH. External launchers inherit the calling environment and manage their own server, with prefixes under `$XDG_STATE_HOME/mac-runner/prefixes` by default.

[The AAPT2 recipe](recipes/aapt2.json) demonstrates automated checks. Each has an argument array, expected exit status, optional `stdoutContains` or `stderrContains`, and optional `timeoutMs` (15 seconds by default). Checks share a fresh working directory. The [DeepHUD recipe](recipes/deephud.json) verifies identity and prints a manual checklist. Manual steps never count as automated passes.
