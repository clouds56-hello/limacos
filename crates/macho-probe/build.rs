#[cfg(feature = "window")]
fn build_window() {
    use std::path::PathBuf;
    use std::process::Command;
    let output = PathBuf::from(std::env::var_os("OUT_DIR").unwrap());
    // Cargo puts build script output under the executable's profile directory.
    // Keep only that relative suffix in the ELF, never the build machine's path.
    let profile = output
        .ancestors()
        .find(|p| p.file_name().is_some_and(|name| name == "build"))
        .and_then(|p| p.parent())
        .expect("Cargo profile directory");
    let helper = output.strip_prefix(profile).unwrap().join("qt-window");
    println!("cargo:rustc-env=QT_HELPER_RELATIVE={}", helper.display());
    let obj = output.join("counter.o");
    let executable = output.join("Counter");
    let (arch, version) = match std::env::var("CARGO_CFG_TARGET_ARCH").unwrap().as_str() {
        "x86_64" => ("x86_64", "10.14"),
        "aarch64" => ("arm64", "11.0"),
        other => panic!("unsupported Mach-O CPU {other}"),
    };
    // This one local test image needs neither system headers nor an Apple SDK.
    // Undefined references are intentionally left for the Linux test host.
    assert!(
        Command::new("clang")
            .args([
                "-target",
                &format!("{arch}-apple-macos{version}"),
                "-nostdinc",
                "-O2",
                "-Wall",
                "-Wextra",
                "-Wno-unused-parameter",
                "-Wno-undeclared-selector",
                "-c",
                "window/counter.m",
                "-o"
            ])
            .arg(&obj)
            .status()
            .expect("need clang")
            .success()
    );
    assert!(
        Command::new("ld64.lld")
            .args([
                "-arch",
                arch,
                "-platform_version",
                "macos",
                version,
                "0",
                "-no_data_const",
                "-no_fixup_chains",
                "-undefined",
                "dynamic_lookup",
                "-e",
                "_main"
            ])
            .arg(&obj)
            .arg("-o")
            .arg(&executable)
            .status()
            .expect("need ld64.lld")
            .success()
    );

    // Qt runs on the build machine's CPU, even when the loader is translated.
    let qt = Command::new("pkg-config")
        .args(["--cflags", "--libs", "Qt6Widgets", "Qt6Test"])
        .output()
        .expect("need pkg-config");
    assert!(
        qt.status.success(),
        "need Qt 6 Widgets and Test development files"
    );
    assert!(
        Command::new("clang++")
            .args([
                "-std=c++17",
                "-Wall",
                "-Wextra",
                "-fPIC",
                "-ffile-prefix-map=/=system/",
                "window/bridge.cpp"
            ])
            .args(std::str::from_utf8(&qt.stdout).unwrap().split_whitespace())
            .arg("-o")
            .arg(output.join("qt-window"))
            .status()
            .expect("need native clang++")
            .success()
    );
}

fn main() {
    println!("cargo:rerun-if-changed=window");
    #[cfg(feature = "window")]
    build_window();
}
